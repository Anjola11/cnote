import { useRef, useEffect } from 'react';
import { gsap } from 'gsap';
import clsx from 'clsx';
import type { SaveStatus } from '../../types';
import './SaveStatus.css';

interface SaveStatusProps {
  status: SaveStatus;
  onRetry?: () => void;
}

const STATUS_CONFIG: Record<SaveStatus, { icon: string; label: string; className: string }> = {
  idle: { icon: '', label: '', className: '' },
  unsaved: { icon: '', label: 'Unsaved', className: 'save-status--unsaved' },
  'saved-locally': { icon: '', label: 'Saved locally', className: 'save-status--saved-locally' },
  saving: { icon: 'fa-solid fa-spinner fa-spin', label: 'Saving…', className: 'save-status--saving' },
  saved: { icon: 'fa-solid fa-check-circle', label: 'Synced', className: 'save-status--saved' },
  degraded: { icon: '', label: 'Retrying…', className: 'save-status--degraded' },
  'circuit-open': { icon: 'fa-solid fa-triangle-exclamation', label: 'Save paused', className: 'save-status--error' },
  conflict: { icon: 'fa-solid fa-code-branch', label: 'Conflict', className: 'save-status--error' },
  error: { icon: 'fa-solid fa-triangle-exclamation', label: 'Save failed', className: 'save-status--error' },
};

export default function SaveStatusIndicator({ status, onRetry }: SaveStatusProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (status !== 'idle' && ref.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      gsap.fromTo(ref.current, { opacity: 0, x: 6 }, { opacity: 1, x: 0, duration: 0.2 });
    }
  }, [status]);

  if (status === 'idle') return null;

  const config = STATUS_CONFIG[status];
  const canRetry = Boolean(onRetry && (status === 'circuit-open' || status === 'error'));

  return (
    <div ref={ref} role="status" aria-live="polite" className={clsx('save-status', config.className)}>
      {(status === 'unsaved' || status === 'degraded' || status === 'saved-locally') && (
        <span className="save-status__dot pulse-dot" />
      )}
      {config.icon && <i className={config.icon} />}
      <span>{config.label}</span>
      {canRetry && (
        <button
          type="button"
          onClick={onRetry}
          style={{
            marginLeft: 6,
            background: 'none',
            border: 'none',
            color: 'var(--accent)',
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
            padding: 0,
            textDecoration: 'underline',
          }}
        >
          Retry
        </button>
      )}
    </div>
  );
}
