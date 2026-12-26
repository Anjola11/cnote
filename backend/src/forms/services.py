from collections import defaultdict
from datetime import datetime, timezone, timedelta
import asyncio
import csv
import io
import json
import re
import secrets
from typing import Any, Optional
from uuid import UUID

from fastapi import BackgroundTasks, HTTPException, UploadFile, status
from sqlalchemy import String, and_, case, cast, delete, or_, update
from sqlalchemy.orm import selectinload
from sqlmodel import select, func
from sqlmodel.ext.asyncio.session import AsyncSession

from src.auth.models import User, get_plan_storage_limit_bytes
from src.fileUpload.main import FileUploadServices, ImageCategory, sanitize_display_filename
from src.forms.models import Form, FormAnswer, FormField, FormFieldType, FormMediaUpload, FormResponse
from src.forms.schemas import (
    AnswerIn,
    DateFieldConfig,
    ImageFieldConfig,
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
_MAX_FILES_PER_IMAGE_FIELD = 5
_MAX_SIZE_MB_PER_IMAGE_FIELD = 10
_MAX_TOTAL_IMAGES_PER_SUBMISSION = 10
_PENDING_UPLOAD_TTL_HOURS = 2
_CLOUDINARY_DELETE_CONCURRENCY = 10


def _serialize_form_media(media: FormMediaUpload) -> dict[str, Any]:
    """Public metadata persisted inside FormAnswer.value (never includes claim_token)."""
    return {
        "media_id": str(media.id),
        "public_id": media.cloudinary_public_id,
        "url": media.url,
        "thumbnail_url": media.thumbnail_url,
        "filename": media.original_filename,
        "size_bytes": int(media.size_bytes or 0),
        "width": int(media.width or 0),
        "height": int(media.height or 0),
    }


async def _delete_cloudinary_public_ids(
    public_ids: list[str],
    file_upload_services: FileUploadServices | None = None,
) -> None:
    if not public_ids:
        return
    service = file_upload_services or FileUploadServices()
    sem = asyncio.Semaphore(_CLOUDINARY_DELETE_CONCURRENCY)

    async def _delete_one(pid: str) -> None:
        async with sem:
            try:
                await service.delete_file(pid)
            except Exception as e:
                logger.warning(f"Failed to delete Cloudinary form media {pid}: {e}")

    await asyncio.gather(*(_delete_one(pid) for pid in public_ids))


async def _schedule_cloudinary_cleanup(
    public_ids: list[str],
    background_tasks: BackgroundTasks | None = None,
    file_upload_services: FileUploadServices | None = None,
) -> None:
    if not public_ids:
        return
    if background_tasks is not None:
        background_tasks.add_task(_delete_cloudinary_public_ids, public_ids, file_upload_services)
    else:
        await _delete_cloudinary_public_ids(public_ids, file_upload_services)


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
                    image_config=dict(f.image_config) if f.image_config is not None else None,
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

    def _validate_image_config(self, type_val: Any, image_config: Optional[dict]) -> None:
        if type_val != FormFieldType.IMAGE_UPLOAD or not image_config:
            return
        max_files = image_config.get("max_files", 1)
        max_size_mb = image_config.get("max_size_mb", 5)
        if not isinstance(max_files, int) or max_files < 1 or max_files > _MAX_FILES_PER_IMAGE_FIELD:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"max_files must be between 1 and {_MAX_FILES_PER_IMAGE_FIELD}",
            )
        if not isinstance(max_size_mb, int) or max_size_mb < 1 or max_size_mb > _MAX_SIZE_MB_PER_IMAGE_FIELD:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"max_size_mb must be between 1 and {_MAX_SIZE_MB_PER_IMAGE_FIELD}",
            )

    async def _adjust_owner_storage(self, owner_uid: UUID, delta_bytes: int, session: AsyncSession) -> None:
        if not delta_bytes:
            return
        new_expr = func.coalesce(User.storage_used_bytes, 0) + delta_bytes
        await session.exec(
            update(User)
            .where(User.uid == owner_uid)
            .values(
                storage_used_bytes=case((new_expr < 0, 0), else_=new_expr),
                updated_at=utc_now(),
            )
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

        image_config_dict = (
            field_input.image_config.model_dump()
            if field_input.image_config
            else ({"max_files": 1, "max_size_mb": 5} if field_input.type == FormFieldType.IMAGE_UPLOAD else None)
        )
        self._validate_image_config(field_input.type, image_config_dict)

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
            image_config=image_config_dict,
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

        if "image_config" in update_data:
            new_img_cfg = field_update.image_config
            if new_img_cfg is not None:
                if not isinstance(new_img_cfg, ImageFieldConfig):
                    raise TypeError(f"Expected ImageFieldConfig, got {type(new_img_cfg)}")
                existing_img_cfg = ImageFieldConfig(**(field.image_config or {}))
                incoming_img_data = new_img_cfg.model_dump(exclude_unset=True)
                merged_img_cfg = existing_img_cfg.model_copy(update=incoming_img_data)
                update_data["image_config"] = merged_img_cfg.model_dump()
                merged_img_cfg_dict = update_data["image_config"]
            else:
                update_data["image_config"] = None
                merged_img_cfg_dict = None
        else:
            merged_img_cfg_dict = field.image_config
            if merged_type == FormFieldType.IMAGE_UPLOAD and merged_img_cfg_dict is None:
                update_data["image_config"] = {"max_files": 1, "max_size_mb": 5}
                merged_img_cfg_dict = update_data["image_config"]

        self._validate_image_config(merged_type, merged_img_cfg_dict)
        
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

    async def delete_field(
        self,
        *,
        form_id: UUID,
        field_id: UUID,
        user_id: UUID,
        session: AsyncSession,
        background_tasks: BackgroundTasks | None = None,
    ) -> dict:
        form = await self._get_form(form_id, user_id, session)
        field = await self._get_field(field_id, form_id, session)

        media_rows = (
            await session.exec(
                select(
                    FormMediaUpload.id,
                    FormMediaUpload.cloudinary_public_id,
                    FormMediaUpload.size_bytes,
                ).where(
                    FormMediaUpload.form_id == form_id,
                    FormMediaUpload.field_id == field_id,
                )
            )
        ).all()
        media_ids = [row[0] for row in media_rows]
        public_ids_to_delete = [row[1] for row in media_rows]
        reclaimed_bytes = sum(int(row[2] or 0) for row in media_rows)

        try:
            if media_ids:
                await session.exec(
                    delete(FormMediaUpload).where(FormMediaUpload.id.in_(media_ids))
                )
            if reclaimed_bytes > 0:
                await self._adjust_owner_storage(user_id, -reclaimed_bytes, session)
            await session.delete(field)
            form.updated_at = utc_now()
            session.add(form)
            await session.commit()
            logger.info(f"Deleted field {field_id} from form {form_id}")
        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting field {field_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

        await _schedule_cloudinary_cleanup(public_ids_to_delete, background_tasks)
        return {"detail": "Field deleted"}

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
        image_field_ids = [f.id for f in form.fields if f.type == FormFieldType.IMAGE_UPLOAD]
        non_choice_field_ids = [f.id for f in form.fields if f.type not in _CHOICE_FIELD_TYPES]

        total_counts: dict[UUID, int] = defaultdict(int)
        tallies: dict[UUID, dict[str, int]] = defaultdict(lambda: defaultdict(int))
        choice_answered_responses: dict[UUID, set[UUID]] = defaultdict(set)
        image_totals: dict[UUID, int] = defaultdict(int)
        image_samples: dict[UUID, list[dict[str, Any]]] = defaultdict(list)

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

        # Fetch counts and up to 12 most recent sample thumbnails across ALL image fields in 2 queries total
        if image_field_ids:
            img_count_res = await session.exec(
                select(FormMediaUpload.field_id, func.count(FormMediaUpload.id))
                .where(
                    FormMediaUpload.form_id == form_id,
                    FormMediaUpload.field_id.in_(image_field_ids),
                    FormMediaUpload.status == "attached",
                )
                .group_by(FormMediaUpload.field_id)
            )
            for fid, cnt in img_count_res.all():
                image_totals[fid] = int(cnt)

            ranked_subq = (
                select(
                    FormMediaUpload.field_id.label("field_id"),
                    FormMediaUpload.url.label("url"),
                    FormMediaUpload.thumbnail_url.label("thumbnail_url"),
                    FormMediaUpload.original_filename.label("original_filename"),
                    FormMediaUpload.size_bytes.label("size_bytes"),
                    FormMediaUpload.width.label("width"),
                    FormMediaUpload.height.label("height"),
                    func.row_number()
                    .over(
                        partition_by=FormMediaUpload.field_id,
                        order_by=FormMediaUpload.created_at.desc(),
                    )
                    .label("rn"),
                )
                .where(
                    FormMediaUpload.form_id == form_id,
                    FormMediaUpload.field_id.in_(image_field_ids),
                    FormMediaUpload.status == "attached",
                )
                .subquery()
            )
            sample_rows = (
                await session.exec(
                    select(
                        ranked_subq.c.field_id,
                        ranked_subq.c.url,
                        ranked_subq.c.thumbnail_url,
                        ranked_subq.c.original_filename,
                        ranked_subq.c.size_bytes,
                        ranked_subq.c.width,
                        ranked_subq.c.height,
                    )
                    .where(ranked_subq.c.rn <= 12)
                    .order_by(ranked_subq.c.field_id, ranked_subq.c.rn)
                )
            ).all()
            for row in sample_rows:
                image_samples[row[0]].append(
                    {
                        "url": row[1],
                        "thumbnail_url": row[2],
                        "filename": row[3],
                        "size_bytes": int(row[4] or 0),
                        "width": int(row[5] or 0),
                        "height": int(row[6] or 0),
                    }
                )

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
            elif field.type == FormFieldType.IMAGE_UPLOAD:
                cnt = total_counts.get(field.id, 0)
                summary.append({
                    "field_id": field.id,
                    "label": field.label,
                    "type": field.type.value,
                    "tally": None,
                    "text_count": cnt,
                    "total_responses": total_responses,
                    "answered_count": cnt,
                    "total_images": image_totals.get(field.id, 0),
                    "sample_images": image_samples.get(field.id, []),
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
                    if field.type == FormFieldType.IMAGE_UPLOAD:
                        if isinstance(val, list):
                            urls = [
                                str(item.get("url", ""))
                                for item in val
                                if isinstance(item, dict) and item.get("url")
                            ]
                            val = "; ".join(urls)
                        else:
                            val = ""
                    elif isinstance(val, list):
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

    async def upload_public_form_image(
        self,
        *,
        form_id: UUID,
        field_id: UUID,
        file: UploadFile,
        session: AsyncSession,
        file_upload_services: FileUploadServices,
    ) -> dict:
        form_result = await session.exec(
            select(Form).where(
                Form.id == form_id,
                Form.is_published == True,
                Form.deleted_at == None,
            )
        )
        form = form_result.first()
        if not form:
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

        field = await self._get_field(field_id=field_id, form_id=form_id, session=session)
        if field.type != FormFieldType.IMAGE_UPLOAD:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="This question does not accept image uploads.",
            )

        owner_uid = form.uid
        max_size_mb = int((field.image_config or {}).get("max_size_mb") or 5)
        max_size_mb = max(1, min(max_size_mb, _MAX_SIZE_MB_PER_IMAGE_FIELD))

        owner = await session.get(User, owner_uid)
        max_bytes = get_plan_storage_limit_bytes(getattr(owner, "plan", None))
        current_used = int(getattr(owner, "storage_used_bytes", 0) or 0)
        # Release DB transaction before Magika inference and Cloudinary HTTP upload
        await session.commit()

        file_size = await file_upload_services.validate_file(
            file,
            ImageCategory.FORM_RESPONSE_IMG,
            max_size_mb_override=max_size_mb,
        )

        if current_used + file_size > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This form's owner has reached their storage limit. Image uploads are temporarily unavailable.",
            )

        upload_result = await file_upload_services.upload_form_response_image(
            file=file,
            owner_uid=owner_uid,
            form_id=form_id,
            max_size_mb=max_size_mb,
            prevalidated_size=file_size,
        )

        actual_size = int(upload_result["size_bytes"] or file_size)
        claim_token = secrets.token_urlsafe(32)
        safe_filename = sanitize_display_filename(file.filename)
        expires_at = utc_now() + timedelta(hours=_PENDING_UPLOAD_TTL_HOURS)

        media = FormMediaUpload(
            form_id=form_id,
            field_id=field_id,
            owner_uid=owner_uid,
            response_id=None,
            cloudinary_public_id=upload_result["public_id"],
            url=upload_result["url"],
            thumbnail_url=upload_result["thumbnail_url"],
            original_filename=safe_filename,
            size_bytes=actual_size,
            width=int(upload_result.get("width") or 0),
            height=int(upload_result.get("height") or 0),
            format=str(upload_result.get("format") or ""),
            claim_token=claim_token,
            status="pending",
            expires_at=expires_at,
        )

        try:
            quota_res = await session.exec(
                update(User)
                .where(
                    User.uid == owner_uid,
                    func.coalesce(User.storage_used_bytes, 0) + actual_size <= max_bytes,
                )
                .values(
                    storage_used_bytes=func.coalesce(User.storage_used_bytes, 0) + actual_size,
                    updated_at=utc_now(),
                )
            )
            if quota_res.rowcount == 0:
                await session.rollback()
                await _delete_cloudinary_public_ids([upload_result["public_id"]], file_upload_services)
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="This form's owner has reached their storage limit. Image uploads are temporarily unavailable.",
                )

            session.add(media)
            await session.commit()
            await session.refresh(media)
        except HTTPException:
            raise
        except Exception as e:
            await session.rollback()
            await _delete_cloudinary_public_ids([upload_result["public_id"]], file_upload_services)
            logger.error(f"Error recording form image upload: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to save uploaded image",
            )

        return {
            "media_id": media.id,
            "claim_token": claim_token,
            "url": media.url,
            "thumbnail_url": media.thumbnail_url,
            "filename": media.original_filename,
            "size_bytes": media.size_bytes,
            "width": media.width,
            "height": media.height,
        }

    async def delete_public_form_upload(
        self,
        *,
        form_id: UUID,
        media_id: UUID,
        claim_token: str,
        session: AsyncSession,
        file_upload_services: FileUploadServices,
        background_tasks: BackgroundTasks | None = None,
    ) -> dict:
        result = await session.exec(
            select(FormMediaUpload).where(
                FormMediaUpload.id == media_id,
                FormMediaUpload.form_id == form_id,
                FormMediaUpload.status == "pending",
            )
        )
        media = result.first()
        if not media:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Uploaded image not found or already submitted",
            )

        if not secrets.compare_digest(media.claim_token, claim_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid upload token",
            )

        public_id = media.cloudinary_public_id
        owner_uid = media.owner_uid
        size_bytes = int(media.size_bytes or 0)

        try:
            await session.exec(
                delete(FormMediaUpload).where(FormMediaUpload.id == media_id)
            )
            if size_bytes > 0:
                await self._adjust_owner_storage(owner_uid, -size_bytes, session)
            await session.commit()
        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting staged form upload {media_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to remove uploaded image",
            )

        await _schedule_cloudinary_cleanup([public_id], background_tasks, file_upload_services)
        return {"detail": "Uploaded image removed"}

    def _validate_answers(self, form: Form, answers: list[AnswerIn]) -> list[dict]:
        """Returns list of {field_id, error} if validation fails."""
        errors = []
        answer_map = {a.field_id: a.value for a in answers}
        total_images_count = 0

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
            if field.type == FormFieldType.IMAGE_UPLOAD:
                if not isinstance(val, list):
                    errors.append({"field_id": str(field.id), "error": "Invalid image upload answer format."})
                    continue
                max_files = int((field.image_config or {}).get("max_files") or 1)
                max_files = max(1, min(max_files, _MAX_FILES_PER_IMAGE_FIELD))
                if len(val) > max_files:
                    errors.append({
                        "field_id": str(field.id),
                        "error": f"You can upload up to {max_files} image{'s' if max_files != 1 else ''}.",
                    })
                    continue
                total_images_count += len(val)
                if total_images_count > _MAX_TOTAL_IMAGES_PER_SUBMISSION:
                    errors.append({
                        "field_id": str(field.id),
                        "error": f"Maximum of {_MAX_TOTAL_IMAGES_PER_SUBMISSION} images allowed per submission.",
                    })
                    continue
                bad_item = False
                for item in val:
                    if not isinstance(item, dict) or not item.get("media_id"):
                        bad_item = True
                        break
                if bad_item:
                    errors.append({"field_id": str(field.id), "error": "Invalid image reference."})
                continue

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

            # Collect all requested image references across fields first (eliminates N+1)
            field_map = {f.id: f for f in form.fields}
            claimed_media_by_field: dict[UUID, list[FormMediaUpload]] = {}
            all_claimed_media: list[FormMediaUpload] = []
            seen_media_ids: set[UUID] = set()
            image_errors: list[dict[str, str]] = []
            requested_by_field: dict[UUID, list[tuple[UUID, str]]] = {}
            all_requested_ids: list[UUID] = []
            now = utc_now()

            for answer in deduped_answers:
                field = field_map.get(answer.field_id)
                if not field or field.type != FormFieldType.IMAGE_UPLOAD:
                    continue
                items = answer.value if isinstance(answer.value, list) else []
                if not items:
                    continue

                requested_pairs: list[tuple[UUID, str]] = []
                field_failed = False
                for item in items:
                    if not isinstance(item, dict):
                        image_errors.append({"field_id": str(field.id), "error": "Invalid image reference."})
                        field_failed = True
                        break
                    raw_id = item.get("media_id")
                    claim_tok = str(item.get("claim_token") or "")
                    try:
                        parsed_mid = UUID(str(raw_id))
                    except (ValueError, TypeError):
                        image_errors.append({"field_id": str(field.id), "error": "Invalid image ID."})
                        field_failed = True
                        break
                    if not claim_tok or parsed_mid in seen_media_ids:
                        image_errors.append({"field_id": str(field.id), "error": "Invalid or duplicate image attachment."})
                        field_failed = True
                        break
                    seen_media_ids.add(parsed_mid)
                    requested_pairs.append((parsed_mid, claim_tok))

                if not field_failed and requested_pairs:
                    requested_by_field[field.id] = requested_pairs
                    all_requested_ids.extend(mid for mid, _ in requested_pairs)

            if all_requested_ids:
                media_rows = (
                    await session.exec(
                        select(FormMediaUpload).where(
                            FormMediaUpload.id.in_(all_requested_ids),
                            FormMediaUpload.form_id == form_id,
                            FormMediaUpload.status == "pending",
                        )
                    )
                ).all()
                media_map = {m.id: m for m in media_rows}

                for fid, requested_pairs in requested_by_field.items():
                    verified_for_field: list[FormMediaUpload] = []
                    field_failed = False
                    for mid, tok in requested_pairs:
                        media_obj = media_map.get(mid)
                        if not media_obj or media_obj.field_id != fid:
                            image_errors.append({
                                "field_id": str(fid),
                                "error": "One or more uploaded images expired or could not be found. Please re-upload.",
                            })
                            field_failed = True
                            break
                        exp = media_obj.expires_at
                        if exp is not None:
                            if exp.tzinfo is None:
                                exp = exp.replace(tzinfo=timezone.utc)
                            if exp < now:
                                image_errors.append({
                                    "field_id": str(fid),
                                    "error": "One or more uploaded images have expired. Please re-upload.",
                                })
                                field_failed = True
                                break
                        if not secrets.compare_digest(media_obj.claim_token, tok):
                            image_errors.append({
                                "field_id": str(fid),
                                "error": "Invalid image upload token.",
                            })
                            field_failed = True
                            break
                        verified_for_field.append(media_obj)

                    if not field_failed:
                        claimed_media_by_field[fid] = verified_for_field
                        all_claimed_media.extend(verified_for_field)

            if image_errors:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail={"errors": image_errors},
                )
        except Exception:
            await _release_lock()
            raise

        new_response = FormResponse(form_id=form_id)
        try:
            session.add(new_response)
            await session.flush()

            # Atomically flip pending -> attached so concurrent requests cannot double-claim the same image
            if all_claimed_media:
                claimed_ids = [m.id for m in all_claimed_media]
                claim_res = await session.exec(
                    update(FormMediaUpload)
                    .where(
                        FormMediaUpload.id.in_(claimed_ids),
                        FormMediaUpload.form_id == form_id,
                        FormMediaUpload.status == "pending",
                    )
                    .values(
                        status="attached",
                        response_id=new_response.id,
                        expires_at=None,
                    )
                )
                if claim_res.rowcount != len(claimed_ids):
                    await session.rollback()
                    await _release_lock()
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                        detail={
                            "errors": [
                                {
                                    "field_id": str(all_claimed_media[0].field_id),
                                    "error": "One or more uploaded images were already submitted or expired. Please re-upload.",
                                }
                            ]
                        },
                    )

            field_ids = {f.id for f in form.fields}
            for answer in deduped_answers:
                if answer.field_id not in field_ids:
                    continue
                field = field_map.get(answer.field_id)
                if field and field.type == FormFieldType.IMAGE_UPLOAD:
                    verified_media = claimed_media_by_field.get(field.id, [])
                    persisted_value: Any = [_serialize_form_media(m) for m in verified_media]
                else:
                    persisted_value = answer.value
                new_answer = FormAnswer(
                    response_id=new_response.id,
                    field_id=answer.field_id,
                    value=persisted_value,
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
        except HTTPException:
            raise
        except Exception as e:
            await session.rollback()
            await _release_lock()
            logger.error(f"Error submitting response for form {form_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def delete_response(
        self,
        *,
        form_id: UUID,
        response_id: UUID,
        user_id: UUID,
        session: AsyncSession,
        background_tasks: BackgroundTasks | None = None,
    ) -> dict:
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

        media_rows = (
            await session.exec(
                select(
                    FormMediaUpload.id,
                    FormMediaUpload.cloudinary_public_id,
                    FormMediaUpload.size_bytes,
                ).where(
                    FormMediaUpload.form_id == form_id,
                    FormMediaUpload.response_id == response_id,
                )
            )
        ).all()
        media_ids = [row[0] for row in media_rows]
        public_ids_to_delete = [row[1] for row in media_rows]
        reclaimed_bytes = sum(int(row[2] or 0) for row in media_rows)

        try:
            if media_ids:
                await session.exec(
                    delete(FormMediaUpload).where(FormMediaUpload.id.in_(media_ids))
                )
            if reclaimed_bytes > 0:
                await self._adjust_owner_storage(user_id, -reclaimed_bytes, session)
            await session.delete(response)
            await session.commit()
            logger.info(f"Permanently deleted response {response_id} from form {form_id}")
        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting response {response_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

        await _schedule_cloudinary_cleanup(public_ids_to_delete, background_tasks)
        return {"detail": "Response deleted successfully"}

    async def bulk_delete_responses(
        self,
        *,
        form_id: UUID,
        response_ids: list[UUID],
        user_id: UUID,
        session: AsyncSession,
        background_tasks: BackgroundTasks | None = None,
    ) -> dict:
        await self._get_form(form_id, user_id, session)

        if not response_ids:
            return {"deleted_count": 0}

        try:
            # Scope answer & media deletion strictly to responses belonging to this form_id
            valid_response_ids = select(FormResponse.id).where(
                FormResponse.id.in_(response_ids),
                FormResponse.form_id == form_id,
            )
            media_rows = (
                await session.exec(
                    select(
                        FormMediaUpload.id,
                        FormMediaUpload.cloudinary_public_id,
                        FormMediaUpload.size_bytes,
                    ).where(
                        FormMediaUpload.form_id == form_id,
                        FormMediaUpload.response_id.in_(valid_response_ids),
                    )
                )
            ).all()
            media_ids = [row[0] for row in media_rows]
            public_ids_to_delete = [row[1] for row in media_rows]
            reclaimed_bytes = sum(int(row[2] or 0) for row in media_rows)

            if media_ids:
                await session.exec(
                    delete(FormMediaUpload).where(FormMediaUpload.id.in_(media_ids))
                )
            if reclaimed_bytes > 0:
                await self._adjust_owner_storage(user_id, -reclaimed_bytes, session)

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
        except Exception as e:
            await session.rollback()
            logger.error(f"Error bulk deleting responses: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

        await _schedule_cloudinary_cleanup(public_ids_to_delete, background_tasks)
        return {"deleted_count": deleted_count}

    async def edit_response(
        self,
        *,
        form_id: UUID,
        response_id: UUID,
        answers_input: list[AnswerIn],
        user_id: UUID,
        session: AsyncSession,
        background_tasks: BackgroundTasks | None = None,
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

        removed_public_ids: list[str] = []
        removed_media_ids: list[UUID] = []
        reclaimed_bytes = 0

        try:
            ans_obj_map = {a.field_id: a for a in response.answers}
            field_map = {f.id: f for f in form.fields}
            field_ids = set(field_map.keys())

            # Deduplicate patch answers by field_id so concurrent/repeated keys never insert duplicate rows
            deduped_patch: dict[UUID, Any] = {}
            for answer in answers_input:
                deduped_patch[answer.field_id] = answer.value

            # Batch-fetch attached media across all patched IMAGE_UPLOAD fields in one query (no N+1)
            patched_image_fids = [
                fid for fid in deduped_patch
                if fid in field_map and field_map[fid].type == FormFieldType.IMAGE_UPLOAD
            ]
            media_by_field: dict[UUID, list[FormMediaUpload]] = defaultdict(list)
            if patched_image_fids:
                all_attached = (
                    await session.exec(
                        select(FormMediaUpload).where(
                            FormMediaUpload.form_id == form_id,
                            FormMediaUpload.response_id == response_id,
                            FormMediaUpload.field_id.in_(patched_image_fids),
                            FormMediaUpload.status == "attached",
                        )
                    )
                ).all()
                for m in all_attached:
                    media_by_field[m.field_id].append(m)

            for fid, val in deduped_patch.items():
                if fid not in field_ids:
                    continue

                field = field_map[fid]
                if field.type == FormFieldType.IMAGE_UPLOAD:
                    # Owners may keep/prune already-attached images (never forge arbitrary URLs)
                    existing_media = media_by_field.get(fid, [])
                    existing_by_id = {m.id: m for m in existing_media}
                    keep_ids: list[UUID] = []
                    seen_keep: set[UUID] = set()
                    if isinstance(val, list):
                        for item in val:
                            if not isinstance(item, dict) or not item.get("media_id"):
                                raise HTTPException(
                                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                                    detail="Invalid image reference in edit request",
                                )
                            try:
                                parsed_mid = UUID(str(item["media_id"]))
                            except (ValueError, TypeError):
                                raise HTTPException(
                                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                                    detail="Invalid image ID in edit request",
                                )
                            if parsed_mid not in existing_by_id:
                                raise HTTPException(
                                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                                    detail="Cannot attach images that do not belong to this response",
                                )
                            if parsed_mid not in seen_keep:
                                seen_keep.add(parsed_mid)
                                keep_ids.append(parsed_mid)

                    keep_set = set(keep_ids)
                    for media_obj in existing_media:
                        if media_obj.id not in keep_set:
                            removed_media_ids.append(media_obj.id)
                            removed_public_ids.append(media_obj.cloudinary_public_id)
                            reclaimed_bytes += int(media_obj.size_bytes or 0)

                    val = [_serialize_form_media(existing_by_id[mid]) for mid in keep_ids]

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

            if removed_media_ids:
                await session.exec(
                    delete(FormMediaUpload).where(FormMediaUpload.id.in_(removed_media_ids))
                )
            if reclaimed_bytes > 0:
                await self._adjust_owner_storage(user_id, -reclaimed_bytes, session)

            await session.commit()

            updated_resp = await session.exec(
                select(FormResponse)
                .options(selectinload(FormResponse.answers))
                .where(FormResponse.id == response_id)
            )
            updated = updated_resp.first()
        except HTTPException:
            await session.rollback()
            raise
        except Exception as e:
            await session.rollback()
            logger.error(f"Error editing response {response_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

        await _schedule_cloudinary_cleanup(removed_public_ids, background_tasks)
        return updated

