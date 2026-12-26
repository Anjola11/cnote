from fastapi import HTTPException, status, Depends, Request
from sqlmodel.ext.asyncio.session import AsyncSession
from sqlalchemy.orm import selectinload
from src.config import Config
from src.utils.auth import decode_token, TokenType, token_session_is_valid
from src.db.main import get_session
from src.auth.models import User
from src.db.redis import redis_client
from sqlmodel import select
import uuid
import logging

logger = logging.getLogger(__name__)


async def _fetch_authenticated_user(
    request: Request,
    session: AsyncSession,
    *,
    load_preferences: bool = False,
) -> User:
    access_token = request.cookies.get("access_token")
    if not access_token:
        auth_header = request.headers.get("Authorization")
        if auth_header and auth_header.startswith("Bearer "):
            candidate = auth_header.split(" ", 1)[1].strip()
            access_token = candidate or None
    if not access_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated"
        )

    try:
        token_data = decode_token(access_token)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error decoding token: {e}")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials"
        )

    if token_data.get("type") != TokenType.ACCESS.value:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type"
        )

    jti = token_data.get("jti")
    if jti:
        is_blacklisted = None
        try:
            is_blacklisted = await redis_client.get(jti)
        except Exception as e:
            logger.warning(f"Failed to check token in redis: {e}")
            if Config.FAIL_CLOSED_REDIS:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Authentication service temporarily unavailable"
                )
        if is_blacklisted:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token has been revoked. Please login again."
            )

    uid = token_data.get("sub")
    if not uid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token data"
        )

    try:
        parsed_uid = uuid.UUID(uid)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user ID format"
        )

    statement = select(User).where(User.uid == parsed_uid)
    if load_preferences:
        statement = statement.options(selectinload(User.preferences))
    result = await session.exec(statement)
    user = result.first()

    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found"
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is deactivated"
        )

    if not token_session_is_valid(token_data, user.session_version):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please login again."
        )

    return user


async def get_current_user(
    request: Request,
    session: AsyncSession = Depends(get_session)
):
    return await _fetch_authenticated_user(request, session, load_preferences=False)


async def get_verified_user(
    current_user = Depends(get_current_user)
):
    if not current_user.is_verified:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account not verified. Please verify your email first."
        )

    return current_user


async def get_verified_user_with_preferences(
    request: Request,
    session: AsyncSession = Depends(get_session)
):
    current_user = await _fetch_authenticated_user(request, session, load_preferences=True)
    if not current_user.is_verified:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account not verified. Please verify your email first."
        )
    return current_user


async def get_verified_user_id(
    current_user = Depends(get_verified_user)
):
    return current_user.uid
