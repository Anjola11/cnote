import asyncio
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from uuid import UUID

from sqlalchemy import func, update
from sqlalchemy.orm import selectinload
from sqlmodel import select

from src.auth.models import User
from src.db.main import async_session_maker
from src.db.redis import redis_client
from src.fileUpload.main import FileUploadServices
from src.notes.models import Note
from src.utils.logger import logger

_PURGE_BATCH_SIZE = 100
_PURGE_INTERVAL_SECONDS = 86400  # 24 hours
_PURGE_LOCK_KEY = "lock:purge_deleted_notes"
_PURGE_LOCK_TTL_SECONDS = 3600
_CLOUDINARY_CONCURRENCY = 10


async def _delete_cloudinary_assets(public_ids: list[str], file_upload: FileUploadServices) -> None:
    if not public_ids:
        return
    semaphore = asyncio.Semaphore(_CLOUDINARY_CONCURRENCY)

    async def _delete_one(pid: str) -> None:
        async with semaphore:
            try:
                await file_upload.delete_file(pid)
                logger.info(f"Deleted Cloudinary image {pid}")
            except Exception as e:
                logger.error(f"Failed to delete Cloudinary media {pid}: {e}")

    await asyncio.gather(*(_delete_one(pid) for pid in public_ids))


async def purge_deleted_notes():
    """Purge soft-deleted notes older than 30 days in bounded batches."""
    logger.info("Starting background purge of soft-deleted notes older than 30 days.")
    retention_limit = datetime.now(timezone.utc) - timedelta(days=30)
    file_upload = FileUploadServices()
    total_purged = 0

    lock_acquired = False
    try:
        lock_acquired = bool(
            await redis_client.set(_PURGE_LOCK_KEY, "1", ex=_PURGE_LOCK_TTL_SECONDS, nx=True)
        )
        if not lock_acquired:
            logger.info("Skipping purge_deleted_notes; another worker holds the lock.")
            return
    except Exception as e:
        logger.warning(f"Could not acquire Redis lock for purge_deleted_notes: {e}")

    try:
        while True:
            public_ids_to_delete: list[str] = []
            async with async_session_maker() as session:
                try:
                    statement = (
                        select(Note)
                        .options(selectinload(Note.media))
                        .where(Note.deleted_at != None, Note.deleted_at < retention_limit)
                        .limit(_PURGE_BATCH_SIZE)
                    )
                    result = await session.exec(statement)
                    notes_batch = result.all()

                    if not notes_batch:
                        break

                    storage_deltas: dict[UUID, int] = defaultdict(int)
                    for note in notes_batch:
                        logger.info(f"Purging note {note.id} deleted at {note.deleted_at}")
                        for media in note.media:
                            public_ids_to_delete.append(media.cloudinary_public_id)
                            storage_deltas[note.uid] += int(media.size_bytes or 0)
                        await session.delete(note)

                    for uid, bytes_freed in storage_deltas.items():
                        if bytes_freed > 0:
                            await session.execute(
                                update(User)
                                .where(User.uid == uid)
                                .values(
                                    storage_used_bytes=func.greatest(
                                        0, func.coalesce(User.storage_used_bytes, 0) - bytes_freed
                                    )
                                )
                            )

                    await session.commit()
                    total_purged += len(notes_batch)
                except Exception as e:
                    await session.rollback()
                    logger.error(f"Error purging soft-deleted notes batch: {e}")
                    break

            # Delete external Cloudinary assets AFTER committing DB batch so no pool conn is held
            await _delete_cloudinary_assets(public_ids_to_delete, file_upload)

            if len(public_ids_to_delete) == 0 and total_purged == 0:
                break

        logger.info(f"Soft-deleted notes purge completed. Purged {total_purged} notes.")
    finally:
        if lock_acquired:
            try:
                await redis_client.delete(_PURGE_LOCK_KEY)
            except Exception as e:
                logger.warning(f"Could not release Redis lock for purge_deleted_notes: {e}")


async def purge_deleted_notes_loop():
    """Periodically runs purge_deleted_notes until cancelled on server shutdown."""
    while True:
        try:
            await purge_deleted_notes()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error(f"Unexpected error in purge_deleted_notes_loop: {e}")
        await asyncio.sleep(_PURGE_INTERVAL_SECONDS)
