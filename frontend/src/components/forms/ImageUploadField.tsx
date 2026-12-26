import { useState, useRef, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { publicFormsApi } from '../../services/formsApi';
import { getUserErrorMessage } from '../../services/api';
import {
  ALLOWED_IMAGE_ACCEPT,
  ALLOWED_IMAGE_MIME_TYPES,
  compressImageIfNeeded,
  formatFileSize,
} from '../../utils/imageUpload';
import type { FormField, UploadedFormImage } from '../../types/forms';
import './ImageUploadField.css';

interface PendingItem {
  tempId: string;
  file: File;
  filename: string;
  sizeBytes: number;
  previewUrl: string;
  progress: number;
  status: 'uploading' | 'error';
  errorMsg?: string;
}

interface ImageUploadFieldProps {
  formId: string;
  field: FormField;
  value: UploadedFormImage[];
  onChange: (items: UploadedFormImage[]) => void;
  onInFlightChange?: (fieldId: string, count: number) => void;
  error?: string;
  errorId?: string;
  disabled?: boolean;
  isPreview?: boolean;
}

const MAX_CONCURRENT_UPLOADS = 2;

export default function ImageUploadField({
  formId,
  field,
  value,
  onChange,
  onInFlightChange,
  error,
  errorId,
  disabled = false,
  isPreview = false,
}: ImageUploadFieldProps) {
  const maxFiles = Math.max(1, Math.min(field.image_config?.max_files ?? 1, 5));
  const maxSizeMb = Math.max(1, Math.min(field.image_config?.max_size_mb ?? 5, 10));
  const maxBytes = maxSizeMb * 1024 * 1024;

  const [pending, setPending] = useState<PendingItem[]>([]);
  const [removingIds, setRemovingIds] = useState<Set<string>>(new Set());
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<UploadedFormImage[]>(value);
  valueRef.current = value;
  const pendingRef = useRef<PendingItem[]>(pending);
  pendingRef.current = pending;

  const queueRef = useRef<PendingItem[]>([]);
  const activeCountRef = useRef(0);

  const reportInFlight = useCallback(() => {
    const uploadingCount = pendingRef.current.filter(p => p.status === 'uploading').length;
    onInFlightChange?.(field.id, uploadingCount);
  }, [field.id, onInFlightChange]);

  useEffect(() => {
    reportInFlight();
  }, [pending, reportInFlight]);

  useEffect(() => {
    return () => {
      onInFlightChange?.(field.id, 0);
      pendingRef.current.forEach(item => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field.id]);

  const processQueue = useCallback(() => {
    while (activeCountRef.current < MAX_CONCURRENT_UPLOADS && queueRef.current.length > 0) {
      const next = queueRef.current.shift()!;
      activeCountRef.current += 1;

      (async () => {
        try {
          const prepared = await compressImageIfNeeded(next.file, maxSizeMb);
          if (prepared.size > maxBytes) {
            throw new Error(`File exceeds maximum size of ${maxSizeMb} MB.`);
          }

          const uploaded = await publicFormsApi.uploadFieldImage(
            formId,
            field.id,
            prepared,
            (pct) => {
              setPending(prev =>
                prev.map(p => (p.tempId === next.tempId ? { ...p, progress: pct } : p))
              );
            }
          );

          URL.revokeObjectURL(next.previewUrl);
          setPending(prev => prev.filter(p => p.tempId !== next.tempId));
          const merged = [...valueRef.current, uploaded];
          valueRef.current = merged;
          onChange(merged);
        } catch (err: any) {
          const msg =
            err instanceof Error && !err.hasOwnProperty('response') && err.message.startsWith('File exceeds')
              ? err.message
              : getUserErrorMessage(err, 'Upload failed. Please try again.');
          setPending(prev =>
            prev.map(p =>
              p.tempId === next.tempId ? { ...p, status: 'error', errorMsg: msg, progress: 0 } : p
            )
          );
        } finally {
          activeCountRef.current -= 1;
          processQueue();
        }
      })();
    }
  }, [field.id, formId, maxBytes, maxSizeMb, onChange]);

  const enqueueFiles = useCallback(
    (fileList: FileList | File[]) => {
      if (disabled || isPreview) return;
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;

      const existingCount = valueRef.current.length + pendingRef.current.filter(p => p.status === 'uploading').length;
      const remainingSlots = maxFiles - existingCount;
      if (remainingSlots <= 0) {
        toast.error(`You can upload up to ${maxFiles} ${maxFiles === 1 ? 'image' : 'images'}.`);
        return;
      }

      const toAdd: PendingItem[] = [];
      for (const file of incoming) {
        if (toAdd.length >= remainingSlots) {
          toast.error(`Only ${maxFiles} ${maxFiles === 1 ? 'image is' : 'images are'} allowed for this question.`);
          break;
        }
        const mime = (file.type || '').toLowerCase();
        if (mime && !ALLOWED_IMAGE_MIME_TYPES.includes(mime)) {
          toast.error(`${file.name}: Unsupported file format. Upload a JPEG, PNG, WebP, or GIF.`);
          continue;
        }
        // Allow slightly larger raw images because client compression may shrink them under maxSizeMb
        if (file.size > Math.max(maxBytes * 2.5, 25 * 1024 * 1024)) {
          toast.error(`${file.name} is too large. Max allowed size is ${maxSizeMb} MB.`);
          continue;
        }

        const tempId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        toAdd.push({
          tempId,
          file,
          filename: file.name || 'image',
          sizeBytes: file.size,
          previewUrl: URL.createObjectURL(file),
          progress: 5,
          status: 'uploading',
        });
      }

      if (toAdd.length === 0) return;
      setPending(prev => [...prev, ...toAdd]);
      queueRef.current.push(...toAdd);
      processQueue();
    },
    [disabled, isPreview, maxBytes, maxFiles, maxSizeMb, processQueue]
  );

  const handleRetry = (item: PendingItem) => {
    setPending(prev =>
      prev.map(p =>
        p.tempId === item.tempId ? { ...p, status: 'uploading', progress: 5, errorMsg: undefined } : p
      )
    );
    queueRef.current.push({ ...item, status: 'uploading', progress: 5, errorMsg: undefined });
    processQueue();
  };

  const handleDismissPending = (tempId: string) => {
    setPending(prev => {
      const target = prev.find(p => p.tempId === tempId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(p => p.tempId !== tempId);
    });
  };

  const handleRemoveUploaded = async (item: UploadedFormImage) => {
    if (removingIds.has(item.media_id)) return;
    setRemovingIds(prev => new Set(prev).add(item.media_id));
    try {
      if (item.claim_token) {
        await publicFormsApi.deleteUploadedImage(formId, item.media_id, item.claim_token);
      }
      const next = valueRef.current.filter(v => v.media_id !== item.media_id);
      valueRef.current = next;
      onChange(next);
    } catch (err) {
      // If the staged asset already expired (404), drop it locally so the user isn't stuck
      const status = (err as any)?.response?.status;
      if (status === 404) {
        const next = valueRef.current.filter(v => v.media_id !== item.media_id);
        valueRef.current = next;
        onChange(next);
      } else {
        toast.error(getUserErrorMessage(err, 'Could not remove image.'));
      }
    } finally {
      setRemovingIds(prev => {
        const next = new Set(prev);
        next.delete(item.media_id);
        return next;
      });
    }
  };

  const totalCount = value.length + pending.filter(p => p.status === 'uploading').length;
  const canAddMore = !disabled && !isPreview && totalCount < maxFiles;

  return (
    <div
      id={`field-${field.id}`}
      className={`pf-img-upload ${error ? 'pf-img-upload--error' : ''}`}
      aria-describedby={errorId}
    >
      {canAddMore && (
        <div
          role="button"
          tabIndex={0}
          className={`pf-img-dropzone ${isDragging ? 'pf-img-dropzone--dragging' : ''}`}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files) enqueueFiles(e.dataTransfer.files);
          }}
        >
          <i className="fa-solid fa-cloud-arrow-up pf-img-dropzone__icon" aria-hidden="true" />
          <p className="pf-img-dropzone__title">
            {isDragging ? 'Drop images here' : 'Click to upload or drag & drop'}
          </p>
          <p className="pf-img-dropzone__meta">
            JPEG, PNG, WebP, GIF, AVIF or HEIC · Up to {maxFiles} {maxFiles === 1 ? 'image' : 'images'} · Max {maxSizeMb} MB each
          </p>
        </div>
      )}

      {isPreview && (
        <div className="pf-img-dropzone pf-img-dropzone--preview">
          <i className="fa-solid fa-eye pf-img-dropzone__icon" aria-hidden="true" />
          <p className="pf-img-dropzone__title">Preview mode — image uploads are disabled</p>
          <p className="pf-img-dropzone__meta">
            Up to {maxFiles} {maxFiles === 1 ? 'image' : 'images'} · Max {maxSizeMb} MB each
          </p>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept={ALLOWED_IMAGE_ACCEPT}
        multiple={maxFiles > 1}
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) enqueueFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {(value.length > 0 || pending.length > 0) && (
        <div className="pf-img-list">
          {value.map((item) => {
            const isRemoving = removingIds.has(item.media_id);
            return (
              <div key={item.media_id} className="pf-img-item">
                <img
                  src={item.thumbnail_url || item.url}
                  alt={item.filename}
                  className="pf-img-item__thumb"
                />
                <div className="pf-img-item__info">
                  <span className="pf-img-item__name" title={item.filename}>
                    {item.filename}
                  </span>
                  <span className="pf-img-item__size">
                    {formatFileSize(item.size_bytes)}
                    {item.width > 0 && item.height > 0 ? ` · ${item.width}×${item.height}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="pf-img-item__remove"
                  onClick={() => handleRemoveUploaded(item)}
                  disabled={disabled || isRemoving}
                  aria-label={`Remove ${item.filename}`}
                  title="Remove image"
                >
                  <i className={`fa-solid ${isRemoving ? 'fa-spinner fa-spin' : 'fa-xmark'}`} />
                </button>
              </div>
            );
          })}

          {pending.map((item) => (
            <div
              key={item.tempId}
              className={`pf-img-item ${item.status === 'error' ? 'pf-img-item--error' : ''}`}
            >
              <img src={item.previewUrl} alt={item.filename} className="pf-img-item__thumb" />
              <div className="pf-img-item__info">
                <span className="pf-img-item__name" title={item.filename}>
                  {item.filename}
                </span>
                {item.status === 'uploading' ? (
                  <>
                    <div className="pf-img-progress">
                      <div className="pf-img-progress__fill" style={{ width: `${item.progress}%` }} />
                    </div>
                    <span className="pf-img-item__size">Uploading… {item.progress}%</span>
                  </>
                ) : (
                  <span className="pf-img-item__err-text">{item.errorMsg}</span>
                )}
              </div>
              <div className="pf-img-item__actions">
                {item.status === 'error' && (
                  <button
                    type="button"
                    className="pf-img-item__retry"
                    onClick={() => handleRetry(item)}
                    aria-label={`Retry uploading ${item.filename}`}
                    title="Retry upload"
                  >
                    <i className="fa-solid fa-rotate-right" />
                  </button>
                )}
                <button
                  type="button"
                  className="pf-img-item__remove"
                  onClick={() => handleDismissPending(item.tempId)}
                  aria-label={`Dismiss ${item.filename}`}
                  title="Remove"
                >
                  <i className="fa-solid fa-xmark" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
