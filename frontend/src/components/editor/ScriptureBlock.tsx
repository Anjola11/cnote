import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { ScriptureVerse } from '../../types';
import './ScriptureBlock.css';

interface ScriptureBlockProps {
  isOpen: boolean;
  onClose: () => void;
  onInsert: (verse: ScriptureVerse) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
}

const TRANSLATIONS = [
  { value: 'kjv', label: 'KJV' },
  { value: 'web', label: 'WEB' },
  { value: 'asv', label: 'ASV' },
  { value: 'bbe', label: 'BBE' },
];

export default function ScriptureBlock({ isOpen, onClose, onInsert, anchorRef }: ScriptureBlockProps) {
  const [query, setQuery] = useState('');
  const [translation, setTranslation] = useState('kjv');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const [pos, setPos] = useState({ top: 0, left: 0, isMobile: false });
  const abortRef = useRef<AbortController | null>(null);
  const timedOutRef = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const updatePosition = () => {
      if (anchorRef.current) {
        const rect = anchorRef.current.getBoundingClientRect();
        const isMobile = window.innerWidth <= 768;

        const popoverWidth = Math.min(320, window.innerWidth - 24);
        let left = rect.left;
        if (left + popoverWidth > window.innerWidth - 12) {
          left = window.innerWidth - popoverWidth - 12;
        }
        if (left < 12) left = 12;

        setPos({
          top: isMobile ? rect.top - 8 : rect.bottom + 8,
          left,
          isMobile,
        });
      }
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);

    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        anchorRef.current &&
        !anchorRef.current.contains(e.target as Node)
      ) {
        onCloseRef.current();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('resize', updatePosition);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, anchorRef]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!query.trim() || loading) return;

    setLoading(true);
    setError(null);
    timedOutRef.current = false;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = setTimeout(() => {
      timedOutRef.current = true;
      controller.abort();
    }, 8000);

    try {
      const encoded = encodeURIComponent(query.trim());
      const response = await fetch(`https://bible-api.com/${encoded}?translation=${translation}`, {
        signal: controller.signal,
      });

      if (response.status === 404) {
        setError('Verse not found. Check the reference.');
        return;
      }

      if (!response.ok) {
        throw new Error('API error');
      }

      const data = await response.json();

      onInsert({
        reference: data.reference,
        text: data.text.trim(),
        translation: translation.toUpperCase(),
      });

      setQuery('');
      onCloseRef.current();
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        if (timedOutRef.current) {
          setError('Request timed out. Please try again.');
        }
      } else {
        setError('Something went wrong. Try again.');
      }
    } finally {
      clearTimeout(timeoutId);
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={popoverRef}
      className="scripture-popover"
      style={{
        top: pos.top,
        left: pos.left,
        transform: pos.isMobile ? 'translateY(-100%)' : undefined,
      }}
    >
      <form onSubmit={handleSubmit} className="scripture-popover__form">
        <div className="scripture-popover__input-wrapper">
          <i className="fa-solid fa-book-bible scripture-popover__icon" />
          <input
            ref={inputRef}
            type="text"
            placeholder="John 3:16..."
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="scripture-popover__input"
            disabled={loading}
          />
          {loading && <i className="fa-solid fa-circle-notch fa-spin scripture-popover__loader" />}
        </div>

        {error && <div role="alert" className="scripture-popover__error">{error}</div>}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
          <select
            aria-label="Bible translation"
            value={translation}
            onChange={e => setTranslation(e.target.value)}
            disabled={loading}
            style={{
              height: 30,
              padding: '0 8px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border)',
              background: 'var(--bg)',
              color: 'var(--text-primary)',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            {TRANSLATIONS.map(t => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>

          <button
            type="submit"
            disabled={!query.trim() || loading}
            style={{
              height: 30,
              padding: '0 12px',
              borderRadius: 'var(--radius-sm)',
              border: 'none',
              background: 'var(--accent)',
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 500,
              cursor: !query.trim() || loading ? 'not-allowed' : 'pointer',
              opacity: !query.trim() || loading ? 0.55 : 1,
            }}
          >
            Insert
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
}
