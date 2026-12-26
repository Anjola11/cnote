import { useState, useMemo, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import Navbar from '../components/layout/Navbar';
import DesktopSidebar from '../components/layout/DesktopSidebar';
import Button from '../components/ui/Button';
import ConfirmModal from '../components/ui/ConfirmModal';
import LoadMoreTrigger from '../components/ui/LoadMoreTrigger';
import {
  useInfiniteForms,
  useCreateForm,
  useDeleteForm,
  useDuplicateForm,
} from '../hooks/useForms';
import type { FormListItem } from '../types/forms';
import './FormsListPage.css';

const STATUS_TABS = [
  { key: 'all', label: 'All' },
  { key: 'published', label: 'Published' },
  { key: 'draft', label: 'Draft' },
  { key: 'closed', label: 'Closed' },
] as const;

function statusLabel(form: FormListItem): { text: string; cls: string; closingSoon?: string } {
  if (!form.is_published) return { text: 'Draft', cls: 'status--draft' };
  const now = new Date();
  if (form.closes_at && new Date(form.closes_at) < now) {
    return { text: 'Closed', cls: 'status--closed' };
  }
  if (!form.accepts_responses) {
    return { text: 'Paused', cls: 'status--paused' };
  }
  const closingSoon = form.closes_at
    ? `Closes ${format(new Date(form.closes_at), 'MMM d')}`
    : undefined;
  return { text: 'Published', cls: 'status--published', closingSoon };
}

export default function FormsListPage() {
  const navigate = useNavigate();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sort, setSort] = useState<string>('updated_at');

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const {
    data: formsPages,
    isLoading,
    isError,
    isFetching,
    refetch,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = useInfiniteForms({ q: debouncedSearch, status: statusFilter, sort });

  const forms = useMemo(() => {
    if (!formsPages?.pages) return undefined;
    const seen = new Set<string>();
    const list: FormListItem[] = [];
    for (const page of formsPages.pages) {
      for (const form of page.items) {
        if (!seen.has(form.id)) {
          seen.add(form.id);
          list.push(form);
        }
      }
    }
    return list;
  }, [formsPages]);

  const totalCount = formsPages?.pages[0]?.total ?? forms?.length ?? 0;
  const hasActiveFilters = Boolean(debouncedSearch || statusFilter !== 'all');

  const createForm = useCreateForm();
  const deleteForm = useDeleteForm();
  const duplicateForm = useDuplicateForm();
  const [formToDelete, setFormToDelete] = useState<FormListItem | null>(null);

  const handleCopyLink = async (formId: string) => {
    const url = `${window.location.origin}/public/forms/${formId}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Form link copied');
    } catch {
      toast.error('Could not copy form link');
    }
  };

  return (
    <div className="forms-list-page">
      <Navbar hideOnDesktop />
      <DesktopSidebar />

      <main className="forms-list-main">
        <div className="forms-list-header">
          <div>
            <h1 className="forms-list-title">Forms</h1>
            <span className="forms-list-count">
              {forms ? `${totalCount} form${totalCount !== 1 ? 's' : ''}` : ''}
            </span>
          </div>
          <div className="forms-list-header__actions">
            <Link to="/bin" className="forms-bin-link">
              <i className="fa-regular fa-trash-can" />
              <span>Bin</span>
            </Link>
            <Button
              variant="primary"
              icon="fa-solid fa-plus"
              onClick={() => createForm.mutate()}
              loading={createForm.isPending}
            >
              New form
            </Button>
          </div>
        </div>

        {/* Search / Status / Sort toolbar */}
        <div className="forms-toolbar">
          <div className="forms-search-wrap">
            <i className="fa-solid fa-magnifying-glass forms-search-icon" />
            <input
              type="search"
              className="forms-search-input"
              aria-label="Search forms"
              placeholder="Search forms…"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
            />
            {searchInput && (
              <button
                type="button"
                className="forms-search-clear"
                aria-label="Clear search"
                onClick={() => setSearchInput('')}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            )}
          </div>

          <div className="forms-toolbar__controls">
            <div className="forms-status-tabs" role="group" aria-label="Filter by status">
              {STATUS_TABS.map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  className={`forms-status-tab ${statusFilter === tab.key ? 'forms-status-tab--active' : ''}`}
                  aria-pressed={statusFilter === tab.key}
                  onClick={() => setStatusFilter(tab.key)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <select
              className="forms-sort-select"
              aria-label="Sort forms"
              value={sort}
              onChange={e => setSort(e.target.value)}
            >
              <option value="updated_at">Last updated</option>
              <option value="created_at">Newest created</option>
              <option value="responses">Most responses</option>
              <option value="title">Title (A–Z)</option>
            </select>
          </div>
        </div>

        {isError && (
          <div className="forms-empty">
            <i className="fa-solid fa-circle-exclamation forms-empty__icon" />
            <h2 className="forms-empty__title">Could not load forms</h2>
            <p className="forms-empty__sub">Please check your connection and try again.</p>
            <Button variant="secondary" icon="fa-solid fa-rotate-right" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        )}

        {!isError && isLoading && !forms && (
          <div className="forms-grid">
            {[1, 2, 3].map(i => (
              <div key={i} className="form-card form-card--skeleton">
                <div className="skeleton" style={{ height: 18, width: '60%', marginBottom: 12 }} />
                <div className="skeleton" style={{ height: 13, width: '80%', marginBottom: 16 }} />
                <div className="skeleton" style={{ height: 22, width: 80 }} />
              </div>
            ))}
          </div>
        )}

        {!isError && !isLoading && forms && forms.length === 0 && !hasActiveFilters && (
          <div className="forms-empty">
            <i className="fa-solid fa-clipboard-list forms-empty__icon" />
            <h2 className="forms-empty__title">No forms yet</h2>
            <p className="forms-empty__sub">Create your first form to start collecting responses.</p>
            <Button
              variant="primary"
              icon="fa-solid fa-plus"
              onClick={() => createForm.mutate()}
              loading={createForm.isPending}
            >
              New form
            </Button>
          </div>
        )}

        {!isError && !isLoading && forms && forms.length === 0 && hasActiveFilters && (
          <div className="forms-empty">
            <i className="fa-solid fa-filter-circle-xmark forms-empty__icon" />
            <h2 className="forms-empty__title">No matching forms</h2>
            <p className="forms-empty__sub">Try adjusting your search or status filter.</p>
            <Button
              variant="secondary"
              onClick={() => {
                setSearchInput('');
                setStatusFilter('all');
              }}
            >
              Clear filters
            </Button>
          </div>
        )}

        {!isError && forms && forms.length > 0 && (
          <>
            <div className={`forms-grid ${isFetching && !isFetchingNextPage ? 'forms-grid--fetching' : ''}`}>
              {forms.map(form => {
                const { text, cls, closingSoon } = statusLabel(form);
                return (
                  <article key={form.id} className="form-card">
                    <div className="form-card__header">
                      <h3 className="form-card__title">
                        <Link
                          to={`/forms/${form.id}/edit`}
                          className="form-card__title-link"
                        >
                          {form.title || 'Untitled form'}
                        </Link>
                      </h3>
                      <span className={`form-card__status ${cls}`}>{text}</span>
                    </div>

                    {form.description && (
                      <p className="form-card__desc">{form.description}</p>
                    )}

                    <div className="form-card__meta">
                      <span className="form-card__responses">
                        <i className="fa-solid fa-inbox" />
                        {form.response_count} {form.response_count === 1 ? 'response' : 'responses'}
                      </span>
                      <span className="form-card__date">
                        {closingSoon || format(new Date(form.updated_at), 'MMM d, yyyy')}
                      </span>
                    </div>

                    <div className="form-card__actions">
                      {form.is_published && (
                        <>
                          <button
                            type="button"
                            className="form-card__action-btn"
                            title="Copy share link"
                            aria-label={`Copy share link for ${form.title || 'form'}`}
                            onClick={() => handleCopyLink(form.id)}
                          >
                            <i className="fa-solid fa-link" />
                          </button>
                          <a
                            href={`/public/forms/${form.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="form-card__action-btn"
                            title="Open public form"
                            aria-label={`Open public form for ${form.title || 'form'}`}
                          >
                            <i className="fa-solid fa-arrow-up-right-from-square" />
                          </a>
                        </>
                      )}
                      <button
                        type="button"
                        className="form-card__action-btn"
                        title="View responses"
                        aria-label={`View responses for ${form.title || 'form'}`}
                        onClick={() => navigate(`/forms/${form.id}/responses`)}
                      >
                        <i className="fa-solid fa-chart-bar" />
                      </button>
                      <button
                        type="button"
                        className="form-card__action-btn"
                        title="Duplicate form"
                        aria-label={`Duplicate ${form.title || 'form'}`}
                        disabled={duplicateForm.isPending}
                        onClick={() => duplicateForm.mutate(form.id)}
                      >
                        <i className="fa-regular fa-clone" />
                      </button>
                      <button
                        type="button"
                        className="form-card__action-btn form-card__action-btn--danger"
                        title="Move to bin"
                        aria-label={`Delete ${form.title || 'form'}`}
                        onClick={() => setFormToDelete(form)}
                      >
                        <i className="fa-solid fa-trash" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            <LoadMoreTrigger
              hasNextPage={!!hasNextPage}
              isFetchingNextPage={isFetchingNextPage}
              onLoadMore={() => { fetchNextPage(); }}
              label="Load more forms"
            />
          </>
        )}
      </main>

      <ConfirmModal
        isOpen={!!formToDelete}
        onClose={() => setFormToDelete(null)}
        onConfirm={() => {
          if (formToDelete) {
            deleteForm.mutate(formToDelete.id);
            setFormToDelete(null);
          }
        }}
        title="Move form to bin?"
        message={`"${formToDelete?.title || 'Untitled form'}" will be moved to the bin. You can restore it later.`}
        confirmText="Move to bin"
        type="danger"
      />
    </div>
  );
}
