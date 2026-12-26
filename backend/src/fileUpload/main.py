from magika import Magika, PredictionMode
from fastapi import UploadFile, HTTPException, status
import cloudinary
from cloudinary.uploader import upload, destroy
import asyncio
import re
import struct
import uuid
from enum import Enum

from src.config import Config
from src.utils.logger import logger

class ImageCategory(str, Enum):
    AVATAR = "avatar"
    NOTE_IMG = "NOTE_IMG"
    FORM_RESPONSE_IMG = "FORM_RESPONSE_IMG"

max_avatar_upload_size = 8
max_note_img_upload_size = 10
max_form_img_upload_size = 10

MAX_IMAGE_DIMENSION_PX = 8000
MAX_IMAGE_PIXELS = 36_000_000

_FORM_ALLOWED_FORMATS = [
    "jpg",
    "jpeg",
    "png",
    "webp",
    "gif",
    "avif",
    "heic",
    "heif",
    "bmp",
    "tiff",
]

_JPEG_SOF_MARKERS = {
    0xC0, 0xC1, 0xC2, 0xC3,
    0xC5, 0xC6, 0xC7,
    0xC9, 0xCA, 0xCB,
    0xCD, 0xCE, 0xCF,
}


def sanitize_display_filename(filename: str | None) -> str:
    """Strip path traversal, control chars, and unsafe characters for display metadata."""
    if not filename:
        return "image"
    # Keep basename across both POSIX and Windows separators
    name = filename.replace("\\", "/").split("/")[-1]
    name = re.sub(r"[\x00-\x1f\x7f<>\"'`]+", "", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    if not name:
        return "image"
    if len(name) > 120:
        if "." in name:
            stem, ext = name.rsplit(".", 1)
            ext = ext[:10]
            name = f"{stem[:120 - len(ext) - 1]}.{ext}"
        else:
            name = name[:120]
    return name


def _extract_image_dimensions(data: bytes, mime_type: str) -> tuple[int, int] | None:
    """Parse image width & height directly from binary headers without decoding pixels."""
    try:
        if mime_type == "image/png" or data.startswith(b"\x89PNG\r\n\x1a\n"):
            if len(data) >= 24 and data[12:16] == b"IHDR":
                width, height = struct.unpack(">II", data[16:24])
                return width, height

        if mime_type == "image/gif" or data[:6] in (b"GIF87a", b"GIF89a"):
            if len(data) >= 10:
                width, height = struct.unpack("<HH", data[6:10])
                return width, height

        if mime_type == "image/webp" or (len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"):
            if len(data) >= 30:
                chunk = data[12:16]
                if chunk == b"VP8X":
                    width = int.from_bytes(data[24:27], "little") + 1
                    height = int.from_bytes(data[27:30], "little") + 1
                    return width, height
                if chunk == b"VP8L" and len(data) >= 25 and data[20] == 0x2F:
                    b0, b1, b2, b3 = data[21:25]
                    width = 1 + (((b1 & 0x3F) << 8) | b0)
                    height = 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6))
                    return width, height
                if chunk == b"VP8 " and len(data) >= 30 and data[23:26] == b"\x9d\x01\x2a":
                    raw_w, raw_h = struct.unpack("<HH", data[26:30])
                    return raw_w & 0x3FFF, raw_h & 0x3FFF

        if mime_type == "image/jpeg" or data.startswith(b"\xff\xd8"):
            idx = 2
            length = len(data)
            while idx + 4 < length:
                if data[idx] != 0xFF:
                    idx += 1
                    continue
                while idx < length and data[idx] == 0xFF:
                    idx += 1
                if idx >= length:
                    break
                marker = data[idx]
                idx += 1
                if marker in (0xD8, 0x01) or (0xD0 <= marker <= 0xD7):
                    continue
                if marker in (0xD9, 0xDA):
                    break
                if idx + 2 > length:
                    break
                seg_len = struct.unpack(">H", data[idx:idx + 2])[0]
                if seg_len < 2 or idx + seg_len > length:
                    break
                if marker in _JPEG_SOF_MARKERS and seg_len >= 7:
                    height, width = struct.unpack(">HH", data[idx + 3:idx + 7])
                    return width, height
                idx += seg_len
    except Exception:
        return None
    return None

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

    async def validate_file(
        self,
        file: UploadFile,
        image_category: ImageCategory,
        max_size_mb_override: int | None = None,
    ) -> int:
        if max_size_mb_override is not None:
            max_upload_mb = max(1, min(int(max_size_mb_override), max_form_img_upload_size))
        elif image_category == ImageCategory.AVATAR:
            max_upload_mb = max_avatar_upload_size
        elif image_category == ImageCategory.FORM_RESPONSE_IMG:
            max_upload_mb = max_form_img_upload_size
        else:
            max_upload_mb = max_note_img_upload_size

        # Check file size BEFORE reading header bytes or running CPU-heavy Magika ONNX inference
        file_size = await self.get_file_size(file)
        if file_size <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded file is empty.",
            )

        if file_size > (max_upload_mb * 1024 * 1024):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File exceeds maximum size of {max_upload_mb}MB"
            )

        # Read header chunk (enough for Magika + JPEG/PNG/WebP/GIF dimension markers) and reset
        header_data = await file.read(65536)
        await file.seek(0)

        if not header_data:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded file is empty.",
            )

        # Offload synchronous ONNX inference off the event loop
        result = await asyncio.to_thread(_magika.identify_bytes, header_data[:4096])
        real_mime = result.output.mime_type

        # Fallback for valid images that Magika might classify as octet-stream
        if real_mime == "application/octet-stream":
            if header_data.startswith(b"\x89PNG\r\n\x1a\n"):
                real_mime = "image/png"
            elif header_data.startswith(b"\xff\xd8\xff"):
                real_mime = "image/jpeg"
            elif header_data.startswith(b"RIFF") and header_data[8:12] == b"WEBP":
                real_mime = "image/webp"
            elif header_data[:6] in (b"GIF87a", b"GIF89a"):
                real_mime = "image/gif"

        if real_mime not in ALLOWED_MIME_TYPES:
            logger.error(f"Upload blocked: MIME type '{real_mime}' (Magika Label: {result.output.label}) is not allowed.")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid image format. Please upload a standard JPEG, PNG, WebP, or GIF."
            )

        dims = _extract_image_dimensions(header_data, real_mime)
        if dims is not None:
            width, height = dims
            if (
                width <= 0
                or height <= 0
                or width > MAX_IMAGE_DIMENSION_PX
                or height > MAX_IMAGE_DIMENSION_PX
                or (width * height) > MAX_IMAGE_PIXELS
            ):
                logger.warning(f"Upload blocked: unsafe image dimensions {width}x{height}")
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Image dimensions exceed the maximum allowed limit (8000x8000 px).",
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

    async def upload_form_response_image(
        self,
        file: UploadFile,
        owner_uid: uuid.UUID,
        form_id: uuid.UUID,
        max_size_mb: int = 5,
        prevalidated_size: int | None = None,
    ):
        file_size = (
            prevalidated_size
            if prevalidated_size is not None
            else await self.validate_file(
                file,
                ImageCategory.FORM_RESPONSE_IMG,
                max_size_mb_override=max_size_mb,
            )
        )

        file_path = f"CNOTE/FORMS/{owner_uid}/{form_id}/responses"
        safe_public_name = uuid.uuid4().hex

        try:
            response = await asyncio.to_thread(
                upload,
                file.file,
                folder=file_path,
                public_id=safe_public_name,
                resource_type="image",
                allowed_formats=_FORM_ALLOWED_FORMATS,
                transformation=[{"width": 2560, "height": 2560, "crop": "limit"}],
                timeout=30,
            )
            public_id = response["public_id"]
            secure_url = response.get("secure_url") or ""
            try:
                thumbnail_url, _opts = cloudinary.utils.cloudinary_url(
                    public_id,
                    width=320,
                    height=320,
                    crop="limit",
                    quality="auto",
                    fetch_format="auto",
                    secure=True,
                )
            except Exception:
                thumbnail_url = secure_url

            return {
                "public_id": public_id,
                "url": secure_url,
                "thumbnail_url": thumbnail_url or secure_url,
                "size_bytes": int(response.get("bytes") or file_size),
                "width": int(response.get("width") or 0),
                "height": int(response.get("height") or 0),
                "format": str(response.get("format") or ""),
            }
        except Exception as e:
            logger.error(f"Cloudinary form response image upload failed: {e}")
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
