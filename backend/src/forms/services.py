from collections import defaultdict
from datetime import datetime, timezone, timedelta
import csv
import io
import json
import re
from typing import Any, Optional
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import String, and_, cast, delete, or_
from sqlalchemy.orm import selectinload
from sqlmodel import select, func
from sqlmodel.ext.asyncio.session import AsyncSession

from src.forms.models import Form, FormAnswer, FormField, FormFieldType, FormResponse
from src.forms.schemas import (
    AnswerIn,
    DateFieldConfig,
    FormCreate,
    FormFieldCreate,
    FormFieldUpdate,
    FormOut,
    FormUpdate,
    PublicFormOut,
    SubmitResponseIn,
)
from src.utils.logger import logger
from src.utils.utc_now import utc_now

# Simple email regex
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Permissive phone: digits, spaces, hyphens, parens, +
_PHONE_RE = re.compile(r"^[\d\s\-().+]{7,20}$")
_FULL_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_NO_YEAR_RE = re.compile(r"^--\d{2}-\d{2}$")
_CHOICE_FIELD_TYPES = {
    FormFieldType.MULTIPLE_CHOICE_SINGLE,
    FormFieldType.MULTIPLE_CHOICE_MULTI,
}


def _sanitize_csv_cell(val: Any) -> str:
    if val is None:
        return ""
    s = str(val)
    if not s:
        return ""
    clean_num = s.lstrip('+').strip()
    if clean_num.isdigit() and len(clean_num) >= 10:
        return f'="{s}"'
    if s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{s}"
    return s


def _format_human_date(val: str) -> str:
    if not val:
        return ""
    months = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"
    ]
    if val.startswith("--"):
        try:
            m = int(val[2:4])
            d = int(val[5:7])
            if 1 <= m <= 12:
                return f"{months[m - 1]} {d}"
        except ValueError:
            pass
    else:
        parts = val.split("-")
        if len(parts) == 3:
            try:
                y = int(parts[0])
                m = int(parts[1])
                d = int(parts[2])
                if 1 <= m <= 12:
                    return f"{months[m - 1]} {d}, {y}"
            except ValueError:
                pass
    return val


class FormServices:

    # ── Internal helpers ──────────────────────────────────────────────────────

    async def _get_form(self, form_id: UUID, user_id: UUID, session: AsyncSession) -> Form:
        result = await session.exec(
            select(Form).where(
                Form.id == form_id,
                Form.uid == user_id,
                Form.deleted_at == None,
            )
        )
        form = result.first()
        if not form:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Form not found",
            )
        return form

    async def _get_form_with_fields(self, form_id: UUID, user_id: UUID, session: AsyncSession) -> Form:
        result = await session.exec(
            select(Form)
            .options(selectinload(Form.fields))
            .where(
                Form.id == form_id,
                Form.uid == user_id,
                Form.deleted_at == None,
            )
        )
        form = result.first()
        if not form:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Form not found",
            )
        return form

    async def _get_field(self, field_id: UUID, form_id: UUID, session: AsyncSession) -> FormField:
        result = await session.exec(
            select(FormField).where(
                FormField.id == field_id,
                FormField.form_id == form_id,
            )
        )
        field = result.first()
        if not field:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Field not found",
            )
        return field

    # ── Form CRUD ─────────────────────────────────────────────────────────────

    async def create_form(self, *, user_id: UUID, form_input: FormCreate, session: AsyncSession) -> Form:
        new_form = Form(
            uid=user_id,
            title=form_input.title,
            description=form_input.description,
            layout_type=form_input.layout_type,
        )
        try:
            session.add(new_form)
            await session.commit()
            # Re-fetch with fields eagerly loaded — avoids the greenlet async lazy-load error
            result = await session.exec(
                select(Form).options(selectinload(Form.fields)).where(Form.id == new_form.id)
            )
            form = result.first()
            logger.info(f"Created form {form.id} for user {user_id}")
            return form
        except Exception as e:
            await session.rollback()
            logger.error(f"Error creating form: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def list_forms(
        self,
        *,
        user_id: UUID,
        session: AsyncSession,
        limit: int = 50,
        offset: int = 0,
        q: Optional[str] = None,
        status_filter: Optional[str] = None,
        sort: str = "updated_at",
    ) -> tuple[list, int]:
        where_clauses = [Form.uid == user_id, Form.deleted_at == None]
        search_term = (q or "").strip()
        if search_term:
            pattern = f"%{search_term}%"
            where_clauses.append(
                or_(
                    Form.title.ilike(pattern),
                    Form.description.ilike(pattern),
                )
            )

        now = utc_now()
        if status_filter == "draft":
            where_clauses.append(Form.is_published == False)
        elif status_filter == "published":
            where_clauses.append(Form.is_published == True)
            where_clauses.append(Form.accepts_responses == True)
            where_clauses.append(or_(Form.closes_at == None, Form.closes_at >= now))
        elif status_filter == "closed":
            where_clauses.append(Form.is_published == True)
            where_clauses.append(or_(Form.accepts_responses == False, Form.closes_at < now))

        total_result = await session.exec(
            select(func.count(Form.id)).where(*where_clauses)
        )
        total = int(total_result.one() or 0)

        if sort == "responses":
            resp_subq = (
                select(
                    FormResponse.form_id.label("form_id"),
                    func.count(FormResponse.id).label("cnt"),
                )
                .group_by(FormResponse.form_id)
                .subquery()
            )
            stmt = (
                select(Form, func.coalesce(resp_subq.c.cnt, 0).label("resp_cnt"))
                .outerjoin(resp_subq, resp_subq.c.form_id == Form.id)
                .where(*where_clauses)
                .order_by(func.coalesce(resp_subq.c.cnt, 0).desc(), Form.updated_at.desc())
                .offset(offset)
                .limit(limit)
            )
            rows = (await session.exec(stmt)).all()
            out = []
            for f, cnt in rows:
                out.append({
                    "id": f.id,
                    "title": f.title,
                    "description": f.description,
                    "layout_type": f.layout_type,
                    "is_published": f.is_published,
                    "accepts_responses": f.accepts_responses,
                    "closes_at": f.closes_at,
                    "created_at": f.created_at,
                    "updated_at": f.updated_at,
                    "response_count": int(cnt or 0),
                })
            return out, total

        if sort == "created_at":
            order_by = (Form.created_at.desc(),)
        elif sort == "title":
            order_by = (func.lower(Form.title).asc(), Form.updated_at.desc())
        else:
            order_by = (Form.updated_at.desc(),)

        forms_result = await session.exec(
            select(Form)
            .where(*where_clauses)
            .order_by(*order_by)
            .offset(offset)
            .limit(limit)
        )
        forms = forms_result.all()

        form_ids = [f.id for f in forms]
        if not form_ids:
            return [], total

        count_result = await session.exec(
            select(FormResponse.form_id, func.count(FormResponse.id).label("cnt"))
            .where(FormResponse.form_id.in_(form_ids))
            .group_by(FormResponse.form_id)
        )
        count_map = {row.form_id: row.cnt for row in count_result.all()}

        out = []
        for f in forms:
            out.append({
                "id": f.id,
                "title": f.title,
                "description": f.description,
                "layout_type": f.layout_type,
                "is_published": f.is_published,
                "accepts_responses": f.accepts_responses,
                "closes_at": f.closes_at,
                "created_at": f.created_at,
                "updated_at": f.updated_at,
                "response_count": count_map.get(f.id, 0),
            })
        return out, total

    async def duplicate_form(self, *, form_id: UUID, user_id: UUID, session: AsyncSession) -> FormOut:
        source = await self._get_form_with_fields(form_id, user_id, session)
        new_form = Form(
            uid=user_id,
            title=f"{source.title or 'Untitled Form'} (Copy)",
            description=source.description,
            logo_url=source.logo_url,
            background_config=dict(source.background_config or {}),
            layout_type=source.layout_type,
            is_published=False,
            accepts_responses=True,
            closes_at=None,
        )
        try:
            session.add(new_form)
            await session.flush()

            for f in sorted(source.fields, key=lambda x: x.order):
                cloned_field = FormField(
                    form_id=new_form.id,
                    order=f.order,
                    page=f.page,
                    type=f.type,
                    label=f.label,
                    is_required=f.is_required,
                    options=list(f.options) if f.options is not None else None,
                    allow_other=f.allow_other,
                    date_config=dict(f.date_config) if f.date_config is not None else None,
                )
                session.add(cloned_field)

            await session.commit()
            result = await session.exec(
                select(Form).options(selectinload(Form.fields)).where(Form.id == new_form.id)
            )
            duplicated = result.first()
            return FormOut.model_validate(duplicated).model_copy(update={"response_count": 0})
        except Exception as e:
            await session.rollback()
            logger.error(f"Error duplicating form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def list_deleted_forms(
        self,
        *,
        user_id: UUID,
        session: AsyncSession,
        limit: int = 50,
        offset: int = 0,
    ) -> list:
        result = await session.exec(
            select(
                Form.id,
                Form.title,
                Form.is_published,
                Form.deleted_at,
                Form.created_at,
                Form.updated_at,
            )
            .where(Form.uid == user_id, Form.deleted_at != None)
            .order_by(Form.deleted_at.desc())
            .offset(offset)
            .limit(limit)
        )
        return result.all()

    async def get_form(self, *, form_id: UUID, user_id: UUID, session: AsyncSession) -> FormOut:
        form = await self._get_form_with_fields(form_id, user_id, session)
        count_result = await session.exec(
            select(func.count(FormResponse.id)).where(FormResponse.form_id == form.id)
        )
        response_count = int(count_result.one() or 0)
        return FormOut.model_validate(form).model_copy(update={"response_count": response_count})

    async def update_form(self, *, form_id: UUID, user_id: UUID, form_update: FormUpdate, session: AsyncSession) -> Form:
        form = await self._get_form_with_fields(form_id, user_id, session)

        update_data = form_update.model_dump(exclude_unset=True)
        for key, val in update_data.items():
            setattr(form, key, val)
        form.updated_at = utc_now()

        try:
            session.add(form)
            await session.commit()
            # Re-fetch with fields — never touch relationship attrs after commit
            result = await session.exec(
                select(Form)
                .options(selectinload(Form.fields))
                .where(Form.id == form.id)
            )
            return result.first()
        except Exception as e:
            await session.rollback()
            logger.error(f"Error updating form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def delete_form(self, *, form_id: UUID, user_id: UUID, session: AsyncSession) -> dict:
        form = await self._get_form(form_id, user_id, session)
        form.deleted_at = utc_now()

        try:
            session.add(form)
            await session.commit()
            logger.info(f"Soft-deleted form {form.id}")
            return {"detail": "Form deleted"}
        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def restore_form(self, *, form_id: UUID, user_id: UUID, session: AsyncSession) -> Form:
        result = await session.exec(
            select(Form)
            .options(selectinload(Form.fields))
            .where(Form.id == form_id, Form.uid == user_id)
        )
        form = result.first()
        if not form:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Form not found",
            )

        form.deleted_at = None
        form.updated_at = utc_now()

        try:
            session.add(form)
            await session.commit()
            result = await session.exec(
                select(Form).options(selectinload(Form.fields)).where(Form.id == form_id)
            )
            return result.first()
        except Exception as e:
            await session.rollback()
            logger.error(f"Error restoring form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def publish_form(self, *, form_id: UUID, user_id: UUID, session: AsyncSession) -> Form:
        form = await self._get_form_with_fields(form_id, user_id, session)
        form.is_published = True
        form.updated_at = utc_now()

        try:
            session.add(form)
            await session.commit()
            result = await session.exec(
                select(Form).options(selectinload(Form.fields)).where(Form.id == form.id)
            )
            return result.first()
        except Exception as e:
            await session.rollback()
            logger.error(f"Error publishing form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    # ── Field CRUD ────────────────────────────────────────────────────────────

    def _validate_date_config(self, type_val: Any, date_config: Optional[dict]) -> None:
        if type_val != FormFieldType.DATE or not date_config:
            return

        include_year = date_config.get("include_year", True)
        min_date = date_config.get("min_date")
        max_date = date_config.get("max_date")

        if include_year:
            if min_date:
                if not _FULL_DATE_RE.match(min_date):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="min_date must match YYYY-MM-DD format when include_year is true",
                    )
                try:
                    datetime.strptime(min_date, "%Y-%m-%d")
                except ValueError:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="min_date is not a valid calendar date",
                    )
            if max_date:
                if not _FULL_DATE_RE.match(max_date):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="max_date must match YYYY-MM-DD format when include_year is true",
                    )
                try:
                    datetime.strptime(max_date, "%Y-%m-%d")
                except ValueError:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="max_date is not a valid calendar date",
                    )
        else:
            if min_date:
                if not _NO_YEAR_RE.match(min_date):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="min_date must match --MM-DD format when include_year is false",
                    )
                try:
                    datetime.strptime(f"2000-{min_date[2:]}", "%Y-%m-%d")
                except ValueError:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="min_date is not a valid calendar date",
                    )
            if max_date:
                if not _NO_YEAR_RE.match(max_date):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="max_date must match --MM-DD format when include_year is false",
                    )
                try:
                    datetime.strptime(f"2000-{max_date[2:]}", "%Y-%m-%d")
                except ValueError:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="max_date is not a valid calendar date",
                    )

        if min_date and max_date and min_date > max_date:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="min_date cannot be after max_date",
            )

    async def create_field(self, *, form_id: UUID, user_id: UUID, field_input: FormFieldCreate, session: AsyncSession) -> FormField:
        form = await self._get_form(form_id, user_id, session)

        # Determine next order value without colliding after deletions
        max_order_result = await session.exec(
            select(func.coalesce(func.max(FormField.order), -1) + 1).where(FormField.form_id == form.id)
        )
        next_order = max_order_result.one()

        config_dict = field_input.date_config.model_dump() if field_input.date_config else None
        self._validate_date_config(field_input.type, config_dict)

        new_field = FormField(
            form_id=form.id,
            order=next_order,
            page=field_input.page,
            type=field_input.type,
            label=field_input.label,
            is_required=field_input.is_required,
            options=field_input.options,
            allow_other=field_input.allow_other,
            date_config=config_dict,
        )

        try:
            session.add(new_field)
            form.updated_at = utc_now()
            session.add(form)
            await session.commit()
            await session.refresh(new_field)
            logger.info(f"Created field {new_field.id} on form {form_id}")
            return new_field
        except Exception as e:
            await session.rollback()
            logger.error(f"Error creating field on form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def update_field(self, *, form_id: UUID, field_id: UUID, user_id: UUID, field_update: FormFieldUpdate, session: AsyncSession) -> FormField:
        form = await self._get_form(form_id, user_id, session)
        field = await self._get_field(field_id, form_id, session)

        update_data = field_update.model_dump(exclude_unset=True)

        merged_type = update_data.get("type", field.type)
        if "date_config" in update_data:
            new_config = field_update.date_config
            if new_config is not None:
                if not isinstance(new_config, DateFieldConfig):
                    raise TypeError(f"Expected DateFieldConfig, got {type(new_config)}")
                existing_config = DateFieldConfig(**(field.date_config or {}))
                incoming_config_data = new_config.model_dump(exclude_unset=True)
                # When switching include_year mode, clear stale bounds from the old format unless explicitly provided
                if (
                    "include_year" in incoming_config_data
                    and incoming_config_data["include_year"] != existing_config.include_year
                ):
                    if "min_date" not in incoming_config_data:
                        incoming_config_data["min_date"] = None
                    if "max_date" not in incoming_config_data:
                        incoming_config_data["max_date"] = None
                merged_config = existing_config.model_copy(update=incoming_config_data)
                update_data["date_config"] = merged_config.model_dump()
                merged_config_dict = update_data["date_config"]
            else:
                update_data["date_config"] = None
                merged_config_dict = None
        else:
            merged_config_dict = field.date_config

        self._validate_date_config(merged_type, merged_config_dict)
        
        if "type" in update_data and update_data["type"] != field.type:
            from sqlmodel import select, func
            from src.forms.models import FormAnswer
            answers_count_result = await session.exec(
                select(func.count(FormAnswer.id)).where(FormAnswer.field_id == field.id)
            )
            answers_count = answers_count_result.one()
            if answers_count > 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Cannot change field type because this form has already collected responses for this field. Please create a new field instead."
                )

        for key, val in update_data.items():
            setattr(field, key, val)

        try:
            session.add(field)
            form.updated_at = utc_now()
            session.add(form)
            await session.commit()
            await session.refresh(field)
            return field
        except Exception as e:
            await session.rollback()
            logger.error(f"Error updating field {field_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def delete_field(self, *, form_id: UUID, field_id: UUID, user_id: UUID, session: AsyncSession) -> dict:
        form = await self._get_form(form_id, user_id, session)
        field = await self._get_field(field_id, form_id, session)

        try:
            await session.delete(field)
            form.updated_at = utc_now()
            session.add(form)
            await session.commit()
            logger.info(f"Deleted field {field_id} from form {form_id}")
            return {"detail": "Field deleted"}
        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting field {field_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def reorder_fields(
        self,
        *,
        form_id: UUID,
        user_id: UUID,
        field_ids: list[UUID],
        page_updates: Optional[dict[UUID, int]] = None,
        session: AsyncSession,
    ) -> FormOut:
        form = await self._get_form_with_fields(form_id, user_id, session)

        existing_ids = {f.id for f in form.fields}
        if len(field_ids) != len(set(field_ids)):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Duplicate field IDs provided in reorder request",
            )
        for fid in field_ids:
            if fid not in existing_ids:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Field {fid} does not belong to this form",
                )
        if len(field_ids) != len(existing_ids):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Reorder request must include all form fields",
            )

        if page_updates:
            for fid, pg in page_updates.items():
                if fid not in existing_ids:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"Field {fid} in page_updates does not belong to this form",
                    )
                if pg < 0:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Page index must be >= 0",
                    )

        # Build id→field map
        field_map = {f.id: f for f in form.fields}
        for idx, fid in enumerate(field_ids):
            field_map[fid].order = idx
            if page_updates and fid in page_updates:
                field_map[fid].page = page_updates[fid]
            session.add(field_map[fid])

        form.updated_at = utc_now()
        session.add(form)

        try:
            await session.commit()
            result = await session.exec(
                select(Form).options(selectinload(Form.fields)).where(Form.id == form_id)
            )
            updated_form = result.first()
            count_result = await session.exec(
                select(func.count(FormResponse.id)).where(FormResponse.form_id == form_id)
            )
            return FormOut.model_validate(updated_form).model_copy(
                update={"response_count": int(count_result.one() or 0)}
            )
        except Exception as e:
            await session.rollback()
            logger.error(f"Error reordering fields for form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    # ── Responses ─────────────────────────────────────────────────────────────

    async def list_responses(
        self,
        *,
        form_id: UUID,
        user_id: UUID,
        session: AsyncSession,
        limit: int = 50,
        offset: int = 0,
        q: Optional[str] = None,
        sort: str = "newest",
    ) -> tuple[list[FormResponse], int]:
        await self._get_form(form_id, user_id, session)

        where_clauses = [FormResponse.form_id == form_id]
        search_term = (q or "").strip()
        if search_term:
            pattern = f"%{search_term}%"
            compact_pattern = f"%{search_term.replace('-', '')}%"
            matching_response_ids = (
                select(FormAnswer.response_id)
                .where(cast(FormAnswer.value, String).ilike(pattern))
            )
            where_clauses.append(
                or_(
                    cast(FormResponse.id, String).ilike(pattern),
                    cast(FormResponse.id, String).ilike(compact_pattern),
                    FormResponse.id.in_(matching_response_ids),
                )
            )

        count_res = await session.exec(
            select(func.count(FormResponse.id)).where(*where_clauses)
        )
        total = int(count_res.one() or 0)

        order_clauses = (
            (FormResponse.submitted_at.asc(), FormResponse.id.asc())
            if sort == "oldest"
            else (FormResponse.submitted_at.desc(), FormResponse.id.desc())
        )

        result = await session.exec(
            select(FormResponse)
            .options(selectinload(FormResponse.answers))
            .where(*where_clauses)
            .order_by(*order_clauses)
            .offset(offset)
            .limit(limit)
        )
        return result.all(), total

    async def get_responses_summary(self, *, form_id: UUID, user_id: UUID, session: AsyncSession) -> list[dict]:
        form = await self._get_form_with_fields(form_id, user_id, session)

        if not form.fields:
            return []

        total_resp_res = await session.exec(
            select(func.count(FormResponse.id)).where(FormResponse.form_id == form_id)
        )
        total_responses = int(total_resp_res.one() or 0)

        choice_field_ids = [f.id for f in form.fields if f.type in _CHOICE_FIELD_TYPES]
        non_choice_field_ids = [f.id for f in form.fields if f.type not in _CHOICE_FIELD_TYPES]

        total_counts: dict[UUID, int] = defaultdict(int)
        tallies: dict[UUID, dict[str, int]] = defaultdict(lambda: defaultdict(int))
        choice_answered_responses: dict[UUID, set[UUID]] = defaultdict(set)

        # Aggregate non-choice counts directly in SQL so large text bodies are never loaded into RAM
        if non_choice_field_ids:
            count_stmt = (
                select(FormAnswer.field_id, func.count(FormAnswer.id))
                .join(FormResponse, FormResponse.id == FormAnswer.response_id)
                .where(
                    FormResponse.form_id == form_id,
                    FormAnswer.field_id.in_(non_choice_field_ids),
                    FormAnswer.value != None,
                    cast(FormAnswer.value, String).notin_(['""', "null", "[]", ""]),
                )
                .group_by(FormAnswer.field_id)
            )
            count_res = await session.exec(count_stmt)
            for fid, cnt in count_res.all():
                total_counts[fid] = int(cnt)

        # Only fetch values for choice fields to compute option tallies & unique answered response counts
        if choice_field_ids:
            choice_stmt = (
                select(FormAnswer.field_id, FormAnswer.response_id, FormAnswer.value)
                .join(FormResponse, FormResponse.id == FormAnswer.response_id)
                .where(
                    FormResponse.form_id == form_id,
                    FormAnswer.field_id.in_(choice_field_ids),
                    FormAnswer.value != None,
                )
            )
            choice_res = await session.exec(choice_stmt)
            for fid, resp_id, val in choice_res.all():
                if isinstance(val, list):
                    non_empty = [v for v in val if v is not None and str(v) != ""]
                    if non_empty:
                        choice_answered_responses[fid].add(resp_id)
                    for v in non_empty:
                        tallies[fid][str(v)] += 1
                elif str(val) != "":
                    choice_answered_responses[fid].add(resp_id)
                    tallies[fid][str(val)] += 1

        summary = []
        for field in sorted(form.fields, key=lambda f: f.order):
            if field.type in _CHOICE_FIELD_TYPES:
                # Pre-seed configured options with 0 so unchosen options still appear
                seeded_tally: dict[str, int] = {opt: 0 for opt in (field.options or [])}
                for k, v in tallies.get(field.id, {}).items():
                    seeded_tally[k] = v
                summary.append({
                    "field_id": field.id,
                    "label": field.label,
                    "type": field.type.value,
                    "tally": seeded_tally,
                    "text_count": None,
                    "total_responses": total_responses,
                    "answered_count": len(choice_answered_responses.get(field.id, set())),
                })
            else:
                cnt = total_counts.get(field.id, 0)
                summary.append({
                    "field_id": field.id,
                    "label": field.label,
                    "type": field.type.value,
                    "tally": None,
                    "text_count": cnt,
                    "total_responses": total_responses,
                    "answered_count": cnt,
                })

        return summary

    async def export_responses_csv_generator(
        self,
        *,
        form: Form,
        session: AsyncSession,
        field_ids_filter: Optional[list[UUID]] = None,
        include_index: bool = True,
        include_id: bool = False,
        include_timestamp: bool = True,
        sort: str = "oldest",
        response_ids: Optional[list[UUID]] = None,
    ):
        if field_ids_filter:
            filter_set = set(field_ids_filter)
            fields = [f for f in form.fields if f.id in filter_set]
        else:
            fields = list(form.fields)
        fields.sort(key=lambda f: f.order)

        output = io.StringIO()
        writer = csv.writer(output)

        header = []
        if include_index:
            header.append("#")
        if include_id:
            header.append("Response ID")
        if include_timestamp:
            header.append("Submitted At")
        header.extend([f.label or f"Field {i+1}" for i, f in enumerate(fields)])

        writer.writerow(header)
        # Prepend UTF-8 BOM so Microsoft Excel renders Unicode/accented text cleanly
        yield "\ufeff" + output.getvalue()
        output.seek(0)
        output.truncate(0)

        batch_size = 500
        last_ts = None
        last_id = None
        row_counter = 0
        is_newest = sort == "newest"

        while True:
            statement = (
                select(FormResponse)
                .options(selectinload(FormResponse.answers))
                .where(FormResponse.form_id == form.id)
            )
            if response_ids is not None:
                if not response_ids:
                    break
                statement = statement.where(FormResponse.id.in_(response_ids))
            if last_ts is not None and last_id is not None:
                if is_newest:
                    statement = statement.where(
                        or_(
                            FormResponse.submitted_at < last_ts,
                            and_(
                                FormResponse.submitted_at == last_ts,
                                FormResponse.id < last_id,
                            ),
                        )
                    )
                else:
                    statement = statement.where(
                        or_(
                            FormResponse.submitted_at > last_ts,
                            and_(
                                FormResponse.submitted_at == last_ts,
                                FormResponse.id > last_id,
                            ),
                        )
                    )
            order_by = (
                (FormResponse.submitted_at.desc(), FormResponse.id.desc())
                if is_newest
                else (FormResponse.submitted_at.asc(), FormResponse.id.asc())
            )
            statement = statement.order_by(*order_by).limit(batch_size)

            result = await session.exec(statement)
            responses = result.all()
            if not responses:
                break

            for resp in responses:
                row_counter += 1
                answers_map = {a.field_id: a.value for a in resp.answers}
                row = []
                if include_index:
                    row.append(str(row_counter))
                if include_id:
                    row.append(str(resp.id))
                if include_timestamp:
                    try:
                        row.append(resp.submitted_at.strftime("%Y-%m-%d %H:%M:%S"))
                    except Exception:
                        row.append(resp.submitted_at.isoformat())

                for field in fields:
                    val = answers_map.get(field.id, "")
                    if isinstance(val, list):
                        val = "; ".join(str(v) for v in val)
                    elif val is None:
                        val = ""
                    elif field.type == FormFieldType.DATE and val:
                        val = _format_human_date(str(val))
                    val = _sanitize_csv_cell(val)
                    row.append(val)
                writer.writerow(row)
                yield output.getvalue()
                output.seek(0)
                output.truncate(0)

            last_resp = responses[-1]
            last_ts = last_resp.submitted_at
            last_id = last_resp.id
            if len(responses) < batch_size:
                break

    # ── Public endpoints ──────────────────────────────────────────────────────

    async def get_public_form(self, *, form_id: UUID, session: AsyncSession) -> PublicFormOut:
        result = await session.exec(
            select(Form)
            .options(selectinload(Form.fields))
            .where(
                Form.id == form_id,
                Form.is_published == True,
                Form.deleted_at == None,
            )
        )
        form = result.first()
        if not form:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Form not found or not published",
            )
        accepting, reason = self._is_form_accepting(form)
        return PublicFormOut(
            id=form.id,
            title=form.title,
            description=form.description,
            logo_url=form.logo_url,
            background_config=form.background_config,
            layout_type=form.layout_type,
            fields=sorted(form.fields, key=lambda f: f.order),
            is_accepting=accepting,
            closed_reason=reason if not accepting else None,
            closes_at=form.closes_at,
            is_preview=False,
        )

    async def get_preview_form(self, *, form_id: UUID, user_id: UUID, session: AsyncSession) -> PublicFormOut:
        form = await self._get_form_with_fields(form_id, user_id, session)
        return PublicFormOut(
            id=form.id,
            title=form.title,
            description=form.description,
            logo_url=form.logo_url,
            background_config=form.background_config,
            layout_type=form.layout_type,
            fields=sorted(form.fields, key=lambda f: f.order),
            is_accepting=True,
            closed_reason=None,
            closes_at=form.closes_at,
            is_preview=True,
        )

    def _is_form_accepting(self, form: Form) -> tuple[bool, str]:
        """Returns (accepting, reason)."""
        now = utc_now()
        if not form.accepts_responses:
            return False, "This form is no longer accepting responses."
        if form.closes_at:
            closes_at = form.closes_at
            if closes_at.tzinfo is None:
                closes_at = closes_at.replace(tzinfo=timezone.utc)
            if closes_at < now:
                return False, "This form has closed."
        return True, ""

    def _validate_answers(self, form: Form, answers: list[AnswerIn]) -> list[dict]:
        """Returns list of {field_id, error} if validation fails."""
        errors = []
        field_map = {f.id: f for f in form.fields}
        answer_map = {a.field_id: a.value for a in answers}

        for field in form.fields:
            val = answer_map.get(field.id)

            # Required check
            if field.is_required:
                if val is None:
                    errors.append({"field_id": str(field.id), "error": "This field is required."})
                    continue
                if isinstance(val, str) and not val.strip():
                    errors.append({"field_id": str(field.id), "error": "This field is required."})
                    continue
                if isinstance(val, list) and len(val) == 0:
                    errors.append({"field_id": str(field.id), "error": "This field is required."})
                    continue

            if val is None or (isinstance(val, str) and not val.strip()):
                continue

            # Type-specific validation
            if field.type == FormFieldType.EMAIL:
                if not _EMAIL_RE.match(str(val)):
                    errors.append({"field_id": str(field.id), "error": "Please enter a valid email address."})

            elif field.type == FormFieldType.PHONE:
                if not _PHONE_RE.match(str(val).strip()):
                    errors.append({"field_id": str(field.id), "error": "Please enter a valid phone number."})

            elif field.type == FormFieldType.DATE:
                # Value is string (YYYY-MM-DD or --MM-DD)
                include_year = True
                min_date = None
                max_date = None
                if field.date_config:
                    include_year = field.date_config.get("include_year", True)
                    min_date = field.date_config.get("min_date")
                    max_date = field.date_config.get("max_date")

                if include_year:
                    if not isinstance(val, str) or not _FULL_DATE_RE.match(val):
                        errors.append({"field_id": str(field.id), "error": "Invalid date format. Expected YYYY-MM-DD."})
                        continue
                    try:
                        parsed_date = datetime.strptime(val, "%Y-%m-%d")
                    except ValueError:
                        errors.append({"field_id": str(field.id), "error": "Invalid date value."})
                        continue

                    if min_date and val < min_date:
                        errors.append({"field_id": str(field.id), "error": f"Date must not be before {_format_human_date(min_date)}."})

                    if max_date and val > max_date:
                        errors.append({"field_id": str(field.id), "error": f"Date must not be after {_format_human_date(max_date)}."})
                else:
                    if not isinstance(val, str) or not _NO_YEAR_RE.match(val):
                        errors.append({"field_id": str(field.id), "error": "Invalid date format. Expected --MM-DD."})
                        continue
                    try:
                        # Prepend leap year 2000 to support Feb 29
                        parsed_date = datetime.strptime(f"2000-{val[2:]}", "%Y-%m-%d")
                    except ValueError:
                        errors.append({"field_id": str(field.id), "error": "Invalid date value."})
                        continue

                    if min_date and val < min_date:
                        errors.append({"field_id": str(field.id), "error": f"Date must not be before {_format_human_date(min_date)}."})
                    if max_date and val > max_date:
                        errors.append({"field_id": str(field.id), "error": f"Date must not be after {_format_human_date(max_date)}."})

            elif field.type == FormFieldType.MULTIPLE_CHOICE_SINGLE:
                valid_opts = set(field.options or [])
                submitted = str(val)
                if field.allow_other:
                    # Only one value allowed; it's valid if in options OR is the "other" free text
                    # We allow any single string value
                    pass
                else:
                    if submitted not in valid_opts:
                        errors.append({"field_id": str(field.id), "error": "Invalid option selected."})

            elif field.type == FormFieldType.MULTIPLE_CHOICE_MULTI:
                valid_opts = set(field.options or [])
                submitted_vals = val if isinstance(val, list) else [val]
                invalid = [v for v in submitted_vals if v not in valid_opts]
                if not field.allow_other and invalid:
                    errors.append({"field_id": str(field.id), "error": f"Invalid option(s): {', '.join(str(i) for i in invalid)}"})
                elif field.allow_other:
                    # All options except at most one "other" must be in valid_opts
                    known = [v for v in submitted_vals if v in valid_opts]
                    unknown = [v for v in submitted_vals if v not in valid_opts]
                    if len(unknown) > 1:
                        errors.append({"field_id": str(field.id), "error": "Only one custom 'other' value is allowed."})

        return errors

    async def submit_response(self, *, form_id: UUID, submission: SubmitResponseIn, session: AsyncSession) -> dict:
        from src.db.redis import redis_client

        redis_key: str | None = None
        acquired_lock = False

        if submission.idempotency_key:
            redis_key = f"form_sub_idempotency:{form_id}:{submission.idempotency_key}"
            try:
                acquired_lock = bool(
                    await redis_client.set(redis_key, "__pending__", ex=60, nx=True)
                )
                if not acquired_lock:
                    cached_res = await redis_client.get(redis_key)
                    if isinstance(cached_res, bytes):
                        cached_res = cached_res.decode("utf-8")
                    if cached_res == "__pending__":
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="Submission already in progress",
                        )
                    if cached_res:
                        logger.info(f"Duplicate submission detected for key {submission.idempotency_key}")
                        return json.loads(cached_res)
            except HTTPException:
                raise
            except Exception as e:
                logger.error(f"Redis error acquiring idempotency key: {e}")

        async def _release_lock():
            if redis_key and acquired_lock:
                try:
                    await redis_client.delete(redis_key)
                except Exception as e:
                    logger.error(f"Redis error releasing idempotency key: {e}")

        try:
            form = await session.exec(
                select(Form)
                .options(selectinload(Form.fields))
                .where(Form.id == form_id, Form.deleted_at == None)
            )
            form = form.first()

            if not form:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Form not found",
                )
            if not form.is_published:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Form not found or not published",
                )

            accepting, reason = self._is_form_accepting(form)
            if not accepting:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=reason,
                )

            # Deduplicate answers by field_id (last value wins) so validation and persistence agree
            deduped_answers_map: dict[UUID, Any] = {}
            for answer in submission.answers:
                deduped_answers_map[answer.field_id] = answer.value
            deduped_answers = [
                AnswerIn(field_id=fid, value=val)
                for fid, val in deduped_answers_map.items()
            ]

            errors = self._validate_answers(form, deduped_answers)
            if errors:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail={"errors": errors},
                )
        except Exception:
            await _release_lock()
            raise

        new_response = FormResponse(form_id=form_id)
        try:
            session.add(new_response)
            await session.flush()

            field_ids = {f.id for f in form.fields}
            for answer in deduped_answers:
                if answer.field_id not in field_ids:
                    continue
                new_answer = FormAnswer(
                    response_id=new_response.id,
                    field_id=answer.field_id,
                    value=answer.value,
                )
                session.add(new_answer)

            await session.commit()

            res_data = {"detail": "Response submitted successfully"}
            if redis_key:
                try:
                    await redis_client.setex(name=redis_key, time=86400, value=json.dumps(res_data))
                except Exception as e:
                    logger.error(f"Redis error writing idempotency key: {e}")

            logger.info(f"Submitted response {new_response.id} for form {form_id}")
            return res_data
        except Exception as e:
            await session.rollback()
            await _release_lock()
            logger.error(f"Error submitting response for form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def delete_response(self, *, form_id: UUID, response_id: UUID, user_id: UUID, session: AsyncSession) -> dict:
        await self._get_form(form_id, user_id, session)

        result = await session.exec(
            select(FormResponse).where(
                FormResponse.id == response_id,
                FormResponse.form_id == form_id,
            )
        )
        response = result.first()
        if not response:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Response not found",
            )

        try:
            await session.delete(response)
            await session.commit()
            logger.info(f"Permanently deleted response {response_id} from form {form_id}")
            return {"detail": "Response deleted successfully"}
        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting response {response_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def bulk_delete_responses(self, *, form_id: UUID, response_ids: list[UUID], user_id: UUID, session: AsyncSession) -> dict:
        await self._get_form(form_id, user_id, session)

        if not response_ids:
            return {"deleted_count": 0}

        try:
            # Scope answer deletion strictly to responses belonging to this form_id
            valid_response_ids = select(FormResponse.id).where(
                FormResponse.id.in_(response_ids),
                FormResponse.form_id == form_id,
            )
            stmt_answers = delete(FormAnswer).where(FormAnswer.response_id.in_(valid_response_ids))
            await session.exec(stmt_answers)

            stmt_responses = delete(FormResponse).where(
                FormResponse.id.in_(response_ids),
                FormResponse.form_id == form_id,
            )
            result = await session.exec(stmt_responses)
            await session.commit()

            deleted_count = result.rowcount
            logger.info(f"Bulk deleted {deleted_count} responses from form {form_id}")
            return {"deleted_count": deleted_count}
        except Exception as e:
            await session.rollback()
            logger.error(f"Error bulk deleting responses: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def edit_response(
        self,
        *,
        form_id: UUID,
        response_id: UUID,
        answers_input: list[AnswerIn],
        user_id: UUID,
        session: AsyncSession,
    ) -> FormResponse:
        form = await self._get_form_with_fields(form_id, user_id, session)

        resp_result = await session.exec(
            select(FormResponse)
            .options(selectinload(FormResponse.answers))
            .where(
                FormResponse.id == response_id,
                FormResponse.form_id == form_id,
            )
        )
        response = resp_result.first()
        if not response:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Response not found",
            )

        # Merge existing answers with patched answers for validation
        existing_answers = {a.field_id: a.value for a in response.answers}
        patch_answers = {a.field_id: a.value for a in answers_input}
        merged_answers_map = {**existing_answers, **patch_answers}
        merged_answers_list = [
            AnswerIn(field_id=fid, value=val)
            for fid, val in merged_answers_map.items()
            if val is not None
        ]

        errors = self._validate_answers(form, merged_answers_list)
        if errors:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"errors": errors},
            )

        try:
            ans_obj_map = {a.field_id: a for a in response.answers}
            field_ids = {f.id for f in form.fields}

            # Deduplicate patch answers by field_id so concurrent/repeated keys never insert duplicate rows
            deduped_patch: dict[UUID, Any] = {}
            for answer in answers_input:
                deduped_patch[answer.field_id] = answer.value

            for fid, val in deduped_patch.items():
                if fid not in field_ids:
                    continue

                if fid in ans_obj_map:
                    ans_obj_map[fid].value = val
                    session.add(ans_obj_map[fid])
                else:
                    new_ans = FormAnswer(
                        response_id=response_id,
                        field_id=fid,
                        value=val,
                    )
                    session.add(new_ans)

            await session.commit()

            updated_resp = await session.exec(
                select(FormResponse)
                .options(selectinload(FormResponse.answers))
                .where(FormResponse.id == response_id)
            )
            return updated_resp.first()
        except Exception as e:
            await session.rollback()
            logger.error(f"Error editing response {response_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

