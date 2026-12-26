from fastapi import APIRouter, FastAPI, HTTPException, status, Request
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from contextlib import asynccontextmanager
import asyncio
import secrets
from email.utils import parsedate_to_datetime
from datetime import datetime, timezone

from fastapi.middleware.cors import CORSMiddleware
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from src.config import Config
from src.utils.logger import logger
from src.db.main import init_db, engine
from src.db.redis import redis_client, check_redis_connection
from src.auth.routes import auth_router
from src.fileUpload.routes import file_router
from src.limiter import limiter
from src.notes.routes import notes_router, public_notes_router
from src.forms.routes import forms_router, public_forms_router
from src.preferences.routes import preferences_router
from src.seo.routes import seo_router
from src.notes.tasks import purge_deleted_notes_loop, purge_orphaned_form_uploads_loop


@asynccontextmanager
async def lifespan(app: FastAPI):
    if not getattr(Config, "IS_PRODUCTION", False):
        await init_db()
    logger.info("server starting")
    await check_redis_connection()
    purge_task = asyncio.create_task(purge_deleted_notes_loop())
    orphan_forms_task = asyncio.create_task(purge_orphaned_form_uploads_loop())
    app.state.purge_task = purge_task
    app.state.orphan_forms_task = orphan_forms_task
    yield

    logger.info("Shutting down background purge tasks")
    purge_task.cancel()
    orphan_forms_task.cancel()
    for bg_task in (purge_task, orphan_forms_task):
        try:
            await bg_task
        except asyncio.CancelledError:
            pass

    logger.info("Closing Redis Connection")
    if redis_client:
        await redis_client.aclose()
    logger.info("Disposing DB engine")
    await engine.dispose()
    logger.info("Server Closed")


is_prod = getattr(Config, "IS_PRODUCTION", False)

app = FastAPI(
    title="API for CNote",
    description="cnote api documentation",
    lifespan=lifespan,
    docs_url=None if is_prod else "/docs",
    redoc_url=None if is_prod else "/redoc",
    openapi_url=None if is_prod else "/openapi.json",
)

app.add_middleware(SlowAPIMiddleware)
app.state.limiter = limiter

origins = Config.ALLOWED_ORIGINS
allowed_origins_set = {o.rstrip("/") for o in origins}


@app.middleware("http")
async def upload_size_guard_middleware(request: Request, call_next):
    # Reject oversized public form image uploads BEFORE Starlette buffers multipart body
    if request.method == "POST" and request.url.path.startswith("/api/v1/public/forms/") and request.url.path.endswith("/upload"):
        raw_len = request.headers.get("content-length")
        if raw_len:
            try:
                if int(raw_len) > (10 * 1024 * 1024 + 512 * 1024):
                    return JSONResponse(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        content={
                            "success": False,
                            "message": "File exceeds maximum size of 10MB",
                            "data": None,
                        },
                    )
            except ValueError:
                pass
    return await call_next(request)


@app.middleware("http")
async def csrf_middleware(request: Request, call_next):
    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        if request.cookies.get("access_token"):
            if request.url.path.endswith("/beacon"):
                origin = (request.headers.get("origin") or "").rstrip("/")
                if origin and origin not in allowed_origins_set:
                    logger.warning("Beacon CSRF origin rejected")
                    if Config.ENFORCE_CSRF:
                        return JSONResponse(
                            status_code=status.HTTP_403_FORBIDDEN,
                            content={
                                "success": False,
                                "message": "CSRF origin verification failed",
                                "data": None,
                            },
                        )
                return await call_next(request)

            csrf_cookie = request.cookies.get("csrf_token") or ""
            csrf_header = request.headers.get("X-CSRF-Token") or ""

            if not csrf_cookie or not csrf_header or not secrets.compare_digest(csrf_cookie, csrf_header):
                logger.warning(f"CSRF verification failed for path={request.url.path}")
                if Config.ENFORCE_CSRF:
                    return JSONResponse(
                        status_code=status.HTTP_403_FORBIDDEN,
                        content={
                            "success": False,
                            "message": "CSRF token verification failed",
                            "data": None,
                        },
                    )
    return await call_next(request)


# Register CORSMiddleware LAST so it wraps csrf_middleware and rate-limiter responses
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "X-Total-Count"],
)


@app.get("/")
def root_health_check():
    return "server working"


@app.exception_handler(HTTPException)
async def custom_http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        headers=exc.headers,
        content={
            "success": False,
            "message": exc.detail,
            "data": None
        }
    )

def format_validation_errors(errors):
    formatted = []
    for err in errors:
        loc = err["loc"]
        field = ".".join(str(l) for l in loc[1:]) if len(loc) > 1 else str(loc[0])
        formatted.append({
            "field": field,
            "message": err["msg"]
        })
    return formatted

@app.exception_handler(RequestValidationError)
async def custom_validation_exception_handler(request: Request, exc: RequestValidationError):
    logger.error(f"validation error", exc_info=True)
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={
            "success": False,
            "message": "Validation error",
            "errors": format_validation_errors(exc.errors()),
            "data": None
        }
    )


@app.exception_handler(RateLimitExceeded)
async def rate_limit_exception_handler(request: Request, exc):
    headers = getattr(exc, "headers", None) or {}
    retry_after_raw = headers.get("Retry-After") or headers.get("retry-after")

    retry_after_seconds: int = 0
    if retry_after_raw:
        try:
            retry_after_seconds = int(float(str(retry_after_raw)))
        except ValueError:
            try:
                retry_dt = parsedate_to_datetime(str(retry_after_raw))
                if retry_dt.tzinfo is None:
                    retry_dt = retry_dt.replace(tzinfo=timezone.utc)
                now = datetime.now(timezone.utc)
                retry_after_seconds = max(0, int((retry_dt - now).total_seconds()))
            except Exception:
                retry_after_seconds = 0

    return JSONResponse(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        headers={
            "Retry-After": str(retry_after_seconds),
        },
        content={
            "detail": "Rate limit exceeded",
            "retry_after": retry_after_seconds,
        },
    )


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.error(f"Unhandled exception occurred: {exc}", exc_info=True)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "success": False,
            "message": "An unexpected error occurred. Please try again later.",
            "data": None
        }
    )


app.include_router(auth_router, prefix="/api/v1/auth", tags=["auth"])
app.include_router(notes_router, prefix="/api/v1/notes", tags=["notes"])
app.include_router(forms_router, prefix="/api/v1/forms", tags=["forms"])
app.include_router(file_router, prefix="/api/v1/upload", tags=["upload"])
app.include_router(public_notes_router, prefix="/api/v1/public", tags=["public"])
app.include_router(public_forms_router, prefix="/api/v1/public", tags=["public"])
app.include_router(preferences_router, prefix="/api/v1/preferences", tags=["preferences"])
app.include_router(seo_router, prefix="/api/v1/public/seo", tags=["public-seo"])
