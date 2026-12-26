import type { UploadedFormImage } from '../types/forms';

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'image/heif',
  'image/bmp',
  'image/tiff',
];

export const ALLOWED_IMAGE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/gif,image/avif,image/heic,image/heif,image/bmp,image/tiff';

const MAX_CANVAS_EDGE_PX = 2560;
const COMPRESS_TRIGGER_BYTES = 1.5 * 1024 * 1024;

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

export function isUploadedImageList(val: unknown): val is UploadedFormImage[] {
  if (!Array.isArray(val) || val.length === 0) return false;
  return val.every(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      'url' in item &&
      typeof (item as Record<string, unknown>).url === 'string' &&
      'media_id' in item
  );
}

export function isSafeHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Transform a Cloudinary URL into a guaranteed Word-compatible JPEG thumbnail.
 * Strips any existing transform segment (e.g. f_auto) so browsers do not return WebP
 * bytes tagged as JPEG inside .docx ImageRun.
 */
export function toWordSafeThumbnailUrl(url: string): string {
  if (!isSafeHttpUrl(url)) return '';
  if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
    const [prefix, rest] = url.split('/upload/', 2);
    const cleanedRest = rest.replace(/^[^/]*,[^/]*\//, '');
    return `${prefix}/upload/w_240,h_240,c_limit,f_jpg,q_80/${cleanedRest}`;
  }
  return url;
}

function loadBitmap(file: File): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

/**
 * Client-side compression for large static photos before uploading.
 * Skips GIFs (to preserve animation) and small files <= 1.5 MB.
 */
export async function compressImageIfNeeded(file: File, maxSizeMb: number): Promise<File> {
  const mime = (file.type || '').toLowerCase();
  if (mime === 'image/gif' || mime === 'image/avif' || mime === 'image/heic' || mime === 'image/heif') {
    return file;
  }
  if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
    return file;
  }
  const maxBytes = maxSizeMb * 1024 * 1024;
  if (file.size <= COMPRESS_TRIGGER_BYTES && file.size <= maxBytes) {
    return file;
  }

  try {
    const img = await loadBitmap(file);
    if (!img || !img.naturalWidth || !img.naturalHeight) return file;

    const longestEdge = Math.max(img.naturalWidth, img.naturalHeight);
    if (longestEdge <= MAX_CANVAS_EDGE_PX && file.size <= COMPRESS_TRIGGER_BYTES && file.size <= maxBytes) {
      return file;
    }

    const scale = longestEdge > MAX_CANVAS_EDGE_PX ? MAX_CANVAS_EDGE_PX / longestEdge : 1;
    const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
    const targetH = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outputMime = mime === 'image/png' ? 'image/webp' : 'image/jpeg';
    const ext = outputMime === 'image/webp' ? 'webp' : 'jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';

    let blob = await canvasToBlob(canvas, outputMime, 0.85);
    if (blob && blob.size > maxBytes) {
      blob = await canvasToBlob(canvas, outputMime, 0.72);
    }
    if (!blob || blob.size >= file.size) {
      return file;
    }

    return new File([blob], `${baseName}.${ext}`, {
      type: outputMime,
      lastModified: Date.now(),
    });
  } catch {
    return file;
  }
}
