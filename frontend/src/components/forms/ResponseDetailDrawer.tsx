import { useState, useEffect, useMemo } from 'react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import Button from '../ui/Button';
import DatePicker from '../ui/DatePicker';
import { formatHumanDate } from '../../utils/dateFormat';
import { formatFileSize, isUploadedImageList } from '../../utils/imageUpload';
import type { LightboxImageItem } from './ImageLightbox';
import type { AnswerIn, FormField, FormResponseItem, UploadedFormImage } from '../../types/forms';
import './ResponseDetailDrawer.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[\d\s\-().+]{7,20}$/;

interface ResponseDetailDrawerProps {
  isOpen: boolean;
  response: FormResponseItem | null;
  responseIndex: number;
  totalInPage: number;
  globalNumber?: number;
  fields: FormField[];
  isSaving?: boolean;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onDelete: (responseId: string) => void;
  onSave: (responseId: string, answers: AnswerIn[]) => Promise<void>;
  onOpenImage?: (images: LightboxImageItem[], index: number) => void;
}

function getFieldAnswerMap(response: FormResponseItem | null): Map<string, any> {
  const map = new Map<string, any>();
  if (!response) return map;
  for (const a of response.answers) {
    map.set(a.field_id, a.value);
  }
  return map;
}

function isOptionMismatch(field: FormField, val: any): boolean {
  if (field.type !== 'multiple_choice_single' && field.type !== 'multiple_choice_multi') return false;
  if (val == null || val === '' || (Array.isArray(val) && val.length === 0)) return false;
  const opts = new Set(field.options || []);
  if (field.type === 'multiple_choice_single') {
    return !field.allow_other && !opts.has(String(val));
  }
  const list = Array.isArray(val) ? val : [val];
  if (field.allow_other) {
    return list.filter(v => !opts.has(v)).length > 1;
  }
  return list.some(v => !opts.has(v));
}

export default function ResponseDetailDrawer({
  isOpen,
  response,
  responseIndex,
  totalInPage,
  globalNumber,
  fields,
  isSaving = false,
  onClose,
  onPrev,
  onNext,
  onDelete,
  onSave,
  onOpenImage,
}: ResponseDetailDrawerProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftValues, setDraftValues] = useState<Record<string, any>>({});
  const [otherSingleText, setOtherSingleText] = useState<Record<string, string>>({});
  const [otherMultiChecked, setOtherMultiChecked] = useState<Record<string, boolean>>({});
  const [otherMultiText, setOtherMultiText] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState(false);

  const answerMap = useMemo(() => getFieldAnswerMap(response), [response]);

  // Reset editing state when switching responses or closing
  useEffect(() => {
    setIsEditing(false);
    setErrors({});
    setCopiedId(false);
  }, [response?.id, isOpen]);

  // Escape key & body scroll lock (coordinated with Modal.tsx counter)
  useEffect(() => {
    if (!isOpen) return;
    const win = window as any;
    win.__cnoteModalOpenCount = (win.__cnoteModalOpenCount || 0) + 1;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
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
  }, [isOpen, onClose]);

  if (!isOpen || !response) return null;

  const startEditing = () => {
    const nextDraft: Record<string, any> = {};
    const nextOtherSingle: Record<string, string> = {};
    const nextOtherMultiChecked: Record<string, boolean> = {};
    const nextOtherMultiText: Record<string, string> = {};

    for (const f of fields) {
      const raw = answerMap.get(f.id);
      const opts = f.options || [];
      if (f.type === 'multiple_choice_multi') {
        const list = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : [];
        const custom = f.allow_other ? list.find(v => !opts.includes(v)) : undefined;
        nextDraft[f.id] = list.filter(v => opts.includes(v) || !f.allow_other);
        if (custom) {
          nextOtherMultiChecked[f.id] = true;
          nextOtherMultiText[f.id] = custom;
        }
      } else if (f.type === 'multiple_choice_single') {
        const strVal = raw != null ? String(raw) : '';
        if (f.allow_other && strVal && !opts.includes(strVal)) {
          nextDraft[f.id] = '__other__';
          nextOtherSingle[f.id] = strVal;
        } else {
          nextDraft[f.id] = strVal;
        }
      } else if (f.type === 'image_upload') {
        nextDraft[f.id] = isUploadedImageList(raw) ? raw.map(item => ({ ...item })) : [];
      } else {
        nextDraft[f.id] = raw != null ? String(raw) : '';
      }
    }

    setDraftValues(nextDraft);
    setOtherSingleText(nextOtherSingle);
    setOtherMultiChecked(nextOtherMultiChecked);
    setOtherMultiText(nextOtherMultiText);
    setErrors({});
    setIsEditing(true);
  };

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(response.id);
      setCopiedId(true);
      toast.success('Response ID copied');
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      toast.error('Could not copy ID');
    }
  };

  const handleSave = async () => {
    const nextErrors: Record<string, string> = {};
    const answersPayload: AnswerIn[] = [];

    for (const f of fields) {
      let val: any;
      if (f.type === 'multiple_choice_single') {
        const selected = draftValues[f.id] ?? '';
        val = selected === '__other__' ? (otherSingleText[f.id] || '').trim() : selected;
      } else if (f.type === 'multiple_choice_multi') {
        const selectedList: string[] = Array.isArray(draftValues[f.id]) ? [...draftValues[f.id]] : [];
        if (f.allow_other && otherMultiChecked[f.id]) {
          const custom = (otherMultiText[f.id] || '').trim();
          if (custom) selectedList.push(custom);
        }
        val = selectedList;
      } else {
        val = draftValues[f.id] ?? '';
      }

      const isEmpty =
        val == null ||
        (typeof val === 'string' && !val.trim()) ||
        (Array.isArray(val) && val.length === 0);

      if (f.is_required && isEmpty) {
        nextErrors[f.id] = 'This field is required.';
        continue;
      }

      if (!isEmpty && f.type === 'email' && !EMAIL_RE.test(String(val))) {
        nextErrors[f.id] = 'Please enter a valid email address.';
        continue;
      }

      if (!isEmpty && f.type === 'phone' && !PHONE_RE.test(String(val).trim())) {
        nextErrors[f.id] = 'Please enter a valid phone number.';
        continue;
      }

      if (!isEmpty && f.type === 'date' && f.date_config) {
        const minDate = f.date_config.min_date;
        const maxDate = f.date_config.max_date;
        if (minDate && String(val) < minDate) {
          nextErrors[f.id] = `Date must not be before ${formatHumanDate(minDate)}.`;
          continue;
        }
        if (maxDate && String(val) > maxDate) {
          nextErrors[f.id] = `Date must not be after ${formatHumanDate(maxDate)}.`;
          continue;
        }
      }

      answersPayload.push({ field_id: f.id, value: val });
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      toast.error('Please fix the highlighted fields.');
      return;
    }

    try {
      await onSave(response.id, answersPayload);
      setIsEditing(false);
      setErrors({});
      toast.success('Response updated');
    } catch {
      // useEditResponse handles error toast/revert
    }
  };

  return (
    <div className="resp-drawer-overlay" onClick={onClose}>
      <aside
        className="resp-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Response details"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="resp-drawer__header">
          <div className="resp-drawer__title-group">
            <div className="resp-drawer__title-row">
              <h2>Response {globalNumber ? `#${globalNumber}` : ''}</h2>
              <span className="resp-drawer__pos">
                {responseIndex + 1} / {totalInPage} on page
              </span>
            </div>
            <div className="resp-drawer__meta">
              <span>{format(new Date(response.submitted_at), 'MMM d, yyyy · HH:mm')}</span>
              <button
                type="button"
                className="resp-drawer__copy-id"
                onClick={handleCopyId}
                title="Copy full response ID"
              >
                <i className={`fa-solid ${copiedId ? 'fa-check' : 'fa-copy'}`} />
                <span>{response.id.slice(0, 8)}</span>
              </button>
            </div>
          </div>

          <div className="resp-drawer__header-actions">
            <div className="resp-drawer__nav">
              <button
                type="button"
                className="resp-drawer__icon-btn"
                onClick={onPrev}
                disabled={responseIndex <= 0}
                aria-label="Previous response"
                title="Previous response"
              >
                <i className="fa-solid fa-chevron-left" />
              </button>
              <button
                type="button"
                className="resp-drawer__icon-btn"
                onClick={onNext}
                disabled={responseIndex >= totalInPage - 1}
                aria-label="Next response"
                title="Next response"
              >
                <i className="fa-solid fa-chevron-right" />
              </button>
            </div>
            <button
              type="button"
              className="resp-drawer__icon-btn"
              onClick={onClose}
              aria-label="Close drawer"
              title="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
        </div>

        <div className="resp-drawer__body">
          {fields.length === 0 ? (
            <p className="resp-drawer__empty">This form has no questions configured.</p>
          ) : (
            fields.map((field) => {
              const rawVal = answerMap.get(field.id);
              const mismatch = !isEditing && isOptionMismatch(field, rawVal);
              const fieldError = errors[field.id];

              return (
                <div key={field.id} className="resp-drawer__field">
                  <div className="resp-drawer__field-label">
                    <span>{field.label || 'Untitled'}</span>
                    {field.is_required && <span className="resp-drawer__req">*</span>}
                  </div>

                  {!isEditing ? (
                    <div className="resp-drawer__field-value">
                      {mismatch && (
                        <span className="resp-drawer__mismatch-badge">
                          <i className="fa-solid fa-triangle-exclamation" /> Option no longer in form
                        </span>
                      )}
                      {rawVal == null || rawVal === '' || (Array.isArray(rawVal) && rawVal.length === 0) ? (
                        <span className="resp-drawer__empty-val">—</span>
                      ) : field.type === 'image_upload' && isUploadedImageList(rawVal) ? (
                        <div className="resp-drawer__gallery">
                          {rawVal.map((img, idx) => (
                            <button
                              key={img.media_id || `${img.url}-${idx}`}
                              type="button"
                              className="resp-drawer__gallery-item"
                              onClick={() => onOpenImage?.(rawVal, idx)}
                              title={img.filename}
                            >
                              <img src={img.thumbnail_url || img.url} alt={img.filename} loading="lazy" decoding="async" />
                              <span className="resp-drawer__gallery-name">{img.filename}</span>
                            </button>
                          ))}
                        </div>
                      ) : field.type === 'date' ? (
                        <span>{formatHumanDate(String(rawVal))}</span>
                      ) : Array.isArray(rawVal) ? (
                        <div className="resp-drawer__tags">
                          {rawVal.map((item, idx) => (
                            <span key={`${item}-${idx}`} className="resp-drawer__tag">
                              {String(item)}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="resp-drawer__text">{String(rawVal)}</p>
                      )}
                    </div>
                  ) : (
                    <div className="resp-drawer__editor">
                      {field.type === 'image_upload' ? (
                        <div className="resp-drawer__edit-gallery">
                          {(() => {
                            const origList: UploadedFormImage[] = isUploadedImageList(rawVal) ? rawVal : [];
                            const keptList: UploadedFormImage[] = Array.isArray(draftValues[field.id])
                              ? draftValues[field.id]
                              : [];
                            const keptIds = new Set(keptList.map(i => i.media_id));
                            if (origList.length === 0) {
                              return <span className="resp-drawer__empty-val">No images attached</span>;
                            }
                            return origList.map(img => {
                              const isKept = keptIds.has(img.media_id);
                              return (
                                <div
                                  key={img.media_id}
                                  className={`resp-drawer__edit-img-row ${!isKept ? 'resp-drawer__edit-img-row--removed' : ''}`}
                                >
                                  <img
                                    src={img.thumbnail_url || img.url}
                                    alt={img.filename}
                                    loading="lazy"
                                    decoding="async"
                                    width={40}
                                    height={40}
                                    className="resp-drawer__edit-thumb"
                                  />
                                  <div className="resp-drawer__edit-img-info">
                                    <span>{img.filename}</span>
                                    <small>{formatFileSize(img.size_bytes)}</small>
                                  </div>
                                  <button
                                    type="button"
                                    className="resp-drawer__edit-img-btn"
                                    onClick={() => {
                                      setDraftValues(prev => {
                                        const cur: UploadedFormImage[] = Array.isArray(prev[field.id])
                                          ? prev[field.id]
                                          : [];
                                        return {
                                          ...prev,
                                          [field.id]: isKept
                                            ? cur.filter(item => item.media_id !== img.media_id)
                                            : [...cur, img],
                                        };
                                      });
                                    }}
                                  >
                                    {isKept ? 'Remove' : 'Undo'}
                                  </button>
                                </div>
                              );
                            });
                          })()}
                        </div>
                      ) : field.type === 'long_answer' ? (
                        <textarea
                          className={`resp-drawer__input resp-drawer__textarea ${fieldError ? 'resp-drawer__input--error' : ''}`}
                          rows={4}
                          value={draftValues[field.id] ?? ''}
                          onChange={(e) => setDraftValues(prev => ({ ...prev, [field.id]: e.target.value }))}
                        />
                      ) : field.type === 'date' ? (
                        <DatePicker
                          includeYear={field.date_config?.include_year !== false}
                          minDate={field.date_config?.min_date}
                          maxDate={field.date_config?.max_date}
                          value={draftValues[field.id] ?? ''}
                          onChange={(val) => setDraftValues(prev => ({ ...prev, [field.id]: val }))}
                          error={!!fieldError}
                        />
                      ) : field.type === 'multiple_choice_single' ? (
                        <div className="resp-drawer__choices">
                          <select
                            className={`resp-drawer__input ${fieldError ? 'resp-drawer__input--error' : ''}`}
                            value={draftValues[field.id] ?? ''}
                            onChange={(e) => setDraftValues(prev => ({ ...prev, [field.id]: e.target.value }))}
                          >
                            <option value="">—</option>
                            {(field.options || []).map((opt, idx) => (
                              <option key={`${opt}-${idx}`} value={opt}>{opt}</option>
                            ))}
                            {field.allow_other && (
                              <option value="__other__">Other (custom value)</option>
                            )}
                          </select>
                          {draftValues[field.id] === '__other__' && (
                            <input
                              type="text"
                              className="resp-drawer__input"
                              placeholder="Enter custom value"
                              value={otherSingleText[field.id] ?? ''}
                              onChange={(e) => setOtherSingleText(prev => ({ ...prev, [field.id]: e.target.value }))}
                            />
                          )}
                        </div>
                      ) : field.type === 'multiple_choice_multi' ? (
                        <div className="resp-drawer__choices">
                          {(field.options || []).map((opt, idx) => {
                            const list: string[] = Array.isArray(draftValues[field.id]) ? draftValues[field.id] : [];
                            const checked = list.includes(opt);
                            return (
                              <label key={`${opt}-${idx}`} className="resp-drawer__choice-row">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    setDraftValues(prev => {
                                      const cur: string[] = Array.isArray(prev[field.id]) ? prev[field.id] : [];
                                      return {
                                        ...prev,
                                        [field.id]: e.target.checked
                                          ? [...cur, opt]
                                          : cur.filter(v => v !== opt),
                                      };
                                    });
                                  }}
                                />
                                <span>{opt}</span>
                              </label>
                            );
                          })}
                          {field.allow_other && (
                            <div className="resp-drawer__other-multi">
                              <label className="resp-drawer__choice-row">
                                <input
                                  type="checkbox"
                                  checked={!!otherMultiChecked[field.id]}
                                  onChange={(e) => {
                                    setOtherMultiChecked(prev => ({ ...prev, [field.id]: e.target.checked }));
                                  }}
                                />
                                <span>Other</span>
                              </label>
                              {otherMultiChecked[field.id] && (
                                <input
                                  type="text"
                                  className="resp-drawer__input"
                                  placeholder="Enter custom value"
                                  value={otherMultiText[field.id] ?? ''}
                                  onChange={(e) => setOtherMultiText(prev => ({ ...prev, [field.id]: e.target.value }))}
                                />
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        <input
                          type={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
                          className={`resp-drawer__input ${fieldError ? 'resp-drawer__input--error' : ''}`}
                          value={draftValues[field.id] ?? ''}
                          onChange={(e) => setDraftValues(prev => ({ ...prev, [field.id]: e.target.value }))}
                        />
                      )}
                      {fieldError && <span className="resp-drawer__error">{fieldError}</span>}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="resp-drawer__footer">
          {!isEditing ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                icon="fa-solid fa-trash"
                onClick={() => onDelete(response.id)}
              >
                Delete
              </Button>
              <Button variant="primary" size="sm" icon="fa-solid fa-pen" onClick={startEditing}>
                Edit response
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={isSaving}
                onClick={() => {
                  setIsEditing(false);
                  setErrors({});
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon="fa-solid fa-check"
                loading={isSaving}
                onClick={handleSave}
              >
                Save changes
              </Button>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
