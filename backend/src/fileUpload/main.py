from magika import Magika, PredictionMode
from fastapi import UploadFile, HTTPException, status
import cloudinary
from cloudinary.uploader import upload, destroy
import asyncio
import uuid
from enum import Enum

from src.config import Config
from src.utils.logger import logger

class ImageCategory(str, Enum):
    AVATAR = "avatar"
    NOTE_IMG = "NOTE_IMG"

max_avatar_upload_size = 8
max_note_img_upload_size = 10

cloudinary.config(
    cloud_name=Config.CLOUDINARY_CLOUD_NAME,
    api_key=Config.CLOUDINARY_API_KEY,
    api_secret=Config.CLOUDINARY_API_SECRET,
    secure=True
)

_magika = Magika()

ALLOWED_MIME_TYPES = {
    "image/jpeg", 
    "image/png", 
    "image/webp", 
    "image/gif", 
    "image/avif", 
    "image/heic", 
    "image/heif", 
    "image/bmp", 
    "image/tiff"
}

class FileUploadServices:

    async def get_file_size(self, file: UploadFile) -> int:
        def _measure() -> int:
            try:
                file.file.seek(0, 2)
                return file.file.tell()
            finally:
                file.file.seek(0)

        return await asyncio.to_thread(_measure)

    async def validate_file(self, file: UploadFile, image_category: ImageCategory) -> int:
        max_upload_bytes = (
            max_avatar_upload_size
            if image_category == ImageCategory.AVATAR
            else max_note_img_upload_size
        )

        # Read a header chunk and reset 
        header_data = await file.read(2048)
        await file.seek(0)

        # Offload synchronous ONNX inference off the event loop
        result = await asyncio.to_thread(_magika.identify_bytes, header_data)
        real_mime = result.output.mime_type
        
        # Fallback for valid images that Magika might miss (e.g. strict confidence modes)
        if real_mime == "application/octet-stream":
            if header_data.startswith(b"\x89PNG\r\n\x1a\n"):
                real_mime = "image/png"
            elif header_data.startswith(b"\xff\xd8\xff"):
                real_mime = "image/jpeg"
            elif header_data.startswith(b"RIFF") and header_data[8:12] == b"WEBP":
                real_mime = "image/webp"

        if real_mime not in ALLOWED_MIME_TYPES:
            logger.error(f"Upload blocked: MIME type '{real_mime}' (Magika Label: {result.output.ct_label}) is not allowed.")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid image format. Please upload a standard JPEG, PNG, WebP, or GIF."
            )

        file_size = await self.get_file_size(file)

        if file_size > (max_upload_bytes * 1024 * 1024):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File exceeds maximum size of {max_upload_bytes}MB"
            )

        return file_size
        
    async def upload_avatar(self, file: UploadFile, user_id: uuid.UUID, old_avatar_id: str | None = None):
        await self.validate_file(file, ImageCategory.AVATAR)

        file_path = f"CNOTE/AVATARS/{user_id}"

        # Upload new avatar FIRST so a failed upload never destroys the existing avatar
        try:
            response = await asyncio.to_thread(
                upload,
                file.file,
                folder=file_path,
                timeout=30,
            )
        except Exception as e:
            logger.error(f"Warning: Failed to upload new avatar: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Image upload failed",
            )

        if old_avatar_id:
            try:
                await asyncio.to_thread(
                    destroy,
                    old_avatar_id,
                    timeout=30,
                )
            except Exception as e:
                logger.warning(f"Failed to delete old image {old_avatar_id}: {e}")

        return {
            "public_id": response["public_id"],
            "url": response.get("secure_url"),
        }


    async def upload_note_image(
        self,
        file: UploadFile,
        user_id: uuid.UUID,
        note_id: uuid.UUID,
        prevalidated_size: int | None = None,
    ):
        file_size = (
            prevalidated_size
            if prevalidated_size is not None
            else await self.validate_file(file, ImageCategory.NOTE_IMG)
        )

        file_path = f"CNOTE/NOTES/{user_id}/{note_id}"

        try:
            response = await asyncio.to_thread(
                upload,
                file.file,
                folder=file_path,
                resource_type="auto",
                timeout=30,
            )
            return {
                "public_id": response["public_id"],
                "url": response.get("secure_url"),
                "size_bytes": file_size,
                "height": response.get("height", 0),
                "width": response.get("width", 0),
                "format": response.get("format", ""),
            }
        except Exception as e:
            logger.error(f"Cloudinary note image upload failed: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Image upload failed",
            )
        
    async def upload_form_logo(self, file: UploadFile, user_id: uuid.UUID, form_id: str):
        await self.validate_file(file, ImageCategory.AVATAR)

        file_path = f"CNOTE/FORMS/{user_id}/{form_id}"

        try:
            response = await asyncio.to_thread(
                upload,
                file.file,
                folder=file_path,
                resource_type="auto",
                timeout=30,
            )
            return {
                "public_id": response["public_id"],
                "url": response.get("secure_url"),
            }
        except Exception as e:
            logger.error(f"Cloudinary form logo upload failed: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Image upload failed",
            )

    async def delete_file(self, cloudinary_public_id: str):

        try:
            await asyncio.to_thread(
                destroy,
                cloudinary_public_id,
                timeout=30,
            )
        except Exception as e:
            logger.error(f"Warning: Failed to delete old image: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Image delete failed",
            )
