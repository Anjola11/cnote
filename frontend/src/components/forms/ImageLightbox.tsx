import { useEffect } from 'react';
import { formatFileSize, isSafeHttpUrl } from '../../utils/imageUpload';
import './ImageLightbox.css';

export interface LightboxImageItem {
  url: string;
  thumbnail_url?: string;
  filename: string;
  size_bytes?: number;
  width?: number;
  height?: number;
}

interface ImageLightboxProps {
  images: LightboxImageItem[];
  currentIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

export default function ImageLightbox({
  images,
  currentIndex,
  onChangeIndex,
  onClose,
}: ImageLightboxProps) {
  const isOpen = images.length > 0 && currentIndex >= 0 && currentIndex < images.length;

  useEffect(() => {
    if (!isOpen) return;
    const win = window as any;
    win.__cnoteModalOpenCount = (win.__cnoteModalOpenCount || 0) + 1;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowLeft' && currentIndex > 0) {
        onChangeIndex(currentIndex - 1);
      } else if (e.key === 'ArrowRight' && currentIndex < images.length - 1) {
        onChangeIndex(currentIndex + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      win.__cnoteModalOpenCount = Math.max(0, (win.__cnoteModalOpenCount || 1) - 1);
      if (win.__cnoteModalOpenCount === 0) {
        document.body.style.overflow = '';
      }
    };
  }, [isOpen, currentIndex, images.length, onChangeIndex, onClose]);

  if (!isOpen) return null;

  const current = images[currentIndex];
  const safeCurrentUrl = isSafeHttpUrl(current.url) ? current.url : '';

  const handleDownload = async () => {
    if (!safeCurrentUrl) return;
    try {
      const res = await fetch(safeCurrentUrl);
      if (!res.ok) throw new Error('fetch failed');
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = current.filename || 'image';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
    } catch {
      window.open(safeCurrentUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      className="img-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Image preview: ${current.filename}`}
      onClick={onClose}
    >
      <div className="img-lightbox__topbar" onClick={(e) => e.stopPropagation()}>
        <div className="img-lightbox__meta">
          <strong className="img-lightbox__filename">{current.filename}</strong>
          <span className="img-lightbox__details">
            {currentIndex + 1} / {images.length}
            {current.width && current.height ? ` · ${current.width}×${current.height}` : ''}
            {current.size_bytes ? ` · ${formatFileSize(current.size_bytes)}` : ''}
          </span>
        </div>

        <div className="img-lightbox__actions">
          {safeCurrentUrl && (
            <a
              href={safeCurrentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="img-lightbox__btn"
              aria-label="Open original image in new tab"
              title="Open in new tab"
            >
              <i className="fa-solid fa-arrow-up-right-from-square" />
            </a>
          )}
          {safeCurrentUrl && (
            <button
              type="button"
              className="img-lightbox__btn"
              onClick={handleDownload}
              aria-label="Download image"
              title="Download"
            >
              <i className="fa-solid fa-download" />
            </button>
          )}
          <button
            type="button"
            className="img-lightbox__btn img-lightbox__btn--close"
            onClick={onClose}
            aria-label="Close preview"
            title="Close (Esc)"
          >
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
      </div>

      <div className="img-lightbox__stage" onClick={(e) => e.stopPropagation()}>
        {images.length > 1 && (
          <button
            type="button"
            className="img-lightbox__nav img-lightbox__nav--prev"
            disabled={currentIndex <= 0}
            onClick={() => onChangeIndex(currentIndex - 1)}
            aria-label="Previous image"
          >
            <i className="fa-solid fa-chevron-left" />
          </button>
        )}

        <img
          src={current.url}
          alt={current.filename}
          className="img-lightbox__img"
        />

        {images.length > 1 && (
          <button
            type="button"
            className="img-lightbox__nav img-lightbox__nav--next"
            disabled={currentIndex >= images.length - 1}
            onClick={() => onChangeIndex(currentIndex + 1)}
            aria-label="Next image"
          >
            <i className="fa-solid fa-chevron-right" />
          </button>
        )}
      </div>
    </div>
  );
}
