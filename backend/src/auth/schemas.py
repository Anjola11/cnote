from datetime import datetime
from enum import Enum
from typing import Any, Optional
import uuid

from pydantic import BaseModel, EmailStr, Field, model_validator


class OtpTypes(str, Enum):
    SIGNUP = "signup"
    FORGOTPASSWORD = "forgotpassword"


class AuthUserOut(BaseModel):
    uid: uuid.UUID
    email: Optional[EmailStr] = None
    is_verified: Optional[bool] = None
    display_name: Optional[str] = None
    bio: Optional[str] = None
    avatar_public_id: Optional[str] = None
    avatar_url: Optional[str] = None
    preferences: Optional[dict[str, str]] = None
    plan: str = "basic"
    storage_used_bytes: int = 0
    storage_limit_bytes: int = 100 * 1024 * 1024


class UserCreateInput(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)
    confirm_password: str = Field(..., min_length=8, max_length=128)

    @model_validator(mode="after")
    def validate_passwords_match(self):
        if not self.password.strip():
            raise ValueError("Password cannot be blank")
        if self.password != self.confirm_password:
            raise ValueError("Passwords do not match")
        return self


class VerifyOtpInput(BaseModel):
    uid: Optional[uuid.UUID] = None
    email: Optional[EmailStr] = None
    otp: str = Field(..., min_length=6, max_length=6)
    otp_type: OtpTypes

    @model_validator(mode="after")
    def validate_identifier(self):
        if not self.uid and not self.email:
            raise ValueError("Either uid or email is required")
        return self


class UserLoginInput(BaseModel):
    email: EmailStr
    password: str


class ForgotPasswordInput(BaseModel):
    email: EmailStr


class ResetPasswordInput(BaseModel):
    reset_token: str
    new_password: str = Field(..., min_length=8)
    confirm_password: Optional[str] = None

    @model_validator(mode="after")
    def validate_confirm_password(self):
        if self.confirm_password is not None and self.confirm_password != self.new_password:
            raise ValueError("Passwords do not match")
        return self


class ProfileUpdateInput(BaseModel):
    display_name: Optional[str] = Field(default=None, max_length=80)
    bio: Optional[str] = Field(default=None, max_length=500)
    avatar_public_id: Optional[str] = None


class ChangePasswordInput(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)
    confirm_password: str = Field(..., min_length=8, max_length=128)

    @model_validator(mode="after")
    def validate_passwords(self):
        if not self.new_password.strip():
            raise ValueError("New password cannot be blank")
        if self.new_password != self.confirm_password:
            raise ValueError("Passwords do not match")
        return self


class RenewAccessTokenInput(BaseModel):
    refresh_token: str


class ResendOtpInput(BaseModel):
    email: EmailStr
    otp_type: OtpTypes


class LogoutInput(BaseModel):
    refresh_token: Optional[str] = None


class UserCreateResponse(BaseModel):
    success: bool
    message: str
    data: AuthUserOut


class UserLoginResponse(BaseModel):
    success: bool
    message: str
    data: AuthUserOut


class RenewAccessTokenResponse(BaseModel):
    success: bool
    message: str
    data: dict[str, Any]


class LogoutResponse(BaseModel):
    success: bool
    message: str
    data: dict[str, Any]


class UserProfileResponse(BaseModel):
    success: bool
    message: str
    data: AuthUserOut
