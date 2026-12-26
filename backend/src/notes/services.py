import asyncio
import uuid
from fastapi import HTTPException, status
from sqlalchemy import delete as sa_delete, or_
from sqlmodel import select, func
from sqlmodel.ext.asyncio.session import AsyncSession
from uuid import UUID
from fastapi import UploadFile
from sqlalchemy.orm import selectinload

from src.fileUpload.main import FileUploadServices
from src.auth.models import User, get_plan_storage_limit_bytes
from src.notes.models import Note, NoteCategory, NoteMediaUpload
from src.notes.schemas import NoteCreateInput
from src.utils.logger import logger
from src.utils.utc_now import utc_now


class NoteServices:
    async def _update_user_storage_used_bytes(self, user_id: UUID, delta_bytes: int, session: AsyncSession) -> None:
        if not delta_bytes:
            return

        from sqlalchemy import update, func
        await session.execute(
            update(User)
            .where(User.uid == user_id)
            .values(
                storage_used_bytes=func.greatest(0, func.coalesce(User.storage_used_bytes, 0) + delta_bytes),
                updated_at=utc_now()
            )
        )

    def _extract_text(self, node: dict) -> str:
        if not isinstance(node, dict):
            return ""
        parts: list[str] = []
        stack: list[object] = [node]
        max_nodes = 100_000
        visited = 0

        while stack and visited < max_nodes:
            curr = stack.pop()
            if not isinstance(curr, dict):
                continue
            visited += 1
            node_type = curr.get("type")
            if node_type == "text":
                text = curr.get("text")
                if isinstance(text, str) and text:
                    parts.append(text)
            elif node_type == "scripture":
                attrs = curr.get("attrs") or {}
                ref = attrs.get("reference")
                verse_text = attrs.get("text")
                if isinstance(ref, str) and ref.strip():
                    parts.append(ref.strip())
                if isinstance(verse_text, str) and verse_text.strip():
                    parts.append(verse_text.strip())
            children = curr.get("content")
            if isinstance(children, list):
                for child in reversed(children):
                    if child:
                        stack.append(child)

        return " ".join(parts)

    def _parse_content(self, content: dict) -> dict:
        text = self._extract_text(content)
        return {
            "content_text": text,
            "word_count": len(text.split()) if text.strip() else 0,
        }

    async def _get_note(self, note_id: UUID, user_id: UUID, session: AsyncSession, for_update: bool = False) -> Note:
        statement = select(Note).where(
            Note.id == note_id,
            Note.uid == user_id,
            Note.deleted_at == None,
        )
        if for_update:
            statement = statement.with_for_update()
            
        result = await session.exec(statement)
        note = result.first()
        if not note:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Note not found",
            )
        return note

    async def _get_note_media(
        self,
        note_id: UUID,
        user_id: UUID,
        public_id: str,
        session: AsyncSession,
    ) -> NoteMediaUpload:
        result = await session.exec(
            select(NoteMediaUpload).where(
                NoteMediaUpload.note_id == note_id,
                NoteMediaUpload.user_id == user_id,
                NoteMediaUpload.cloudinary_public_id == public_id,
            )
        )
        media = result.first()
        if not media:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Note image not found",
            )
        return media

    def _serialize_public_note(self, note: Note) -> dict:
        author = note.user
        return {
            "title": note.title,
            "content": note.content,
            "content_text": (note.content_text or "")[:160],
            "category": note.category,
            "created_at": note.created_at,
            "word_count": note.word_count,
            "display_name": author.display_name or author.username if author else None,
            "avatar_url": author.profile_picture_url if author else None,
        }

    async def create_note(self, *, user_id: UUID, note_input: NoteCreateInput, session: AsyncSession) -> Note:
        content = note_input.content or {}
        content_extract = self._parse_content(content)

        new_note = Note(
            uid=user_id,
            category=note_input.category,
            title=note_input.title,
            content=content,
            content_text=content_extract.get("content_text", ""),
            word_count=content_extract.get("word_count", 0),
        )

        try:
            session.add(new_note)
            await session.commit()
            await session.refresh(new_note)
            logger.info(f"Created new Note {new_note.id} for user {user_id}")
            return new_note
        except Exception as e:
            await session.rollback()
            logger.error(f"Error creating Note {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def update_note_content(self, note_id: UUID, user_id: UUID, content: dict | None, session: AsyncSession, expected_version: int | None = None) -> Note:
        note = await self._get_note(note_id=note_id, user_id=user_id, session=session, for_update=True)

        if expected_version is not None:
            if note.version != expected_version:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Conflict: Note has been modified elsewhere. Please reload."
                )

        if content is not None:
            note.content = content
            content_extract = self._parse_content(content)
            note.content_text = content_extract.get("content_text", "")
            note.word_count = content_extract.get("word_count", 0)
            note.version += 1
            note.updated_at = utc_now()

        try:
            session.add(note)
            await session.commit()
            await session.refresh(note)
            logger.info(f"Updated content for note {note.id}")
            return note
        except Exception as e:
            await session.rollback()
            logger.error(f"Error updating Note {note.id} - {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def update_note_title(
        self,
        note_id: UUID,
        user_id: UUID,
        title: str | None,
        session: AsyncSession,
    ) -> Note:
        note = await self._get_note(note_id, user_id, session)

        note.title = title
        note.updated_at = utc_now()

        try:
            session.add(note)
            await session.commit()
            await session.refresh(note)
            logger.info(f"Updated title for note {note.id}")
            return note

        except Exception as e:
            await session.rollback()
            logger.error(f"Error updating title for note {note.id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def delete_note(self, note_id: UUID, user_id: UUID, session: AsyncSession) -> dict:
        note = await self._get_note(note_id, user_id, session)
        note.deleted_at = utc_now()

        try:
            session.add(note)
            await session.commit()
            if note.is_public:
                from src.seo.routes import invalidate_sitemap_cache
                await invalidate_sitemap_cache()
            logger.info(f"Soft-deleted note {note.id}")
            return {"detail": "Note deleted"}

        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting note {note.id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def restore_note(self, note_id: UUID, user_id: UUID, session: AsyncSession) -> Note:
        result = await session.exec(
            select(Note).where(
                Note.id == note_id,
                Note.uid == user_id,
            )
        )
        note = result.first()
        if not note:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Note not found",
            )

        note.deleted_at = None
        note.updated_at = utc_now()

        try:
            session.add(note)
            await session.commit()
            await session.refresh(note)
            if note.is_public:
                from src.seo.routes import invalidate_sitemap_cache
                await invalidate_sitemap_cache()
            logger.info(f"Restored note {note.id}")
            return note
        except Exception as e:
            await session.rollback()
            logger.error(f"Error restoring note {note.id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def get_note(self, note_id: UUID, user_id: UUID, session: AsyncSession) -> Note:
        return await self._get_note(note_id, user_id, session)

    async def update_note_category(
        self,
        note_id: UUID,
        user_id: UUID,
        category: NoteCategory,
        session: AsyncSession,
    ) -> Note:
        note = await self._get_note(note_id, user_id, session)
        note.category = category
        note.updated_at = utc_now()
        try:
            session.add(note)
            await session.commit()
            await session.refresh(note)
            logger.info(f"Updated category for note {note.id} -> {category.value}")
            return note
        except Exception as e:
            await session.rollback()
            logger.error(f"Error updating category for note {note.id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def permanent_delete_note(
        self,
        note_id: UUID,
        user_id: UUID,
        session: AsyncSession,
        file_upload_services: FileUploadServices,
    ) -> dict:
        result = await session.exec(
            select(Note).where(
                Note.id == note_id,
                Note.uid == user_id,
                Note.deleted_at != None,
            )
        )
        note = result.first()
        if not note:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Deleted note not found in bin",
            )

        media_res = await session.exec(
            select(NoteMediaUpload).where(NoteMediaUpload.note_id == note.id)
        )
        media_rows = media_res.all()
        public_ids = [m.cloudinary_public_id for m in media_rows if m.cloudinary_public_id]
        reclaimed_bytes = sum(int(m.size_bytes or 0) for m in media_rows)

        try:
            await session.exec(sa_delete(NoteMediaUpload).where(NoteMediaUpload.note_id == note.id))
            await session.delete(note)
            if reclaimed_bytes > 0:
                await self._update_user_storage_used_bytes(user_id, -reclaimed_bytes, session)
            await session.commit()
        except Exception as e:
            await session.rollback()
            logger.error(f"Error permanently deleting note {note_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

        if public_ids:
            results = await asyncio.gather(
                *(file_upload_services.delete_file(pid) for pid in public_ids),
                return_exceptions=True,
            )
            for pid, res in zip(public_ids, results):
                if isinstance(res, Exception):
                    logger.warning(f"Best-effort Cloudinary delete failed for {pid}: {res}")

        logger.info(f"Permanently deleted note {note_id}")
        return {"detail": "Note permanently deleted"}

    async def empty_bin_notes(
        self,
        user_id: UUID,
        session: AsyncSession,
        file_upload_services: FileUploadServices,
    ) -> dict:
        note_res = await session.exec(
            select(Note.id).where(Note.uid == user_id, Note.deleted_at != None)
        )
        note_ids = list(note_res.all())
        if not note_ids:
            return {"deleted_count": 0}

        media_res = await session.exec(
            select(NoteMediaUpload).where(NoteMediaUpload.note_id.in_(note_ids))
        )
        media_rows = media_res.all()
        public_ids = [m.cloudinary_public_id for m in media_rows if m.cloudinary_public_id]
        reclaimed_bytes = sum(int(m.size_bytes or 0) for m in media_rows)

        try:
            await session.exec(sa_delete(NoteMediaUpload).where(NoteMediaUpload.note_id.in_(note_ids)))
            await session.exec(sa_delete(Note).where(Note.id.in_(note_ids), Note.uid == user_id))
            if reclaimed_bytes > 0:
                await self._update_user_storage_used_bytes(user_id, -reclaimed_bytes, session)
            await session.commit()
        except Exception as e:
            await session.rollback()
            logger.error(f"Error emptying bin for user {user_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

        if public_ids:
            results = await asyncio.gather(
                *(file_upload_services.delete_file(pid) for pid in public_ids),
                return_exceptions=True,
            )
            for pid, res in zip(public_ids, results):
                if isinstance(res, Exception):
                    logger.warning(f"Best-effort Cloudinary delete failed for {pid}: {res}")

        logger.info(f"Emptied {len(note_ids)} notes from bin for user {user_id}")
        return {"deleted_count": len(note_ids)}

    async def list_notes(
        self,
        user_id: UUID,
        session: AsyncSession,
        category: NoteCategory | None = None,
        limit: int = 20,
        offset: int = 0,
        q: str | None = None,
        sort: str = "updated_at",
    ) -> tuple[list[Note], int]:
        where_clauses = [Note.uid == user_id, Note.deleted_at == None]
        if category is not None:
            where_clauses.append(Note.category == category)
        search_term = (q or "").strip()
        if search_term:
            pattern = f"%{search_term}%"
            where_clauses.append(
                or_(
                    Note.title.ilike(pattern),
                    Note.content_text.ilike(pattern),
                )
            )

        total_res = await session.exec(
            select(func.count(Note.id)).where(*where_clauses)
        )
        total = int(total_res.one() or 0)

        if sort == "created_at":
            order_by = (Note.created_at.desc(),)
        elif sort == "title":
            order_by = (func.lower(func.coalesce(Note.title, "")).asc(), Note.updated_at.desc())
        else:
            order_by = (Note.updated_at.desc(),)

        statement = (
            select(
                Note.id,
                Note.category,
                Note.title,
                Note.word_count,
                func.substr(Note.content_text, 1, 150).label("content_text"),
                Note.is_public,
                Note.created_at,
                Note.updated_at,
            )
            .where(*where_clauses)
            .order_by(*order_by)
            .offset(offset)
            .limit(limit)
        )

        result = await session.exec(statement)
        return result.all(), total

    async def list_deleted_notes(
        self,
        user_id: UUID,
        session: AsyncSession,
        limit: int = 50,
        offset: int = 0,
    ):
        statement = (
            select(
                Note.id,
                Note.category,
                Note.title,
                Note.word_count,
                func.substr(Note.content_text, 1, 150).label("content_text"),
                Note.is_public,
                Note.deleted_at,
                Note.created_at,
                Note.updated_at,
            )
            .where(
                Note.uid == user_id,
                Note.deleted_at != None,
            )
            .order_by(Note.deleted_at.desc())
            .offset(offset)
            .limit(limit)
        )

        result = await session.exec(statement)
        logger.info(f"Fetched deleted notes for user {user_id}")
        return result.all()

    async def upload_note_media(
        self,
        note_id: UUID,
        user_id: UUID,
        file: UploadFile,
        session: AsyncSession,
        file_upload_services: FileUploadServices,
    ) -> dict:
        note = await self._get_note(note_id=note_id, user_id=user_id, session=session)
        user = await session.get(User, user_id)
        max_bytes = get_plan_storage_limit_bytes(getattr(user, "plan", None))
        current_used = getattr(user, "storage_used_bytes", 0) or 0
        # End the read transaction before slow external Cloudinary HTTP I/O
        await session.commit()

        from src.fileUpload.main import ImageCategory
        file_size = await file_upload_services.validate_file(file, ImageCategory.NOTE_IMG)
        if current_used + file_size > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Storage limit reached. Please upgrade your plan or delete existing media."
            )

        upload_result = await file_upload_services.upload_note_image(
            file=file,
            user_id=user_id,
            note_id=note.id,
            prevalidated_size=file_size,
        )

        new_media = NoteMediaUpload(
            note_id=note.id,
            user_id=user_id,
            cloudinary_public_id=upload_result["public_id"],
            size_bytes=upload_result["size_bytes"],
            last_height_px=upload_result["height"],
            last_width_px=upload_result["width"],
            format=upload_result["format"],
        )

        try:
            from sqlalchemy import update as sa_update
            # Atomically reserve storage quota in Postgres/SQLite to prevent TOCTOU races
            quota_res = await session.execute(
                sa_update(User)
                .where(
                    User.uid == user_id,
                    func.coalesce(User.storage_used_bytes, 0) + int(new_media.size_bytes or 0) <= max_bytes,
                )
                .values(
                    storage_used_bytes=func.coalesce(User.storage_used_bytes, 0) + int(new_media.size_bytes or 0),
                    updated_at=utc_now(),
                )
            )
            if quota_res.rowcount == 0:
                await session.rollback()
                await file_upload_services.delete_file(upload_result["public_id"])
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Storage limit reached. Please upgrade your plan or delete existing media."
                )
            session.add(new_media)
            await session.commit()
            await session.refresh(new_media)
            logger.info(f"Uploaded image {new_media.cloudinary_public_id} for note {note.id}")
            return {
                "public_id": new_media.cloudinary_public_id,
                "url": upload_result["url"] or new_media.url,
                "size_bytes": new_media.size_bytes,
                "height": new_media.last_height_px,
                "width": new_media.last_width_px,
                "format": new_media.format,
            }
        except HTTPException:
            raise
        except Exception as e:
            await session.rollback()
            logger.error(f"Error saving note image for note {note.id}: {e}")
            await file_upload_services.delete_file(upload_result["public_id"])
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def delete_note_media(
        self,
        note_id: UUID,
        user_id: UUID,
        public_id: str,
        session: AsyncSession,
        file_upload_services: FileUploadServices,
    ) -> dict:
        note = await self._get_note(note_id=note_id, user_id=user_id, session=session)
        media = await self._get_note_media(
            note_id=note.id,
            user_id=user_id,
            public_id=public_id,
            session=session,
        )

        try:
            await file_upload_services.delete_file(media.cloudinary_public_id)
            await session.delete(media)
            await session.flush()
            await self._update_user_storage_used_bytes(
                user_id=user_id,
                delta_bytes=-int(media.size_bytes or 0),
                session=session,
            )
            await session.commit()
            logger.info(f"Deleted image {media.cloudinary_public_id} for note {note.id}")
            return {"detail": "Note image deleted"}
        except HTTPException:
            raise
        except Exception as e:
            await session.rollback()
            logger.error(f"Error deleting note image {media.cloudinary_public_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def update_note_share(
        self,
        note_id: UUID,
        user_id: UUID,
        is_public: bool,
        session: AsyncSession,
    ) -> dict:
        note = await self._get_note(note_id=note_id, user_id=user_id, session=session)
        note.is_public = is_public
        # Preserve existing share_token when re-confirming public state so shared links don't break
        note.share_token = (note.share_token or uuid.uuid4().hex) if is_public else None
        note.updated_at = utc_now()

        try:
            session.add(note)
            await session.commit()
            await session.refresh(note)
            from src.seo.routes import invalidate_sitemap_cache
            await invalidate_sitemap_cache()
            logger.info(f"Updated share state for note {note.id}")
            return {
                "id": note.id,
                "is_public": note.is_public,
                "share_token": note.share_token,
            }
        except Exception as e:
            await session.rollback()
            logger.error(f"Error updating share state for note {note.id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    async def get_public_note(self, share_token: str, session: AsyncSession) -> dict:
        result = await session.exec(
            select(Note)
            .options(selectinload(Note.user))
            .where(
                Note.share_token == share_token,
                Note.is_public == True,
                Note.deleted_at == None,
            )
        )
        note_with_author = result.first()

        if not note_with_author:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Public note not found",
            )

        return self._serialize_public_note(note_with_author)

    async def get_public_note_meta(self, share_token: str, session: AsyncSession) -> dict:
        result = await session.exec(
            select(
                Note.id,
                Note.title,
                func.substr(Note.content_text, 1, 161).label("excerpt_src"),
            )
            .where(
                Note.share_token == share_token,
                Note.is_public == True,
                Note.deleted_at == None,
            )
        )
        note_row = result.first()

        if not note_row:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Public note metadata not found",
            )

        note_id, note_title, excerpt_src = note_row
        media_result = await session.exec(
            select(NoteMediaUpload)
            .where(NoteMediaUpload.note_id == note_id)
            .order_by(NoteMediaUpload.created_at.asc())
            .limit(1)
        )
        first_media = media_result.first()
        cover_image_url = first_media.url if first_media else "https://www.usecnote.xyz/og-image.png"

        raw_excerpt = excerpt_src or ""
        excerpt = (raw_excerpt[:160] + "...") if len(raw_excerpt) > 160 else (raw_excerpt or "No content available.")

        return {
            "title": note_title or "Untitled Note",
            "excerpt": excerpt,
            "coverImageUrl": cover_image_url,
        }
