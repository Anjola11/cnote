import { useState, useCallback, useRef, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import toast from 'react-hot-toast';
import Navbar from '../components/layout/Navbar';
import DesktopSidebar from '../components/layout/DesktopSidebar';
import Button from '../components/ui/Button';
import ConfirmModal from '../components/ui/ConfirmModal';
import DatePicker from '../components/ui/DatePicker';
import {
  useForm,
  useUpdateForm,
  usePublishForm,
  useCreateField,
  useUpdateField,
  useDeleteField,
  useReorderFields,
  useUploadFormLogo,
  isTempId,
} from '../hooks/useForms';
import { useAuth } from '../context/AuthContext';
import type { Form, FormField, FormFieldType } from '../types/forms';
import './FormBuilderPage.css';

// ─── Constants ────────────────────────────────────────────────────────────────

const FIELD_TYPE_LABELS: Record<FormFieldType, string> = {
  short_answer: 'Short Answer',
  long_answer: 'Long Answer',
  multiple_choice_single: 'Multiple Choice (Single)',
  multiple_choice_multi: 'Multiple Choice (Multi)',
  email: 'Email',
  phone: 'Phone',
  date: 'Date',
  image_upload: 'Image Upload',
};

const FIELD_TYPE_ICONS: Record<FormFieldType, string> = {
  short_answer: 'fa-solid fa-minus',
  long_answer: 'fa-solid fa-align-left',
  multiple_choice_single: 'fa-solid fa-circle-dot',
  multiple_choice_multi: 'fa-solid fa-square-check',
  email: 'fa-solid fa-envelope',
  phone: 'fa-solid fa-phone',
  date: 'fa-solid fa-calendar',
  image_upload: 'fa-solid fa-image',
};

const BG_PRESETS = [
  { label: 'Warm Paper', value: '#fafaf8' },
  { label: 'White', value: '#ffffff' },
  { label: 'Soft Plum', value: '#f4f1fb' },
  { label: 'Sage', value: '#f1f6f3' },
  { label: 'Sand', value: '#f7f3eb' },
  { label: 'Slate', value: '#f1f5f9' },
];

const CHOICE_TYPES = new Set<FormFieldType>(['multiple_choice_single', 'multiple_choice_multi']);
const DEFAULT_OPTIONS = ['Option 1', 'Option 2'];
const MAX_LOGO_BYTES = 8 * 1024 * 1024;

// ─── Sortable Field Card ──────────────────────────────────────────────────────

interface SortableFieldCardProps {
  field: FormField;
  isExpanded: boolean;
  onToggle: () => void;
  onEditField: (fieldId: string, patch: Partial<FormField>) => void;
  onDuplicateField: (field: FormField) => void;
  onRequestDeleteField: (field: FormField) => void;
}

function SortableFieldCard({
  field,
  isExpanded,
  onToggle,
  onEditField,
  onDuplicateField,
  onRequestDeleteField,
}: SortableFieldCardProps) {
  const isTemp = isTempId(field.id);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: field.id,
    disabled: isTemp,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 100 : undefined,
  };

  const [localLabel, setLocalLabel] = useState(field.label);
  const latestLabelRef = useRef(field.label);
  const labelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isEditingLabelRef = useRef(false);
  const fieldIdRef = useRef(field.id);
  fieldIdRef.current = field.id;

  const flushLabel = useCallback(() => {
    if (labelTimer.current) {
      clearTimeout(labelTimer.current);
      labelTimer.current = undefined;
      onEditField(fieldIdRef.current, { label: latestLabelRef.current });
    }
  }, [onEditField]);

  // Only sync from props when no pending local label edit exists
  useEffect(() => {
    if (!labelTimer.current && !isEditingLabelRef.current) {
      setLocalLabel(field.label);
      latestLabelRef.current = field.label;
    }
  }, [field.label]);

  useEffect(() => {
    return () => {
      flushLabel();
    };
  }, [flushLabel]);

  const handleLabelChange = (val: string) => {
    setLocalLabel(val);
    latestLabelRef.current = val;
    clearTimeout(labelTimer.current);
    labelTimer.current = setTimeout(() => {
      labelTimer.current = undefined;
      onEditField(fieldIdRef.current, { label: val });
    }, 450);
  };

  const handleTypeChange = (type: FormFieldType) => {
    const isNowChoice = CHOICE_TYPES.has(type);
    const wasChoice = CHOICE_TYPES.has(field.type);
    const patch: Partial<FormField> = { type };

    if (isNowChoice && !wasChoice) {
      patch.options = DEFAULT_OPTIONS.slice();
      patch.allow_other = false;
    } else if (!isNowChoice && wasChoice) {
      patch.options = null;
      patch.allow_other = false;
    }
    if (type === 'date' && !field.date_config) {
      patch.date_config = { include_year: true, min_date: null, max_date: null };
    }
    if (type === 'image_upload' && !field.image_config) {
      patch.image_config = { max_files: 1, max_size_mb: 5 };
    }

    onEditField(field.id, patch);
  };

  const handleRequiredToggle = () => {
    onEditField(field.id, { is_required: !field.is_required });
  };

  const handleAddOption = () => {
    const updated = [...(field.options ?? []), `Option ${(field.options?.length ?? 0) + 1}`];
    onEditField(field.id, { options: updated });
  };

  const handleOptionChange = useCallback(
    (idx: number, val: string) => {
      const updated = [...(field.options ?? [])];
      updated[idx] = val;
      onEditField(field.id, { options: updated });
    },
    [field.id, field.options, onEditField]
  );

  const handleRemoveOption = (idx: number) => {
    const opts = field.options ?? [];
    if (opts.length <= 1) return;
    onEditField(field.id, { options: opts.filter((_, i) => i !== idx) });
  };

  const handleAllowOtherToggle = () => {
    onEditField(field.id, { allow_other: !field.allow_other });
  };

  const isChoiceType = CHOICE_TYPES.has(field.type);
  const labelId = `field-label-${field.id}`;
  const typeId = `field-type-${field.id}`;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`field-card ${isExpanded ? 'field-card--expanded' : ''}`}
    >
      <div
        className="field-card__header"
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        onClick={onToggle}
        onKeyDown={e => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <button
          type="button"
          className="field-card__drag-handle"
          {...attributes}
          {...listeners}
          disabled={isTemp}
          aria-label="Drag to reorder question"
          onClick={e => e.stopPropagation()}
          title={isTemp ? 'Saving…' : 'Drag to reorder'}
        >
          <i className="fa-solid fa-grip-vertical" />
        </button>
        <i className={`field-card__type-icon ${FIELD_TYPE_ICONS[field.type]}`} />
        <span className="field-card__label-preview">{localLabel || 'Untitled Question'}</span>
        {field.is_required && <span className="field-card__required-badge">Required</span>}
        <i className={`field-card__chevron fa-solid ${isExpanded ? 'fa-chevron-up' : 'fa-chevron-down'}`} />
      </div>

      {isExpanded && (
        <div className="field-card__body">
          {/* Label */}
          <div className="field-card__row">
            <label className="field-card__label" htmlFor={labelId}>Question Label</label>
            <input
              id={labelId}
              className="field-card__input"
              value={localLabel}
              onFocus={() => { isEditingLabelRef.current = true; }}
              onBlur={() => {
                isEditingLabelRef.current = false;
                flushLabel();
              }}
              onChange={e => handleLabelChange(e.target.value)}
              placeholder="Enter your question…"
            />
          </div>

          {/* Type selector */}
          <div className="field-card__row">
            <label className="field-card__label" htmlFor={typeId}>Field Type</label>
            <select
              id={typeId}
              className="field-card__select"
              value={field.type}
              onChange={e => handleTypeChange(e.target.value as FormFieldType)}
            >
              {(Object.keys(FIELD_TYPE_LABELS) as FormFieldType[]).map(t => (
                <option key={t} value={t}>{FIELD_TYPE_LABELS[t]}</option>
              ))}
            </select>
          </div>

          {/* Options for choice types */}
          {isChoiceType && (
            <div className="field-card__row">
              <span className="field-card__label">Options</span>
              <div className="field-card__options">
                {(field.options ?? []).map((opt, idx, arr) => (
                  <OptionRow
                    key={`${field.id}-opt-${idx}`}
                    value={opt}
                    index={idx}
                    canRemove={arr.length > 1}
                    onCommit={handleOptionChange}
                    onRemove={() => handleRemoveOption(idx)}
                    onAddAfter={handleAddOption}
                  />
                ))}
                <button type="button" className="field-card__add-option" onClick={handleAddOption}>
                  <i className="fa-solid fa-plus" /> Add Option
                </button>
                <label className="field-card__toggle-row">
                  <input type="checkbox" checked={field.allow_other} onChange={handleAllowOtherToggle} />
                  <span>Allow "Other" (free text)</span>
                </label>
              </div>
            </div>
          )}

          {/* Options for date type */}
          {field.type === 'date' && (
            <div className="field-card__row">
              <span className="field-card__label">Date Configuration</span>
              <div className="field-card__date-cfg">
                <label className="field-card__toggle-row">
                  <input
                    type="checkbox"
                    checked={field.date_config?.include_year !== false}
                    onChange={(e) => {
                      const include = e.target.checked;
                      onEditField(field.id, {
                        date_config: {
                          include_year: include,
                          min_date: null,
                          max_date: null,
                        },
                      });
                    }}
                  />
                  <span>Include Year</span>
                </label>

                <div
                  className="field-card__date-grid"
                  style={{
                    gridTemplateColumns:
                      field.date_config?.include_year !== false
                        ? 'repeat(auto-fit, minmax(170px, 1fr))'
                        : '1fr',
                  }}
                >
                  <div>
                    <div className="field-card__date-head">
                      <span className="field-card__date-sublabel">Min Date (Optional)</span>
                      {field.date_config?.min_date && (
                        <button
                          type="button"
                          className="field-card__clear-link"
                          onClick={() =>
                            onEditField(field.id, {
                              date_config: {
                                include_year: field.date_config?.include_year !== false,
                                min_date: null,
                                max_date: field.date_config?.max_date ?? null,
                              },
                            })
                          }
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {field.date_config?.include_year !== false ? (
                      <input
                        type="date"
                        className="field-card__input"
                        value={field.date_config?.min_date || ''}
                        onChange={(e) => {
                          const nextMin = e.target.value || null;
                          const curMax = field.date_config?.max_date ?? null;
                          if (nextMin && curMax && nextMin > curMax) {
                            toast.error('Min date cannot be after max date.');
                            return;
                          }
                          onEditField(field.id, {
                            date_config: { include_year: true, min_date: nextMin, max_date: curMax },
                          });
                        }}
                      />
                    ) : (
                      <DatePicker
                        includeYear={false}
                        compact
                        maxDate={field.date_config?.max_date ?? null}
                        value={field.date_config?.min_date || ''}
                        onChange={(val) => {
                          const nextMin = val || null;
                          const curMax = field.date_config?.max_date ?? null;
                          if (nextMin && curMax && nextMin > curMax) {
                            toast.error('Min date cannot be after max date.');
                            return;
                          }
                          onEditField(field.id, {
                            date_config: { include_year: false, min_date: nextMin, max_date: curMax },
                          });
                        }}
                      />
                    )}
                  </div>

                  <div>
                    <div className="field-card__date-head">
                      <span className="field-card__date-sublabel">Max Date (Optional)</span>
                      {field.date_config?.max_date && (
                        <button
                          type="button"
                          className="field-card__clear-link"
                          onClick={() =>
                            onEditField(field.id, {
                              date_config: {
                                include_year: field.date_config?.include_year !== false,
                                min_date: field.date_config?.min_date ?? null,
                                max_date: null,
                              },
                            })
                          }
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {field.date_config?.include_year !== false ? (
                      <input
                        type="date"
                        className="field-card__input"
                        value={field.date_config?.max_date || ''}
                        onChange={(e) => {
                          const nextMax = e.target.value || null;
                          const curMin = field.date_config?.min_date ?? null;
                          if (curMin && nextMax && curMin > nextMax) {
                            toast.error('Max date cannot be before min date.');
                            return;
                          }
                          onEditField(field.id, {
                            date_config: { include_year: true, min_date: curMin, max_date: nextMax },
                          });
                        }}
                      />
                    ) : (
                      <DatePicker
                        includeYear={false}
                        compact
                        minDate={field.date_config?.min_date ?? null}
                        value={field.date_config?.max_date || ''}
                        onChange={(val) => {
                          const nextMax = val || null;
                          const curMin = field.date_config?.min_date ?? null;
                          if (curMin && nextMax && curMin > nextMax) {
                            toast.error('Max date cannot be before min date.');
                            return;
                          }
                          onEditField(field.id, {
                            date_config: { include_year: false, min_date: curMin, max_date: nextMax },
                          });
                        }}
                      />
                    )}
                  </div>
                </div>

                <span className="field-card__date-hint">
                  Leave blank to allow any date (past or future).
                </span>
              </div>
            </div>
          )}

          {/* Image upload config */}
          {field.type === 'image_upload' && (
            <div className="field-card__image-config">
              <div className="field-card__image-preview">
                <i className="fa-solid fa-cloud-arrow-up" aria-hidden="true" />
                <span>
                  Respondents can upload up to{' '}
                  <strong>{field.image_config?.max_files ?? 1}</strong>{' '}
                  {(field.image_config?.max_files ?? 1) === 1 ? 'image' : 'images'} (max{' '}
                  <strong>{field.image_config?.max_size_mb ?? 5} MB</strong> each)
                </span>
              </div>
              <div className="field-card__image-controls">
                <div className="field-card__image-control">
                  <label htmlFor={`max-files-${field.id}`}>Max images</label>
                  <select
                    id={`max-files-${field.id}`}
                    value={field.image_config?.max_files ?? 1}
                    onChange={e =>
                      onEditField(field.id, {
                        image_config: {
                          max_files: Number(e.target.value),
                          max_size_mb: field.image_config?.max_size_mb ?? 5,
                        },
                      })
                    }
                  >
                    <option value={1}>1 image</option>
                    <option value={3}>3 images</option>
                    <option value={5}>5 images</option>
                  </select>
                </div>
                <div className="field-card__image-control">
                  <label htmlFor={`max-size-${field.id}`}>Max file size</label>
                  <select
                    id={`max-size-${field.id}`}
                    value={field.image_config?.max_size_mb ?? 5}
                    onChange={e =>
                      onEditField(field.id, {
                        image_config: {
                          max_files: field.image_config?.max_files ?? 1,
                          max_size_mb: Number(e.target.value),
                        },
                      })
                    }
                  >
                    <option value={2}>2 MB</option>
                    <option value={5}>5 MB</option>
                    <option value={10}>10 MB</option>
                  </select>
                </div>
              </div>
              <span className="field-card__date-hint">
                Accepts JPEG, PNG, WebP, GIF, AVIF, and HEIC. Files count toward your storage quota.
              </span>
            </div>
          )}

          {/* Footer: required toggle + duplicate + delete */}
          <div className="field-card__footer">
            <label className="field-card__toggle-row">
              <input type="checkbox" checked={field.is_required} onChange={handleRequiredToggle} />
              <span>Required</span>
            </label>
            <div className="field-card__footer-actions">
              <button
                type="button"
                className="field-card__icon-btn"
                onClick={() => onDuplicateField(field)}
                aria-label="Duplicate question"
                title="Duplicate question"
              >
                <i className="fa-regular fa-clone" />
              </button>
              <button
                type="button"
                className="field-card__delete-btn"
                onClick={() => onRequestDeleteField(field)}
                aria-label="Delete question"
                title="Delete question"
              >
                <i className="fa-solid fa-trash" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Option row (local input, debounced commit + flush) ───────────────────────

interface OptionRowProps {
  value: string;
  index: number;
  canRemove: boolean;
  onCommit: (idx: number, val: string) => void;
  onRemove: () => void;
  onAddAfter: () => void;
}

function OptionRow({ value, index, canRemove, onCommit, onRemove, onAddAfter }: OptionRowProps) {
  const [localVal, setLocalVal] = useState(value);
  const latestRef = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const editingRef = useRef(false);

  const flush = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = undefined;
      onCommit(index, latestRef.current);
    }
  }, [index, onCommit]);

  useEffect(() => {
    if (!timer.current && !editingRef.current) {
      setLocalVal(value);
      latestRef.current = value;
    }
  }, [value]);

  useEffect(() => {
    return () => {
      flush();
    };
  }, [flush]);

  const handleChange = (val: string) => {
    setLocalVal(val);
    latestRef.current = val;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      onCommit(index, val);
    }, 450);
  };

  return (
    <div className="field-card__option-row">
      <input
        className="field-card__input"
        value={localVal}
        onFocus={() => { editingRef.current = true; }}
        onBlur={() => {
          editingRef.current = false;
          flush();
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            flush();
            onAddAfter();
          }
        }}
        onChange={e => handleChange(e.target.value)}
        placeholder={`Option ${index + 1}`}
      />
      <button
        type="button"
        className="field-card__option-remove"
        onClick={onRemove}
        disabled={!canRemove}
        aria-label={`Remove option ${index + 1}`}
        title={canRemove ? 'Remove option' : 'At least one option is required'}
      >
        <i className="fa-solid fa-xmark" />
      </button>
    </div>
  );
}

// ─── Droppable Page Container Helper ──────────────────────────────────────────

interface PageContainerProps {
  pageNum: number;
  children: React.ReactNode;
}

function PageContainer({ pageNum, children }: PageContainerProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `page-container-${pageNum}`,
  });

  return (
    <div ref={setNodeRef} className={`page-container ${isOver ? 'page-container--over' : ''}`}>
      {children}
    </div>
  );
}

// ─── Main Builder Page ────────────────────────────────────────────────────────

export default function FormBuilderPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const storageUsed = user?.storage_used_bytes ?? 0;
  const storageLimit = user?.storage_limit_bytes ?? 100 * 1024 * 1024;
  const storagePct = storageLimit > 0 ? Math.round((storageUsed / storageLimit) * 100) : 0;
  const isStorageNearLimit = storagePct >= 85;

  const { data: form, isLoading, isError, refetch } = useForm(id!);
  const updateForm = useUpdateForm(id!);
  const publishForm = usePublishForm(id!);
  const createField = useCreateField(id!);
  const updateField = useUpdateField(id!);
  const deleteField = useDeleteField(id!);
  const reorderFields = useReorderFields(id!);
  const uploadLogo = useUploadFormLogo(id!);

  const [expandedFieldId, setExpandedFieldId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [fieldToDelete, setFieldToDelete] = useState<FormField | null>(null);
  const [pageToDelete, setPageToDelete] = useState<number | null>(null);
  const [showUnpublishConfirm, setShowUnpublishConfirm] = useState(false);

  const [localTitle, setLocalTitle] = useState('');
  const [localDesc, setLocalDesc] = useState('');
  const [localBgColor, setLocalBgColor] = useState('#fafaf8');

  const latestTitleRef = useRef('');
  const latestDescRef = useRef('');
  const latestBgRef = useRef('#fafaf8');
  const titleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const descTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const bgColorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seeded = useRef<string | null>(null);

  const pendingCreates = useRef<
    Map<string, { promise: Promise<string>; resolve: (id: string) => void; reject: (err: any) => void }>
  >(new Map());
  const dirtyPatches = useRef<Map<string, Partial<FormField>>>(new Map());

  const isSaving =
    updateForm.isPending ||
    updateField.isPending ||
    createField.isPending ||
    deleteField.isPending ||
    reorderFields.isPending ||
    publishForm.isPending;

  const flushFormHeader = useCallback(() => {
    if (titleTimer.current) {
      clearTimeout(titleTimer.current);
      titleTimer.current = undefined;
      updateForm.mutate({ title: latestTitleRef.current });
    }
    if (descTimer.current) {
      clearTimeout(descTimer.current);
      descTimer.current = undefined;
      updateForm.mutate({ description: latestDescRef.current });
    }
    if (bgColorTimer.current) {
      clearTimeout(bgColorTimer.current);
      bgColorTimer.current = undefined;
      updateForm.mutate({ background_config: { type: 'color', value: latestBgRef.current } });
    }
  }, [updateForm]);

  // Seed local state once per form ID (resets cleanly on route change)
  useEffect(() => {
    if (form && seeded.current !== form.id) {
      const t = form.title ?? '';
      const d = form.description ?? '';
      const bg = form.background_config?.value || '#fafaf8';
      setLocalTitle(t);
      setLocalDesc(d);
      setLocalBgColor(bg);
      latestTitleRef.current = t;
      latestDescRef.current = d;
      latestBgRef.current = bg;
      seeded.current = form.id;
    }
  }, [form]);

  // Flush pending form edits on unmount so rapid navigation never drops changes
  useEffect(() => {
    return () => {
      flushFormHeader();
    };
  }, [flushFormHeader]);

  // Lock background scroll & close drawer on Escape when mobile settings sheet is open
  useEffect(() => {
    if (!showSettings) return;
    const isDrawerMode = window.innerWidth < 1200;
    const prevOverflow = document.body.style.overflow;
    if (isDrawerMode) {
      document.body.style.overflow = 'hidden';
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSettings(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      if (isDrawerMode) {
        document.body.style.overflow = prevOverflow;
      }
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showSettings]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || !form) return;

      const activeId = active.id as string;
      const overId = over.id as string;
      if (isTempId(activeId)) return;

      const draggedField = form.fields.find(f => f.id === activeId);
      if (!draggedField) return;

      const buildAtomicReorder = (fieldsList: FormField[], pageUpdates?: Record<string, number>) => {
        const sortedGlobal = [...fieldsList].sort((a, b) => {
          const pa = a.page ?? 0;
          const pb = b.page ?? 0;
          if (pa !== pb) return pa - pb;
          return a.order - b.order;
        });
        reorderFields.mutate({
          fieldIds: sortedGlobal.map(f => f.id),
          pageUpdates,
        });
      };

      // Case 1: Dropped over another field
      const overField = form.fields.find(f => f.id === overId);
      if (overField) {
        const targetPage = overField.page ?? 0;
        const sourcePage = draggedField.page ?? 0;
        const targetPageFields = form.fields
          .filter(f => (f.page ?? 0) === targetPage)
          .sort((a, b) => a.order - b.order);

        if (sourcePage === targetPage) {
          const oldIdx = targetPageFields.findIndex(f => f.id === activeId);
          const newIdx = targetPageFields.findIndex(f => f.id === overId);
          if (oldIdx !== -1 && newIdx !== -1 && oldIdx !== newIdx) {
            const reordered = arrayMove(targetPageFields, oldIdx, newIdx);
            const finalFields = form.fields.map(f => ({ ...f }));
            const fieldMap = new Map(finalFields.map(f => [f.id, f]));
            reordered.forEach((f, idx) => {
              const target = fieldMap.get(f.id);
              if (target) target.order = idx;
            });
            buildAtomicReorder(finalFields);
          }
        } else {
          // Cross-page move: single atomic reorderFields request with pageUpdates
          const newIdx = targetPageFields.findIndex(f => f.id === overId);
          const updatedTargetFields = [...targetPageFields];
          if (newIdx !== -1) {
            updatedTargetFields.splice(newIdx, 0, draggedField);
          } else {
            updatedTargetFields.push(draggedField);
          }

          const finalFields = form.fields.map(f => ({ ...f }));
          const fieldMap = new Map(finalFields.map(f => [f.id, f]));
          const moved = fieldMap.get(activeId);
          if (moved) moved.page = targetPage;

          updatedTargetFields.forEach((f, idx) => {
            const target = fieldMap.get(f.id);
            if (target) target.order = idx;
          });

          buildAtomicReorder(finalFields, { [activeId]: targetPage });
        }
        return;
      }

      // Case 2: Dropped over a page container
      if (overId.startsWith('page-container-')) {
        const pageNum = parseInt(overId.replace('page-container-', ''), 10);
        if (isNaN(pageNum) || pageNum === (draggedField.page ?? 0)) return;

        const finalFields = form.fields.map(f => ({ ...f }));
        const moved = finalFields.find(f => f.id === activeId);
        if (!moved) return;

        const targetOthers = finalFields
          .filter(f => (f.page ?? 0) === pageNum && f.id !== activeId)
          .sort((a, b) => a.order - b.order);
        moved.page = pageNum;
        moved.order = targetOthers.length;

        buildAtomicReorder(finalFields, { [activeId]: pageNum });
      }
    },
    [form, reorderFields]
  );

  const handleAddField = (
    type: FormFieldType,
    pageNum: number = 0,
    template?: Partial<FormField>
  ) => {
    const isChoice = CHOICE_TYPES.has(type);
    const tempId = `temp-${crypto.randomUUID()}`;

    let resolveFn!: (id: string) => void;
    let rejectFn!: (err: any) => void;
    const promise = new Promise<string>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    pendingCreates.current.set(tempId, { promise, resolve: resolveFn, reject: rejectFn });
    setExpandedFieldId(tempId);

    createField.mutate(
      {
        id: tempId,
        type,
        label: template?.label ?? '',
        is_required: template?.is_required ?? false,
        options:
          template?.options !== undefined
            ? template.options
              ? [...template.options]
              : undefined
            : isChoice
              ? DEFAULT_OPTIONS.slice()
              : undefined,
        allow_other: template?.allow_other ?? false,
        page: pageNum,
        date_config:
          template?.date_config !== undefined
            ? template.date_config
              ? { ...template.date_config }
              : undefined
            : type === 'date'
              ? { include_year: true, min_date: null, max_date: null }
              : undefined,
        image_config:
          template?.image_config !== undefined
            ? template.image_config
              ? { ...template.image_config }
              : undefined
            : type === 'image_upload'
              ? { max_files: 1, max_size_mb: 5 }
              : undefined,
      },
      {
        onSuccess: serverField => {
          // Keep user's in-progress dirty patches intact when swapping tempId -> serverField.id
          const pendingPatch = dirtyPatches.current.get(tempId);
          if (pendingPatch && Object.keys(pendingPatch).length > 0) {
            queryClient.setQueryData<Form>(['form', id!], old => {
              if (!old) return old;
              return {
                ...old,
                fields: old.fields.map(f =>
                  f.id === serverField.id ? { ...serverField, ...pendingPatch } : f
                ),
              };
            });
          }
          setExpandedFieldId(prev => (prev === tempId ? serverField.id : prev));
          resolveFn(serverField.id);
          pendingCreates.current.delete(tempId);
        },
        onError: err => {
          setExpandedFieldId(prev => (prev === tempId ? null : prev));
          rejectFn(err);
          pendingCreates.current.delete(tempId);
          dirtyPatches.current.delete(tempId);
        },
      }
    );
  };

  const handleDuplicateField = (field: FormField) => {
    handleAddField(field.type, field.page ?? 0, {
      label: field.label ? `${field.label} (copy)` : '',
      is_required: field.is_required,
      options: field.options,
      allow_other: field.allow_other,
      date_config: field.date_config,
      image_config: field.image_config,
    });
  };

  const handleEditField = useCallback(
    async (fieldId: string, patch: Partial<FormField>) => {
      queryClient.setQueryData<Form>(['form', id!], old => {
        if (!old) return old;
        return {
          ...old,
          fields: old.fields.map(f => (f.id === fieldId ? { ...f, ...patch } : f)),
        };
      });

      if (isTempId(fieldId)) {
        const existing = dirtyPatches.current.get(fieldId) ?? {};
        dirtyPatches.current.set(fieldId, { ...existing, ...patch });

        const pending = pendingCreates.current.get(fieldId);
        if (!pending) return;

        let realId: string;
        try {
          realId = await pending.promise;
        } catch {
          dirtyPatches.current.delete(fieldId);
          return;
        }

        const merged = dirtyPatches.current.get(fieldId);
        dirtyPatches.current.delete(fieldId);
        if (merged && Object.keys(merged).length > 0) {
          updateField.mutate({ fieldId: realId, data: merged });
        }
        return;
      }

      updateField.mutate({ fieldId, data: patch });
    },
    [id, queryClient, updateField]
  );

  const confirmDeleteField = (fieldId: string) => {
    if (isTempId(fieldId)) {
      const pending = pendingCreates.current.get(fieldId);
      if (pending) {
        pending.reject(new Error('Field deleted before creation completed'));
        pendingCreates.current.delete(fieldId);
      }
      dirtyPatches.current.delete(fieldId);
    }
    if (expandedFieldId === fieldId) setExpandedFieldId(null);
    deleteField.mutate(fieldId);
    setFieldToDelete(null);
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Please select an image file.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast.error('Logo must be smaller than 8 MB.');
      e.target.value = '';
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    uploadLogo.mutate({ file, objectUrl });
    e.target.value = '';
  };

  const handleTitleChange = (val: string) => {
    setLocalTitle(val);
    latestTitleRef.current = val;
    clearTimeout(titleTimer.current);
    titleTimer.current = setTimeout(() => {
      titleTimer.current = undefined;
      updateForm.mutate({ title: val });
    }, 450);
  };

  const handleDescChange = (val: string) => {
    setLocalDesc(val);
    latestDescRef.current = val;
    clearTimeout(descTimer.current);
    descTimer.current = setTimeout(() => {
      descTimer.current = undefined;
      updateForm.mutate({ description: val });
    }, 450);
  };

  const isMultiPage = form?.layout_type === 'multi_page';

  const executeDeletePage = (pageNum: number) => {
    if (!form) return;
    const pageUpdates: Record<string, number> = {};
    const nextFields = form.fields.map(f => {
      const fp = f.page ?? 0;
      let nextPage = fp;
      if (fp === pageNum) {
        nextPage = pageNum > 0 ? pageNum - 1 : 0;
      } else if (fp > pageNum) {
        nextPage = fp - 1;
      }
      if (nextPage !== fp) {
        pageUpdates[f.id] = nextPage;
      }
      return { ...f, page: nextPage };
    });

    const sortedIds = [...nextFields]
      .sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.order - b.order)
      .map(f => f.id);

    if (sortedIds.length > 0 && Object.keys(pageUpdates).length > 0) {
      reorderFields.mutate(
        { fieldIds: sortedIds, pageUpdates },
        {
          onSuccess: () => toast.success(`Page ${pageNum + 1} removed`),
        }
      );
    }
    setPageToDelete(null);
  };

  const handleBgColorChange = (value: string, immediate = false) => {
    setLocalBgColor(value);
    latestBgRef.current = value;
    clearTimeout(bgColorTimer.current);
    if (immediate) {
      bgColorTimer.current = undefined;
      updateForm.mutate({ background_config: { type: 'color', value } });
      return;
    }
    bgColorTimer.current = setTimeout(() => {
      bgColorTimer.current = undefined;
      updateForm.mutate({ background_config: { type: 'color', value } });
    }, 300);
  };

  const formatDateTimeLocal = (iso: string | null | undefined) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const handleAddPage = () => {
    if (!form) return;
    const maxPage = form.fields.length > 0 ? Math.max(...form.fields.map(f => f.page ?? 0)) : -1;
    handleAddField('short_answer', maxPage + 1);
  };

  const shareUrl = form ? `${window.location.origin}/public/forms/${form.id}` : '';
  const handleCopyLink = () => {
    navigator.clipboard
      .writeText(shareUrl)
      .then(() => toast.success('Link copied'))
      .catch(() => toast.error('Could not copy link'));
  };

  if (isError) {
    return (
      <div className="form-builder-page">
        <Navbar hideOnDesktop />
        <DesktopSidebar />
        <main className="form-builder-main">
          <div className="form-builder-error">
            <i className="fa-solid fa-circle-exclamation" />
            <h2>Could not load form</h2>
            <p>The form may have been deleted or your connection was interrupted.</p>
            <div className="form-builder-error__actions">
              <Button variant="secondary" onClick={() => refetch()}>Retry</Button>
              <Button variant="ghost" onClick={() => navigate('/forms')}>Back to Forms</Button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (isLoading || !form) {
    return (
      <div className="form-builder-page">
        <Navbar hideOnDesktop />
        <DesktopSidebar />
        <main className="form-builder-main">
          <div className="form-builder-loading">
            <i className="fa-solid fa-spinner fa-spin" /> Loading form…
          </div>
        </main>
      </div>
    );
  }

  const sortedFields = [...(form.fields ?? [])].sort(
    (a, b) => (a.page ?? 0) - (b.page ?? 0) || a.order - b.order
  );
  const previewPath = `/public/forms/${form.id}${form.is_published ? '' : '?preview=1'}`;

  return (
    <div className="form-builder-page">
      <Navbar hideOnDesktop />
      <DesktopSidebar />

      <main className="form-builder-main">
        {/* Top bar */}
        <div className="form-builder-topbar">
          <button
            type="button"
            className="form-builder-back"
            onClick={() => navigate('/forms')}
            aria-label="Back to forms"
            title="Back to forms"
          >
            <i className="fa-solid fa-arrow-left" />
          </button>
          <span className="form-builder-topbar__title">{localTitle || 'Untitled Form'}</span>
          <span className="form-builder-save-pill" aria-live="polite">
            {isSaving ? (
              <><i className="fa-solid fa-spinner fa-spin" /> Saving…</>
            ) : (
              <><i className="fa-solid fa-check" /> Saved</>
            )}
          </span>
          <div className="form-builder-topbar__actions">
            <Link
              to={previewPath}
              target="_blank"
              rel="noopener noreferrer"
              className="form-builder-btn form-builder-btn--ghost form-builder-btn--preview"
              title={form.is_published ? 'Open live form' : 'Preview draft'}
            >
              <i className="fa-solid fa-eye" /> <span>Preview</span>
            </Link>
            <button
              type="button"
              className="form-builder-btn form-builder-btn--ghost form-builder-settings-toggle"
              onClick={() => setShowSettings(true)}
              aria-label="Open form settings"
              aria-expanded={showSettings}
            >
              <i className="fa-solid fa-gear" />
            </button>
            {form.is_published ? (
              <span className="form-builder-published-pill" title="Form is live">
                <i className="fa-solid fa-circle-check" /> <span>Published</span>
              </span>
            ) : (
              <button
                type="button"
                className="form-builder-btn form-builder-btn--primary"
                onClick={() => publishForm.mutate()}
                disabled={publishForm.isPending}
                title="Publish form"
              >
                <i className="fa-solid fa-paper-plane" /> <span>Publish</span>
              </button>
            )}
          </div>
        </div>

        <div className="form-builder-layout">
          {/* Editor column */}
          <div className="form-builder-editor">
            {/* Form header card */}
            <div className="form-header-card">
              {form.logo_url && (
                <img src={form.logo_url} alt="Form logo" className="form-header-card__logo" />
              )}
              <input
                className="form-header-card__title"
                value={localTitle}
                placeholder="Form Title"
                onBlur={flushFormHeader}
                onChange={e => handleTitleChange(e.target.value)}
              />
              <textarea
                className="form-header-card__desc"
                value={localDesc}
                placeholder="Form description (optional)"
                rows={2}
                onBlur={flushFormHeader}
                onChange={e => handleDescChange(e.target.value)}
              />
            </div>

            {/* Field list with drag-and-drop */}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              {isMultiPage ? (
                <div className="form-pages-container">
                  {(() => {
                    const fieldsByPage: Record<number, FormField[]> = {};
                    form.fields.forEach(f => {
                      const pg = f.page ?? 0;
                      if (!fieldsByPage[pg]) fieldsByPage[pg] = [];
                      fieldsByPage[pg].push(f);
                    });

                    const pageNumbers = Object.keys(fieldsByPage).map(Number).sort((a, b) => a - b);
                    if (pageNumbers.length === 0 || pageNumbers[0] !== 0) {
                      pageNumbers.unshift(0);
                      if (!fieldsByPage[0]) fieldsByPage[0] = [];
                    }

                    return pageNumbers.map((pageNum, displayIdx) => {
                      const pageFields = sortedFields.filter(f => (f.page ?? 0) === pageNum);
                      return (
                        <div key={pageNum} className="form-builder-page-section form-builder-page-section--is-multi">
                          <div className="form-builder-page-header">
                            <span className="form-builder-page-title">
                              <i className="fa-solid fa-file-lines" /> Page {displayIdx + 1}
                            </span>
                            {pageNumbers.length > 1 && (
                              <button
                                type="button"
                                className="form-builder-page-btn form-builder-page-btn--danger"
                                onClick={() => setPageToDelete(pageNum)}
                                title="Delete page (moves its fields to an adjacent page)"
                              >
                                Delete Page
                              </button>
                            )}
                          </div>

                          <PageContainer pageNum={pageNum}>
                            <SortableContext items={pageFields.map(f => f.id)} strategy={verticalListSortingStrategy}>
                              <div className="form-fields-list">
                                {pageFields.map(field => (
                                  <SortableFieldCard
                                    key={field.id}
                                    field={field}
                                    isExpanded={expandedFieldId === field.id}
                                    onToggle={() => setExpandedFieldId(expandedFieldId === field.id ? null : field.id)}
                                    onEditField={handleEditField}
                                    onDuplicateField={handleDuplicateField}
                                    onRequestDeleteField={setFieldToDelete}
                                  />
                                ))}
                                {pageFields.length === 0 && (
                                  <div className="form-builder-empty" style={{ padding: '20px' }}>
                                    <p style={{ fontSize: '12px' }}>Drag questions here or add one below</p>
                                  </div>
                                )}
                              </div>
                            </SortableContext>
                          </PageContainer>

                          <div className="form-add-field" style={{ marginTop: '8px' }}>
                            <span className="form-add-field__label">Add question to Page {displayIdx + 1}</span>
                            <div className="form-add-field__btns">
                              {(Object.keys(FIELD_TYPE_LABELS) as FormFieldType[]).map(type => (
                                <button
                                  type="button"
                                  key={type}
                                  className="form-add-field__btn"
                                  onClick={() => handleAddField(type, pageNum)}
                                  title={FIELD_TYPE_LABELS[type]}
                                >
                                  <i className={FIELD_TYPE_ICONS[type]} />
                                  <span>{FIELD_TYPE_LABELS[type]}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    });
                  })()}

                  <button type="button" className="form-builder-add-page" onClick={handleAddPage}>
                    <i className="fa-solid fa-plus" /> Add New Page
                  </button>
                </div>
              ) : (
                <>
                  <SortableContext items={sortedFields.map(f => f.id)} strategy={verticalListSortingStrategy}>
                    <div className="form-fields-list">
                      {sortedFields.map(field => (
                        <SortableFieldCard
                          key={field.id}
                          field={field}
                          isExpanded={expandedFieldId === field.id}
                          onToggle={() => setExpandedFieldId(expandedFieldId === field.id ? null : field.id)}
                          onEditField={handleEditField}
                          onDuplicateField={handleDuplicateField}
                          onRequestDeleteField={setFieldToDelete}
                        />
                      ))}
                    </div>
                  </SortableContext>

                  {sortedFields.length === 0 && (
                    <div className="form-builder-empty">
                      <i className="fa-solid fa-circle-plus" />
                      <p>Add your first question below</p>
                    </div>
                  )}

                  <div className="form-add-field">
                    <span className="form-add-field__label">Add question</span>
                    <div className="form-add-field__btns">
                      {(Object.keys(FIELD_TYPE_LABELS) as FormFieldType[]).map(type => (
                        <button
                          type="button"
                          key={type}
                          className="form-add-field__btn"
                          onClick={() => handleAddField(type, 0)}
                          title={FIELD_TYPE_LABELS[type]}
                        >
                          <i className={FIELD_TYPE_ICONS[type]} />
                          <span>{FIELD_TYPE_LABELS[type]}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </DndContext>
          </div>

          {/* Settings sidebar */}
          <aside
            className={`form-builder-settings ${showSettings ? 'form-builder-settings--open' : ''}`}
            aria-label="Form settings"
          >
            <div className="form-builder-settings__header">
              <span>Form settings</span>
              <button
                type="button"
                className="form-builder-settings__close"
                onClick={() => setShowSettings(false)}
                aria-label="Close form settings"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <div className="form-builder-settings__body">
              {isStorageNearLimit && (
                <div className="form-builder-settings__quota-warn" role="status">
                  <i className="fa-solid fa-hard-drive" aria-hidden="true" />
                  <span>
                    Storage is {storagePct}% full. Image uploads stop if your quota reaches 100%.
                  </span>
                </div>
              )}
              {/* Logo */}
              <div className="form-builder-settings__section">
                <span className="form-builder-settings__label">Logo</span>
                {form.logo_url && (
                  <img src={form.logo_url} alt="Logo" className="form-builder-settings__logo-preview" />
                )}
                <label className="form-builder-settings__upload-btn">
                  <i className="fa-solid fa-upload" />
                  {uploadLogo.isPending ? ' Uploading…' : form.logo_url ? ' Change logo' : ' Upload logo'}
                  <input type="file" accept="image/*" hidden onChange={handleLogoUpload} />
                </label>
                {form.logo_url && (
                  <button
                    type="button"
                    className="form-builder-settings__remove-logo"
                    onClick={() => updateForm.mutate({ logo_url: null })}
                  >
                    Remove logo
                  </button>
                )}
              </div>

              {/* Background color */}
              <div className="form-builder-settings__section">
                <label className="form-builder-settings__label" htmlFor="form-bg-color">Background color</label>
                <div className="form-builder-settings__swatches">
                  {BG_PRESETS.map(p => (
                    <button
                      key={p.value}
                      type="button"
                      className={`form-builder-settings__swatch ${localBgColor.toLowerCase() === p.value ? 'form-builder-settings__swatch--active' : ''}`}
                      style={{ backgroundColor: p.value }}
                      onClick={() => handleBgColorChange(p.value, true)}
                      title={p.label}
                      aria-label={`Set background to ${p.label}`}
                    />
                  ))}
                </div>
                <div className="form-builder-settings__color-row">
                  <input
                    id="form-bg-color"
                    type="color"
                    className="form-builder-settings__color"
                    value={localBgColor}
                    onChange={e => handleBgColorChange(e.target.value)}
                  />
                  <span className="form-builder-settings__hex">{localBgColor.toUpperCase()}</span>
                </div>
              </div>

              {/* Layout */}
              <div className="form-builder-settings__section">
                <label className="form-builder-settings__label" htmlFor="form-layout-select">Layout</label>
                <select
                  id="form-layout-select"
                  className="form-builder-settings__select"
                  value={form.layout_type}
                  onChange={e => updateForm.mutate({ layout_type: e.target.value as any })}
                >
                  <option value="single_page">Single page</option>
                  <option value="multi_page">Multi page</option>
                </select>
              </div>

              {/* Accepting responses */}
              <div className="form-builder-settings__section">
                <span className="form-builder-settings__label">Accepting responses</span>
                <label className="form-builder-settings__toggle">
                  <input
                    type="checkbox"
                    checked={form.accepts_responses}
                    onChange={e => updateForm.mutate({ accepts_responses: e.target.checked })}
                  />
                  <span>{form.accepts_responses ? 'Yes' : 'No (paused)'}</span>
                </label>
              </div>

              {/* Close at */}
              <div className="form-builder-settings__section">
                <div className="field-card__date-head">
                  <label className="form-builder-settings__label" htmlFor="form-close-at">Close at (optional)</label>
                  {form.closes_at && (
                    <button
                      type="button"
                      className="field-card__clear-link"
                      onClick={() => updateForm.mutate({ closes_at: null })}
                    >
                      Clear
                    </button>
                  )}
                </div>
                <input
                  id="form-close-at"
                  type="datetime-local"
                  className="form-builder-settings__date"
                  value={formatDateTimeLocal(form.closes_at)}
                  onChange={e =>
                    updateForm.mutate({
                      closes_at: e.target.value ? new Date(e.target.value).toISOString() : null,
                    })
                  }
                />
              </div>

              {/* Share link (published only) */}
              {form.is_published && (
                <div className="form-builder-settings__section">
                  <label className="form-builder-settings__label" htmlFor="form-share-link">Share link</label>
                  <div className="form-builder-settings__share">
                    <input id="form-share-link" className="form-builder-settings__share-input" readOnly value={shareUrl} />
                    <button
                      type="button"
                      className="form-builder-settings__copy-btn"
                      onClick={handleCopyLink}
                      aria-label="Copy share link"
                      title="Copy link"
                    >
                      <i className="fa-solid fa-copy" />
                    </button>
                  </div>
                </div>
              )}

              <div className="form-builder-settings__section">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setShowSettings(false);
                    navigate(`/forms/${form.id}/responses`);
                  }}
                >
                  <i className="fa-solid fa-chart-bar" /> View responses ({form.response_count ?? 0})
                </Button>
              </div>

              <div className="form-builder-settings__section">
                {form.is_published ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowUnpublishConfirm(true)}
                  >
                    <i className="fa-solid fa-eye-slash" /> Unpublish form
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    onClick={() => publishForm.mutate()}
                    loading={publishForm.isPending}
                  >
                    <i className="fa-solid fa-paper-plane" /> Publish form
                  </Button>
                )}
              </div>
            </div>
          </aside>
        </div>

        {/* Mobile settings overlay */}
        {showSettings && (
          <div className="form-builder-overlay" onClick={() => setShowSettings(false)} />
        )}
      </main>

      {/* Delete field confirmation */}
      <ConfirmModal
        isOpen={!!fieldToDelete}
        onClose={() => setFieldToDelete(null)}
        onConfirm={() => fieldToDelete && confirmDeleteField(fieldToDelete.id)}
        title="Delete question?"
        message={
          (form.response_count ?? 0) > 0
            ? `This form has ${form.response_count} collected response${form.response_count === 1 ? '' : 's'}. Deleting "${fieldToDelete?.label || 'Untitled Question'}" permanently removes all answers for this question.`
            : `Delete "${fieldToDelete?.label || 'Untitled Question'}" from this form?`
        }
        confirmText="Delete question"
        type="danger"
      />

      {/* Delete page confirmation */}
      <ConfirmModal
        isOpen={pageToDelete !== null}
        onClose={() => setPageToDelete(null)}
        onConfirm={() => pageToDelete !== null && executeDeletePage(pageToDelete)}
        title="Remove page?"
        message="Questions on this page will be moved to an adjacent page. No answers will be deleted."
        confirmText="Remove page"
        type="danger"
      />

      {/* Unpublish confirmation */}
      <ConfirmModal
        isOpen={showUnpublishConfirm}
        onClose={() => setShowUnpublishConfirm(false)}
        onConfirm={() => {
          updateForm.mutate(
            { is_published: false },
            { onSuccess: () => toast.success('Form unpublished') }
          );
          setShowUnpublishConfirm(false);
        }}
        title="Unpublish form?"
        message="Respondents will no longer be able to open or submit this form until you publish it again. Existing responses are kept safe."
        confirmText="Unpublish"
        type="danger"
      />
    </div>
  );
}
