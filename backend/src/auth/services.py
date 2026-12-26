from sqlmodel import select, desc
from sqlalchemy import inspect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import NO_VALUE
import secrets
from src.auth.models import Plan, User, SignupOtp, ForgotPasswordOtp, get_plan_storage_limit_bytes
from src.preferences.models import UserPreference
from src.auth.schemas import (
    UserCreateInput, VerifyOtpInput, UserLoginInput, ForgotPasswordInput, 
    ResetPasswordInput, RenewAccessTokenInput, ResendOtpInput, LogoutInput, OtpTypes,
    ProfileUpdateInput, ChangePasswordInput,
)
from sqlmodel.ext.asyncio.session import AsyncSession
from fastapi import HTTPException, status, Response, BackgroundTasks, Request
from src.utils.logger import logger
from src.utils.auth import (
    access_token_expiry,
    refresh_token_expiry,
    generate_password_hash,
    verify_password_hash,
    create_token,
    decode_token,
    TokenType,
    token_session_is_valid,
)
from datetime import datetime, timezone, timedelta
import asyncio
import uuid
from src.db.redis import redis_client
from src.emailServices.main import EmailServices
from src.config import Config
from src.utils.utc_now import utc_now

email_services = EmailServices()

class AuthServices:
    def _preferences_dict(self, user: User) -> dict[str, str]:
        loaded_preferences = inspect(user).attrs.preferences.loaded_value
        if loaded_preferences is NO_VALUE or loaded_preferences is None:
            return {}
        return {p.key: p.value for p in loaded_preferences}

    def _serialize_user(self, user: User) -> dict:
        plan_value = (
            user.plan.value
            if isinstance(user.plan, Plan)
            else (str(user.plan).lower() if user.plan else Plan.BASIC.value)
        )
        return {
            "uid": str(user.uid),
            "email": user.email,
            "is_verified": user.is_verified,
            "display_name": user.display_name,
            "bio": user.bio,
            "avatar_public_id": user.avatar_public_id,
            "avatar_url": user.profile_picture_url,
            "preferences": self._preferences_dict(user),
            "plan": plan_value,
            "storage_used_bytes": max(0, int(user.storage_used_bytes or 0)),
            "storage_limit_bytes": get_plan_storage_limit_bytes(user.plan),
        }

    def _get_user_token_data(self, user: User) -> dict:
        """Prepares user data for JWT token generation."""
        # Map preferences list to a dict for the token
        preferences_dict = self._preferences_dict(user)
        
        return {
            "uid": str(user.uid),
            "session_version": user.session_version,
            "plan": user.plan,
            "preferences": preferences_dict
        }

    def _origin_host(self, request: Request | None) -> str | None:
        if not request:
            return None

        origin = request.headers.get("origin")
        if not origin:
            return None

        try:
            from urllib.parse import urlparse

            return (urlparse(origin).hostname or "").lower() or None
        except Exception:
            return None

    def _request_host(self, request: Request | None) -> str | None:
        if not request:
            return None
        return (request.url.hostname or "").lower() or None

    def _is_local_host(self, host: str | None) -> bool:
        return host in {"localhost", "127.0.0.1", "::1"}

    def _build_cookie_settings(self, request: Request | None = None) -> dict:
        request_host = self._request_host(request)
        origin_host = self._origin_host(request)

        same_origin = (
            request_host is not None
            and origin_host is not None
            and request_host == origin_host
        )
        both_local = self._is_local_host(request_host) and self._is_local_host(origin_host)

        if Config.IS_PRODUCTION or (origin_host and request_host and not same_origin and not both_local):
            return {
                "httponly": True,
                "secure": True,
                "samesite": "none",
                "path": "/",
            }

        return {
            "httponly": True,
            "secure": False,
            "samesite": "lax",
            "path": "/",
        }

    def _set_auth_cookies(
        self,
        *,
        response: Response,
        access_token: str,
        refresh_token: str,
        request: Request | None = None,
    ) -> None:
        settings = self._build_cookie_settings(request)
        response.set_cookie(
            key="access_token",
            value=access_token,
            **settings,
            max_age=int(access_token_expiry.total_seconds())
        )
        response.set_cookie(
            key="refresh_token",
            value=refresh_token,
            **settings,
            max_age=int(refresh_token_expiry.total_seconds())
        )
        
        # Generate and set a non-httponly cookie containing CSRF token
        import secrets
        csrf_token = secrets.token_hex(32)
        
        # Use same secure/samesite/path settings but httponly=False so frontend JS can read it
        response.set_cookie(
            key="csrf_token",
            value=csrf_token,
            httponly=False,
            secure=settings["secure"],
            samesite=settings["samesite"],
            path="/",
            max_age=int(refresh_token_expiry.total_seconds())
        )

    def _clear_auth_cookies(self, *, response: Response, request: Request | None = None) -> None:
        settings = self._build_cookie_settings(request)
        response.delete_cookie(
            key="access_token",
            httponly=settings["httponly"],
            samesite=settings["samesite"],
            secure=settings["secure"],
            path=settings["path"],
        )
        response.delete_cookie(
            key="refresh_token",
            httponly=settings["httponly"],
            samesite=settings["samesite"],
            secure=settings["secure"],
            path=settings["path"],
        )
        response.delete_cookie(
            key="csrf_token",
            httponly=False,
            samesite=settings["samesite"],
            secure=settings["secure"],
            path=settings["path"],
        )

    async def get_user(self, email: str, session: AsyncSession, return_data: bool, load_preferences: bool = False):
        statement = select(User).where(User.email == email.lower())
        if load_preferences:
            statement = statement.options(selectinload(User.preferences))
        result = await session.exec(statement)
        user = result.first()
        
        if user:
            if return_data:
                return user
            logger.warning(f"Conflict: Account with email {email} already exists")
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail = f"An account with these details already exists"
            )
        return None

    async def create_user(
        self,
        userInput: UserCreateInput,
        session: AsyncSession,
        background_tasks: BackgroundTasks,
        response: Response,
        request: Request | None = None,
    ):
        # Verify user doesn't already exist
        await self.get_user(userInput.email, session, return_data=False)
        
        # Hash password before storing (strip to prevent accidental whitespace issues)
        hashed_password = await asyncio.to_thread(generate_password_hash, userInput.password.strip())
        fallback_name = userInput.email.split("@")[0]

        # Create new user instance
        new_user = User(
            email=userInput.email.lower(),
            username=fallback_name,
            display_name=fallback_name,
            password_hash=hashed_password,
        )

        try:
            session.add(new_user)
            await session.flush()

            signup_otp = email_services.build_otp_record(new_user.uid, OtpTypes.SIGNUP)
            session.add(signup_otp)
            await session.commit()

            # Generate tokens for cookie-based auth
            user_payload = self._get_user_token_data(new_user)
            access_token = create_token(user_payload, token_type=TokenType.ACCESS)
            refresh_token = create_token(user_payload, token_type=TokenType.REFRESH)

            background_tasks.add_task(
                email_services.send_email_verification_otp, 
                userInput.email, 
                signup_otp.otp
            )

            self._set_auth_cookies(
                response=response,
                access_token=access_token,
                refresh_token=refresh_token,
                request=request,
            )
            
            return self._serialize_user(new_user)

        except IntegrityError:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An account with these details already exists",
            )
        except Exception as e:
            logger.error(f"Error creating user: {e}")
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )
    
    async def verify_otp(
        self,
        otp_input: VerifyOtpInput,
        session: AsyncSession,
        background_tasks: BackgroundTasks,
        response: Response | None = None,
        request: Request | None = None,
    ):
        """Verify a user's OTP and activate their account or issue a password-reset token."""

        model = SignupOtp if otp_input.otp_type == OtpTypes.SIGNUP else ForgotPasswordOtp

        target_uid = otp_input.uid
        if not target_uid and otp_input.email:
            lookup_user = await self.get_user(otp_input.email, session, return_data=True)
            if not lookup_user:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid or expired OTP"
                )
            target_uid = lookup_user.uid

        # Retrieve the most recent OTP record for this user with row lock to prevent brute-force races
        otp_statement = (
            select(model)
            .where(model.uid == target_uid)
            .order_by(desc(model.created_at))
            .with_for_update()
        )

        result = await session.exec(otp_statement)
        latest_otp_record = result.first()

        # Validate OTP record exists
        if not latest_otp_record:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No OTP found for this user"
            )

        expires_at = latest_otp_record.expires
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)

        # Check if OTP has expired before evaluating attempt count
        if datetime.now(timezone.utc) > expires_at:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="OTP expired, please request a new one"
            )

        # Validate OTP code matches using constant-time comparison
        if not secrets.compare_digest(latest_otp_record.otp, otp_input.otp):
            latest_otp_record.attempts += 1
            if latest_otp_record.attempts >= latest_otp_record.max_attempts:  
                await session.delete(latest_otp_record)
                await session.commit()
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST, 
                    detail="OTP expired due to too many failed attempts"
                )
            
            await session.commit()
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, 
                detail=f"Invalid OTP. {latest_otp_record.max_attempts - latest_otp_record.attempts} attempts remaining"
            )
        
        if otp_input.otp_type == OtpTypes.SIGNUP:
            user_statement = select(User).where(User.uid == target_uid)
            result = await session.exec(user_statement)
            user = result.first()

            if not user:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, 
                    detail="User not found"
                )
        
            try:
                user.is_verified = True
                user.updated_at = utc_now()
                session.add(user)
                await session.delete(latest_otp_record)
                await session.commit()
                await session.refresh(user)

                background_tasks.add_task(
                    email_services.send_welcome_email,
                    user.email
                )

                if response is not None:
                    user_payload = self._get_user_token_data(user)
                    access_token = create_token(user_payload, token_type=TokenType.ACCESS)
                    refresh_token = create_token(user_payload, token_type=TokenType.REFRESH)
                    self._set_auth_cookies(
                        response=response,
                        access_token=access_token,
                        refresh_token=refresh_token,
                        request=request,
                    )

                return self._serialize_user(user)

            except Exception as e:
                logger.error(f"Error validating otp user logic: {e}")
                await session.rollback()
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Internal server error"
                )
        
        elif otp_input.otp_type == OtpTypes.FORGOTPASSWORD:
            try:
                user_statement = select(User).where(User.uid == latest_otp_record.uid)
                result = await session.exec(user_statement)
                user = result.first()

                if not user:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="User not found"
                    )

                await session.delete(latest_otp_record)
                await session.commit()

                token_data = {
                    "uid": str(user.uid),
                    "session_version": user.session_version,
                }
                reset_password_token = create_token(token_data, token_type=TokenType.RESET)
                
                return {
                    "uid": str(user.uid),
                    "reset_token": reset_password_token,
                }
            except HTTPException:
                raise
            except Exception as e:
                logger.error(f"Error removing forgotpassword otp: {e}")
                await session.rollback()
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Internal server error"
                )
        
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid OTP type provided"
        )

    async def resend_otp(self, resend_otp_input: ResendOtpInput, session: AsyncSession, background_tasks: BackgroundTasks):
        """Resends an OTP to the user with a 60-second cooldown."""

        user = await self.get_user(resend_otp_input.email, session, True)

        if not user:
            if resend_otp_input.otp_type == OtpTypes.FORGOTPASSWORD:
                # Neutral response prevents account enumeration
                return {"sent": True}
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User with this email does not exist"
            )

        datetime_now = datetime.now(timezone.utc)
        cooldown = timedelta(seconds=60)

        def _is_in_cooldown(created_at: datetime) -> bool:
            ts = created_at if created_at.tzinfo is not None else created_at.replace(tzinfo=timezone.utc)
            return (ts + cooldown) > datetime_now

        if resend_otp_input.otp_type == OtpTypes.SIGNUP:
            if user.is_verified:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="User is already verified. Please login."
                )

            signup_otp_statement = select(SignupOtp).where(SignupOtp.uid == user.uid).order_by(
                SignupOtp.created_at.desc()
            )
            result = await session.exec(signup_otp_statement)
            signup_otp = result.first()

            if signup_otp and _is_in_cooldown(signup_otp.created_at):
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Please wait a minute before requesting another code."
                )

            otp_record = await email_services.save_otp(user.uid, session, type=OtpTypes.SIGNUP)

            background_tasks.add_task(
                email_services.send_email_verification_otp,
                user.email,
                otp_record.otp
            )

            return {"uid": str(user.uid)}

        elif resend_otp_input.otp_type == OtpTypes.FORGOTPASSWORD:
            forgot_password_otp_statement = select(ForgotPasswordOtp).where(ForgotPasswordOtp.uid == user.uid).order_by(
                ForgotPasswordOtp.created_at.desc()
            )
            result = await session.exec(forgot_password_otp_statement)
            forgot_password_otp = result.first()

            if forgot_password_otp and _is_in_cooldown(forgot_password_otp.created_at):
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Please wait a minute before requesting another code."
                )

            otp_record = await email_services.save_otp(user.uid, session, type=OtpTypes.FORGOTPASSWORD)

            background_tasks.add_task(
                email_services.send_forgot_password_otp,
                user.email,
                otp_record.otp
            )
            return {"sent": True}

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid OTP type provided"
        )
            
    async def login_user(
        self,
        loginInput: UserLoginInput,
        session: AsyncSession,
        response: Response,
        request: Request | None = None,
    ):
        user = await self.get_user(loginInput.email, session, True, load_preferences=True)
        
        INVALID_CREDENTIALS = HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid Credentials"
        )

        if not user:
            raise INVALID_CREDENTIALS
        
        # Verify password first to prevent unauthenticated account discovery
        verified_password = await asyncio.to_thread(verify_password_hash, loginInput.password.strip(), user.password_hash)

        if not verified_password:
            raise INVALID_CREDENTIALS

        if not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Account is deactivated"
            )

        if not user.is_verified:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Please verify your account before you can login. [UID:{user.uid}]"
            )

        user.last_login_at = utc_now()
        user.updated_at = utc_now()

        try:
            session.add(user)
            await session.commit()
            await session.refresh(user)
        except Exception as e:
            logger.error(f"Error updating last_login_at for user {user.uid}: {e}")
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )

        user_payload = self._get_user_token_data(user)
        access_token = create_token(user_payload, token_type=TokenType.ACCESS)
        refresh_token = create_token(user_payload, token_type=TokenType.REFRESH)
        self._set_auth_cookies(
            response=response,
            access_token=access_token,
            refresh_token=refresh_token,
            request=request,
        )

        return self._serialize_user(user)

    async def forgot_password(self, forgot_password_input: ForgotPasswordInput, session: AsyncSession, background_tasks: BackgroundTasks):
        user = await self.get_user(forgot_password_input.email, session, True)

        if not user or not user.is_active:
            # Always return the same neutral payload to prevent email enumeration
            return {"sent": True}

        latest_stmt = (
            select(ForgotPasswordOtp)
            .where(ForgotPasswordOtp.uid == user.uid)
            .order_by(ForgotPasswordOtp.created_at.desc())
        )
        latest_otp = (await session.exec(latest_stmt)).first()
        if latest_otp:
            created_at = latest_otp.created_at
            if created_at.tzinfo is None:
                created_at = created_at.replace(tzinfo=timezone.utc)
            if (created_at + timedelta(seconds=60)) > datetime.now(timezone.utc):
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Please wait a minute before requesting another code.",
                )

        otp_record = await email_services.save_otp(user.uid, session, type=OtpTypes.FORGOTPASSWORD)

        background_tasks.add_task(
            email_services.send_forgot_password_otp,
            user.email,
            otp_record.otp,
        )

        return {"sent": True}

    async def reset_password(self, reset_password_input: ResetPasswordInput, session: AsyncSession):
        token_decode = decode_token(reset_password_input.reset_token)

        if token_decode.get('type') != "reset":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid token type"
            )

        clean_password = reset_password_input.new_password.strip()
        if len(clean_password) < 8:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Password must be at least 8 characters long",
            )

        jti = token_decode.get('jti')
        if jti and await self.is_token_blacklisted(jti):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Reset token has already been used. Please request a new one."
            )

        uid_from_token = token_decode.get('sub')
        try:
            parsed_uid = uuid.UUID(uid_from_token)
        except (ValueError, TypeError):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token subject"
            )

        statement = select(User).where(User.uid == parsed_uid)
        result = await session.exec(statement)
        user = result.first()

        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found"
            )

        if not token_session_is_valid(token_decode, user.session_version):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Reset token expired. Please request a new one."
            )

        new_hashed_password = await asyncio.to_thread(generate_password_hash, clean_password)
        user.password_hash = new_hashed_password
        user.is_verified = True  # Successful reset via OTP proves email ownership
        user.session_version += 1
        user.updated_at = utc_now()

        try:
            session.add(user)
            await session.commit()
            await session.refresh(user)
            await self.add_token_to_blocklist(reset_password_input.reset_token)
            return {}
        except Exception:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )
        
    async def renew_access_token(
        self,
        old_refresh_token_str: str,
        session: AsyncSession,
        response: Response,
        request: Request | None = None,
    ):
        if not old_refresh_token_str:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Refresh token missing"
            )

        old_refresh_token_decode = decode_token(old_refresh_token_str)

        if old_refresh_token_decode.get('type') != "refresh":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED, 
                detail="Invalid token type"
            )
        
        jti = old_refresh_token_decode.get('jti')
        if await self.is_token_blacklisted(jti):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED, 
                detail="Refresh token reused. Login required."
            )

        uid = old_refresh_token_decode.get("sub")
        try:
            parsed_uid = uuid.UUID(uid)
        except (ValueError, TypeError):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token subject"
            )
        statement = select(User).where(User.uid == parsed_uid).options(selectinload(User.preferences))
        result = await session.exec(statement)
        user = result.first()

        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, 
                detail="User not found"
            )

        if not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Account is deactivated"
            )
            
        if not token_session_is_valid(old_refresh_token_decode, user.session_version):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Refresh token expired. Login required."
            )

        user_payload = self._get_user_token_data(user)
        new_token = create_token(user_payload, token_type=TokenType.ACCESS)
        await self.add_token_to_blocklist(old_refresh_token_str, is_rotation=True)
        new_refresh_token = create_token(user_payload, token_type=TokenType.REFRESH)
        
        self._set_auth_cookies(
            response=response,
            access_token=new_token,
            refresh_token=new_refresh_token,
            request=request,
        )

        return {}
    
    async def add_token_to_blocklist(self, token, is_rotation: bool = False):
        try:
            token_decoded = decode_token(token)
        except Exception:
            return
        token_id = token_decoded.get('jti')
        exp_timestamp = token_decoded.get('exp')

        current_time = datetime.now(timezone.utc).timestamp()
        time_to_live = int(exp_timestamp - current_time)

        if time_to_live > 0:
            try:
                if is_rotation:
                    # Only record the first rotation timestamp so the grace window cannot be extended forever
                    await redis_client.set(
                        name=token_id,
                        value=str(current_time),
                        ex=time_to_live,
                        nx=True,
                    )
                else:
                    await redis_client.setex(name=token_id, time=time_to_live, value="true")
            except Exception as e:
                logger.error(f"Redis error in add_token_to_blocklist: {e}")
                if Config.FAIL_CLOSED_REDIS:
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="Authentication service temporarily unavailable"
                    )
        
    async def is_token_blacklisted(self, jti: str) -> bool:
        try:
            result = await redis_client.get(jti)
            if result is None:
                return False
            
            if isinstance(result, bytes):
                result = result.decode("utf-8")
                
            if result == "true":
                return True
                
            try:
                blacklisted_at = float(result)
                current_time = datetime.now(timezone.utc).timestamp()
                return (current_time - blacklisted_at) > 30 # 30 seconds grace period
            except (ValueError, TypeError):
                return True
        except Exception as e:
            logger.error(f"Redis error in is_token_blacklisted: {e}")
            if Config.FAIL_CLOSED_REDIS:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Authentication service temporarily unavailable"
                )
            return False
    
    async def logout(
        self,
        response: Response,
        access_token: str = None,
        refresh_token: str = None,
        request: Request | None = None,
    ):
        if access_token:
            await self.add_token_to_blocklist(access_token)
        if refresh_token:
            await self.add_token_to_blocklist(refresh_token)

        self._clear_auth_cookies(response=response, request=request)
        
        return {}

    async def get_me(self, current_user):
        return self._serialize_user(current_user)

    async def update_profile(
        self,
        current_user: User,
        profile_input: ProfileUpdateInput,
        session: AsyncSession,
    ):
        update_data = profile_input.model_dump(exclude_unset=True)

        if not update_data:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No profile fields provided"
            )

        for field_name, value in update_data.items():
            if isinstance(value, str):
                value = value.strip() or None
            setattr(current_user, field_name, value)

        current_user.updated_at = utc_now()

        try:
            session.add(current_user)
            await session.commit()
            await session.refresh(current_user)
            return self._serialize_user(current_user)
        except Exception as e:
            logger.error(f"Error updating profile for user {current_user.uid}: {e}")
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error"
            )

    async def change_password(
        self,
        current_user: User,
        payload: ChangePasswordInput,
        session: AsyncSession,
        response: Response,
        request: Request | None = None,
    ):
        is_valid = await asyncio.to_thread(
            verify_password_hash,
            payload.current_password,
            current_user.password_hash,
        )
        if not is_valid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Current password is incorrect",
            )

        if payload.new_password == payload.current_password:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="New password must be different from your current password",
            )

        new_hashed_password = await asyncio.to_thread(
            generate_password_hash,
            payload.new_password,
        )
        current_user.password_hash = new_hashed_password
        current_user.session_version += 1
        current_user.updated_at = utc_now()

        try:
            session.add(current_user)
            await session.commit()
            await session.refresh(current_user)
        except Exception as e:
            logger.error(f"Error changing password for user {current_user.uid}: {e}")
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

        user_payload = self._get_user_token_data(current_user)
        access_token = create_token(user_payload, token_type=TokenType.ACCESS)
        refresh_token = create_token(user_payload, token_type=TokenType.REFRESH)
        self._set_auth_cookies(
            response=response,
            access_token=access_token,
            refresh_token=refresh_token,
            request=request,
        )

        return self._serialize_user(current_user)
