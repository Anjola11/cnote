import { useState, useLayoutEffect, useRef, useEffect, useCallback } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formsApi, publicFormsApi } from '../services/formsApi';
import DatePicker from '../components/ui/DatePicker';
import ImageUploadField from '../components/forms/ImageUploadField';
import { formatHumanDate } from '../utils/dateFormat';
import { isUploadedImageList } from '../utils/imageUpload';
import type { AnswerIn, AnswerValue, FormField, PublicForm, UploadedFormImage } from '../types/forms';
import { gsap } from 'gsap';
import toast from 'react-hot-toast';
import './PublicFormPage.css';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_RE = /^[\d\s\-().+]{7,20}$/;

const COUNTRIES = [
  { code: '+234', label: 'NG +234' },
  { code: '+1', label: 'US/CA +1' },
  { code: '+44', label: 'GB +44' },
  { code: '+91', label: 'IN +91' },
  { code: '+233', label: 'GH +233' },
  { code: '+254', label: 'KE +254' },
  { code: '+27', label: 'ZA +27' },
  { code: '+49', label: 'DE +49' },
  { code: '+33', label: 'FR +33' },
  { code: '+61', label: 'AU +61' },
  { code: '+971', label: 'AE +971' },
  { code: '', label: 'Other (+)' },
];

// ─── Field Renderers ──────────────────────────────────────────────────────────

interface FieldProps {
  formId?: string;
  field: FormField;
  value: AnswerValue;
  onChange: (val: AnswerValue) => void;
  onInFlightChange?: (fieldId: string, count: number) => void;
  isPreview?: boolean;
  error?: string;
  errorId?: string;
}

function PhoneFieldRenderer({ field, value, onChange, error, errorId }: FieldProps) {
  const strVal = (value as string) || '';

  const parseInitial = (val: string) => {
    if (!val) return { code: '+234', local: '' };
    const match = COUNTRIES.find(c => c.code && val.startsWith(c.code));
    if (match) return { code: match.code, local: val.slice(match.code.length) };
    if (val.startsWith('+')) return { code: '', local: val };
    return { code: '+234', local: val };
  };

  const [selectedCode, setSelectedCode] = useState<string>(() => parseInitial(strVal).code);
  const [localNum, setLocalNum] = useState<string>(() => parseInitial(strVal).local);
  const lastEmittedRef = useRef<string>(strVal);

  useEffect(() => {
    if (strVal === lastEmittedRef.current) return;
    lastEmittedRef.current = strVal;
    const parsed = parseInitial(strVal);
    setSelectedCode(parsed.code);
    setLocalNum(parsed.local);
  }, [strVal]);

  const emitPhone = (code: string, local: string) => {
    const trimmed = local.trim();
    if (!trimmed) {
      lastEmittedRef.current = '';
      onChange('');
      return;
    }
    let combined = '';
    if (!code) {
      combined = trimmed.startsWith('+') ? trimmed : `+${trimmed}`;
    } else {
      const normalizedLocal = trimmed.startsWith('0') && code !== '+1' ? trimmed.slice(1) : trimmed;
      combined = `${code}${normalizedLocal}`;
    }
    lastEmittedRef.current = combined;
    onChange(combined);
  };

  const handleCodeChange = (newCode: string) => {
    setSelectedCode(newCode);
    emitPhone(newCode, localNum);
  };

  const handleLocalChange = (newLocal: string) => {
    setLocalNum(newLocal);
    emitPhone(selectedCode, newLocal);
  };

  return (
    <div className="pf-phone-container">
      <select
        className={`pf-phone-code ${error ? 'pf-input--error' : ''}`}
        aria-label="Country code"
        value={selectedCode}
        onChange={e => handleCodeChange(e.target.value)}
      >
        {COUNTRIES.map(c => (
          <option key={c.code || 'other'} value={c.code}>
            {c.label}
          </option>
        ))}
      </select>
      <input
        id={`field-${field.id}`}
        className={`pf-input pf-phone-input ${error ? 'pf-input--error' : ''}`}
        type="tel"
        inputMode="tel"
        aria-invalid={error ? true : undefined}
        aria-describedby={errorId}
        placeholder={selectedCode ? 'e.g. 8012345678' : '+49 151 2345678'}
        value={localNum}
        onChange={e => handleLocalChange(e.target.value)}
      />
    </div>
  );
}

function FieldRenderer({ formId, field, value, onChange, onInFlightChange, isPreview, error, errorId }: FieldProps) {
  const options = field.options || [];

  const getInitialOtherSingle = () => {
    const v = (value as string) || '';
    return field.allow_other && v !== '' && !options.includes(v) ? v : '';
  };
  const getInitialOtherMulti = () => {
    const list = Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string')
      : [];
    return field.allow_other ? list.find(v => !options.includes(v)) || '' : '';
  };

  const [otherText, setOtherText] = useState<string>(() =>
    field.type === 'multiple_choice_multi' ? getInitialOtherMulti() : getInitialOtherSingle()
  );
  const [otherChecked, setOtherChecked] = useState<boolean>(() =>
    field.type === 'multiple_choice_multi'
      ? Boolean(getInitialOtherMulti())
      : Boolean(getInitialOtherSingle())
  );

  // Re-sync local "Other" text if parent restores draft/resets form
  useEffect(() => {
    if (field.type === 'multiple_choice_single') {
      const v = (value as string) || '';
      if (field.allow_other && v !== '' && !options.includes(v)) {
        setOtherChecked(true);
        setOtherText(v);
      } else if (v === '' && !otherChecked) {
        setOtherText('');
      }
    } else if (field.type === 'multiple_choice_multi') {
      const list = Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string')
        : [];
      const custom = field.allow_other ? list.find(v => !options.includes(v)) : undefined;
      if (custom) {
        setOtherChecked(true);
        setOtherText(custom);
      } else if (list.length === 0 && !otherChecked) {
        setOtherText('');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, field.id]);

  const baseInputCls = `pf-input ${error ? 'pf-input--error' : ''}`;

  switch (field.type) {
    case 'short_answer':
    case 'email':
      return (
        <input
          id={`field-${field.id}`}
          className={baseInputCls}
          type={field.type === 'email' ? 'email' : 'text'}
          inputMode={field.type === 'email' ? 'email' : 'text'}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          placeholder={field.type === 'email' ? 'your@email.com' : 'Your answer'}
          value={(value as string) || ''}
          onChange={e => onChange(e.target.value)}
        />
      );

    case 'phone':
      return (
        <PhoneFieldRenderer
          field={field}
          value={value}
          onChange={onChange}
          error={error}
          errorId={errorId}
        />
      );

    case 'date':
      return (
        <DatePicker
          id={`field-${field.id}`}
          includeYear={field.date_config?.include_year !== false}
          minDate={field.date_config?.min_date}
          maxDate={field.date_config?.max_date}
          value={(value as string) || ''}
          onChange={onChange}
          error={!!error}
          surface="light"
        />
      );

    case 'image_upload':
      return (
        <ImageUploadField
          formId={formId || ''}
          field={field}
          value={isUploadedImageList(value) ? value : []}
          onChange={onChange}
          onInFlightChange={onInFlightChange}
          error={error}
          errorId={errorId}
          isPreview={isPreview}
        />
      );

    case 'long_answer':
      return (
        <textarea
          id={`field-${field.id}`}
          className={`${baseInputCls} pf-textarea`}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          placeholder="Your answer"
          rows={4}
          value={(value as string) || ''}
          onChange={e => onChange(e.target.value)}
        />
      );

    case 'multiple_choice_single': {
      const currentVal = (value as string) || '';
      const isOtherSelected =
        field.allow_other && currentVal !== '' && !options.includes(currentVal);

      return (
        <fieldset id={`field-${field.id}`} className="pf-fieldset" aria-describedby={errorId}>
          <div className="pf-options">
            {options.map((opt, idx) => (
              <label
                key={`${opt}-${idx}`}
                className={`pf-option-row ${currentVal === opt ? 'pf-option-row--selected' : ''}`}
              >
                <input
                  type="radio"
                  name={`field-${field.id}`}
                  checked={currentVal === opt}
                  onChange={() => {
                    setOtherChecked(false);
                    onChange(opt);
                  }}
                />
                <span>{opt}</span>
              </label>
            ))}
            {field.allow_other && (
              <div className={`pf-option-wrap ${isOtherSelected || otherChecked ? 'pf-option-row--selected' : ''}`}>
                <label className="pf-option-wrap__check">
                  <input
                    type="radio"
                    name={`field-${field.id}`}
                    checked={isOtherSelected || otherChecked}
                    onChange={() => {
                      setOtherChecked(true);
                      onChange(otherText || '');
                    }}
                  />
                  <span>Other</span>
                </label>
                {(isOtherSelected || otherChecked) && (
                  <input
                    type="text"
                    className="pf-input pf-input--other"
                    aria-label="Please specify other option"
                    placeholder="Please specify…"
                    value={isOtherSelected ? currentVal : otherText}
                    onChange={e => {
                      setOtherText(e.target.value);
                      onChange(e.target.value);
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </fieldset>
      );
    }

    case 'multiple_choice_multi': {
      const currentVals = (value as string[]) || [];
      const toggleOption = (opt: string) => {
        if (currentVals.includes(opt)) {
          onChange(currentVals.filter(v => v !== opt));
        } else {
          onChange([...currentVals, opt]);
        }
      };
      const otherInValues = currentVals.find(v => !options.includes(v));
      const isOtherOn = otherInValues !== undefined || otherChecked;

      return (
        <fieldset id={`field-${field.id}`} className="pf-fieldset" aria-describedby={errorId}>
          <div className="pf-options">
            {options.map((opt, idx) => (
              <label
                key={`${opt}-${idx}`}
                className={`pf-option-row ${currentVals.includes(opt) ? 'pf-option-row--selected' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={currentVals.includes(opt)}
                  onChange={() => toggleOption(opt)}
                />
                <span>{opt}</span>
              </label>
            ))}
            {field.allow_other && (
              <div className={`pf-option-wrap ${isOtherOn ? 'pf-option-row--selected' : ''}`}>
                <label className="pf-option-wrap__check">
                  <input
                    type="checkbox"
                    checked={isOtherOn}
                    onChange={e => {
                      const checked = e.target.checked;
                      setOtherChecked(checked);
                      const known = currentVals.filter(v => options.includes(v));
                      if (!checked) {
                        setOtherText('');
                        onChange(known);
                      } else if (otherText.trim()) {
                        onChange([...known, otherText.trim()]);
                      }
                    }}
                  />
                  <span>Other</span>
                </label>
                {isOtherOn && (
                  <input
                    type="text"
                    className="pf-input pf-input--other"
                    aria-label="Please specify other option"
                    placeholder="Please specify…"
                    value={otherInValues ?? otherText}
                    onChange={e => {
                      const newOther = e.target.value;
                      setOtherText(newOther);
                      const known = currentVals.filter(v => options.includes(v));
                      onChange(newOther.trim() ? [...known, newOther] : known);
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </fieldset>
      );
    }

    default:
      return null;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getPageStyle(form: PublicForm): React.CSSProperties {
  const bg = form.background_config;
  if (!bg) return {};
  if (bg.type === 'color') return { backgroundColor: bg.value };
  if (bg.type === 'gradient') return { background: bg.value };
  if (bg.type === 'image') {
    const safeUrl = String(bg.value || '').replace(/"/g, '\\"');
    return { backgroundImage: `url("${safeUrl}")`, backgroundSize: 'cover', backgroundPosition: 'center' };
  }
  return {};
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function PublicFormPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const isPreviewMode = searchParams.get('preview') === '1';

  const draftKey = id ? `cnote_pf_draft_${id}` : '';

  const {
    data: form,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['publicForm', id, isPreviewMode ? 'preview' : 'live'],
    queryFn: () => (isPreviewMode ? formsApi.getPreview(id!) : publicFormsApi.getForm(id!)),
    enabled: !!id,
    retry: false,
  });

  const [answers, setAnswers] = useState<Record<string, AnswerValue>>(() => {
    if (isPreviewMode || !draftKey) return {};
    try {
      const saved = sessionStorage.getItem(draftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        return parsed.answers || {};
      }
    } catch {
      // ignore corrupt sessionStorage
    }
    return {};
  });
  const [currentPage, setCurrentPage] = useState<number>(() => {
    if (isPreviewMode || !draftKey) return 0;
    try {
      const saved = sessionStorage.getItem(draftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        return typeof parsed.currentPage === 'number' ? parsed.currentPage : 0;
      }
    } catch {
      // ignore
    }
    return 0;
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [inFlightByField, setInFlightByField] = useState<Record<string, number>>({});
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const totalInFlightUploads = Object.values(inFlightByField).reduce((sum, n) => sum + n, 0);
  const handleInFlightChange = useCallback((fieldId: string, count: number) => {
    setInFlightByField(prev => {
      if ((prev[fieldId] ?? 0) === count) return prev;
      return { ...prev, [fieldId]: count };
    });
  }, []);
  const [submissionIdempotencyKey, setSubmissionIdempotencyKey] = useState(() =>
    crypto.randomUUID()
  );

  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');
  const pageContainerRef = useRef<HTMLDivElement>(null);

  // Persist in-progress draft in sessionStorage (live forms only)
  useEffect(() => {
    if (isPreviewMode || submitted || !draftKey) return;
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ answers, currentPage }));
    } catch {
      // quota or privacy mode
    }
  }, [answers, currentPage, draftKey, isPreviewMode, submitted]);

  // GSAP directional page transition (respects reduced motion)
  useLayoutEffect(() => {
    if (!form?.id || !pageContainerRef.current || prefersReducedMotion()) return;
    const startX = direction === 'forward' ? 32 : -32;
    gsap.fromTo(
      pageContainerRef.current,
      { x: startX, opacity: 0 },
      { x: 0, opacity: 1, duration: 0.22, ease: 'power2.out', clearProps: 'all' }
    );
  }, [currentPage, form?.id, direction]);

  // GSAP shake effect on invalid fields
  useEffect(() => {
    if (!form || prefersReducedMotion()) return;
    const errorFieldIds = Object.keys(errors);
    if (errorFieldIds.length === 0) return;

    errorFieldIds.forEach(fid => {
      const el = document.getElementById(`field-${fid}`)?.closest('.pf-question-card');
      if (el) {
        const tl = gsap.timeline();
        tl.to(el, { x: -6, duration: 0.05 })
          .to(el, { x: 6, duration: 0.05 })
          .to(el, { x: -4, duration: 0.05 })
          .to(el, { x: 4, duration: 0.05 })
          .to(el, { x: 0, duration: 0.05, clearProps: 'x' });
      }
    });
  }, [errors, form]);

  if (isLoading) {
    return (
      <div className="pf-shell pf-shell--loading">
        <div className="pf-loader">
          <i className="fa-solid fa-spinner fa-spin" />
          <span>Loading form…</span>
        </div>
      </div>
    );
  }

  if (error || !form) {
    const status = (error as any)?.response?.status;
    const isNotFound = status === 404;
    const isRateLimited = status === 429;
    return (
      <div className="pf-shell">
        <div className="pf-state-card">
          <i className="fa-solid fa-circle-exclamation pf-state-card__icon" />
          <h1 className="pf-state-card__title">
            {isNotFound
              ? 'Form not found'
              : isRateLimited
                ? 'Too many requests'
                : 'Could not load form'}
          </h1>
          <p className="pf-state-card__sub">
            {isNotFound
              ? 'This form may have been deleted, unpublished, or the link is incorrect.'
              : isRateLimited
                ? 'Too many people are opening this form right now. Please wait a moment and try again.'
                : 'Something went wrong while loading this form. Please check your connection and retry.'}
          </p>
          {!isNotFound && (
            <button type="button" className="pf-cta-button" onClick={() => refetch()}>
              <i className="fa-solid fa-rotate-right" /> Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  // Immediate closed state before the user fills anything out
  if (!form.is_preview && form.is_accepting === false) {
    return (
      <div className="pf-shell" style={getPageStyle(form)}>
        <div className="pf-state-card">
          <i className="fa-solid fa-lock pf-state-card__icon" />
          <h1 className="pf-state-card__title">{form.title || 'Form closed'}</h1>
          <p className="pf-state-card__sub">
            {form.closed_reason || 'This form is no longer accepting responses.'}
          </p>
        </div>
      </div>
    );
  }

  const isMultiPage = form.layout_type === 'multi_page';
  const fieldsByPage: Record<number, FormField[]> = {};
  form.fields.forEach(f => {
    const pg = isMultiPage ? (f.page ?? 0) : 0;
    if (!fieldsByPage[pg]) fieldsByPage[pg] = [];
    fieldsByPage[pg].push(f);
  });
  const pages = Object.keys(fieldsByPage).map(Number).sort((a, b) => a - b);
  const totalPages = isMultiPage ? Math.max(1, pages.length) : 1;
  const safePageIdx = Math.min(currentPage, totalPages - 1);
  const currentPageFields = isMultiPage
    ? (fieldsByPage[pages[safePageIdx]] || [])
    : form.fields;

  const updateAnswer = (fieldId: string, val: AnswerValue) => {
    setAnswers(prev => ({ ...prev, [fieldId]: val }));
    if (errors[fieldId]) {
      setErrors(prev => {
        const next = { ...prev };
        delete next[fieldId];
        return next;
      });
    }
  };

  const scrollToFirstError = (fieldIds: string[], errorMap: Record<string, string>) => {
    const firstId = fieldIds.find(fid => errorMap[fid]);
    if (!firstId) return;
    requestAnimationFrame(() => {
      const el = document.getElementById(`field-${firstId}`);
      const card = el?.closest('.pf-question-card') || el;
      card?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      if (el && typeof (el as HTMLElement).focus === 'function' && el.tagName !== 'FIELDSET' && el.tagName !== 'DIV') {
        (el as HTMLElement).focus({ preventScroll: true });
      }
    });
  };

  const validatePage = (fields: FormField[]): boolean => {
    const newErrors = { ...errors };
    let isValid = true;

    for (const f of fields) {
      delete newErrors[f.id];
    }

    for (const field of fields) {
      const val = answers[field.id];

      if (field.is_required) {
        if (
          val == null ||
          (typeof val === 'string' && !val.trim()) ||
          (Array.isArray(val) && val.length === 0)
        ) {
          newErrors[field.id] = 'This field is required.';
          isValid = false;
          continue;
        }
      }

      if (val == null || (typeof val === 'string' && !val.trim())) {
        continue;
      }

      if (field.type === 'email' && !EMAIL_RE.test(String(val))) {
        newErrors[field.id] = 'Please enter a valid email address.';
        isValid = false;
      }

      if (field.type === 'phone' && !PHONE_RE.test(String(val).trim())) {
        newErrors[field.id] = 'Please enter a valid phone number.';
        isValid = false;
      }

      if (field.type === 'date' && field.date_config) {
        const s = String(val);
        if (field.date_config.min_date && s < field.date_config.min_date) {
          newErrors[field.id] = `Date must not be before ${formatHumanDate(field.date_config.min_date)}.`;
          isValid = false;
        }
        if (field.date_config.max_date && s > field.date_config.max_date) {
          newErrors[field.id] = `Date must not be after ${formatHumanDate(field.date_config.max_date)}.`;
          isValid = false;
        }
      }
    }

    setErrors(newErrors);
    if (!isValid) {
      scrollToFirstError(fields.map(f => f.id), newErrors);
    }
    return isValid;
  };

  const handleNext = () => {
    if (totalInFlightUploads > 0) {
      toast('Please wait for images to finish uploading.');
      return;
    }
    if (!validatePage(currentPageFields)) return;
    setDirection('forward');
    setCurrentPage(safePageIdx + 1);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  const handleBack = () => {
    setDirection('backward');
    setCurrentPage(Math.max(0, safePageIdx - 1));
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  const handleSubmit = async () => {
    if (totalInFlightUploads > 0) {
      toast('Please wait for images to finish uploading.');
      return;
    }
    if (!validatePage(currentPageFields)) return;

    if (form.is_preview) {
      toast('Preview mode — responses are not recorded.', { icon: '👀' });
      return;
    }

    setSubmitting(true);
    setSubmitError('');

    const fieldTypeMap = new Map(form.fields.map(f => [f.id, f.type]));
    const answersList: AnswerIn[] = Object.entries(answers)
      .filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && v.length === 0))
      .map(([field_id, value]) => {
        if (fieldTypeMap.get(field_id) === 'image_upload' && Array.isArray(value)) {
          const refs = (value as UploadedFormImage[]).map(item => ({
            media_id: item.media_id,
            claim_token: item.claim_token,
          }));
          return { field_id, value: refs };
        }
        return { field_id, value };
      });

    try {
      await publicFormsApi.submitResponse(id!, answersList, submissionIdempotencyKey);
      if (draftKey) {
        try {
          sessionStorage.removeItem(draftKey);
        } catch {
          // ignore
        }
      }
      setSubmitted(true);
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    } catch (err: any) {
      if (err?.response?.status === 429) {
        setSubmitError('Too many submissions from this network. Please wait a moment and try again.');
        return;
      }
      const errorContainer = err?.response?.data?.message || err?.response?.data?.detail;
      if (typeof errorContainer === 'string') {
        setSubmitError(errorContainer);
      } else if (errorContainer?.errors && Array.isArray(errorContainer.errors)) {
        const apiErrors: Record<string, string> = {};
        let redirectPageIdx: number | null = null;

        for (const e of errorContainer.errors) {
          apiErrors[e.field_id] = e.error;
          if (redirectPageIdx === null) {
            const errField = form.fields.find(f => f.id === e.field_id);
            if (errField && isMultiPage) {
              const targetPageIdx = pages.indexOf(errField.page);
              if (targetPageIdx !== -1 && targetPageIdx !== safePageIdx) {
                redirectPageIdx = targetPageIdx;
              }
            }
          }
        }

        setErrors(apiErrors);
        if (redirectPageIdx !== null) {
          setDirection(redirectPageIdx > safePageIdx ? 'forward' : 'backward');
          setCurrentPage(redirectPageIdx);
          toast.error('Please correct errors on this page.');
        } else {
          scrollToFirstError(currentPageFields.map(f => f.id), apiErrors);
        }
      } else {
        setSubmitError('Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetAndSubmitAnother = () => {
    setAnswers({});
    setErrors({});
    setCurrentPage(0);
    setSubmitError('');
    setSubmitted(false);
    setSubmissionIdempotencyKey(crypto.randomUUID());
  };

  const pageStyle = getPageStyle(form);

  if (submitted) {
    const signupUrl = `${window.location.origin}/signup`;
    return (
      <div className="pf-shell" style={pageStyle}>
        <div className="pf-state-card pf-state-card--success">
          <div className="pf-success-icon-wrap">
            <i className="fa-solid fa-check" />
          </div>
          <h1 className="pf-state-card__title">Thank you</h1>
          <p className="pf-state-card__sub" style={{ margin: 0 }}>Your response has been recorded.</p>

          <button
            type="button"
            className="pf-nav__back pf-reset-btn"
            onClick={handleResetAndSubmitAnother}
          >
            Submit another response
          </button>

          <div className="pf-cta-divider" />

          <div className="pf-cta-section">
            <h2 className="pf-cta-title">Create your own forms with Cnote</h2>
            <p className="pf-cta-desc">
              Cnote lets you build forms, share notes, and collect responses for free.
            </p>
            <a href={signupUrl} className="pf-cta-button">
              Get Started for Free
              <i className="fa-solid fa-arrow-right" />
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pf-shell" style={pageStyle}>
      <form
        className="pf-container"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (isMultiPage && safePageIdx < totalPages - 1) {
            handleNext();
          } else {
            handleSubmit();
          }
        }}
      >
        {form.is_preview && (
          <div className="pf-preview-banner" role="status">
            <i className="fa-solid fa-eye" />
            <span>Preview mode — submissions are disabled</span>
          </div>
        )}

        {form.logo_url && (
          <div className="pf-logo-wrap">
            <img src={form.logo_url} alt="Form logo" className="pf-logo" />
          </div>
        )}

        <div className="pf-header-card pf-card">
          <h1 className="pf-form-title">{form.title}</h1>
          {form.description && <p className="pf-form-desc">{form.description}</p>}
        </div>

        {isMultiPage && totalPages > 1 && (
          <div className="pf-progress">
            <div className="pf-progress__bar">
              <div
                className="pf-progress__fill"
                style={{ width: `${((safePageIdx + 1) / totalPages) * 100}%` }}
              />
            </div>
            <span className="pf-progress__label">Step {safePageIdx + 1} of {totalPages}</span>
          </div>
        )}

        <div ref={pageContainerRef} className="pf-fields-container">
          {currentPageFields.map(field => {
            const errMsg = errors[field.id];
            const errId = errMsg ? `err-${field.id}` : undefined;
            return (
              <div key={field.id} className="pf-card pf-question-card">
                <label className="pf-question-label" htmlFor={`field-${field.id}`}>
                  {field.label || 'Untitled Question'}
                  {field.is_required && <span className="pf-required" aria-label="required"> *</span>}
                </label>
                <FieldRenderer
                  formId={id}
                  field={field}
                  value={answers[field.id] ?? null}
                  onChange={val => updateAnswer(field.id, val)}
                  onInFlightChange={handleInFlightChange}
                  isPreview={form.is_preview}
                  error={errMsg}
                  errorId={errId}
                />
                {errMsg && (
                  <p id={errId} role="alert" className="pf-field-error">
                    <i className="fa-solid fa-circle-exclamation" /> {errMsg}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {submitError && (
          <p role="alert" className="pf-submit-error">
            <i className="fa-solid fa-circle-exclamation" /> {submitError}
          </p>
        )}

        <div className={`pf-nav ${isMultiPage && safePageIdx > 0 ? 'pf-nav--has-back' : ''}`}>
          {isMultiPage && safePageIdx > 0 && (
            <button type="button" className="pf-nav__back" onClick={handleBack}>
              <i className="fa-solid fa-arrow-left" /> Back
            </button>
          )}
          {isMultiPage && safePageIdx < totalPages - 1 ? (
            <button type="submit" className="pf-nav__next" disabled={totalInFlightUploads > 0}>
              {totalInFlightUploads > 0 ? (
                <><i className="fa-solid fa-spinner fa-spin" /> Uploading images…</>
              ) : (
                <>Next <i className="fa-solid fa-arrow-right" /></>
              )}
            </button>
          ) : (
            <button type="submit" className="pf-nav__submit" disabled={submitting || totalInFlightUploads > 0}>
              {submitting ? (
                <><i className="fa-solid fa-spinner fa-spin" /> Submitting…</>
              ) : totalInFlightUploads > 0 ? (
                <><i className="fa-solid fa-spinner fa-spin" /> Uploading images…</>
              ) : form.is_preview ? (
                'Submit (Preview)'
              ) : (
                'Submit'
              )}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
