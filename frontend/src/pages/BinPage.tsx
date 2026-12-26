import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, differenceInCalendarDays } from 'date-fns';
import Navbar from '../components/layout/Navbar';
import CnoteLoader from '../components/ui/CnoteLoader';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import ConfirmModal from '../components/ui/ConfirmModal';
import LoadMoreTrigger from '../components/ui/LoadMoreTrigger';
import {
  useRestoreNote,
  useInfiniteDeletedNotes,
  usePermanentDeleteNote,
  useEmptyNotesBin,
} from '../hooks/useNotes';
import { useInfiniteDeletedForms, useRestoreForm } from '../hooks/useForms';
import type { NoteListItem } from '../types';
import DesktopSidebar from '../components/layout/DesktopSidebar';
import './BinPage.css';

function dedupeById<T extends { id: string }>(pages?: T[][]): T[] {
  if (!pages) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const page of pages) {
    for (const item of page) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        out.push(item);
      }
    }
  }
  return out;
}

function getDaysRemaining(deletedAt?: string): string | null {
  if (!deletedAt) return null;
  try {
    const daysElapsed = Math.max(0, differenceInCalendarDays(new Date(), new Date(deletedAt)));
    const remaining = Math.max(0, 30 - daysElapsed);
    if (remaining === 0) return 'Deletes soon';
    return `Deletes in ${remaining} day${remaining !== 1 ? 's' : ''}`;
  } catch {
    return null;
  }
}

export default function BinPage() {
  const navigate = useNavigate();
  const [previewNote, setPreviewNote] = useState<NoteListItem | null>(null);
  const [noteToPurge, setNoteToPurge] = useState<NoteListItem | null>(null);
  const [showEmptyConfirm, setShowEmptyConfirm] = useState(false);

  const {
    data: notePages,
    isLoading: notesLoading,
    isError: notesError,
    refetch: refetchNotes,
    hasNextPage: hasMoreNotes,
    isFetchingNextPage: loadingMoreNotes,
    fetchNextPage: fetchMoreNotes,
  } = useInfiniteDeletedNotes();
  const {
    data: formPages,
    isLoading: formsLoading,
    isError: formsError,
    refetch: refetchForms,
    hasNextPage: hasMoreForms,
    isFetchingNextPage: loadingMoreForms,
    fetchNextPage: fetchMoreForms,
  } = useInfiniteDeletedForms();

  const restoreNote = useRestoreNote();
  const restoreForm = useRestoreForm();
  const permanentDelete = usePermanentDeleteNote();
  const emptyBin = useEmptyNotesBin();

  const deletedNotes = useMemo(() => dedupeById(notePages?.pages), [notePages]);
  const deletedForms = useMemo(() => dedupeById(formPages?.pages), [formPages]);

  if (notesLoading || formsLoading) {
    return <CnoteLoader />;
  }

  const hasError = notesError || formsError;
  const isEmpty = deletedNotes.length === 0 && deletedForms.length === 0;

  return (
    <div className="bin-page">
      <Navbar hideOnDesktop />
      <DesktopSidebar />
      <main className="bin-main">
        <div className="mobile-back-container">
          <Button
            variant="ghost"
            size="sm"
            icon="fa-solid fa-arrow-left"
            onClick={() => navigate('/feed')}
          >
            Back
          </Button>
        </div>

        <header className="bin-page__header">
          <div>
            <h1>Recently deleted</h1>
            <p>Deleted notes are purged automatically after 30 days. You can restore notes and forms or delete notes permanently.</p>
          </div>
          {deletedNotes.length > 0 && (
            <Button
              variant="danger"
              size="sm"
              icon="fa-solid fa-trash-can"
              onClick={() => setShowEmptyConfirm(true)}
            >
              Empty notes bin
            </Button>
          )}
        </header>

        {hasError ? (
          <div className="bin-page__empty">
            <i className="fa-solid fa-circle-exclamation" />
            <p>Could not load items in your bin.</p>
            <Button
              variant="secondary"
              size="sm"
              icon="fa-solid fa-rotate-right"
              onClick={() => {
                if (notesError) refetchNotes();
                if (formsError) refetchForms();
              }}
            >
              Retry
            </Button>
          </div>
        ) : isEmpty ? (
          <div className="bin-page__list">
            <div className="bin-page__empty">
              <i className="fa-solid fa-trash-can-arrow-up" />
              <p>Your bin is empty.</p>
            </div>
          </div>
        ) : (
          <div className="bin-page__list">
            {deletedNotes.length > 0 && (
              <>
                <h2 className="bin-page__section-title">Notes ({deletedNotes.length})</h2>
                {deletedNotes.map((note: NoteListItem) => {
                  const countdown = getDaysRemaining(note.deleted_at);
                  const deletedLabel = note.deleted_at
                    ? format(new Date(note.deleted_at), 'MMM d, yyyy')
                    : null;
                  const isRestoringThis = restoreNote.isPending && restoreNote.variables === note.id;

                  return (
                    <div key={note.id} className="bin-page__item">
                      <div className="bin-page__item-info">
                        <div className="bin-page__item-top">
                          <h3>{note.title || 'Untitled'}</h3>
                          <Badge category={note.category} />
                        </div>
                        <p>{note.content_text || 'No content'}</p>
                        {(deletedLabel || countdown) && (
                          <div className="bin-page__item-meta">
                            {deletedLabel && <span>Deleted {deletedLabel}</span>}
                            {deletedLabel && countdown && <span>·</span>}
                            {countdown && <span className="bin-page__countdown">{countdown}</span>}
                          </div>
                        )}
                      </div>
                      <div className="bin-page__item-actions">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="fa-regular fa-eye"
                          onClick={() => setPreviewNote(note)}
                        >
                          Preview
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => restoreNote.mutate(note.id)}
                          loading={isRestoringThis}
                          disabled={isRestoringThis}
                          icon="fa-solid fa-rotate-left"
                        >
                          Restore
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          icon="fa-solid fa-trash"
                          aria-label={`Permanently delete ${note.title || 'note'}`}
                          onClick={() => setNoteToPurge(note)}
                        >
                          Delete
                        </Button>
                      </div>
                    </div>
                  );
                })}
                <LoadMoreTrigger
                  hasNextPage={!!hasMoreNotes}
                  isFetchingNextPage={loadingMoreNotes}
                  onLoadMore={() => { fetchMoreNotes(); }}
                  label="Load more notes"
                />
              </>
            )}

            {deletedForms.length > 0 && (
              <>
                <h2 className="bin-page__section-title">Forms ({deletedForms.length})</h2>
                {deletedForms.map((form) => {
                  const isRestoringThis = restoreForm.isPending && restoreForm.variables === form.id;
                  return (
                    <div key={form.id} className="bin-page__item">
                      <div className="bin-page__item-info">
                        <h3>{form.title || 'Untitled form'}</h3>
                        <p>Form</p>
                      </div>
                      <div className="bin-page__item-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => restoreForm.mutate(form.id)}
                          loading={isRestoringThis}
                          disabled={isRestoringThis}
                          icon="fa-solid fa-rotate-left"
                        >
                          Restore
                        </Button>
                      </div>
                    </div>
                  );
                })}
                <LoadMoreTrigger
                  hasNextPage={!!hasMoreForms}
                  isFetchingNextPage={loadingMoreForms}
                  onLoadMore={() => { fetchMoreForms(); }}
                  label="Load more forms"
                />
              </>
            )}
          </div>
        )}
      </main>

      {/* Read-only note preview */}
      <Modal
        isOpen={!!previewNote}
        onClose={() => setPreviewNote(null)}
        title={previewNote?.title || 'Untitled'}
      >
        <div className="bin-page__preview">
          {previewNote && <Badge category={previewNote.category} />}
          <p className="bin-page__preview-text">
            {previewNote?.content_text || 'This note has no text preview.'}
          </p>
          <div className="bin-page__preview-actions">
            <Button variant="ghost" size="sm" onClick={() => setPreviewNote(null)}>
              Close
            </Button>
            {previewNote && (
              <Button
                variant="primary"
                size="sm"
                icon="fa-solid fa-rotate-left"
                onClick={() => {
                  restoreNote.mutate(previewNote.id);
                  setPreviewNote(null);
                }}
              >
                Restore note
              </Button>
            )}
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={!!noteToPurge}
        onClose={() => setNoteToPurge(null)}
        onConfirm={() => {
          if (noteToPurge) {
            permanentDelete.mutate(noteToPurge.id);
            setNoteToPurge(null);
          }
        }}
        title="Delete note forever?"
        message={`"${noteToPurge?.title || 'Untitled'}" and its uploaded images will be permanently removed. This cannot be undone.`}
        confirmText="Delete forever"
        type="danger"
      />

      <ConfirmModal
        isOpen={showEmptyConfirm}
        onClose={() => setShowEmptyConfirm(false)}
        onConfirm={() => {
          emptyBin.mutate();
          setShowEmptyConfirm(false);
        }}
        title="Empty notes bin?"
        message="All deleted notes and their uploaded images will be permanently removed to free up storage. This cannot be undone."
        confirmText="Empty bin"
        type="danger"
      />
    </div>
  );
}
