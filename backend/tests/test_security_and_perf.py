import uuid
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from src.auth.models import User
from src.forms.models import Form, FormAnswer, FormField, FormFieldType, FormResponse
from src.notes.models import Note, NoteCategory
from src.notes.services import NoteServices
from src.utils.auth import TokenType, create_token, generate_password_hash


@pytest.mark.asyncio
async def test_bulk_delete_responses_cannot_delete_other_form_answers(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    auth_headers: dict,
):
    other_user = User(
        email="victim@example.com",
        username="victim",
        password_hash=generate_password_hash("Password123!"),
        is_verified=True,
    )
    db_session.add(other_user)
    await db_session.commit()
    await db_session.refresh(other_user)

    attacker_form = Form(uid=test_user.uid, title="Attacker Form", is_published=True)
    victim_form = Form(uid=other_user.uid, title="Victim Form", is_published=True)
    db_session.add(attacker_form)
    db_session.add(victim_form)
    await db_session.commit()
    await db_session.refresh(attacker_form)
    await db_session.refresh(victim_form)

    victim_field = FormField(
        form_id=victim_form.id,
        order=0,
        type=FormFieldType.SHORT_ANSWER,
        label="Secret",
    )
    db_session.add(victim_field)
    await db_session.commit()
    await db_session.refresh(victim_field)

    victim_resp = FormResponse(form_id=victim_form.id)
    db_session.add(victim_resp)
    await db_session.commit()
    await db_session.refresh(victim_resp)

    victim_answer = FormAnswer(
        response_id=victim_resp.id,
        field_id=victim_field.id,
        value="keep-me",
    )
    db_session.add(victim_answer)
    await db_session.commit()

    res = await async_client.request(
        "DELETE",
        f"/api/v1/forms/{attacker_form.id}/responses",
        json={"response_ids": [str(victim_resp.id)]},
        headers=auth_headers,
    )
    assert res.status_code == 200
    assert res.json()["data"]["deleted_count"] == 0

    still_there = (
        await db_session.exec(
            select(FormAnswer).where(FormAnswer.response_id == victim_resp.id)
        )
    ).first()
    assert still_there is not None
    assert still_there.value == "keep-me"


@pytest.mark.asyncio
async def test_revoked_access_token_is_rejected(
    async_client: AsyncClient,
    test_user: User,
    auth_headers: dict,
):
    with patch("src.utils.dependencies.redis_client.get", new=AsyncMock(return_value="true")):
        res = await async_client.get("/api/v1/notes/", headers=auth_headers)
    assert res.status_code == 401


@pytest.mark.asyncio
async def test_refresh_token_rejected_as_access_token(
    async_client: AsyncClient,
    test_user: User,
):
    refresh_token = create_token(
        {
            "uid": str(test_user.uid),
            "session_version": test_user.session_version,
        },
        token_type=TokenType.REFRESH,
    )
    res = await async_client.get(
        "/api/v1/notes/",
        headers={"Authorization": f"Bearer {refresh_token}"},
    )
    assert res.status_code == 401


def test_extract_text_handles_deeply_nested_json_iteratively():
    node: dict = {"type": "text", "text": "leaf"}
    for _ in range(1500):
        node = {"type": "doc", "content": [node]}
    extracted = NoteServices()._extract_text(node)
    assert extracted == "leaf"


@pytest.mark.asyncio
async def test_update_note_content_without_version_still_increments_version(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    auth_headers: dict,
):
    note = Note(
        uid=test_user.uid,
        category=NoteCategory.GENERAL,
        title="Version Test",
        content={},
        version=1,
    )
    db_session.add(note)
    await db_session.commit()
    await db_session.refresh(note)

    res = await async_client.patch(
        f"/api/v1/notes/{note.id}/content",
        json={"content": {"type": "doc", "content": [{"type": "text", "text": "hi"}]}},
        headers=auth_headers,
    )
    assert res.status_code == 200
    assert res.json()["data"]["version"] == 2


@pytest.mark.asyncio
async def test_csv_export_missing_form_returns_404(
    async_client: AsyncClient,
    auth_headers: dict,
):
    res = await async_client.get(
        f"/api/v1/forms/{uuid.uuid4()}/responses/export",
        headers=auth_headers,
    )
    assert res.status_code == 404


@pytest.mark.asyncio
async def test_bulk_delete_responses_post_route_and_scoping(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
    auth_headers: dict,
):
    form = Form(uid=test_user.uid, title="Owner Form", is_published=True)
    db_session.add(form)
    await db_session.commit()
    await db_session.refresh(form)

    field = FormField(form_id=form.id, order=0, type=FormFieldType.SHORT_ANSWER, label="Q")
    db_session.add(field)
    await db_session.commit()
    await db_session.refresh(field)

    resp = FormResponse(form_id=form.id)
    db_session.add(resp)
    await db_session.commit()
    await db_session.refresh(resp)

    ans = FormAnswer(response_id=resp.id, field_id=field.id, value="to-delete")
    db_session.add(ans)
    await db_session.commit()

    res = await async_client.post(
        f"/api/v1/forms/{form.id}/responses/bulk-delete",
        json={"response_ids": [str(resp.id)]},
        headers=auth_headers,
    )
    assert res.status_code == 200
    assert res.json()["data"]["deleted_count"] == 1

    remaining = (
        await db_session.exec(select(FormResponse).where(FormResponse.id == resp.id))
    ).first()
    assert remaining is None


@pytest.mark.asyncio
async def test_forgot_password_full_lifecycle(
    async_client: AsyncClient,
    db_session: AsyncSession,
    test_user: User,
):
    from src.auth.models import ForgotPasswordOtp

    # 1. Request reset code (neutral response)
    fp_res = await async_client.post(
        "/api/v1/auth/forgot-password",
        json={"email": test_user.email},
    )
    assert fp_res.status_code == 200
    assert fp_res.json()["data"] == {"sent": True}

    # Unknown email returns identical neutral shape
    unknown_res = await async_client.post(
        "/api/v1/auth/forgot-password",
        json={"email": "nobody@example.com"},
    )
    assert unknown_res.status_code == 200
    assert unknown_res.json()["data"] == {"sent": True}

    otp_row = (
        await db_session.exec(
            select(ForgotPasswordOtp).where(ForgotPasswordOtp.uid == test_user.uid)
        )
    ).first()
    assert otp_row is not None

    # 2. Verify OTP using email (no uid required)
    verify_res = await async_client.post(
        "/api/v1/auth/verify-otp",
        json={"email": test_user.email, "otp": otp_row.otp, "otp_type": "forgotpassword"},
    )
    assert verify_res.status_code == 200
    reset_token = verify_res.json()["data"]["reset_token"]
    assert reset_token

    # 3. Reset password
    reset_res = await async_client.post(
        "/api/v1/auth/reset-password",
        json={
            "reset_token": reset_token,
            "new_password": "NewStrongPassword456!",
            "confirm_password": "NewStrongPassword456!",
        },
    )
    assert reset_res.status_code == 200

    # 4. Old password fails, new password succeeds
    old_login = await async_client.post(
        "/api/v1/auth/login",
        json={"email": test_user.email, "password": "Password123!"},
    )
    assert old_login.status_code == 400

    new_login = await async_client.post(
        "/api/v1/auth/login",
        json={"email": test_user.email, "password": "NewStrongPassword456!"},
    )
    assert new_login.status_code == 200

    # 5. Re-using the reset token fails (session_version bumped)
    reuse_res = await async_client.post(
        "/api/v1/auth/reset-password",
        json={
            "reset_token": reset_token,
            "new_password": "AnotherPassword789!",
        },
    )
    assert reuse_res.status_code == 401


@pytest.mark.asyncio
async def test_sitemap_entries_returns_cached_redis_payload(async_client: AsyncClient):
    cached_body = '{"success": true, "message": "Sitemap entries fetched", "data": [{"type": "note", "identifier": "cached-tok", "updated_at": null}]}'
    with patch("src.seo.routes.redis_client.get", new=AsyncMock(return_value=cached_body)):
        res = await async_client.get("/api/v1/public/seo/sitemap-entries")
    assert res.status_code == 200
    assert res.json()["data"][0]["identifier"] == "cached-tok"


@pytest.mark.asyncio
async def test_date_field_allows_future_dates_when_max_date_unset_and_validates_config(
    async_client: AsyncClient,
    auth_headers,
):
    form_res = await async_client.post(
        "/api/v1/forms/",
        json={"title": "Event RSVP"},
        headers=auth_headers,
    )
    assert form_res.status_code == 201
    form_id = form_res.json()["data"]["id"]

    field_res = await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "date", "label": "Preferred Date", "is_required": True, "date_config": {"include_year": True}},
        headers=auth_headers,
    )
    assert field_res.status_code == 201
    field_id = field_res.json()["data"]["id"]

    await async_client.post(f"/api/v1/forms/{form_id}/publish", headers=auth_headers)

    # Future date allowed freely when max_date is unset
    sub_res = await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={"answers": [{"field_id": field_id, "value": "2035-06-15"}]},
    )
    assert sub_res.status_code == 201

    # Invalid calendar date rejected
    bad_cal = await async_client.patch(
        f"/api/v1/forms/{form_id}/fields/{field_id}",
        json={"date_config": {"include_year": True, "min_date": "2026-02-31"}},
        headers=auth_headers,
    )
    assert bad_cal.status_code == 400

    # min_date > max_date rejected
    bad_range = await async_client.patch(
        f"/api/v1/forms/{form_id}/fields/{field_id}",
        json={"date_config": {"include_year": True, "min_date": "2030-01-01", "max_date": "2029-12-31"}},
        headers=auth_headers,
    )
    assert bad_range.status_code == 400

    # Set valid bounds, then clear to None explicitly
    valid_bounds = await async_client.patch(
        f"/api/v1/forms/{form_id}/fields/{field_id}",
        json={"date_config": {"include_year": True, "min_date": "2025-01-01", "max_date": "2026-12-31"}},
        headers=auth_headers,
    )
    assert valid_bounds.status_code == 200
    assert valid_bounds.json()["data"]["date_config"]["min_date"] == "2025-01-01"

    cleared = await async_client.patch(
        f"/api/v1/forms/{form_id}/fields/{field_id}",
        json={"date_config": {"include_year": True, "min_date": None, "max_date": None}},
        headers=auth_headers,
    )
    assert cleared.status_code == 200
    assert cleared.json()["data"]["date_config"]["min_date"] is None
    assert cleared.json()["data"]["date_config"]["max_date"] is None

    # Set YYYY-MM-DD bounds again, then toggle include_year=False without sending dates
    await async_client.patch(
        f"/api/v1/forms/{form_id}/fields/{field_id}",
        json={"date_config": {"include_year": True, "min_date": "2025-01-01", "max_date": "2026-12-31"}},
        headers=auth_headers,
    )
    toggled = await async_client.patch(
        f"/api/v1/forms/{form_id}/fields/{field_id}",
        json={"date_config": {"include_year": False}},
        headers=auth_headers,
    )
    assert toggled.status_code == 200
    assert toggled.json()["data"]["date_config"]["include_year"] is False
    assert toggled.json()["data"]["date_config"]["min_date"] is None
    assert toggled.json()["data"]["date_config"]["max_date"] is None


@pytest.mark.asyncio
async def test_responses_search_sort_total_and_enriched_summary(
    async_client: AsyncClient,
    auth_headers,
):
    form_res = await async_client.post(
        "/api/v1/forms/",
        json={"title": "Workshop Feedback"},
        headers=auth_headers,
    )
    form_id = form_res.json()["data"]["id"]

    name_field = (await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "short_answer", "label": "Name", "is_required": True},
        headers=auth_headers,
    )).json()["data"]

    choice_field = (await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={
            "type": "multiple_choice_single",
            "label": "Session",
            "is_required": False,
            "options": ["Morning", "Afternoon", "Evening"],
        },
        headers=auth_headers,
    )).json()["data"]

    await async_client.post(f"/api/v1/forms/{form_id}/publish", headers=auth_headers)

    await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={"answers": [{"field_id": name_field["id"], "value": "Alice"}, {"field_id": choice_field["id"], "value": "Morning"}]},
    )
    await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={"answers": [{"field_id": name_field["id"], "value": "Bob"}, {"field_id": choice_field["id"], "value": "Morning"}]},
    )
    await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={"answers": [{"field_id": name_field["id"], "value": "Charlie"}]},
    )

    # FormOut includes authoritative response_count
    form_get = await async_client.get(f"/api/v1/forms/{form_id}", headers=auth_headers)
    assert form_get.status_code == 200
    assert form_get.json()["data"]["response_count"] == 3

    # Search & X-Total-Count
    search_res = await async_client.get(
        f"/api/v1/forms/{form_id}/responses?q=Bob",
        headers=auth_headers,
    )
    assert search_res.status_code == 200
    assert search_res.headers.get("x-total-count") == "1"
    assert len(search_res.json()["data"]) == 1

    # Oldest sort returns Alice first
    oldest_res = await async_client.get(
        f"/api/v1/forms/{form_id}/responses?sort=oldest",
        headers=auth_headers,
    )
    assert oldest_res.status_code == 200
    assert oldest_res.headers.get("x-total-count") == "3"
    first_answers = {a["field_id"]: a["value"] for a in oldest_res.json()["data"][0]["answers"]}
    assert first_answers[name_field["id"]] == "Alice"

    # Enriched summary includes 0-vote options, total_responses, and answered_count
    sum_res = await async_client.get(
        f"/api/v1/forms/{form_id}/responses/summary",
        headers=auth_headers,
    )
    assert sum_res.status_code == 200
    summary = {s["field_id"]: s for s in sum_res.json()["data"]}
    choice_sum = summary[choice_field["id"]]
    assert choice_sum["total_responses"] == 3
    assert choice_sum["answered_count"] == 2
    assert choice_sum["tally"] == {"Morning": 2, "Afternoon": 0, "Evening": 0}


@pytest.mark.asyncio
async def test_csv_export_bom_sort_and_selected_ids(
    async_client: AsyncClient,
    auth_headers,
):
    form_res = await async_client.post(
        "/api/v1/forms/",
        json={"title": "CSV Check"},
        headers=auth_headers,
    )
    form_id = form_res.json()["data"]["id"]
    name_field = (await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "short_answer", "label": "Attendee", "is_required": True},
        headers=auth_headers,
    )).json()["data"]

    await async_client.post(f"/api/v1/forms/{form_id}/publish", headers=auth_headers)
    await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={"answers": [{"field_id": name_field["id"], "value": "First Café"}]},
    )
    await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={"answers": [{"field_id": name_field["id"], "value": "Second José"}]},
    )

    list_res = await async_client.get(f"/api/v1/forms/{form_id}/responses?sort=oldest", headers=auth_headers)
    items = list_res.json()["data"]
    first_id = items[0]["id"]

    # Newest sort + UTF-8 BOM
    csv_newest = await async_client.get(
        f"/api/v1/forms/{form_id}/responses/export?sort=newest",
        headers=auth_headers,
    )
    assert csv_newest.status_code == 200
    assert csv_newest.text.startswith("\ufeff")
    assert csv_newest.text.index("Second José") < csv_newest.text.index("First Café")

    # Selected IDs filter
    csv_selected = await async_client.get(
        f"/api/v1/forms/{form_id}/responses/export?response_ids={first_id}",
        headers=auth_headers,
    )
    assert csv_selected.status_code == 200
    assert "First Café" in csv_selected.text
    assert "Second José" not in csv_selected.text


@pytest.mark.asyncio
async def test_forms_list_search_status_sort_and_duplicate(
    async_client: AsyncClient,
    auth_headers,
):
    f1 = (await async_client.post(
        "/api/v1/forms/",
        json={"title": "Alpha Intake", "description": "Onboarding survey"},
        headers=auth_headers,
    )).json()["data"]
    f2 = (await async_client.post(
        "/api/v1/forms/",
        json={"title": "Beta Feedback", "description": "Product review"},
        headers=auth_headers,
    )).json()["data"]
    f3 = (await async_client.post(
        "/api/v1/forms/",
        json={"title": "Closed Poll", "description": "Archived"},
        headers=auth_headers,
    )).json()["data"]

    await async_client.post(
        f"/api/v1/forms/{f1['id']}/fields",
        json={"type": "short_answer", "label": "Full Name", "is_required": True},
        headers=auth_headers,
    )
    await async_client.post(f"/api/v1/forms/{f2['id']}/publish", headers=auth_headers)
    await async_client.patch(
        f"/api/v1/forms/{f3['id']}",
        json={"is_published": True, "accepts_responses": False},
        headers=auth_headers,
    )

    # Search by description & check X-Total-Count
    s_res = await async_client.get("/api/v1/forms/?q=Onboarding", headers=auth_headers)
    assert s_res.status_code == 200
    assert s_res.headers.get("x-total-count") == "1"
    assert s_res.json()["data"][0]["id"] == f1["id"]

    # Status filter
    draft_res = await async_client.get("/api/v1/forms/?status=draft", headers=auth_headers)
    assert draft_res.status_code == 200
    assert [f["id"] for f in draft_res.json()["data"]] == [f1["id"]]

    pub_res = await async_client.get("/api/v1/forms/?status=published", headers=auth_headers)
    assert pub_res.status_code == 200
    assert [f["id"] for f in pub_res.json()["data"]] == [f2["id"]]

    closed_res = await async_client.get("/api/v1/forms/?status=closed", headers=auth_headers)
    assert closed_res.status_code == 200
    assert [f["id"] for f in closed_res.json()["data"]] == [f3["id"]]

    # Title sort
    title_res = await async_client.get("/api/v1/forms/?sort=title", headers=auth_headers)
    assert title_res.status_code == 200
    titles = [f["title"] for f in title_res.json()["data"]]
    assert titles == sorted(titles, key=str.lower)

    # Duplicate form clones fields as unpublished copy
    dup_res = await async_client.post(f"/api/v1/forms/{f1['id']}/duplicate", headers=auth_headers)
    assert dup_res.status_code == 201
    dup = dup_res.json()["data"]
    assert dup["id"] != f1["id"]
    assert dup["title"] == "Alpha Intake (Copy)"
    assert dup["is_published"] is False
    assert len(dup["fields"]) == 1
    assert dup["fields"][0]["label"] == "Full Name"


@pytest.mark.asyncio
async def test_atomic_cross_page_reorder_preview_and_closed_public_form(
    async_client: AsyncClient,
    auth_headers,
):
    form_id = (await async_client.post(
        "/api/v1/forms/",
        json={"title": "Multi Page Draft", "layout_type": "multi_page"},
        headers=auth_headers,
    )).json()["data"]["id"]

    field_a = (await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "short_answer", "label": "Q1", "page": 0},
        headers=auth_headers,
    )).json()["data"]
    field_b = (await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "short_answer", "label": "Q2", "page": 1},
        headers=auth_headers,
    )).json()["data"]

    # Owner preview succeeds on unpublished draft while public endpoint returns 404
    prev_res = await async_client.get(f"/api/v1/forms/{form_id}/preview", headers=auth_headers)
    assert prev_res.status_code == 200
    assert prev_res.json()["data"]["is_preview"] is True
    assert prev_res.json()["data"]["is_accepting"] is True

    pub_draft = await async_client.get(f"/api/v1/public/forms/{form_id}")
    assert pub_draft.status_code == 404

    # Atomic reorder + cross-page move in a single PATCH
    reorder_res = await async_client.patch(
        f"/api/v1/forms/{form_id}/fields/reorder",
        json={
            "field_ids": [field_b["id"], field_a["id"]],
            "page_updates": {field_b["id"]: 0, field_a["id"]: 1},
        },
        headers=auth_headers,
    )
    assert reorder_res.status_code == 200
    fields_after = {f["id"]: f for f in reorder_res.json()["data"]["fields"]}
    assert fields_after[field_b["id"]]["page"] == 0
    assert fields_after[field_b["id"]]["order"] == 0
    assert fields_after[field_a["id"]]["page"] == 1
    assert fields_after[field_a["id"]]["order"] == 1

    # Publish & pause -> public GET returns is_accepting=False with closed_reason immediately
    await async_client.patch(
        f"/api/v1/forms/{form_id}",
        json={"is_published": True, "accepts_responses": False},
        headers=auth_headers,
    )
    pub_closed = await async_client.get(f"/api/v1/public/forms/{form_id}")
    assert pub_closed.status_code == 200
    pub_data = pub_closed.json()["data"]
    assert pub_data["is_accepting"] is False
    assert pub_data["closed_reason"]


@pytest.mark.asyncio
async def test_notes_search_sort_category_scripture_and_permanent_delete(
    async_client: AsyncClient,
    auth_headers,
):
    # Create note with scripture block -> scripture text extracted into content_text & word_count
    note_a = (await async_client.post(
        "/api/v1/notes/",
        json={
            "title": "Zebra Devotional",
            "category": "spiritual",
            "content": {
                "type": "doc",
                "content": [
                    {
                        "type": "scripture",
                        "attrs": {
                            "reference": "Psalm 23:1",
                            "text": "The Lord is my shepherd",
                            "translation": "KJV",
                        },
                    }
                ],
            },
        },
        headers=auth_headers,
    )).json()["data"]
    assert "Psalm 23:1" in note_a["content_text"]
    assert "shepherd" in note_a["content_text"]
    assert note_a["word_count"] >= 7

    note_b = (await async_client.post(
        "/api/v1/notes/",
        json={"title": "Alpha Code", "category": "programming", "content": {}},
        headers=auth_headers,
    )).json()["data"]

    # Search finds scripture verse text + returns X-Total-Count
    search_res = await async_client.get("/api/v1/notes/?q=shepherd", headers=auth_headers)
    assert search_res.status_code == 200
    assert search_res.headers.get("x-total-count") == "1"
    assert search_res.json()["data"][0]["id"] == note_a["id"]

    # Sort by title returns Alpha before Zebra
    sort_res = await async_client.get("/api/v1/notes/?sort=title", headers=auth_headers)
    assert sort_res.status_code == 200
    titles = [n["title"] for n in sort_res.json()["data"]]
    assert titles.index("Alpha Code") < titles.index("Zebra Devotional")

    # Update category
    cat_res = await async_client.patch(
        f"/api/v1/notes/{note_b['id']}/category",
        json={"category": "general"},
        headers=auth_headers,
    )
    assert cat_res.status_code == 200
    assert cat_res.json()["data"]["category"] == "general"

    # Soft-delete both, permanently delete one, empty remaining
    await async_client.delete(f"/api/v1/notes/{note_a['id']}", headers=auth_headers)
    await async_client.delete(f"/api/v1/notes/{note_b['id']}", headers=auth_headers)

    perm_res = await async_client.delete(f"/api/v1/notes/{note_a['id']}/permanent", headers=auth_headers)
    assert perm_res.status_code == 200

    empty_res = await async_client.delete("/api/v1/notes/bin/notes", headers=auth_headers)
    assert empty_res.status_code == 200
    assert empty_res.json()["data"]["deleted_count"] == 1


@pytest.mark.asyncio
async def test_profile_storage_quota_and_change_password_and_signup_min_length(
    async_client: AsyncClient,
    auth_headers,
    test_user,
):
    # 1. Signup rejects passwords shorter than 8 characters
    short_pw_res = await async_client.post(
        "/api/v1/auth/signup",
        json={
            "email": "shortpw@example.com",
            "password": "short",
            "confirm_password": "short",
        },
    )
    assert short_pw_res.status_code == 422

    # 2. /auth/me exposes plan, storage_used_bytes, and storage_limit_bytes
    me_res = await async_client.get("/api/v1/auth/me", headers=auth_headers)
    assert me_res.status_code == 200
    me_data = me_res.json()["data"]
    assert me_data["plan"] == "basic"
    assert me_data["storage_used_bytes"] == 0
    assert me_data["storage_limit_bytes"] == 100 * 1024 * 1024

    # 3. Profile update updates fallback avatar URL to use display_name and rejects > 80 chars
    too_long_res = await async_client.patch(
        "/api/v1/auth/me",
        json={"display_name": "A" * 81},
        headers=auth_headers,
    )
    assert too_long_res.status_code == 422

    patch_res = await async_client.patch(
        "/api/v1/auth/me",
        json={"display_name": "Jane Writer", "bio": "Calm notes."},
        headers=auth_headers,
    )
    assert patch_res.status_code == 200
    patched = patch_res.json()["data"]
    assert patched["display_name"] == "Jane Writer"
    assert "Jane+Writer" in patched["avatar_url"]

    # 4. Change password rejects wrong current password and same password
    wrong_res = await async_client.post(
        "/api/v1/auth/change-password",
        json={
            "current_password": "WrongPassword1!",
            "new_password": "NewPassword123!",
            "confirm_password": "NewPassword123!",
        },
        headers=auth_headers,
    )
    assert wrong_res.status_code == 400

    same_res = await async_client.post(
        "/api/v1/auth/change-password",
        json={
            "current_password": "Password123!",
            "new_password": "Password123!",
            "confirm_password": "Password123!",
        },
        headers=auth_headers,
    )
    assert same_res.status_code == 400

    # 5. Valid password change succeeds, bumps session_version, keeps new cookies working
    change_res = await async_client.post(
        "/api/v1/auth/change-password",
        json={
            "current_password": "Password123!",
            "new_password": "UpdatedPassword456!",
            "confirm_password": "UpdatedPassword456!",
        },
        headers=auth_headers,
    )
    assert change_res.status_code == 200
    assert change_res.json()["data"]["plan"] == "basic"
    assert "access_token" in change_res.cookies
    assert "refresh_token" in change_res.cookies

    # Save new cookie and clear client cookie jar so old Bearer header is tested cleanly
    new_access_cookie = change_res.cookies["access_token"]
    async_client.cookies.clear()

    # Old access token is invalidated by session_version bump
    old_token_res = await async_client.get("/api/v1/auth/me", headers=auth_headers)
    assert old_token_res.status_code == 401

    # Fresh cookie from change-password works
    fresh_me_res = await async_client.get(
        "/api/v1/auth/me",
        cookies={"access_token": new_access_cookie},
    )
    assert fresh_me_res.status_code == 200

    # Login with new password succeeds
    login_res = await async_client.post(
        "/api/v1/auth/login",
        json={"email": test_user.email, "password": "UpdatedPassword456!"},
    )
    assert login_res.status_code == 200
