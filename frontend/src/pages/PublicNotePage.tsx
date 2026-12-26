import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { EditorContent, useEditor } from '@tiptap/react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { publicApi } from '../services/api';
import { createEditorExtensions } from '../components/editor/editorExtensions';
import CnoteLoader from '../components/ui/CnoteLoader';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import PublicNavbar from '../components/layout/PublicNavbar';
import Logo from '../components/ui/Logo';
import SEO from '../components/common/SEO';
import { useThemeContext } from '../context/ThemeContext';
import { adaptEditorColors } from '../utils/colorAdaptation';
import type { Category } from '../types';
import '../components/editor/RichEditor.css';
import './PublicNotePage.css';

export default function PublicNotePage() {
  const { shareToken } = useParams<{ shareToken: string }>();
  const [copied, setCopied] = useState(false);

  const { data: note, isLoading, error, refetch } = useQuery({
    queryKey: ['publicNote', shareToken],
    queryFn: () => publicApi.getNote(shareToken!),
    enabled: !!shareToken,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const editor = useEditor({
    extensions: createEditorExtensions({ editable: false }),
    content: note?.content,
    editable: false,
    editorProps: {
      attributes: {
        class: 'rich-editor__prose',
        spellcheck: 'false',
      },
      handleClick(_view, _pos, event) {
        const target = (event.target as HTMLElement).closest('a');
        if (!target) return false;
        const href = target.getAttribute('href');
        if (!href) return false;
        event.preventDefault();
        if (href.startsWith('#')) {
          const el = document.getElementById(href.slice(1));
          el?.scrollIntoView({ behavior: 'smooth' });
        } else {
          window.open(href, '_blank', 'noopener,noreferrer');
        }
        return true;
      },
    },
  });

  const { isDark } = useThemeContext();

  useEffect(() => {
    if (editor && !editor.isDestroyed && note?.content) {
      editor.commands.setContent(note.content);
      requestAnimationFrame(() => {
        if (!editor.isDestroyed) {
          adaptEditorColors(editor.view.dom, isDark);
        }
      });
    }
  }, [editor, note?.content, isDark]);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      toast.success('Link copied');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy link');
    }
  };

  if (isLoading) {
    return <CnoteLoader message="Loading note..." />;
  }

  if (error || !note) {
    const status = (error as any)?.response?.status;
    const isNotFound = status === 404;
    const isRateLimited = status === 429;
    return (
      <div className="public-note__error">
        <Logo className="public-note__error-logo" />
        <h2>{isNotFound ? 'Note not found' : isRateLimited ? 'Too many requests' : 'Could not load note'}</h2>
        <p>
          {isNotFound
            ? 'This note may have been deleted, made private, or the link is incorrect.'
            : isRateLimited
              ? 'Too many people are opening this note right now. Please wait a moment and try again.'
              : 'Something went wrong while loading this note. Please check your connection.'}
        </p>
        <div className="public-note__error-actions">
          {!isNotFound && (
            <Button variant="secondary" icon="fa-solid fa-rotate-right" onClick={() => refetch()}>
              Try again
            </Button>
          )}
          <Link to="/" className="public-note__home-link">Return Home</Link>
        </div>
      </div>
    );
  }

  const dateStr = format(new Date(note.created_at), 'MMM d, yyyy');
  const readTime = Math.max(1, Math.ceil((note.word_count || 0) / 200));
  const authorName = note.display_name?.trim() || 'Cnote Author';
  const initials = authorName
    .split(' ')
    .map((n: string) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
  const avatarUrl = note.avatar_url?.replace(/^http:\/\//, 'https://');

  return (
    <div className="public-note-page">
      <SEO
        title={note.title || 'Untitled Note'}
        description={note.content_text || 'A shared note on Cnote.'}
        url={`${window.location.origin}/public/note/${shareToken}`}
        noindex={true}
      />
      <PublicNavbar />

      <main className="public-note__main">
        <article className="public-note__article">
          <div className="public-note__top-row">
            <Badge category={note.category as Category} />
            <button type="button" className="public-note__copy-btn" onClick={handleCopyLink}>
              <i className={`fa-solid ${copied ? 'fa-check' : 'fa-link'}`} />
              <span>{copied ? 'Copied' : 'Copy link'}</span>
            </button>
          </div>

          <h1 className="public-note__title">{note.title || 'Untitled'}</h1>

          <div className="public-note__author-meta">
            <div className="public-note__avatar">
              {avatarUrl ? (
                <img src={avatarUrl} alt={authorName} />
              ) : (
                <span>{initials}</span>
              )}
            </div>
            <div className="public-note__author-info">
              <span className="public-note__author-name">{authorName}</span>
              <div className="public-note__date-read">
                <span>{readTime} min read</span>
                <span className="public-note__dot">·</span>
                <span>{dateStr}</span>
              </div>
            </div>
          </div>

          <div className="public-note__content rich-editor">
            <EditorContent editor={editor} />
          </div>
        </article>
      </main>
    </div>
  );
}
