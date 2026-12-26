import { useState, useRef, useEffect, useMemo } from 'react';
import { gsap } from 'gsap';
import { isToday, isYesterday, format, parseISO } from 'date-fns';
import Navbar from '../components/layout/Navbar';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import NoteCard from '../components/feed/NoteCard';
import CategoryFilter from '../components/feed/CategoryFilter';
import { useInfiniteNotes, useCreateNote, useDeleteNote } from '../hooks/useNotes';
import LoadMoreTrigger from '../components/ui/LoadMoreTrigger';
import { CATEGORY_OPTIONS } from '../types';
import type { Category, NoteListItem } from '../types';
import DesktopSidebar from '../components/layout/DesktopSidebar';
import CategorySelectModal from '../components/ui/CategorySelectModal';
import { useLoader } from '../context/LoaderContext';
import './FeedPage.css';

export default function FeedPage() {
  const [activeCategory, setActiveCategory] = useState<Category | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sort, setSort] = useState<'updated_at' | 'created_at' | 'title'>('updated_at');
  const [showDeleteModal, setShowDeleteModal] = useState<string | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const {
    data: notesPages,
    isLoading,
    isError,
    isFetching,
    refetch,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = useInfiniteNotes(activeCategory || undefined, {
    q: debouncedSearch,
    sort,
  });

  const createNote = useCreateNote();
  const deleteNote = useDeleteNote();
  const { setIsLoading } = useLoader();

  const cardsRef = useRef<HTMLDivElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);

  const notes = useMemo(() => {
    if (!notesPages?.pages) return undefined;
    const seen = new Set<string>();
    const list: NoteListItem[] = [];
    for (const page of notesPages.pages) {
      for (const note of page.items) {
        if (!seen.has(note.id)) {
          seen.add(note.id);
          list.push(note);
        }
      }
    }
    return list;
  }, [notesPages]);

  const totalCount = notesPages?.pages[0]?.total ?? notes?.length ?? 0;

  const groupedNotes = useMemo(() => {
    const groups: { [label: string]: NoteListItem[] } = {};
    if (!notes) return groups;

    if (sort === 'title') {
      return { 'A – Z': notes };
    }

    notes.forEach(note => {
      const rawDate = sort === 'created_at' ? note.created_at : note.updated_at;
      const date = parseISO(rawDate);
      const label = isToday(date)
        ? 'Today'
        : isYesterday(date)
          ? 'Yesterday'
          : format(date, 'MMMM d, yyyy');

      if (!groups[label]) groups[label] = [];
      groups[label].push(note);
    });

    return groups;
  }, [notes, sort]);

  useEffect(() => {
    if (!cardsRef.current || isLoading) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        cardsRef.current!.children,
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.28, stagger: 0.04, ease: 'power2.out' }
      );
    }, cardsRef);
    return () => ctx.revert();
  }, [activeCategory, isLoading]);

  useEffect(() => {
    if (!fabRef.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const tween = gsap.fromTo(
      fabRef.current,
      { opacity: 0, scale: 0.9 },
      { opacity: 1, scale: 1, duration: 0.25, ease: 'power2.out', delay: 0.2 }
    );
    return () => { tween.kill(); };
  }, []);

  const categoryLabel = activeCategory
    ? CATEGORY_OPTIONS.find(c => c.value === activeCategory)?.title || 'Notes'
    : 'All Notes';

  const countLabel = `${totalCount} ${totalCount === 1 ? 'note' : 'notes'}`;

  const handleDelete = () => {
    if (!showDeleteModal) return;
    const id = showDeleteModal;
    setShowDeleteModal(null);
    deleteNote.mutate(id);
  };

  const handleCreateNote = async (category: Category) => {
    setShowNewModal(false);
    setIsLoading(true);
    try {
      await createNote.mutateAsync(category);
    } catch {
      setIsLoading(false);
    }
  };

  return (
    <div className="feed-page">
      <Navbar hideOnDesktop />
      <DesktopSidebar />

      <main className="feed-main">
        <div className="feed-main__header">
          <div>
            <h1 className="feed-main__title">{categoryLabel}</h1>
            <span className="feed-main__count">{countLabel}</span>
          </div>
          <div className="feed-main__controls">
            <div className="feed-main__search">
              <i className="fa-solid fa-magnifying-glass feed-main__search-icon" />
              <input
                type="search"
                aria-label="Search notes"
                className="feed-main__search-input"
                placeholder="Search notes…"
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
              />
              {searchInput && (
                <button
                  type="button"
                  className="feed-main__search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchInput('')}
                >
                  <i className="fa-solid fa-xmark" />
                </button>
              )}
            </div>
            <select
              className="feed-main__sort"
              aria-label="Sort notes"
              value={sort}
              onChange={e => setSort(e.target.value as 'updated_at' | 'created_at' | 'title')}
            >
              <option value="updated_at">Last updated</option>
              <option value="created_at">Newest created</option>
              <option value="title">Title (A–Z)</option>
            </select>
          </div>
        </div>

        <div className="feed-main__chips">
          <CategoryFilter active={activeCategory} onChange={setActiveCategory} variant="chips" />
        </div>

        {isError && (
          <div className="feed-empty">
            <i className="fa-solid fa-circle-exclamation feed-empty__icon" />
            <h2 className="feed-empty__title">Could not load notes</h2>
            <p className="feed-empty__sub">Please check your connection and try again.</p>
            <Button variant="secondary" icon="fa-solid fa-rotate-right" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        )}

        {!isError && isLoading && !notes && (
          <div className="feed-grid">
            {[1, 2, 3, 4, 5, 6].map(i => (
              <div key={i} className="card feed-skeleton">
                <div className="skeleton feed-skeleton__line feed-skeleton__line--badge" />
                <div className="skeleton feed-skeleton__line feed-skeleton__line--title" />
                <div className="skeleton feed-skeleton__line feed-skeleton__line--body" />
                <div className="skeleton feed-skeleton__line feed-skeleton__line--body-short" />
              </div>
            ))}
          </div>
        )}

        {!isError && notes && notes.length > 0 && (
          <>
            <div
              ref={cardsRef}
              className={`feed-groups ${isFetching && !isFetchingNextPage ? 'feed-groups--fetching' : ''}`}
            >
              {Object.entries(groupedNotes).map(([label, group]) => (
                <div key={label} className="feed-group">
                  <h3 className="feed-group__header">{label}</h3>
                  <div className="feed-grid">
                    {group.map(note => (
                      <NoteCard
                        key={note.id}
                        note={note}
                        onDelete={(id) => setShowDeleteModal(id)}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <LoadMoreTrigger
              hasNextPage={!!hasNextPage}
              isFetchingNextPage={isFetchingNextPage}
              onLoadMore={() => { fetchNextPage(); }}
              label="Load more notes"
            />
          </>
        )}

        {!isError && !isLoading && notes && notes.length === 0 && (
          <div className="feed-empty">
            <i className="fa-solid fa-book-open feed-empty__icon" />
            <h2 className="feed-empty__title">
              {debouncedSearch ? 'No matching notes' : 'Nothing here yet'}
            </h2>
            <p className="feed-empty__sub">
              {debouncedSearch
                ? `No notes matched "${debouncedSearch}".`
                : 'Start writing your first note.'}
            </p>
            {debouncedSearch ? (
              <Button variant="secondary" onClick={() => setSearchInput('')}>
                Clear search
              </Button>
            ) : (
              <Button variant="primary" icon="fa-solid fa-plus" onClick={() => setShowNewModal(true)}>
                New note
              </Button>
            )}
          </div>
        )}
      </main>

      <button
        ref={fabRef}
        className="feed-fab"
        onClick={() => setShowNewModal(true)}
        title="New Note"
        aria-label="New Note"
      >
        <i className="fa-solid fa-plus" />
      </button>

      <Modal
        isOpen={!!showDeleteModal}
        onClose={() => setShowDeleteModal(null)}
        title="Move note to bin?"
      >
        <p className="feed-page__delete-modal-text">
          You can restore this note from the bin within 30 days.
        </p>
        <div className="feed-page__delete-modal-actions">
          <Button variant="ghost" size="md" onClick={() => setShowDeleteModal(null)}>
            Cancel
          </Button>
          <Button variant="danger" size="md" onClick={handleDelete} loading={deleteNote.isPending}>
            Move to bin
          </Button>
        </div>
      </Modal>

      <CategorySelectModal
        isOpen={showNewModal}
        onSelect={handleCreateNote}
        onClose={() => setShowNewModal(false)}
      />
    </div>
  );
}
