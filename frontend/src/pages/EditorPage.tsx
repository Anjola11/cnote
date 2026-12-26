import { useState, useRef, useCallback, useEffect } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { get, del } from 'idb-keyval';
import { formatDistanceToNow } from 'date-fns';
import Navbar from '../components/layout/Navbar';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import CnoteLoader from '../components/ui/CnoteLoader';
import Toolbar from '../components/editor/Toolbar';
import RichEditor from '../components/editor/RichEditor';
import Switch from '../components/ui/Switch';
import SaveStatusIndicator from '../components/editor/SaveStatus';
import OfflineBanner from '../components/editor/OfflineBanner';
import {
  useNote,
  usePatchNote,
  useUpdateNoteCategory,
  useDeleteNote,
  useShareNote,
} from '../hooks/useNotes';
import { useAutoSave, type LocalNoteDraft } from '../hooks/useAutoSave';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useLoader } from '../context/LoaderContext';
import { useThemeContext } from '../context/ThemeContext';
import { adaptEditorColors } from '../utils/colorAdaptation';
import toast from 'react-hot-toast';
import { CATEGORY_OPTIONS, type SaveStatus, type Category } from '../types';
import type { Editor } from '@tiptap/react';
import './EditorPage.css';

// Wrapper keyed by note ID so switching notes cleanly resets all editor & auto-save state
export default function EditorPage() {
  const { id } = useParams<{ id: string }>();
  if (!id) return null;
  return <EditorPageInner key={id} id={id} />;
}

function EditorPageInner({ id }: { id: string }) {
  const { data: note, isLoading, isError, refetch } = useNote(id);
  const { mutate: mutatePatchNote } = usePatchNote();
  const updateCategory = useUpdateNoteCategory();
  const deleteNote = useDeleteNote();
  const { setIsLoading } = useLoader();

  const [title, setTitle] = useState('');
  const [content, setContent] = useState<object | null>(null);
  const [initialContent, setInitialContent] = useState<object | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const [isEditing, setIsEditing] = useState(() => location.state?.isNew === true);
  const [editorInstance, setEditorInstance] = useState<Editor | null>(null);
  const titleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTitleRef = useRef<string | null>(null);
  const titleInitialized = useRef(false);
  const isDeletingRef = useRef(false);

  const isOnline = useOnlineStatus();
  const isConflict = saveStatus === 'conflict';
  const showBanner = isEditing && (isConflict || !isOnline || saveStatus === 'circuit-open');
  const wasOnlineRef = useRef(isOnline);

  const { isDark } = useThemeContext();
  const colorAdaptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (note && !titleInitialized.current) {
      setTitle(note.title || '');
      titleInitialized.current = true;

      get<LocalNoteDraft | object>(`note-${id}`)
        .then((stored) => {
          if (!stored) {
            setInitialContent(note.content);
            return;
          }

          const isVersioned =
            typeof stored === 'object' &&
            'content' in stored &&
            'version' in stored &&
            typeof (stored as LocalNoteDraft).version === 'number';

          if (!isVersioned) {
            del(`note-${id}`).catch(() => {});
            setInitialContent(note.content);
            return;
          }

          const draft = stored as LocalNoteDraft;
          const serverVersion = note.version ?? 0;
          if (draft.version >= serverVersion && JSON.stringify(draft.content) !== JSON.stringify(note.content)) {
            setInitialContent(draft.content);
            setContent(draft.content);
          } else {
            del(`note-${id}`).catch(() => {});
            setInitialContent(note.content);
          }
        })
        .catch(() => {
          setInitialContent(note.content);
        });
    }
  }, [note, id]);

  useEffect(() => {
    if ((!isLoading && note && initialContent) || isError) {
      setIsLoading(false);
    }
  }, [isLoading, note, initialContent, isError, setIsLoading]);

  useEffect(() => {
    return () => {
      setIsLoading(false);
    };
  }, [setIsLoading]);

  const { retry, cancelPending } = useAutoSave(id, content, setSaveStatus, isEditing, note?.version);

  const flushPendingTitle = useCallback(() => {
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    if (isDeletingRef.current) {
      pendingTitleRef.current = null;
      return;
    }
    if (pendingTitleRef.current !== null) {
      const nextTitle = pendingTitleRef.current;
      pendingTitleRef.current = null;
      mutatePatchNote({ id, data: { title: nextTitle } as any });
    }
  }, [id, mutatePatchNote]);

  const handleTitleChange = useCallback(
    (newTitle: string) => {
      if (!isEditing) return;
      setTitle(newTitle);
      pendingTitleRef.current = newTitle;
      if (titleTimerRef.current) clearTimeout(titleTimerRef.current);
      titleTimerRef.current = setTimeout(() => {
        pendingTitleRef.current = null;
        if (!isDeletingRef.current) {
          mutatePatchNote({ id, data: { title: newTitle } as any });
        }
      }, 800);
    },
    [id, mutatePatchNote, isEditing]
  );

  useEffect(() => {
    return () => {
      flushPendingTitle();
    };
  }, [flushPendingTitle]);

  const handleEditorReady = useCallback((editor: Editor) => {
    setEditorInstance(editor);
  }, []);

  useEffect(() => {
    if (isOnline && !wasOnlineRef.current && isEditing && !isConflict) {
      toast.success('Back online — syncing changes.', { duration: 3000, id: 'connectivity' });
      retry();
    }
    wasOnlineRef.current = isOnline;
  }, [isOnline, isEditing, isConflict, retry]);

  useEffect(() => {
    if (editorInstance) {
      adaptEditorColors(editorInstance.view.dom, isDark);
    }
  }, [isDark, editorInstance]);

  useEffect(() => {
    if (!editorInstance || !isDark) return;
    colorAdaptTimerRef.current = setTimeout(() => {
      adaptEditorColors(editorInstance.view.dom, true);
    }, 200);
    return () => {
      if (colorAdaptTimerRef.current) clearTimeout(colorAdaptTimerRef.current);
    };
  }, [content, editorInstance, isDark]);

  const handleBack = () => {
    flushPendingTitle();
    if (window.history.length > 2) {
      navigate(-1);
    } else {
      navigate('/feed');
    }
  };

  const handleDelete = () => {
    isDeletingRef.current = true;
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    pendingTitleRef.current = null;
    cancelPending();
    setShowDeleteModal(false);
    deleteNote.mutate(id);
  };

  const handleCopyLocalText = async () => {
    const text = editorInstance?.getText() || '';
    if (!text.trim()) {
      toast('Nothing to copy');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied your text to clipboard');
    } catch {
      toast.error('Could not copy text');
    }
  };

  const shareNote = useShareNote();

  const handleShareToggle = async (isPublic: boolean) => {
    try {
      await shareNote.mutateAsync({ id, is_public: isPublic });
      toast.success(isPublic ? 'Note is now public' : 'Note is now private');
    } catch {
      toast.error('Failed to update share settings.');
    }
  };

  const copyShareLink = async () => {
    if (!note?.share_token) return;
    const link = `${window.location.origin}/public/note/${note.share_token}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedLink(true);
      toast.success('Link copied to clipboard');
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      toast.error('Could not copy link');
    }
  };

  if (isError) {
    return (
      <div className="editor-page">
        <Navbar isEditor />
        <main className="editor-page__main" style={{ textAlign: 'center', paddingTop: '96px' }}>
          <h1 className="editor-page__title" style={{ marginBottom: '12px' }}>Unable to load note</h1>
          <p style={{ color: 'var(--text-secondary)', marginBottom: '24px' }}>
            This note may have been removed or could not be reached.
          </p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
            <Button variant="ghost" onClick={() => navigate('/feed')}>Back to notes</Button>
            <Button variant="primary" onClick={() => refetch()}>Retry</Button>
          </div>
        </main>
      </div>
    );
  }

  if (isLoading || !note || !initialContent) {
    return <CnoteLoader message="Loading note..." />;
  }

  const lastSaved = formatDistanceToNow(new Date(note.updated_at), { addSuffix: true });
  const liveWordCount = editorInstance
    ? (() => {
        const txt = editorInstance.getText().trim();
        return txt ? txt.split(/\s+/).length : 0;
      })()
    : (note.word_count ?? 0);
  const readTime = Math.max(1, Math.ceil(liveWordCount / 200));

  return (
    <div className="editor-page">
      <Navbar isEditor />

      <div className="editor-page__actions">
        <Button
          variant="ghost"
          size="sm"
          icon="fa-solid fa-arrow-left"
          onClick={handleBack}
          aria-label="Go back"
        />
        <div className="editor-page__actions-right">
          {isEditing && <SaveStatusIndicator status={saveStatus} onRetry={retry} />}
          {!isEditing ? (
            <Button
              variant="secondary"
              size="sm"
              icon="fa-solid fa-pen"
              onClick={() => setIsEditing(true)}
            >
              Edit note
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              icon="fa-solid fa-check"
              onClick={() => {
                flushPendingTitle();
                setIsEditing(false);
              }}
            >
              Done
            </Button>
          )}

          <Button
            variant="ghost"
            size="sm"
            icon="fa-solid fa-share-nodes"
            onClick={() => setShowShareModal(true)}
            aria-label="Share note"
          />
          <Button
            variant="ghost"
            size="sm"
            icon="fa-solid fa-trash"
            className="editor-page__delete"
            loading={deleteNote.isPending}
            disabled={deleteNote.isPending}
            onClickCapture={(e) => {
              e.stopPropagation();
              setShowDeleteModal(true);
            }}
            aria-label="Delete entry"
          />
        </div>
      </div>

      <main className={`editor-page__main ${!isEditing ? 'editor-page__main--read-only' : ''}`}>
        <input
          type="text"
          className="editor-page__title"
          value={title}
          onChange={e => handleTitleChange(e.target.value)}
          onBlur={flushPendingTitle}
          placeholder="Untitled"
          readOnly={!isEditing || isConflict}
        />

        <div className="editor-page__meta">
          {isEditing ? (
            <select
              className="editor-page__category-select"
              aria-label="Note category"
              value={note.category}
              disabled={updateCategory.isPending}
              onChange={(e) =>
                updateCategory.mutate({ id, category: e.target.value as Category })
              }
            >
              {CATEGORY_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.title}
                </option>
              ))}
            </select>
          ) : (
            <Badge category={note.category as Category} />
          )}
          <span className="editor-page__meta-dot">·</span>
          <span className="editor-page__meta-saved">
            {liveWordCount} word{liveWordCount !== 1 ? 's' : ''} · {readTime} min read
          </span>
          <span className="editor-page__meta-dot">·</span>
          <span className="editor-page__meta-saved">Saved {lastSaved}</span>
        </div>

        {isEditing && (
          <Toolbar
            editor={editorInstance}
            noteId={id}
            disabled={isConflict}
          />
        )}

        <RichEditor
          content={initialContent}
          onUpdate={setContent}
          onEditorReady={handleEditorReady}
          editable={isEditing && !isConflict}
        />
      </main>

      {showBanner && (
        <OfflineBanner
          mode={isConflict ? 'conflict' : 'offline'}
          onRetry={retry}
          onReload={() => window.location.reload()}
          onCopyText={handleCopyLocalText}
        />
      )}

      <Modal
        isOpen={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        title="Move note to bin?"
      >
        <p className="editor-page__delete-modal-text">
          You can restore this note from the bin within 30 days.
        </p>
        <div className="editor-page__delete-modal-actions">
          <Button variant="ghost" size="md" type="button" onClick={() => setShowDeleteModal(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="md"
            type="button"
            onClick={handleDelete}
            loading={deleteNote.isPending}
          >
            Move to bin
          </Button>
        </div>
      </Modal>

      <Modal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        title="Share this note"
      >
        <div className="editor-page__share-modal">
          <p className="editor-page__share-modal-text">
            Making this note public creates an unlisted link anyone can use to read it.
            Shared notes are hidden from search engines and remain read-only.
          </p>

          <div className="editor-page__share-toggle-container">
            <Switch
              checked={note.is_public}
              onChange={handleShareToggle}
              disabled={shareNote.isPending}
              label={note.is_public ? 'Public access' : 'Private access'}
              id="share-toggle"
            />
          </div>

          {note.is_public && (
            <p className="editor-page__share-warning">
              <i className="fa-solid fa-circle-info" /> Turning off public access will immediately break any previously shared link.
            </p>
          )}

          {note.is_public && note.share_token && (
            <div className="editor-page__share-link-section">
              <label className="editor-page__share-link-label" htmlFor="share-link-input">Public link</label>
              <div className="editor-page__share-link-group">
                <input
                  id="share-link-input"
                  type="text"
                  readOnly
                  className="editor-page__share-link-input"
                  value={`${window.location.origin}/public/note/${note.share_token}`}
                />
                <Button variant="primary" size="sm" onClick={copyShareLink}>
                  <i className={`fa-solid ${copiedLink ? 'fa-check' : 'fa-copy'}`} style={{ marginRight: '6px' }} />
                  {copiedLink ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>
          )}

          <div className="editor-page__share-modal-footer">
            <Button variant="ghost" size="md" onClick={() => setShowShareModal(false)}>Close</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
