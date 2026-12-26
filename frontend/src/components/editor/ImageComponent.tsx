import { NodeViewWrapper } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { useState, useCallback, useEffect, useRef } from 'react';
import { fileApi, notesApi, getUserErrorMessage } from '../../services/api';
import ConfirmModal from '../ui/ConfirmModal';
import toast from 'react-hot-toast';
import './ImageComponent.css';

// Global map to hold files during optimistic upload
export const pendingImageFiles = new Map<string, File>();

export default function ImageComponent({ node, updateAttributes, editor, deleteNode }: NodeViewProps) {
  const { src, width, height, status, alt, publicId } = node.attrs;
  const [isResizing, setIsResizing] = useState(false);
  const [currentWidth, setCurrentWidth] = useState(width);
  const [uploadStatus, setUploadStatus] = useState<'uploading' | 'error' | 'success'>(status);
  const [progress, setProgress] = useState(0);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (src?.startsWith('blob:')) {
        pendingImageFiles.delete(src);
        URL.revokeObjectURL(src);
      }
    };
  }, [src]);

  useEffect(() => {
    if (uploadStatus === 'uploading' && src?.startsWith('blob:')) {
      const file = pendingImageFiles.get(src);
      if (file) {
        performUpload(file);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getNoteId = () => window.location.pathname.match(/\/editor\/([^/]+)/)?.[1];

  const performUpload = async (file: File) => {
    const noteId = getNoteId();
    if (!noteId) {
      if (mountedRef.current) setUploadStatus('error');
      return;
    }

    try {
      setProgress(5);
      const res = await fileApi.uploadNoteImage(noteId, file, (pct) => {
        if (mountedRef.current) setProgress(pct);
      });
      const permanentUrl = res.data.url;
      const uploadedPublicId = res.data.public_id || null;
      const oldBlob = src;

      pendingImageFiles.delete(oldBlob);
      if (mountedRef.current) {
        updateAttributes({
          src: permanentUrl,
          publicId: uploadedPublicId,
          status: 'success',
        });
        setUploadStatus('success');
        setProgress(100);
      }
      if (oldBlob?.startsWith('blob:')) {
        URL.revokeObjectURL(oldBlob);
      }
    } catch (err: any) {
      if (mountedRef.current) {
        setUploadStatus('error');
        updateAttributes({ status: 'error' });
      }
      toast.error(getUserErrorMessage(err, 'Image upload failed.'));
    }
  };

  const handleRetry = () => {
    const file = pendingImageFiles.get(src);
    if (file) {
      setProgress(0);
      setUploadStatus('uploading');
      updateAttributes({ status: 'uploading' });
      performUpload(file);
    } else {
      toast.error('Source file lost. Please re-upload.');
    }
  };

  const handleConfirmDelete = () => {
    setShowDeleteConfirm(false);
    const noteId = getNoteId();
    const idToRemove = publicId;
    deleteNode();
    if (noteId && idToRemove) {
      notesApi.deleteMedia(noteId, idToRemove).catch(() => {});
    }
  };

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsResizing(true);

    const initialWidth = containerRef.current?.offsetWidth || 0;
    resizeRef.current = {
      startX: e.clientX,
      startWidth: initialWidth,
      pointerId: e.pointerId,
    };
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeRef.current || resizeRef.current.pointerId !== e.pointerId) return;
    const deltaX = e.clientX - resizeRef.current.startX;
    const newWidth = Math.max(100, resizeRef.current.startWidth + deltaX);
    setCurrentWidth(`${newWidth}px`);
  }, []);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!resizeRef.current || resizeRef.current.pointerId !== e.pointerId) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setIsResizing(false);
      if (containerRef.current) {
        updateAttributes({
          width: `${containerRef.current.offsetWidth}px`,
        });
      }
      resizeRef.current = null;
    },
    [updateAttributes]
  );

  return (
    <NodeViewWrapper className="image-node-view">
      <div
        ref={containerRef}
        className={`image-container ${isResizing ? 'image-container--resizing' : ''} ${uploadStatus === 'error' ? 'image-container--error' : ''}`}
        style={{ width: currentWidth, height: height }}
      >
        <img src={src} alt={alt || ''} className="image-node-view__img" />

        {uploadStatus === 'uploading' && (
          <div className="image-node-view__loader" aria-live="polite">
            <i className="fa-solid fa-circle-notch fa-spin" />
            <div
              style={{
                width: '64%',
                maxWidth: 180,
                height: 4,
                borderRadius: 999,
                background: 'rgba(255,255,255,0.28)',
                overflow: 'hidden',
                marginTop: 8,
              }}
            >
              <div
                style={{
                  width: `${progress}%`,
                  height: '100%',
                  background: '#ffffff',
                  transition: 'width 0.15s ease',
                }}
              />
            </div>
          </div>
        )}

        {uploadStatus === 'error' && (
          <div className="image-node-view__error-overlay" onClick={handleRetry}>
            <i className="fa-solid fa-rotate-right" />
            <span>Retry upload</span>
          </div>
        )}

        {editor.isEditable && (
          <button
            className="image-node-view__delete-btn"
            onClick={() => setShowDeleteConfirm(true)}
            title="Delete image"
            aria-label="Delete image"
            type="button"
          >
            <i className="fa-solid fa-trash-can" />
          </button>
        )}

        {editor.isEditable && (
          <div
            className="image-node-view__resize-handle"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          />
        )}
      </div>

      <ConfirmModal
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleConfirmDelete}
        title="Delete image?"
        message="This removes the image from your note and frees up your storage quota."
        confirmText="Delete"
        type="danger"
      />
    </NodeViewWrapper>
  );
}
