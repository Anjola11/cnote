import json
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlmodel import func, select
from sqlmodel.ext.asyncio.session import AsyncSession

from src.db.main import get_session
from src.db.redis import redis_client
from src.forms.models import Form
from src.limiter import limiter
from src.notes.models import Note
from src.utils.logger import logger

seo_router = APIRouter()

CACHE_CONTROL_5MIN = "public, s-maxage=300, stale-while-revalidate=86400"
CACHE_CONTROL_1HR = "public, s-maxage=3600, stale-while-revalidate=86400"

_SITEMAP_CACHE_KEY = "seo:sitemap_entries:v1"
_SITEMAP_LOCK_KEY = "seo:sitemap_entries:lock"
_SITEMAP_TTL_SECONDS = 600


async def invalidate_sitemap_cache() -> None:
    """Best-effort invalidation when public notes are shared, unshared, deleted, or restored."""
    try:
        await redis_client.delete(_SITEMAP_CACHE_KEY)
    except Exception as e:
        logger.warning(f"Failed to invalidate sitemap cache: {e}")


@seo_router.get("/note/{share_token}", status_code=status.HTTP_200_OK)
@limiter.limit("60/minute")
async def get_note_seo(
    request: Request,
    share_token: str,
    response: Response,
    session: AsyncSession = Depends(get_session)
):
    """
    Public unauthenticated SEO endpoint for shared notes.
    Returns only safe public metadata fields for scraper/crawler head injection.
    """
    stmt = select(
        Note.title,
        func.substr(Note.content_text, 1, 161).label("excerpt_src"),
        Note.share_token,
        Note.category,
        Note.word_count,
        Note.updated_at,
        Note.created_at,
    ).where(
        Note.share_token == share_token,
        Note.is_public == True,
        Note.deleted_at == None
    )
    res = await session.exec(stmt)
    note_row = res.first()

    if not note_row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Public note not found or no longer shared"
        )

    title, excerpt_src, token_val, category, word_count, updated_at, created_at = note_row
    raw_text = (excerpt_src or "").strip()
    description = raw_text[:160] + "..." if len(raw_text) > 160 else (raw_text or "A shared note on Cnote - your personal journal.")

    response.headers["Cache-Control"] = CACHE_CONTROL_5MIN
    response.headers["X-Robots-Tag"] = "noindex, nofollow"

    return {
        "success": True,
        "message": "Note SEO metadata fetched",
        "data": {
            "type": "note",
            "title": title or "Untitled Note",
            "description": description,
            "share_token": token_val,
            "category": category.value if category else "general",
            "word_count": word_count,
            "updated_at": updated_at.isoformat() if updated_at else None,
            "created_at": created_at.isoformat() if created_at else None,
        }
    }


@seo_router.get("/form/{form_id}", status_code=status.HTTP_200_OK)
@limiter.limit("60/minute")
async def get_form_seo(
    request: Request,
    form_id: uuid.UUID,
    response: Response,
    session: AsyncSession = Depends(get_session)
):
    """
    Public unauthenticated SEO endpoint for shared forms.
    Enforces noindex header so search engines never index form links.
    """
    stmt = select(
        Form.id,
        Form.title,
        Form.description,
        Form.logo_url,
        Form.updated_at,
        Form.created_at,
    ).where(
        Form.id == form_id,
        Form.is_published == True,
        Form.deleted_at == None
    )
    res = await session.exec(stmt)
    form_row = res.first()

    if not form_row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Form not found or not published"
        )

    fid, title, description, logo_url, updated_at, created_at = form_row
    response.headers["Cache-Control"] = CACHE_CONTROL_5MIN
    response.headers["X-Robots-Tag"] = "noindex, nofollow"

    return {
        "success": True,
        "message": "Form SEO metadata fetched",
        "data": {
            "type": "form",
            "id": str(fid),
            "title": title or "Untitled Form",
            "description": description or "Fill out this form on Cnote.",
            "logo_url": logo_url,
            "updated_at": updated_at.isoformat() if updated_at else None,
            "created_at": created_at.isoformat() if created_at else None,
        }
    }


@seo_router.get("/sitemap-entries", status_code=status.HTTP_200_OK)
@limiter.limit("30/minute")
async def get_sitemap_entries(
    request: Request,
    session: AsyncSession = Depends(get_session)
):
    """
    Public unauthenticated endpoint returning indexable public note URLs.
    Cached in Redis to avoid re-scanning and re-serializing up to 50k rows per request.
    """
    headers = {
        "Cache-Control": CACHE_CONTROL_1HR,
        "X-Robots-Tag": "noindex",
    }

    try:
        cached = await redis_client.get(_SITEMAP_CACHE_KEY)
        if cached:
            if isinstance(cached, bytes):
                cached = cached.decode("utf-8")
            return Response(content=cached, media_type="application/json", headers=headers)
    except Exception as e:
        logger.warning(f"Redis read failed for sitemap cache: {e}")

    # Neither shared notes nor forms are indexed by search engines
    entries: list[dict] = []

    payload = {
        "success": True,
        "message": "Sitemap entries fetched",
        "data": entries,
    }
    serialized = json.dumps(payload)

    try:
        await redis_client.setex(_SITEMAP_CACHE_KEY, _SITEMAP_TTL_SECONDS, serialized)
    except Exception as e:
        logger.warning(f"Redis write failed for sitemap cache: {e}")

    return Response(content=serialized, media_type="application/json", headers=headers)
