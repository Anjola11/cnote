import './OfflineBanner.css';

interface OfflineBannerProps {
  mode?: 'offline' | 'conflict';
  onRetry?: () => void;
  onReload?: () => void;
  onCopyText?: () => void;
}

export default function OfflineBanner({
  mode = 'offline',
  onRetry,
  onReload,
  onCopyText,
}: OfflineBannerProps) {
  const isConflict = mode === 'conflict';

  return (
    <div
      className={`offline-banner ${isConflict ? 'offline-banner--conflict' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="offline-banner__content">
        <i
          className={`fa-solid ${isConflict ? 'fa-code-branch' : 'fa-wifi'} offline-banner__icon`}
          aria-hidden="true"
        />
        <span className="offline-banner__message">
          {isConflict
            ? 'This note was updated elsewhere. Reload to avoid overwriting newer edits.'
            : "You're offline — edits are saved locally and will sync when you reconnect."}
        </span>
        <div className="offline-banner__actions">
          {!isConflict && onRetry && (
            <button type="button" className="offline-banner__btn" onClick={onRetry}>
              Retry
            </button>
          )}
          {isConflict && onCopyText && (
            <button type="button" className="offline-banner__btn" onClick={onCopyText}>
              Copy my text
            </button>
          )}
          {isConflict && onReload && (
            <button
              type="button"
              className="offline-banner__btn offline-banner__btn--primary"
              onClick={onReload}
            >
              Reload latest
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
