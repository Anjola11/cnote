from functools import lru_cache
from sqlmodel import delete as sql_delete
from sqlmodel.ext.asyncio.session import AsyncSession
from fastapi import HTTPException, status
import uuid
from pathlib import Path
from jinja2 import Environment, FileSystemLoader, select_autoescape

from brevo import Brevo
from brevo.core.api_error import ApiError
import base64
from brevo.transactional_emails import (
    SendTransacEmailRequestSender,
    SendTransacEmailRequestToItem,
    SendTransacEmailRequestAttachmentItem,
)

from src.config import Config
from src.auth.models import SignupOtp, ForgotPasswordOtp
from src.auth.schemas import OtpTypes
from src.utils.logger import logger
from src.utils.otp import generate_otp

# Setup template directory paths
BASE_DIR = Path(__file__).resolve().parent.parent
TEMPLATE_DIR = BASE_DIR / "templates"
STATIC_DIR = BASE_DIR / "static"

# Initialize Jinja2 template environment with HTML autoescaping enabled
template_env = Environment(
    loader=FileSystemLoader(TEMPLATE_DIR),
    autoescape=select_autoescape(["html", "htm"]),
)


@lru_cache(maxsize=1)
def _get_encoded_logo() -> str | None:
    logo_path = STATIC_DIR / "logo.png"
    if not logo_path.exists():
        return None
    with open(logo_path, "rb") as image_file:
        return base64.b64encode(image_file.read()).decode("utf-8")


_brevo_client: Brevo | None = None


def _get_brevo_client() -> Brevo | None:
    global _brevo_client
    if not Config.BREVO_API_KEY:
        return None
    if _brevo_client is None:
        _brevo_client = Brevo(api_key=Config.BREVO_API_KEY, timeout=10.0)
    return _brevo_client


class EmailServices:
    def __init__(self):
        self.BREVO_API_KEY = Config.BREVO_API_KEY
        self.BREVO_EMAIL = Config.BREVO_EMAIL
        self.BREVO_SENDER_NAME = Config.BREVO_SENDER_NAME

    def _create_client(self):
        return _get_brevo_client()

    def build_otp_record(self, user_id: uuid.UUID, type: OtpTypes):
        if type == OtpTypes.SIGNUP:
            model = SignupOtp
        elif type == OtpTypes.FORGOTPASSWORD:
            model = ForgotPasswordOtp
        else:
            raise ValueError("Invalid OTP Type")

        return model(
            otp=generate_otp(),
            uid=user_id,
        )

    async def save_otp(self, user_id: uuid.UUID, session: AsyncSession, type: OtpTypes):
        new_otp = self.build_otp_record(user_id, type)
        model = new_otp.__class__

        try:
            # Remove stale/superseded OTPs for this user so OTP tables stay bounded
            await session.exec(sql_delete(model).where(model.uid == user_id))
            session.add(new_otp)
            await session.commit()
            await session.refresh(new_otp)
            return new_otp
        except Exception:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Internal server error",
            )

    def render_template(self, template_name: str, payload: dict | None = None):
        try:
            template = template_env.get_template(f"{template_name}.html")
            return template.render(**(payload or {}))
        except Exception as err:
            logger.error(f"Error rendering template '{template_name}': {err}")
            raise err

    def send_email(self, to_email: str, subject: str, html_content: str, text_content: str) -> bool:
        client = self._create_client()
        if not client:
            logger.info(
                f"Brevo API key not configured. Mock sending email to: {to_email} | Subject: {subject}"
            )
            return True

        try:
            attachments = []
            encoded_logo = _get_encoded_logo()
            if encoded_logo:
                attachments.append(
                    SendTransacEmailRequestAttachmentItem(
                        content=encoded_logo,
                        name="logo.png",
                    )
                )

            client.transactional_emails.send_transac_email(
                subject=subject,
                html_content=html_content,
                text_content=text_content,
                sender=SendTransacEmailRequestSender(
                    name=self.BREVO_SENDER_NAME,
                    email=self.BREVO_EMAIL,
                ),
                to=[
                    SendTransacEmailRequestToItem(
                        email=to_email,
                    )
                ],
                attachment=attachments if attachments else None,
            )
            logger.info(f"Email sent: {subject}")
            return True
        except ApiError as e:
            logger.error(f"Error sending email: Status {e.status_code}, Body: {e.body}")
            return False
        except Exception as e:
            logger.error(f"Unexpected error sending email with subject '{subject}': {e}")
            return False

    def send_email_verification_otp(self, user_email: str, otp_code: str):
        try:
            html = self.render_template("email-otp-verification", {
                "username": user_email,
                "otpCode": otp_code,
                "expiryTime": "10 minutes",
            })
            text_content = f"Hello {user_email}, Your verification code is: {otp_code}"
            return self.send_email(user_email, "Verify your email", html, text_content)
        except Exception as e:
            logger.error(f"Failed to prepare verification OTP email: {e}")
            return False

    def send_welcome_email(self, user_email: str):
        try:
            html = self.render_template("welcome", {
                "email": user_email,
            })
            text_content = f"Welcome to cnote! Your email {user_email} has been verified and your account is ready."
            return self.send_email(user_email, "Welcome to cnote", html, text_content)
        except Exception as e:
            logger.error(f"Failed to prepare welcome email: {e}")
            return False

    def send_forgot_password_otp(self, user_email: str, otp_code: str):
        try:
            html = self.render_template("forgot-password-otp", {
                "username": user_email,
                "otpCode": otp_code,
                "expiryTime": "10 minutes",
            })
            text_content = f"Hello {user_email}, Your Password Reset Code is: {otp_code}"
            return self.send_email(user_email, "Reset your password", html, text_content)
        except Exception as e:
            logger.error(f"Failed to prepare forgot-password OTP email: {e}")
            return False
