import { useState, useRef, useMemo, useEffect, lazy, Suspense } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import Navbar from '../components/layout/Navbar';
import DesktopSidebar from '../components/layout/DesktopSidebar';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import DatePicker from '../components/ui/DatePicker';
import ResponseDetailDrawer from '../components/forms/ResponseDetailDrawer';
import ImageLightbox, { type LightboxImageItem } from '../components/forms/ImageLightbox';
import { isUploadedImageList } from '../utils/imageUpload';
import {
  useForm,
  useFormResponsesPage,
  useFormSummary,
  useDeleteResponse,
  useBulkDeleteResponses,
  useEditResponse,
} from '../hooks/useForms';
import { formsApi } from '../services/formsApi';
import { formatHumanDate } from '../utils/dateFormat';
import type { AnswerIn, FormField } from '../types/forms';
import './FormResponsesPage.css';

const FormResponsesCharts = lazy(() => import('../components/forms/FormResponsesCharts'));
const DocxExportModal = lazy(() => import('../components/forms/DocxExportModal'));

type Tab = 'table' | 'charts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[\d\s\-().+]{7,20}$/;

const isOptionMismatch = (field: FormField, opts: Set<string>, val: any): boolean => {
  if (field.type !== 'multiple_choice_single' && field.type !== 'multiple_choice_multi') {
    return false;
  }
  if (val == null || val === '' || (Array.isArray(val) && val.length === 0)) {
    return false;
  }
  if (field.type === 'multiple_choice_single') {
    if (field.allow_other) return false;
    return !opts.has(String(val));
  }
  const list = Array.isArray(val) ? val : [val];
  if (field.allow_other) {
    return list.filter(v => !opts.has(v)).length > 1;
  }
  return list.some(v => !opts.has(v));
};

// ─── Inline Cell Editors ──────────────────────────────────────────────────────

interface SingleSelectEditorProps {
  field: FormField;
  value: any;
  onSave: (val: string) => boolean;
  onClose: () => void;
}

function SingleSelectCellEditor({ field, value, onSave, onClose }: SingleSelectEditorProps) {
  const options = field.options || [];
  const isCustomValue = value && !options.includes(value);
  const [selectedOpt, setSelectedOpt] = useState<string>(
    isCustomValue ? '__other__' : value || ''
  );
  const [customText, setCustomText] = useState<string>(isCustomValue ? value : '');

  const containerRef = useRef<HTMLDivElement>(null);

  const commit = () => {
    const ok = selectedOpt === '__other__' ? onSave(customText.trim()) : onSave(selectedOpt);
    if (ok) onClose();
  };

  const handleBlur = (e: React.FocusEvent<any>) => {
    if (containerRef.current?.contains(e.relatedTarget as Node)) return;
    commit();
  };

  return (
    <div ref={containerRef} className="cell-edit-select-container" onBlur={handleBlur}>
      <select
        value={selectedOpt}
        onChange={(e) => {
          setSelectedOpt(e.target.value);
          if (e.target.value !== '__other__') {
            if (onSave(e.target.value)) onClose();
          }
        }}
        autoFocus
        className="cell-edit-select"
      >
        <option value="">—</option>
        {options.map((opt, idx) => (
          <option key={`${opt}-${idx}`} value={opt}>{opt}</option>
        ))}
        {field.allow_other && (
          <option value="__other__">Other (custom value)…</option>
        )}
      </select>
      {selectedOpt === '__other__' && (
        <input
          type="text"
          value={customText}
          onChange={(e) => setCustomText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') onClose();
          }}
          placeholder="Type custom value…"
          autoFocus
          className="cell-edit-input cell-edit-input--custom"
        />
      )}
    </div>
  );
}

interface MultiSelectEditorProps {
  options: string[];
  allowOther: boolean;
  initialValue: any;
  onSave: (val: string[]) => boolean;
  onClose: () => void;
}

function MultiSelectCellEditor({
  options,
  allowOther,
  initialValue,
  onSave,
  onClose,
}: MultiSelectEditorProps) {
  const initialList = Array.isArray(initialValue)
    ? initialValue.map(String)
    : initialValue
      ? [String(initialValue)]
      : [];
  const existingCustom = allowOther ? initialList.find(v => !options.includes(v)) : undefined;

  const [vals, setVals] = useState<string[]>(
    allowOther ? initialList.filter(v => options.includes(v)) : initialList
  );
  const [otherChecked, setOtherChecked] = useState(Boolean(existingCustom));
  const [otherText, setOtherText] = useState(existingCustom || '');

  const commit = () => {
    const next = [...vals];
    if (allowOther && otherChecked && otherText.trim()) {
      next.push(otherText.trim());
    }
    if (onSave(next)) onClose();
  };

  return (
    <div
      className="cell-edit-multi-popover"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          commit();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
      tabIndex={0}
      autoFocus
    >
      <div className="cell-edit-multi-list">
        {options.map((opt, idx) => (
          <label key={`${opt}-${idx}`} className="cell-edit-checkbox-row">
            <input
              type="checkbox"
              checked={vals.includes(opt)}
              onChange={(e) => {
                setVals(prev => (e.target.checked ? [...prev, opt] : prev.filter(v => v !== opt)));
              }}
            />
            <span>{opt}</span>
          </label>
        ))}
        {allowOther && (
          <div className="cell-edit-other-wrap">
            <label className="cell-edit-checkbox-row">
              <input
                type="checkbox"
                checked={otherChecked}
                onChange={(e) => setOtherChecked(e.target.checked)}
              />
              <span>Other</span>
            </label>
            {otherChecked && (
              <input
                type="text"
                className="cell-edit-input"
                placeholder="Custom value…"
                value={otherText}
                onChange={(e) => setOtherText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commit();
                  if (e.key === 'Escape') onClose();
                }}
              />
            )}
          </div>
        )}
      </div>
      <div className="cell-edit-multi-actions">
        <button type="button" className="cell-edit-multi-btn" onClick={commit}>
          Done
        </button>
        <button
          type="button"
          className="cell-edit-multi-btn cell-edit-multi-btn--cancel"
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

interface DateCellEditorProps {
  field: FormField;
  initialValue: any;
  onSave: (val: string) => boolean;
  onClose: () => void;
}

function DateCellEditor({ field, initialValue, onSave, onClose }: DateCellEditorProps) {
  const [dateVal, setDateVal] = useState(initialValue ? String(initialValue) : '');

  return (
    <div
      className="cell-edit-date-popover"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <DatePicker
        includeYear={field.date_config?.include_year !== false}
        minDate={field.date_config?.min_date}
        maxDate={field.date_config?.max_date}
        value={dateVal}
        onChange={setDateVal}
        compact
      />
      <div className="cell-edit-multi-actions">
        {!field.is_required && dateVal && (
          <button
            type="button"
            className="cell-edit-multi-btn cell-edit-multi-btn--cancel"
            onClick={() => {
              setDateVal('');
              if (onSave('')) onClose();
            }}
          >
            Clear
          </button>
        )}
        <button
          type="button"
          className="cell-edit-multi-btn"
          onClick={() => {
            if (onSave(dateVal)) onClose();
          }}
        >
          Save
        </button>
        <button
          type="button"
          className="cell-edit-multi-btn cell-edit-multi-btn--cancel"
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ─── Page Component ───────────────────────────────────────────────────────────

export default function FormResponsesPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [limit] = useState(50);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setOffset(0);
      setSelectedResponseIds(new Set());
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const { data: form } = useForm(id!);
  const {
    data: pageData,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useFormResponsesPage(id!, {
    limit,
    offset,
    q: debouncedSearch || undefined,
    sort,
  });
  const { data: summary, isLoading: isSummaryLoading } = useFormSummary(id!);

  const responses = pageData?.items;
  const pageTotal = pageData?.total ?? 0;
  const authoritativeTotal = debouncedSearch
    ? (form?.response_count ?? pageTotal)
    : (pageData ? pageData.total : (form?.response_count ?? 0));

  const deleteResponse = useDeleteResponse(id!);
  const bulkDeleteResponses = useBulkDeleteResponses(id!);
  const editResponse = useEditResponse(id!);

  const [tab, setTab] = useState<Tab>('table');
  const [showExportModal, setShowExportModal] = useState(false);
  const [showDocxModal, setShowDocxModal] = useState(false);
  const [selectedFields, setSelectedFields] = useState<Set<string>>(new Set());
  const [isExporting, setIsExporting] = useState(false);

  // CSV export options
  const [csvFileName, setCsvFileName] = useState('');
  const [csvIncludeIndex, setCsvIncludeIndex] = useState(true);
  const [csvIncludeId, setCsvIncludeId] = useState(false);
  const [csvIncludeTimestamp, setCsvIncludeTimestamp] = useState(true);
  const [csvSort, setCsvSort] = useState<'newest' | 'oldest'>('oldest');
  const [csvSelectedOnly, setCsvSelectedOnly] = useState(false);

  // Response select, detail drawer & delete states
  const [selectedResponseIds, setSelectedResponseIds] = useState<Set<string>>(new Set());
  const [activeResponseId, setActiveResponseId] = useState<string | null>(null);
  const [lightboxState, setLightboxState] = useState<{ images: LightboxImageItem[]; index: number } | null>(null);
  const [singleDeleteId, setSingleDeleteId] = useState<string | null>(null);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);

  // Inline cell edit state
  const [editingCell, setEditingCell] = useState<{ responseId: string; fieldId: string } | null>(null);

  // Auto-step back one page if deleting rows leaves current offset empty
  useEffect(() => {
    if (!isLoading && responses && offset > 0 && responses.length === 0 && pageTotal > 0) {
      const prevOffset = Math.max(0, Math.floor((pageTotal - 1) / limit) * limit);
      if (prevOffset !== offset) {
        setOffset(prevOffset);
      }
    }
  }, [isLoading, responses, offset, pageTotal, limit]);

  // CSV export modal Escape key & scroll lock
  useEffect(() => {
    if (!showExportModal) return;
    const win = window as any;
    win.__cnoteModalOpenCount = (win.__cnoteModalOpenCount || 0) + 1;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setShowExportModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      win.__cnoteModalOpenCount = Math.max(0, (win.__cnoteModalOpenCount || 1) - 1);
      if (win.__cnoteModalOpenCount === 0) {
        document.body.style.overflow = '';
      }
    };
  }, [showExportModal]);

  const sortedFields = useMemo(
    () => (form ? [...form.fields].sort((a, b) => a.order - b.order) : []),
    [form]
  );
  const allFieldIds = useMemo(() => new Set(sortedFields.map(f => f.id)), [sortedFields]);
  const fieldOptionSets = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const f of sortedFields) {
      map.set(f.id, new Set(f.options || []));
    }
    return map;
  }, [sortedFields]);
  const answerMaps = useMemo(() => {
    const outer = new Map<string, Map<string, any>>();
    if (!responses) return outer;
    for (const r of responses) {
      const inner = new Map<string, any>();
      for (const a of r.answers) {
        inner.set(a.field_id, a.value);
      }
      outer.set(r.id, inner);
    }
    return outer;
  }, [responses]);

  const allVisibleSelected =
    !!responses && responses.length > 0 && responses.every(r => selectedResponseIds.has(r.id));

  const activeResponseIndex = useMemo(() => {
    if (!activeResponseId || !responses) return -1;
    return responses.findIndex(r => r.id === activeResponseId);
  }, [activeResponseId, responses]);

  const activeResponse =
    activeResponseIndex >= 0 && responses ? responses[activeResponseIndex] : null;

  const latestSubmittedAt =
    sort === 'newest' && !debouncedSearch && responses && responses.length > 0
      ? responses[0].submitted_at
      : null;

  const canExport = authoritativeTotal > 0;

  const handleExportOpen = (selectedOnlyDefault = false) => {
    setSelectedFields(new Set(sortedFields.map(f => f.id)));
    const cleanTitle = form?.title
      ? form.title.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 40)
      : (id || 'responses');
    setCsvFileName(`${cleanTitle}-responses`);
    setCsvIncludeIndex(true);
    setCsvIncludeId(false);
    setCsvIncludeTimestamp(true);
    setCsvSort(sort);
    setCsvSelectedOnly(selectedOnlyDefault && selectedResponseIds.size > 0);
    setShowExportModal(true);
  };

  const handleDownloadCSV = async () => {
    if (selectedFields.size === 0) {
      toast.error('Please select at least one form field to export.');
      return;
    }
    const filter = selectedFields.size === allFieldIds.size ? [] : Array.from(selectedFields);
    const chosenIds =
      csvSelectedOnly && selectedResponseIds.size > 0
        ? Array.from(selectedResponseIds)
        : undefined;
    try {
      setIsExporting(true);
      const cleanFileBase = (csvFileName.trim() || 'responses').replace(/[^a-zA-Z0-9_-]/g, '_');
      const blob = await formsApi.exportResponsesCsv(id!, {
        fields: filter,
        includeIndex: csvIncludeIndex,
        includeId: csvIncludeId,
        includeTimestamp: csvIncludeTimestamp,
        filename: `${cleanFileBase}.csv`,
        sort: csvSort,
        responseIds: chosenIds,
      });
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${cleanFileBase}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);
      setShowExportModal(false);
      toast.success('Responses exported successfully');
    } catch {
      toast.error('Failed to export responses. Please try again.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyShareLink = async () => {
    if (!id) return;
    const url = `${window.location.origin}/public/forms/${id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Form link copied');
    } catch {
      toast.error('Could not copy form link');
    }
  };

  const handleSingleDelete = () => {
    if (!singleDeleteId) return;
    deleteResponse.mutate(singleDeleteId, {
      onSuccess: () => {
        setSelectedResponseIds(prev => {
          const next = new Set(prev);
          next.delete(singleDeleteId);
          return next;
        });
        if (activeResponseId === singleDeleteId) {
          setActiveResponseId(null);
        }
        setSingleDeleteId(null);
        toast.success('Response deleted');
      },
    });
  };

  const handleBulkDelete = () => {
    const ids = Array.from(selectedResponseIds);
    bulkDeleteResponses.mutate(ids, {
      onSuccess: () => {
        setSelectedResponseIds(new Set());
        if (activeResponseId && ids.includes(activeResponseId)) {
          setActiveResponseId(null);
        }
        setShowBulkDeleteConfirm(false);
        toast.success('Responses deleted');
      },
    });
  };

  const handleSaveCell = (responseId: string, fieldId: string, value: any): boolean => {
    const field = sortedFields.find(f => f.id === fieldId);
    if (!field) return true;

    const isEmpty =
      value == null ||
      (typeof value === 'string' && !value.trim()) ||
      (Array.isArray(value) && value.length === 0);

    if (field.is_required && isEmpty) {
      toast.error(`"${field.label || 'Question'}" is required.`);
      return false;
    }

    if (!isEmpty && field.type === 'email' && !EMAIL_RE.test(String(value))) {
      toast.error('Please enter a valid email address.');
      return false;
    }

    if (!isEmpty && field.type === 'phone' && !PHONE_RE.test(String(value).trim())) {
      toast.error('Please enter a valid phone number.');
      return false;
    }

    if (!isEmpty && field.type === 'date' && field.date_config) {
      if (field.date_config.min_date && String(value) < field.date_config.min_date) {
        toast.error(`Date must not be before ${formatHumanDate(field.date_config.min_date)}.`);
        return false;
      }
      if (field.date_config.max_date && String(value) > field.date_config.max_date) {
        toast.error(`Date must not be after ${formatHumanDate(field.date_config.max_date)}.`);
        return false;
      }
    }

    editResponse.mutate({
      responseId,
      answers: [{ field_id: fieldId, value }],
    });
    return true;
  };

  const handleDrawerSave = async (responseId: string, answers: AnswerIn[]) => {
    await editResponse.mutateAsync({ responseId, answers });
  };

  const getAnswerValue = (responseId: string, fieldId: string): any => {
    return answerMaps.get(responseId)?.get(fieldId) ?? null;
  };

  const renderDisplayValue = (field: FormField, value: any) => {
    if (value == null || value === '' || (Array.isArray(value) && value.length === 0)) {
      return <span className="responses-table__empty">—</span>;
    }
    if (field.type === 'image_upload' && isUploadedImageList(value)) {
      const visible = value.slice(0, 3);
      const extra = value.length - visible.length;
      return (
        <div className="responses-table__thumbs">
          {visible.map((img, idx) => (
            <button
              key={img.media_id || `${img.url}-${idx}`}
              type="button"
              className="responses-table__thumb-btn"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxState({ images: value, index: idx });
              }}
              aria-label={`View image ${img.filename}`}
              title={img.filename}
            >
              <img src={img.thumbnail_url || img.url} alt={img.filename} loading="lazy" decoding="async" width={32} height={32} />
            </button>
          ))}
          {extra > 0 && (
            <button
              type="button"
              className="responses-table__thumb-more"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxState({ images: value, index: 3 });
              }}
            >
              +{extra}
            </button>
          )}
        </div>
      );
    }
    if (field.type === 'date') {
      return formatHumanDate(String(value));
    }
    if (Array.isArray(value)) {
      return value.join(', ');
    }
    return String(value);
  };

  return (
    <div className="responses-page">
      <Navbar hideOnDesktop />
      <DesktopSidebar />

      <main className="responses-main">
        {/* Header */}
        <div className="responses-header">
          <div className="responses-header__left">
            <button
              type="button"
              className="responses-back"
              onClick={() => navigate(`/forms/${id}/edit`)}
              aria-label="Back to form builder"
            >
              <i className="fa-solid fa-arrow-left" />
            </button>
            <div className="responses-header__info">
              <div className="responses-header__title-row">
                <h1 className="responses-title">{form?.title || 'Responses'}</h1>
                <span className="responses-badge">
                  {authoritativeTotal} response{authoritativeTotal !== 1 ? 's' : ''}
                </span>
              </div>
              <span className="responses-count">Response Dashboard</span>
            </div>
          </div>
          <div className="responses-header__actions">
            <Button
              variant="secondary"
              icon="fa-solid fa-file-csv"
              disabled={!canExport}
              onClick={() => handleExportOpen(false)}
            >
              CSV
            </Button>
            <Button
              variant="primary"
              icon="fa-solid fa-file-word"
              disabled={!canExport}
              onClick={() => setShowDocxModal(true)}
            >
              <span className="responses-btn-label--full">Export Word (.docx)</span>
              <span className="responses-btn-label--short">Word (.docx)</span>
            </Button>
          </div>
        </div>

        {/* Tab switcher */}
        <div className="responses-tabs" role="tablist" aria-label="Response views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'table'}
            className={`responses-tab ${tab === 'table' ? 'responses-tab--active' : ''}`}
            onClick={() => setTab('table')}
          >
            <i className="fa-solid fa-table" /> Table
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'charts'}
            className={`responses-tab ${tab === 'charts' ? 'responses-tab--active' : ''}`}
            onClick={() => setTab('charts')}
          >
            <i className="fa-solid fa-chart-bar" /> Charts
          </button>
        </div>

        {/* Error state */}
        {isError && (
          <div className="responses-empty">
            <i className="fa-solid fa-circle-exclamation responses-empty__icon" />
            <h2>Could not load responses</h2>
            <p>Please check your connection and try again.</p>
            <Button variant="secondary" icon="fa-solid fa-rotate-right" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        )}

        {/* Loading */}
        {!isError && isLoading && tab === 'table' && (
          <div className="responses-loading">
            <i className="fa-solid fa-spinner fa-spin" /> Loading responses…
          </div>
        )}

        {/* Table Toolbar (visible on table tab whenever form has responses or search is active) */}
        {!isError && !isLoading && tab === 'table' && (authoritativeTotal > 0 || debouncedSearch) && (
          <div className="responses-toolbar">
            <div className="responses-search-wrap">
              <i className="fa-solid fa-magnifying-glass responses-search-icon" />
              <input
                type="search"
                className="responses-search-input"
                aria-label="Search responses"
                placeholder="Search answers or response ID…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              {searchInput && (
                <button
                  type="button"
                  className="responses-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchInput('')}
                >
                  <i className="fa-solid fa-xmark" />
                </button>
              )}
            </div>

            <div className="responses-toolbar__right">
              {debouncedSearch && (
                <span className="responses-match-count">
                  {pageTotal} of {authoritativeTotal} matching
                </span>
              )}
              <select
                className="responses-sort-select"
                aria-label="Sort responses"
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value as 'newest' | 'oldest');
                  setOffset(0);
                  setSelectedResponseIds(new Set());
                }}
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
              </select>
            </div>
          </div>
        )}

        {/* Empty state — no responses yet */}
        {!isError && !isLoading && tab === 'table' && responses && responses.length === 0 && !debouncedSearch && pageTotal === 0 && (
          <div className="responses-empty">
            <i className="fa-solid fa-inbox responses-empty__icon" />
            <h2>No responses yet</h2>
            <p>
              {form?.is_published
                ? 'Share your form link to start collecting responses.'
                : 'Publish your form first, then share the link to collect responses.'}
            </p>
            {form?.is_published && (
              <Button variant="secondary" icon="fa-solid fa-link" onClick={handleCopyShareLink}>
                Copy form link
              </Button>
            )}
          </div>
        )}

        {/* No search results */}
        {!isError && !isLoading && tab === 'table' && responses && responses.length === 0 && debouncedSearch && (
          <div className="responses-empty">
            <i className="fa-solid fa-magnifying-glass responses-empty__icon" />
            <h2>No matching responses</h2>
            <p>No submissions matched &ldquo;{debouncedSearch}&rdquo;.</p>
            <Button variant="secondary" onClick={() => setSearchInput('')}>
              Clear search
            </Button>
          </div>
        )}

        {/* Table view */}
        {!isError && !isLoading && tab === 'table' && responses && responses.length > 0 && (
          <div className={`responses-table-section ${isFetching ? 'responses-table-section--fetching' : ''}`}>
            <p className="responses-table-hint">
              Click any row or the eye icon to view full details. Double-click or press Enter on a cell to edit inline.
            </p>
            <div className="responses-table-wrap">
              <table className="responses-table">
                <thead>
                  <tr>
                    <th className="responses-table__checkbox-col">
                      <input
                        type="checkbox"
                        aria-label="Select all visible responses"
                        checked={allVisibleSelected}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedResponseIds(new Set(responses.map(r => r.id)));
                          } else {
                            setSelectedResponseIds(new Set());
                          }
                        }}
                      />
                    </th>
                    <th>Submitted</th>
                    {sortedFields.map(f => (
                      <th key={f.id}>{f.label || 'Untitled'}</th>
                    ))}
                    <th className="responses-table__actions-header">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {responses.map(resp => (
                    <tr
                      key={resp.id}
                      className={selectedResponseIds.has(resp.id) ? 'row-selected' : ''}
                      onClick={(e) => {
                        const target = e.target as HTMLElement;
                        if (
                          editingCell ||
                          target.closest('input, button, select, textarea, label, .cell-edit-date-popover, .cell-edit-multi-popover, .cell-edit-textarea-popover')
                        ) {
                          return;
                        }
                        setActiveResponseId(resp.id);
                      }}
                    >
                      <td className="responses-table__checkbox-col">
                        <input
                          type="checkbox"
                          aria-label={`Select response from ${format(new Date(resp.submitted_at), 'MMM d, yyyy HH:mm')}`}
                          checked={selectedResponseIds.has(resp.id)}
                          onChange={(e) => {
                            const next = new Set(selectedResponseIds);
                            if (e.target.checked) {
                              next.add(resp.id);
                            } else {
                              next.delete(resp.id);
                            }
                            setSelectedResponseIds(next);
                          }}
                        />
                      </td>
                      <td className="responses-table__date">
                        {format(new Date(resp.submitted_at), 'MMM d, yyyy HH:mm')}
                      </td>
                      {sortedFields.map(field => {
                        const value = getAnswerValue(resp.id, field.id);
                        const isEditing =
                          editingCell?.responseId === resp.id && editingCell?.fieldId === field.id;
                        const opts = fieldOptionSets.get(field.id) || new Set<string>();
                        const hasWarning = isOptionMismatch(field, opts, value);

                        return (
                          <td
                            key={field.id}
                            tabIndex={0}
                            className={`responses-table__cell ${hasWarning ? 'cell-warning' : ''} ${isEditing ? 'responses-table__cell--editing' : ''}`}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              if (field.type === 'image_upload') return;
                              setEditingCell({ responseId: resp.id, fieldId: field.id });
                            }}
                            onKeyDown={(e) => {
                              if (field.type === 'image_upload') return;
                              if (e.key === 'Enter' && !isEditing && e.target === e.currentTarget) {
                                e.preventDefault();
                                setEditingCell({ responseId: resp.id, fieldId: field.id });
                              }
                            }}
                            title={field.type === 'image_upload' ? 'Click thumbnail to preview' : 'Double-click or press Enter to edit cell'}
                          >
                            {isEditing ? (
                              <div onClick={e => e.stopPropagation()}>
                                {field.type === 'long_answer' ? (
                                  <div className="cell-edit-textarea-popover">
                                    <textarea
                                      defaultValue={value || ''}
                                      onBlur={(e) => {
                                        if (handleSaveCell(resp.id, field.id, e.target.value)) {
                                          setEditingCell(null);
                                        }
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                          if (
                                            handleSaveCell(
                                              resp.id,
                                              field.id,
                                              (e.target as HTMLTextAreaElement).value
                                            )
                                          ) {
                                            setEditingCell(null);
                                          }
                                        } else if (e.key === 'Escape') {
                                          setEditingCell(null);
                                        }
                                      }}
                                      autoFocus
                                      rows={4}
                                      className="cell-edit-textarea"
                                    />
                                    <span className="cell-edit-popover-hint">
                                      Cmd/Ctrl+Enter or click away to save
                                    </span>
                                  </div>
                                ) : field.type === 'date' ? (
                                  <DateCellEditor
                                    field={field}
                                    initialValue={value}
                                    onSave={(val) => handleSaveCell(resp.id, field.id, val)}
                                    onClose={() => setEditingCell(null)}
                                  />
                                ) : field.type === 'multiple_choice_multi' ? (
                                  <MultiSelectCellEditor
                                    options={field.options || []}
                                    allowOther={field.allow_other}
                                    initialValue={value}
                                    onSave={(vals) => handleSaveCell(resp.id, field.id, vals)}
                                    onClose={() => setEditingCell(null)}
                                  />
                                ) : field.type === 'multiple_choice_single' ? (
                                  <SingleSelectCellEditor
                                    field={field}
                                    value={value}
                                    onSave={(val) => handleSaveCell(resp.id, field.id, val)}
                                    onClose={() => setEditingCell(null)}
                                  />
                                ) : (
                                  <input
                                    type={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
                                    inputMode={field.type === 'phone' ? 'tel' : field.type === 'email' ? 'email' : 'text'}
                                    defaultValue={value || ''}
                                    onBlur={(e) => {
                                      if (handleSaveCell(resp.id, field.id, e.target.value)) {
                                        setEditingCell(null);
                                      }
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        if (
                                          handleSaveCell(
                                            resp.id,
                                            field.id,
                                            (e.target as HTMLInputElement).value
                                          )
                                        ) {
                                          setEditingCell(null);
                                        }
                                      } else if (e.key === 'Escape') {
                                        setEditingCell(null);
                                      }
                                    }}
                                    autoFocus
                                    className="cell-edit-input"
                                  />
                                )}
                              </div>
                            ) : (
                              <div className="cell-display-wrap">
                                {hasWarning && (
                                  <i
                                    className="fa-solid fa-triangle-exclamation cell-warning-icon"
                                    title="Value doesn't match current options"
                                  />
                                )}
                                <span className="cell-display-text">
                                  {renderDisplayValue(field, value)}
                                </span>
                              </div>
                            )}
                          </td>
                        );
                      })}
                      <td className="responses-table__actions">
                        <button
                          type="button"
                          className="responses-row-action-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveResponseId(resp.id);
                          }}
                          aria-label="View response details"
                          title="View details"
                        >
                          <i className="fa-regular fa-eye" />
                        </button>
                        <button
                          type="button"
                          className="responses-row-delete-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSingleDeleteId(resp.id);
                          }}
                          aria-label="Delete response"
                          title="Delete response"
                        >
                          <i className="fa-solid fa-trash" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="responses-pagination">
              <Button
                variant="secondary"
                size="sm"
                icon="fa-solid fa-chevron-left"
                disabled={offset === 0}
                onClick={() => {
                  setSelectedResponseIds(new Set());
                  setOffset(Math.max(0, offset - limit));
                }}
              >
                Previous
              </Button>
              <span className="responses-pagination-info">
                Showing {offset + 1} – {offset + responses.length} of {pageTotal}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={offset + responses.length >= pageTotal}
                onClick={() => {
                  setSelectedResponseIds(new Set());
                  setOffset(offset + limit);
                }}
              >
                Next <i className="fa-solid fa-chevron-right" style={{ marginLeft: 4 }} />
              </Button>
            </div>
          </div>
        )}

        {/* Charts view (lazy-loaded so Recharts isn't fetched on table tab) */}
        {!isError && tab === 'charts' && (
          <Suspense
            fallback={
              <div className="responses-loading">
                <i className="fa-solid fa-spinner fa-spin" /> Loading charts…
              </div>
            }
          >
            <FormResponsesCharts
              summary={summary || []}
              totalResponses={authoritativeTotal}
              latestSubmittedAt={latestSubmittedAt}
              isLoading={isSummaryLoading}
              onViewTable={() => setTab('table')}
              onOpenImage={(images, index) => setLightboxState({ images, index })}
            />
          </Suspense>
        )}
      </main>

      {/* Response Detail Slide-over Drawer */}
      <ResponseDetailDrawer
        isOpen={!!activeResponse}
        response={activeResponse}
        responseIndex={activeResponseIndex}
        totalInPage={responses?.length ?? 0}
        globalNumber={
          activeResponseIndex >= 0
            ? sort === 'oldest'
              ? offset + activeResponseIndex + 1
              : Math.max(1, pageTotal - (offset + activeResponseIndex))
            : undefined
        }
        fields={sortedFields}
        isSaving={editResponse.isPending}
        onClose={() => setActiveResponseId(null)}
        onPrev={() => {
          if (responses && activeResponseIndex > 0) {
            setActiveResponseId(responses[activeResponseIndex - 1].id);
          }
        }}
        onNext={() => {
          if (responses && activeResponseIndex >= 0 && activeResponseIndex < responses.length - 1) {
            setActiveResponseId(responses[activeResponseIndex + 1].id);
          }
        }}
        onDelete={(rid) => setSingleDeleteId(rid)}
        onSave={handleDrawerSave}
        onOpenImage={(images, index) => setLightboxState({ images, index })}
      />

      <ImageLightbox
        images={lightboxState?.images ?? []}
        currentIndex={lightboxState?.index ?? 0}
        onChangeIndex={(index) =>
          setLightboxState(prev => (prev ? { ...prev, index } : null))
        }
        onClose={() => setLightboxState(null)}
      />

      {/* Floating Selection Bar */}
      {selectedResponseIds.size > 0 && (
        <div className="responses-select-bar">
          <span className="responses-select-bar__count">
            {selectedResponseIds.size} selected
          </span>
          <div className="responses-select-bar__actions">
            <Button variant="ghost" size="sm" onClick={() => setSelectedResponseIds(new Set())}>
              Clear
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon="fa-solid fa-file-csv"
              onClick={() => handleExportOpen(true)}
            >
              Export CSV
            </Button>
            <Button variant="primary" size="sm" onClick={() => setShowBulkDeleteConfirm(true)}>
              Delete
            </Button>
          </div>
        </div>
      )}

      {/* Single delete confirmation modal */}
      <Modal
        isOpen={!!singleDeleteId}
        onClose={() => setSingleDeleteId(null)}
        title="Delete response?"
      >
        <p className="responses-delete-modal-text">
          Are you sure you want to delete this response? This cannot be undone.
        </p>
        <div className="responses-delete-modal-actions">
          <Button variant="ghost" onClick={() => setSingleDeleteId(null)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSingleDelete}
            loading={deleteResponse.isPending}
          >
            Delete
          </Button>
        </div>
      </Modal>

      {/* Bulk delete confirmation modal */}
      <Modal
        isOpen={showBulkDeleteConfirm}
        onClose={() => setShowBulkDeleteConfirm(false)}
        title="Delete selected responses?"
      >
        <p className="responses-delete-modal-text">
          Are you sure you want to delete the {selectedResponseIds.size} selected response
          {selectedResponseIds.size !== 1 ? 's' : ''}? This cannot be undone.
        </p>
        <div className="responses-delete-modal-actions">
          <Button variant="ghost" onClick={() => setShowBulkDeleteConfirm(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleBulkDelete}
            loading={bulkDeleteResponses.isPending}
          >
            Delete
          </Button>
        </div>
      </Modal>

      {/* Export CSV modal */}
      {showExportModal && (
        <div className="export-modal-overlay" onClick={() => setShowExportModal(false)}>
          <div
            className="export-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Export responses to CSV"
            onClick={e => e.stopPropagation()}
          >
            <div className="export-modal__header">
              <div className="export-modal__header-title">
                <i className="fa-solid fa-file-csv" style={{ fontSize: '18px', color: 'var(--text-secondary)' }} />
                <h2>Export responses to CSV</h2>
              </div>
              <button
                type="button"
                className="export-modal__close"
                aria-label="Close export dialog"
                onClick={() => setShowExportModal(false)}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="export-modal__content">
              {/* Filename */}
              <div className="export-modal__group">
                <label className="export-modal__group-label" htmlFor="csv-filename-input">
                  Export File Name
                </label>
                <div className="export-modal__filename-wrap">
                  <input
                    id="csv-filename-input"
                    type="text"
                    className="export-modal__filename-input"
                    value={csvFileName}
                    onChange={e => setCsvFileName(e.target.value)}
                    placeholder="responses-export"
                  />
                  <span className="export-modal__filename-ext">.csv</span>
                </div>
              </div>

              {/* Row scope & sort order */}
              <div className="export-modal__group">
                <span className="export-modal__group-label">Rows & Order</span>
                <div className="export-modal__fields-box">
                  <div className="export-modal__sort-row">
                    <span className="export-modal__sort-label">Order</span>
                    <div className="export-modal__sort-toggle">
                      <button
                        type="button"
                        className={`export-modal__sort-btn ${csvSort === 'oldest' ? 'export-modal__sort-btn--active' : ''}`}
                        onClick={() => setCsvSort('oldest')}
                      >
                        Oldest first
                      </button>
                      <button
                        type="button"
                        className={`export-modal__sort-btn ${csvSort === 'newest' ? 'export-modal__sort-btn--active' : ''}`}
                        onClick={() => setCsvSort('newest')}
                      >
                        Newest first
                      </button>
                    </div>
                  </div>
                  {selectedResponseIds.size > 0 && (
                    <label className="export-modal__field-row">
                      <input
                        type="checkbox"
                        checked={csvSelectedOnly}
                        onChange={e => setCsvSelectedOnly(e.target.checked)}
                      />
                      <span>Export only selected rows ({selectedResponseIds.size})</span>
                    </label>
                  )}
                </div>
              </div>

              {/* System Columns */}
              <div className="export-modal__group">
                <span className="export-modal__group-label">System Columns</span>
                <div className="export-modal__fields-box">
                  <label className="export-modal__field-row">
                    <input
                      type="checkbox"
                      checked={csvIncludeIndex}
                      onChange={e => setCsvIncludeIndex(e.target.checked)}
                    />
                    <span># Row Number (1, 2, 3...)</span>
                  </label>
                  <label className="export-modal__field-row">
                    <input
                      type="checkbox"
                      checked={csvIncludeTimestamp}
                      onChange={e => setCsvIncludeTimestamp(e.target.checked)}
                    />
                    <span>Submission Date & Time</span>
                  </label>
                  <label className="export-modal__field-row">
                    <input
                      type="checkbox"
                      checked={csvIncludeId}
                      onChange={e => setCsvIncludeId(e.target.checked)}
                    />
                    <span>Submission ID (UUID)</span>
                  </label>
                </div>
              </div>

              {/* Form Fields */}
              <div className="export-modal__group">
                <div className="export-modal__group-label-row">
                  <span className="export-modal__group-label">
                    Form Fields ({selectedFields.size}/{sortedFields.length})
                  </span>
                  <button
                    type="button"
                    className="export-modal__link-btn"
                    onClick={() => {
                      if (selectedFields.size === allFieldIds.size) {
                        setSelectedFields(new Set());
                      } else {
                        setSelectedFields(new Set(allFieldIds));
                      }
                    }}
                  >
                    {selectedFields.size === allFieldIds.size ? 'Deselect All' : 'Select All'}
                  </button>
                </div>
                <div className="export-modal__fields-box export-modal__fields-box--scroll">
                  {sortedFields.map(f => (
                    <label key={f.id} className="export-modal__field-row">
                      <input
                        type="checkbox"
                        checked={selectedFields.has(f.id)}
                        onChange={e => {
                          const next = new Set(selectedFields);
                          if (e.target.checked) {
                            next.add(f.id);
                          } else {
                            next.delete(f.id);
                          }
                          setSelectedFields(next);
                        }}
                      />
                      <span>{f.label || 'Untitled'}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="export-modal__switch-hint">
              <button
                type="button"
                className="export-modal__switch-btn"
                onClick={() => {
                  setShowExportModal(false);
                  setShowDocxModal(true);
                }}
              >
                <i className="fa-solid fa-file-word" /> Switch to Word (.docx) export with A4 preview{' '}
                <i className="fa-solid fa-arrow-right" style={{ fontSize: '11px', marginLeft: 4 }} />
              </button>
            </div>
            <div className="export-modal__actions">
              <Button variant="ghost" onClick={() => setShowExportModal(false)} disabled={isExporting}>
                Cancel
              </Button>
              <Button
                variant="primary"
                icon="fa-solid fa-download"
                onClick={handleDownloadCSV}
                disabled={selectedFields.size === 0 || isExporting}
                loading={isExporting}
              >
                Download CSV
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* DOCX Export & Live A4 Preview Modal (mounted & fetched only when opened) */}
      {form && showDocxModal && (
        <Suspense fallback={null}>
          <DocxExportModal
            isOpen={showDocxModal}
            onClose={() => setShowDocxModal(false)}
            form={form}
            responses={responses || []}
          />
        </Suspense>
      )}
    </div>
  );
}
