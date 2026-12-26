import struct
import zlib
from datetime import timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from src.auth.models import User
from src.forms.models import FormMediaUpload
from src.notes.tasks import purge_orphaned_form_uploads
from src.utils.utc_now import utc_now


def _make_png(width: int = 16, height: int = 16) -> bytes:
    """Build a minimal valid PNG binary with the requested dimensions."""
    def _chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw = b"".join(b"\x00" + b"\xff\x00\x00" * width for _ in range(height))
    idat = zlib.compress(raw)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )


def _make_bomb_png_header(width: int = 9000, height: int = 9000) -> bytes:
    """Tiny PNG header declaring absurd dimensions without allocating huge pixel data."""
    def _chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IEND", b"")


@pytest.fixture
def mock_cloudinary(monkeypatch):
    uploaded = []
    destroyed = []

    def fake_upload(file_obj, **kwargs):
        data = file_obj.read()
        public_id = f"{kwargs.get('folder', 'CNOTE')}/{kwargs.get('public_id', 'img')}"
        uploaded.append((public_id, len(data), kwargs))
        return {
            "public_id": public_id,
            "secure_url": f"https://res.cloudinary.com/demo/image/upload/{public_id}.png",
            "bytes": len(data),
            "width": 16,
            "height": 16,
            "format": "png",
        }

    def fake_destroy(public_id, **kwargs):
        destroyed.append(public_id)
        return {"result": "ok"}

    import src.fileUpload.main as fu_mod
    monkeypatch.setattr(fu_mod, "upload", fake_upload)
    monkeypatch.setattr(fu_mod, "destroy", fake_destroy)
    return {"uploaded": uploaded, "destroyed": destroyed}


@pytest.mark.asyncio
async def test_image_upload_field_config_and_duplicate(
    async_client: AsyncClient,
    auth_headers,
):
    form_id = (
        await async_client.post(
            "/api/v1/forms/",
            json={"title": "Photo Form"},
            headers=auth_headers,
        )
    ).json()["data"]["id"]

    # Invalid configs rejected
    bad_files = await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "image_upload", "label": "Too many", "image_config": {"max_files": 6, "max_size_mb": 5}},
        headers=auth_headers,
    )
    assert bad_files.status_code == 422

    bad_size = await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "image_upload", "label": "Too big", "image_config": {"max_files": 2, "max_size_mb": 15}},
        headers=auth_headers,
    )
    assert bad_size.status_code == 422

    # Valid field created
    field_res = await async_client.post(
        f"/api/v1/forms/{form_id}/fields",
        json={"type": "image_upload", "label": "Receipt", "image_config": {"max_files": 3, "max_size_mb": 2}},
        headers=auth_headers,
    )
    assert field_res.status_code == 201
    field = field_res.json()["data"]
    assert field["type"] == "image_upload"
    assert field["image_config"] == {"max_files": 3, "max_size_mb": 2}

    # Duplicate clones image_config
    dup_res = await async_client.post(f"/api/v1/forms/{form_id}/duplicate", headers=auth_headers)
    assert dup_res.status_code == 201
    dup_field = dup_res.json()["data"]["fields"][0]
    assert dup_field["type"] == "image_upload"
    assert dup_field["image_config"] == {"max_files": 3, "max_size_mb": 2}


@pytest.mark.asyncio
async def test_public_form_image_security_and_lifecycle(
    async_client: AsyncClient,
    auth_headers,
    test_user: User,
    db_session: AsyncSession,
    mock_cloudinary,
):
    # Create & publish form with image upload field
    form_id = (
        await async_client.post(
            "/api/v1/forms/",
            json={"title": "Secure Upload Form"},
            headers=auth_headers,
        )
    ).json()["data"]["id"]

    field_id = (
        await async_client.post(
            f"/api/v1/forms/{form_id}/fields",
            json={
                "type": "image_upload",
                "label": "ID Photo",
                "is_required": True,
                "image_config": {"max_files": 2, "max_size_mb": 2},
            },
            headers=auth_headers,
        )
    ).json()["data"]["id"]

    # Draft form rejects public uploads
    draft_up = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
        files={"file": ("ok.png", _make_png(), "image/png")},
    )
    assert draft_up.status_code == 404

    await async_client.post(f"/api/v1/forms/{form_id}/publish", headers=auth_headers)

    # 1. Spoofed HTML disguised as PNG blocked by Magika
    spoof_res = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
        files={"file": ("evil.png", b"<!DOCTYPE html><html><script>alert(1)</script></html>", "image/png")},
    )
    assert spoof_res.status_code == 400
    assert len(mock_cloudinary["uploaded"]) == 0

    # 2. SVG blocked
    svg_res = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
        files={"file": ("xss.svg", b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "image/svg+xml")},
    )
    assert svg_res.status_code == 400

    # 3. Decompression bomb blocked by header dimension parser
    bomb_res = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
        files={"file": ("bomb.png", _make_bomb_png_header(9000, 9000), "image/png")},
    )
    assert bomb_res.status_code == 400
    assert "dimension" in bomb_res.text.lower()

    # 4. Valid PNG upload succeeds & reserves owner storage quota
    png_bytes = _make_png(24, 24)
    up1 = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
        files={"file": ("../../my <photo>.png", png_bytes, "image/png")},
    )
    assert up1.status_code == 201
    data1 = up1.json()["data"]
    assert data1["filename"] == "my photo.png"
    assert data1["size_bytes"] == len(png_bytes)
    assert data1["claim_token"]

    await db_session.refresh(test_user)
    assert test_user.storage_used_bytes == len(png_bytes)

    # 5. Pre-submit delete rejects wrong claim token, succeeds with valid token
    bad_del = await async_client.delete(
        f"/api/v1/public/forms/{form_id}/uploads/{data1['media_id']}",
        params={"claim_token": "x" * 32},
    )
    assert bad_del.status_code == 403

    ok_del = await async_client.delete(
        f"/api/v1/public/forms/{form_id}/uploads/{data1['media_id']}",
        params={"claim_token": data1["claim_token"]},
    )
    assert ok_del.status_code == 200
    assert len(mock_cloudinary["destroyed"]) == 1
    await db_session.refresh(test_user)
    assert test_user.storage_used_bytes == 0

    # 6. Upload two valid images and verify claim_token enforcement on submit
    up_a = (
        await async_client.post(
            f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
            files={"file": ("a.png", png_bytes, "image/png")},
        )
    ).json()["data"]
    up_b = (
        await async_client.post(
            f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
            files={"file": ("b.png", png_bytes, "image/png")},
        )
    ).json()["data"]

    hijack_res = await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={
            "answers": [
                {"field_id": field_id, "value": [{"media_id": up_a["media_id"], "claim_token": "forged-token-123456"}]}
            ]
        },
    )
    assert hijack_res.status_code == 422

    # Valid submit attaches both and strips claim_token from FormAnswer.value
    sub_res = await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={
            "answers": [
                {
                    "field_id": field_id,
                    "value": [
                        {"media_id": up_a["media_id"], "claim_token": up_a["claim_token"]},
                        {"media_id": up_b["media_id"], "claim_token": up_b["claim_token"]},
                    ],
                }
            ]
        },
    )
    assert sub_res.status_code == 201

    responses_data = (
        await async_client.get(f"/api/v1/forms/{form_id}/responses", headers=auth_headers)
    ).json()["data"]
    assert len(responses_data) == 1
    resp_id = responses_data[0]["id"]
    stored_imgs = responses_data[0]["answers"][0]["value"]
    assert len(stored_imgs) == 2
    assert "claim_token" not in stored_imgs[0]

    # Summary includes total_images & sample_images
    summary = (
        await async_client.get(f"/api/v1/forms/{form_id}/responses/summary", headers=auth_headers)
    ).json()["data"]
    assert summary[0]["total_images"] == 2
    assert len(summary[0]["sample_images"]) == 2

    # CSV export renders clean URLs
    csv_res = await async_client.get(
        f"/api/v1/forms/{form_id}/responses/export",
        headers=auth_headers,
    )
    assert csv_res.status_code == 200
    assert up_a["url"] in csv_res.text
    assert up_b["url"] in csv_res.text

    # 7. Edit response to remove image B -> deletes B from Cloudinary & reclaims quota
    edit_res = await async_client.patch(
        f"/api/v1/forms/{form_id}/responses/{resp_id}",
        json={"answers": [{"field_id": field_id, "value": [{"media_id": up_a["media_id"]}]}]},
        headers=auth_headers,
    )
    assert edit_res.status_code == 200
    assert len(edit_res.json()["data"]["answers"][0]["value"]) == 1
    assert len(mock_cloudinary["destroyed"]) == 2
    await db_session.refresh(test_user)
    assert test_user.storage_used_bytes == len(png_bytes)

    # 8. Delete response cleans up image A & zeroes storage quota
    del_resp = await async_client.delete(
        f"/api/v1/forms/{form_id}/responses/{resp_id}",
        headers=auth_headers,
    )
    assert del_resp.status_code == 200
    assert len(mock_cloudinary["destroyed"]) == 3
    await db_session.refresh(test_user)
    assert test_user.storage_used_bytes == 0


@pytest.mark.asyncio
async def test_storage_quota_block_and_orphan_purge(
    async_client: AsyncClient,
    auth_headers,
    test_user: User,
    db_session: AsyncSession,
    mock_cloudinary,
):
    form_id = (
        await async_client.post(
            "/api/v1/forms/",
            json={"title": "Quota Form"},
            headers=auth_headers,
        )
    ).json()["data"]["id"]
    field_id = (
        await async_client.post(
            f"/api/v1/forms/{form_id}/fields",
            json={"type": "image_upload", "label": "Pic", "image_config": {"max_files": 1, "max_size_mb": 2}},
            headers=auth_headers,
        )
    ).json()["data"]["id"]
    await async_client.post(f"/api/v1/forms/{form_id}/publish", headers=auth_headers)

    # Put user right at 100 MB basic limit
    test_user.storage_used_bytes = 100 * 1024 * 1024
    db_session.add(test_user)
    await db_session.commit()

    blocked = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
        files={"file": ("over.png", _make_png(), "image/png")},
    )
    assert blocked.status_code == 403

    # Reset quota, stage an upload, expire it, and run orphan purge
    test_user.storage_used_bytes = 0
    db_session.add(test_user)
    await db_session.commit()

    png_bytes = _make_png(16, 16)
    staged = (
        await async_client.post(
            f"/api/v1/public/forms/{form_id}/fields/{field_id}/upload",
            files={"file": ("orphan.png", png_bytes, "image/png")},
        )
    ).json()["data"]

    row = (
        await db_session.exec(
            select(FormMediaUpload).where(FormMediaUpload.id == UUID(staged["media_id"]))
        )
    ).first()
    row.expires_at = utc_now() - timedelta(minutes=5)
    db_session.add(row)
    await db_session.commit()

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def _test_session_maker():
        yield db_session

    purged = await purge_orphaned_form_uploads(session_maker=_test_session_maker)
    assert purged == 1
    assert len(mock_cloudinary["destroyed"]) == 1
    await db_session.refresh(test_user)
    assert test_user.storage_used_bytes == 0


@pytest.mark.asyncio
async def test_opt_early_size_guard_double_claim_multi_field_and_bulk_delete(
    async_client: AsyncClient,
    auth_headers,
    test_user: User,
    db_session: AsyncSession,
    mock_cloudinary,
    monkeypatch,
):
    import src.fileUpload.main as fu_mod

    magika_calls = 0
    real_identify = fu_mod._magika.identify_bytes

    def counting_identify(data: bytes):
        nonlocal magika_calls
        magika_calls += 1
        return real_identify(data)

    monkeypatch.setattr(fu_mod._magika, "identify_bytes", counting_identify)

    form_id = (
        await async_client.post(
            "/api/v1/forms/",
            json={"title": "Multi Image Opt Form"},
            headers=auth_headers,
        )
    ).json()["data"]["id"]

    field1_id = (
        await async_client.post(
            f"/api/v1/forms/{form_id}/fields",
            json={"type": "image_upload", "label": "Front", "image_config": {"max_files": 2, "max_size_mb": 1}},
            headers=auth_headers,
        )
    ).json()["data"]["id"]

    field2_id = (
        await async_client.post(
            f"/api/v1/forms/{form_id}/fields",
            json={"type": "image_upload", "label": "Back", "image_config": {"max_files": 2, "max_size_mb": 1}},
            headers=auth_headers,
        )
    ).json()["data"]["id"]

    await async_client.post(f"/api/v1/forms/{form_id}/publish", headers=auth_headers)

    # OPT-02: Oversized file (> 1 MB field limit) rejected BEFORE invoking Magika
    oversized_res = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field1_id}/upload",
        files={"file": ("huge.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * (1024 * 1024 + 64), "image/png")},
    )
    assert oversized_res.status_code == 400
    assert magika_calls == 0

    # OPT-02: Content-Length > 10.5 MB rejected immediately with 413
    too_large_header = await async_client.post(
        f"/api/v1/public/forms/{form_id}/fields/{field1_id}/upload",
        headers={"content-length": str(12 * 1024 * 1024)},
        content=b"",
    )
    assert too_large_header.status_code in (400, 413)

    # Upload one valid image to each field (multi-field batch verification)
    png_bytes = _make_png(20, 20)
    up1 = (
        await async_client.post(
            f"/api/v1/public/forms/{form_id}/fields/{field1_id}/upload",
            files={"file": ("front.png", png_bytes, "image/png")},
        )
    ).json()["data"]
    up2 = (
        await async_client.post(
            f"/api/v1/public/forms/{form_id}/fields/{field2_id}/upload",
            files={"file": ("back.png", png_bytes, "image/png")},
        )
    ).json()["data"]

    # OPT-04: Multi-field submit attaches both atomically
    sub1 = await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={
            "answers": [
                {"field_id": field1_id, "value": [{"media_id": up1["media_id"], "claim_token": up1["claim_token"]}]},
                {"field_id": field2_id, "value": [{"media_id": up2["media_id"], "claim_token": up2["claim_token"]}]},
            ]
        },
    )
    assert sub1.status_code == 201

    # OPT-01: Replaying already-attached (media_id, claim_token) is rejected
    replay = await async_client.post(
        f"/api/v1/public/forms/{form_id}/responses",
        json={
            "answers": [
                {"field_id": field1_id, "value": [{"media_id": up1["media_id"], "claim_token": up1["claim_token"]}]},
            ]
        },
    )
    assert replay.status_code == 422

    # OPT-04: Window-function summary returns counts & samples for BOTH fields
    summary = (
        await async_client.get(f"/api/v1/forms/{form_id}/responses/summary", headers=auth_headers)
    ).json()["data"]
    assert len(summary) == 2
    for s in summary:
        assert s["total_images"] == 1
        assert len(s["sample_images"]) == 1

    # OPT-03: bulk_delete_responses removes attached media, reclaims quota, destroys in Cloudinary via BackgroundTasks
    responses_list = (
        await async_client.get(f"/api/v1/forms/{form_id}/responses", headers=auth_headers)
    ).json()["data"]
    resp_ids = [r["id"] for r in responses_list]

    bulk_res = await async_client.post(
        f"/api/v1/forms/{form_id}/responses/bulk-delete",
        json={"response_ids": resp_ids},
        headers=auth_headers,
    )
    assert bulk_res.status_code == 200
    assert bulk_res.json()["data"]["deleted_count"] == 1
    assert len(mock_cloudinary["destroyed"]) == 2
    await db_session.refresh(test_user)
    assert test_user.storage_used_bytes == 0
