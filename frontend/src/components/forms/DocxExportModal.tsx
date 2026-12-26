import { useState, useMemo, useEffect, useRef } from 'react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import Button from '../ui/Button';
import { formsApi } from '../../services/formsApi';
import { formatHumanDate } from '../../utils/dateFormat';
import { isUploadedImageList } from '../../utils/imageUpload';
import type { DocxExportOptions } from '../../utils/docxExport';
import type { Form, FormResponseItem } from '../../types/forms';
import DocxResponseOrderModal from './DocxResponseOrderModal';
import './DocxExportModal.css';

function formatCellValue(val: any, fieldType?: string): string {
  if (val === null || val === undefined || val === '') return '—';
  if (fieldType === 'image_upload' && isUploadedImageList(val)) {
    return val.map(img => img.filename).join(', ');
  }
  if (Array.isArray(val)) {
    return val.length > 0 ? val.join(', ') : '—';
  }
  if (fieldType === 'date') {
    return formatHumanDate(String(val));
  }
  return String(val);
}

interface DocxExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  form: Form;
  responses: FormResponseItem[];
}

export default function DocxExportModal({
  isOpen,
  onClose,
  form,
  responses,
}: DocxExportModalProps) {
  const [allResponses, setAllResponses] = useState<FormResponseItem[]>(responses);
  const [orderedResponses, setOrderedResponses] = useState<FormResponseItem[]>(responses);
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [loadedCount, setLoadedCount] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isOrderModalOpen, setIsOrderModalOpen] = useState(false);

  // Quick move inputs in the sidebar
  const [sidebarFrom, setSidebarFrom] = useState('');
  const [sidebarTo, setSidebarTo] = useState('');

  // Preview pagination controls
  const [previewPage, setPreviewPage] = useState(1);
  const [previewPageSize, setPreviewPageSize] = useState<number>(20);

  // Always fetch the full dataset from offset = 0 once when opened (never slice from current page)
  useEffect(() => {
    if (!isOpen || !form?.id) return;

    let isMounted = true;
    setIsLoadingAll(true);
    setLoadFailed(false);
    setLoadedCount(0);
    setPreviewPage(1);

    async function fetchAllResponses() {
      try {
        const loaded: FormResponseItem[] = [];
        let offset = 0;
        const pageSize = 200;
        while (isMounted) {
          const batch = await formsApi.listResponses(form.id, { limit: pageSize, offset, sort: 'newest' });
          if (!isMounted || !batch || batch.length === 0) break;
          loaded.push(...batch);
          setLoadedCount(loaded.length);
          offset += batch.length;
          if (batch.length < pageSize) break;
        }
        if (isMounted) {
          setAllResponses(loaded);
          setOrderedResponses(loaded);
        }
      } catch (err) {
        console.warn('Could not fetch all responses for export', err);
        if (isMounted) {
          setLoadFailed(true);
          toast.error('Could not load all responses for export. Showing current page only.');
          setAllResponses(responses);
          setOrderedResponses(responses);
        }
      } finally {
        if (isMounted) {
          setIsLoadingAll(false);
        }
      }
    }

    fetchAllResponses();
    return () => {
      isMounted = false;
    };
    // Intentionally depend only on modal open state and form id to avoid re-fetching on row reorder
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, form?.id]);

  // Body scroll lock & Escape close (only when nested order modal is closed)
  useEffect(() => {
    if (!isOpen) return;
    const win = window as any;
    win.__cnoteModalOpenCount = (win.__cnoteModalOpenCount || 0) + 1;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isOrderModalOpen) {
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
  }, [isOpen, isOrderModalOpen, onClose]);

  const sortedFields = useMemo(() => {
    return form ? [...form.fields].sort((a, b) => a.order - b.order) : [];
  }, [form]);

  // Map of initial 1-based index by response ID
  const originalIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    allResponses.forEach((res, i) => {
      map.set(res.id, i + 1);
    });
    return map;
  }, [allResponses]);

  const hasCustomOrder = useMemo(() => {
    if (orderedResponses.length !== allResponses.length) return false;
    return orderedResponses.some((res, idx) => {
      return originalIndexMap.get(res.id) !== idx + 1;
    });
  }, [orderedResponses, allResponses, originalIndexMap]);

  // Initial orientation: forms with 5 or more fields look much better in Landscape!
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>(() => {
    return sortedFields.length >= 4 ? 'landscape' : 'portrait';
  });

  const [margins, setMargins] = useState<'normal' | 'compact'>('normal');
  const [includeTitle, setIncludeTitle] = useState(true);
  const [includeMeta, setIncludeMeta] = useState(true);
  const [includeIndex, setIncludeIndex] = useState(true);
  const [includeTimestamp, setIncludeTimestamp] = useState(true);
  const [includeResponseId, setIncludeResponseId] = useState(false);
  const [embedImages, setEmbedImages] = useState(false);
  const hasImageFields = useMemo(
    () => sortedFields.some(f => f.type === 'image_upload'),
    [sortedFields]
  );
  const uniqueImageCount = useMemo(() => {
    if (!hasImageFields) return 0;
    const urls = new Set<string>();
    const imgFieldIds = new Set(sortedFields.filter(f => f.type === 'image_upload').map(f => f.id));
    for (const r of orderedResponses) {
      for (const a of r.answers) {
        if (imgFieldIds.has(a.field_id) && isUploadedImageList(a.value)) {
          for (const img of a.value) {
            if (img.url) urls.add(img.url);
          }
        }
      }
    }
    return urls.size;
  }, [hasImageFields, orderedResponses, sortedFields]);
  const [selectedFieldIds, setSelectedFieldIds] = useState<Set<string>>(() => {
    return new Set(sortedFields.map(f => f.id));
  });

  const defaultFileName = useMemo(() => {
    const cleanTitle = (form?.title || 'form')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_')
      .slice(0, 40);
    return `${cleanTitle}-responses`;
  }, [form?.title]);

  const [fileName, setFileName] = useState(defaultFileName);

  useEffect(() => {
    setFileName(defaultFileName);
  }, [defaultFileName]);

  const [zoom, setZoom] = useState(1.0);
  const touchStartDistRef = useRef<number | null>(null);
  const touchStartZoomRef = useRef<number>(1.0);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      touchStartDistRef.current = dist;
      touchStartZoomRef.current = zoom;
    } else {
      touchStartDistRef.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && touchStartDistRef.current !== null) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const ratio = dist / touchStartDistRef.current;
      const newZoom = Math.min(1.8, Math.max(0.4, touchStartZoomRef.current * ratio));
      setZoom(parseFloat(newZoom.toFixed(2)));
    }
  };

  const handleTouchEnd = () => {
    touchStartDistRef.current = null;
  };

  const [mobileTab, setMobileTab] = useState<'settings' | 'preview'>('settings');
  const [isExporting, setIsExporting] = useState(false);

  if (!isOpen || !form) return null;

  const allFieldIds = new Set(sortedFields.map(f => f.id));
  const isAllSelected = selectedFieldIds.size === allFieldIds.size;

  const handleSelectAll = () => {
    setSelectedFieldIds(new Set(allFieldIds));
  };

  const handleClearAll = () => {
    setSelectedFieldIds(new Set());
  };

  const toggleField = (id: string) => {
    const next = new Set(selectedFieldIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedFieldIds(next);
  };

  // Active fields for preview
  const activeFields = sortedFields.filter(f => selectedFieldIds.has(f.id));

  // Quick move handler in sidebar
  const handleSidebarQuickMove = (e: React.FormEvent) => {
    e.preventDefault();
    const from = parseInt(sidebarFrom.trim(), 10);
    const to = parseInt(sidebarTo.trim(), 10);
    const total = orderedResponses.length;

    if (isNaN(from) || from < 1 || from > total) {
      toast.error(`Please enter a valid "From" row between 1 and ${total}.`);
      return;
    }
    if (isNaN(to) || to < 1 || to > total) {
      toast.error(`Please enter a valid "To" position between 1 and ${total}.`);
      return;
    }
    if (from === to) {
      toast('Row is already at position ' + to);
      return;
    }

    const copy = [...orderedResponses];
    const [removed] = copy.splice(from - 1, 1);
    copy.splice(to - 1, 0, removed);
    setOrderedResponses(copy);

    if (previewPageSize > 0) {
      const targetPage = Math.ceil(to / previewPageSize);
      setPreviewPage(targetPage);
    }

    toast.success(`Moved response #${from} to position #${to}`);
    setSidebarFrom('');
    setSidebarTo('');
  };

  const handleResetOrder = () => {
    setOrderedResponses([...allResponses]);
    setPreviewPage(1);
    toast.success('Reset to original response order.');
  };

  // Calculate preview pagination
  const totalResponses = orderedResponses.length;
  const effectivePageSize = previewPageSize === 0 ? totalResponses : previewPageSize;
  const totalPages = Math.max(1, Math.ceil(totalResponses / (effectivePageSize || 1)));
  const safePage = Math.min(Math.max(1, previewPage), totalPages);
  const startIdx = (safePage - 1) * effectivePageSize;
  const previewResponses = previewPageSize === 0
    ? orderedResponses
    : orderedResponses.slice(startIdx, startIdx + effectivePageSize);

  const handleDownloadDocx = async () => {
    if (selectedFieldIds.size === 0 && !includeTimestamp && !includeResponseId && !includeIndex) {
      toast.error('Please select at least one column to export.');
      return;
    }

    try {
      setIsExporting(true);
      const options: DocxExportOptions = {
        orientation,
        margins,
        includeTitle,
        includeMeta,
        includeIndex,
        includeTimestamp,
        includeResponseId,
        selectedFieldIds: Array.from(selectedFieldIds),
        embedImages,
      };

      // Dynamically load heavy docx + jszip bundle only when actually exporting
      const { generateResponsesDocx } = await import('../../utils/docxExport');
      const blob = await generateResponsesDocx(form, orderedResponses, options);
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      const cleanName = (fileName.trim() || 'responses')
        .replace(/[^a-zA-Z0-9_-]/g, '_');
      a.download = `${cleanName}.docx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);

      toast.success(hasCustomOrder ? 'Word document downloaded with custom row order' : 'Word document downloaded');
      onClose();
    } catch (err: any) {
      console.error('Failed to export DOCX:', err);
      toast.error('Failed to generate Word document. Please try again.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="docx-modal-overlay" onClick={onClose}>
      <div className="docx-modal" onClick={e => e.stopPropagation()}>
        {/* Modal Header */}
        <div className="docx-modal__header">
          <div className="docx-modal__header-title">
            <div className="docx-modal__word-icon">
              <i className="fa-solid fa-file-word" />
            </div>
            <div className="docx-modal__title-text">
              <h2>Export responses to Word (.docx)</h2>
              <p>A4 preview and native Word table</p>
            </div>
          </div>
          <button className="docx-modal__close-btn" onClick={onClose} aria-label="Close modal">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="docx-modal__body">
          {/* Mobile Tab Switcher */}
          <div className="docx-modal__mobile-tabs">
            <button
              type="button"
              className={`docx-mobile-tab-btn ${mobileTab === 'settings' ? 'docx-mobile-tab-btn--active' : ''}`}
              onClick={() => setMobileTab('settings')}
            >
              <i className="fa-solid fa-sliders" />
              <span>Settings</span>
            </button>
            <button
              type="button"
              className={`docx-mobile-tab-btn ${mobileTab === 'preview' ? 'docx-mobile-tab-btn--active' : ''}`}
              onClick={() => setMobileTab('preview')}
            >
              <i className="fa-solid fa-eye" />
              <span>A4 Preview</span>
            </button>
          </div>

          {/* Left: Controls Sidebar */}
          <aside className={`docx-modal__sidebar ${mobileTab === 'settings' ? 'docx-modal__sidebar--active' : ''}`}>
            {/* File Name */}
            <div className="docx-control-group">
              <span className="docx-control-label">Export File Name</span>
              <div className="docx-filename-input-wrap">
                <input
                  type="text"
                  className="docx-filename-input"
                  value={fileName}
                  onChange={e => setFileName(e.target.value)}
                  placeholder="responses-export"
                />
                <span className="docx-filename-ext">.docx</span>
              </div>
            </div>

            {/* Row Order & Sequence Section */}
            <div className="docx-control-group docx-order-sidebar-group">
              <div className="docx-control-label">
                <span>Row Order & Sequence</span>
                <span
                  className={`docx-order-status-pill ${
                    hasCustomOrder ? 'docx-order-status-pill--custom' : 'docx-order-status-pill--default'
                  }`}
                >
                  {hasCustomOrder ? 'Custom Order Active' : 'Default Order'}
                </span>
              </div>

              {/* Quick Jump / Move Box */}
              <form className="docx-sidebar-quick-box" onSubmit={handleSidebarQuickMove}>
                <div className="docx-sidebar-quick-title">
                  <i className="fa-solid fa-bolt" /> Quick Move Row
                </div>
                <div className="docx-sidebar-quick-inputs">
                  <div className="docx-sidebar-input-wrap">
                    <span className="docx-sidebar-input-tag">#</span>
                    <input
                      type="number"
                      min={1}
                      max={totalResponses}
                      placeholder="15"
                      value={sidebarFrom}
                      onChange={e => setSidebarFrom(e.target.value)}
                      className="docx-sidebar-num-input"
                      title="Source row number"
                    />
                  </div>
                  <i className="fa-solid fa-arrow-right docx-sidebar-quick-arrow" />
                  <div className="docx-sidebar-input-wrap">
                    <span className="docx-sidebar-input-tag">to</span>
                    <input
                      type="number"
                      min={1}
                      max={totalResponses}
                      placeholder="5"
                      value={sidebarTo}
                      onChange={e => setSidebarTo(e.target.value)}
                      className="docx-sidebar-num-input"
                      title="Target row position"
                    />
                  </div>
                  <button
                    type="submit"
                    className="docx-sidebar-quick-move-btn"
                    disabled={isLoadingAll || !sidebarFrom || !sidebarTo}
                    title="Move row position"
                  >
                    Move
                  </button>
                </div>
              </form>

              {/* Full Arrangement Manager Button */}
              <button
                type="button"
                className="docx-sidebar-open-order-btn"
                disabled={isLoadingAll}
                onClick={() => setIsOrderModalOpen(true)}
              >
                <i className="fa-solid fa-arrow-down-up-across-line" />
                <span>Arrange Response Order ({isLoadingAll ? '…' : totalResponses})</span>
              </button>

              {hasCustomOrder && (
                <button
                  type="button"
                  className="docx-sidebar-reset-btn"
                  onClick={handleResetOrder}
                >
                  Reset to Original Order
                </button>
              )}
            </div>

            {/* Page Orientation */}
            <div className="docx-control-group">
              <span className="docx-control-label">Page Orientation</span>
              <div className="docx-orientation-toggle">
                <button
                  type="button"
                  className={`docx-orientation-btn ${orientation === 'portrait' ? 'docx-orientation-btn--active' : ''}`}
                  onClick={() => setOrientation('portrait')}
                >
                  <span className="docx-paper-icon docx-paper-icon--portrait" />
                  <span>Portrait (A4)</span>
                </button>
                <button
                  type="button"
                  className={`docx-orientation-btn ${orientation === 'landscape' ? 'docx-orientation-btn--active' : ''}`}
                  onClick={() => setOrientation('landscape')}
                >
                  <span className="docx-paper-icon docx-paper-icon--landscape" />
                  <span>Landscape (A4)</span>
                </button>
              </div>
              <span className="docx-help-text">
                {orientation === 'landscape'
                  ? 'Landscape gives wide tables room to breathe (297 × 210 mm).'
                  : 'Portrait is ideal for forms with 2–4 columns (210 × 297 mm).'}
              </span>
            </div>

            {/* Paper Margins */}
            <div className="docx-control-group">
              <span className="docx-control-label">Document Margins</span>
              <div className="docx-pill-group">
                <button
                  type="button"
                  className={`docx-pill-btn ${margins === 'normal' ? 'docx-pill-btn--active' : ''}`}
                  onClick={() => setMargins('normal')}
                >
                  Normal (1.0 in)
                </button>
                <button
                  type="button"
                  className={`docx-pill-btn ${margins === 'compact' ? 'docx-pill-btn--active' : ''}`}
                  onClick={() => setMargins('compact')}
                >
                  Compact (0.5 in)
                </button>
              </div>
            </div>

            {/* Document Header Elements */}
            <div className="docx-control-group">
              <span className="docx-control-label">Header Elements</span>
              <div className="docx-options-list">
                <label className="docx-checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeTitle}
                    onChange={e => setIncludeTitle(e.target.checked)}
                  />
                  <span>Include Form Title & Description</span>
                </label>
                <label className="docx-checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeMeta}
                    onChange={e => setIncludeMeta(e.target.checked)}
                  />
                  <span>Include Export Timestamp & Stats</span>
                </label>
              </div>
            </div>

            {/* System Columns */}
            <div className="docx-control-group">
              <span className="docx-control-label">System Columns</span>
              <div className="docx-options-list">
                <label className="docx-checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeIndex}
                    onChange={e => setIncludeIndex(e.target.checked)}
                  />
                  <span># Row Number (1, 2, 3...)</span>
                </label>
                <label className="docx-checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeTimestamp}
                    onChange={e => setIncludeTimestamp(e.target.checked)}
                  />
                  <span>Submission Date & Time</span>
                </label>
                <label className="docx-checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeResponseId}
                    onChange={e => setIncludeResponseId(e.target.checked)}
                  />
                  <span>Response ID (Short UUID)</span>
                </label>
                {hasImageFields && (
                  <>
                    <label className="docx-checkbox-row">
                      <input
                        type="checkbox"
                        checked={embedImages}
                        onChange={e => setEmbedImages(e.target.checked)}
                      />
                      <span>Embed image thumbnails in Word</span>
                    </label>
                    {embedImages && uniqueImageCount > 150 && (
                      <p style={{ fontSize: 11, color: '#b45309', margin: '2px 0 0 24px', lineHeight: 1.35 }}>
                        First 150 unique images will be embedded; remaining images export as clickable links.
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Form Fields Selector */}
            <div className="docx-control-group docx-columns-container">
              <div className="docx-control-label">
                <span>Form Fields ({selectedFieldIds.size}/{sortedFields.length})</span>
                <div className="docx-columns-actions">
                  <button type="button" className="docx-link-btn" onClick={isAllSelected ? handleClearAll : handleSelectAll}>
                    {isAllSelected ? 'Deselect All' : 'Select All'}
                  </button>
                </div>
              </div>
              <div className="docx-columns-list">
                {sortedFields.map(field => (
                  <label key={field.id} className="docx-checkbox-row">
                    <input
                      type="checkbox"
                      checked={selectedFieldIds.has(field.id)}
                      onChange={() => toggleField(field.id)}
                    />
                    <span>{field.label || 'Untitled Field'}</span>
                  </label>
                ))}
              </div>
            </div>
          </aside>

          {/* Right: A4 Sheet Preview Stage */}
          <main className={`docx-stage ${mobileTab === 'preview' ? 'docx-stage--active' : ''}`}>
            {/* Viewport Top bar with Pagination */}
            <div className="docx-stage__toolbar">
              <div className="docx-stage__badge">
                <i className="fa-solid fa-file-lines" />
                <span>
                  A4 {orientation === 'landscape' ? 'Landscape' : 'Portrait'}
                </span>
                <span>•</span>
                {isLoadingAll ? (
                  <span>
                    <i className="fa-solid fa-spinner fa-spin" /> Loading all responses ({loadedCount}…)
                  </span>
                ) : (
                  <span>{totalResponses} Total Responses</span>
                )}
                {!isLoadingAll && loadFailed && (
                  <span className="docx-order-status-pill docx-order-status-pill--warn">
                    Partial page fallback
                  </span>
                )}
                {hasCustomOrder && (
                  <span className="docx-order-status-pill docx-order-status-pill--custom">
                    Custom Order
                  </span>
                )}
              </div>

              {/* Preview Pagination Toolbar */}
              <div className="docx-stage__pagination">
                <button
                  type="button"
                  className="docx-page-nav-btn"
                  onClick={() => setPreviewPage(p => Math.max(1, p - 1))}
                  disabled={safePage <= 1}
                  title="Previous preview page"
                >
                  <i className="fa-solid fa-chevron-left" />
                </button>
                <span className="docx-page-info">
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  className="docx-page-nav-btn"
                  onClick={() => setPreviewPage(p => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages}
                  title="Next preview page"
                >
                  <i className="fa-solid fa-chevron-right" />
                </button>
                <select
                  className="docx-page-size-select"
                  value={previewPageSize}
                  onChange={e => {
                    setPreviewPageSize(parseInt(e.target.value, 10));
                    setPreviewPage(1);
                  }}
                  title="Rows per preview page"
                >
                  <option value={20}>20 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={0}>All rows</option>
                </select>
              </div>

              {/* Zoom Controls */}
              <div className="docx-stage__zoom-controls">
                <button
                  type="button"
                  className="docx-zoom-btn"
                  onClick={() => setZoom(z => Math.max(0.4, parseFloat((z - 0.1).toFixed(2))))}
                  title="Zoom out"
                >
                  <i className="fa-solid fa-minus" />
                </button>
                <button
                  type="button"
                  className="docx-zoom-btn docx-zoom-btn--reset"
                  onClick={() => setZoom(1.0)}
                  title="Reset zoom to 100%"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="docx-zoom-btn"
                  onClick={() => setZoom(z => Math.min(1.8, parseFloat((z + 0.1).toFixed(2))))}
                  title="Zoom in"
                >
                  <i className="fa-solid fa-plus" />
                </button>
              </div>
            </div>

            {/* Scrollable Viewport with A4 Paper */}
            <div
              className="docx-viewport"
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
            >
              <div
                className="docx-canvas"
                style={{
                  transform: `scale(${zoom})`,
                  transformOrigin: 'top left',
                }}
              >
                <div
                  className={`docx-a4-sheet docx-a4-sheet--${orientation} ${margins === 'compact' ? 'docx-a4-sheet--compact' : ''}`}
                >
                {/* Document Header in Sheet */}
                {includeTitle && (
                  <header className="docx-sheet__header">
                    <h1 className="docx-sheet__title">{form.title || 'Form Responses'}</h1>
                    {form.description && <p className="docx-sheet__desc">{form.description}</p>}
                    {includeMeta && (
                      <div className="docx-sheet__meta">
                        <span>Generated on: {format(new Date(), 'PP p')}</span>
                        <span>•</span>
                        <span>Total Records: {totalResponses}</span>
                        <span>•</span>
                        <span>Layout: {orientation.toUpperCase()}</span>
                        {hasCustomOrder && (
                          <>
                            <span>•</span>
                            <span style={{ color: '#059669', fontWeight: 600 }}>Custom Row Order</span>
                          </>
                        )}
                      </div>
                    )}
                  </header>
                )}

                {/* Actual Table in Sheet */}
                <div className="docx-sheet__table-wrap">
                  <table className="docx-sheet__table">
                    <thead>
                      <tr>
                        {includeIndex && <th style={{ width: '48px', textAlign: 'center' }}>#</th>}
                        {includeResponseId && <th style={{ width: '70px' }}>ID</th>}
                        {includeTimestamp && <th style={{ width: '110px' }}>Submitted At</th>}
                        {activeFields.map(field => (
                          <th key={field.id}>{field.label || 'Untitled Field'}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewResponses.length === 0 ? (
                        <tr>
                          <td
                            colSpan={(includeIndex ? 1 : 0) + (includeResponseId ? 1 : 0) + (includeTimestamp ? 1 : 0) + Math.max(1, activeFields.length)}
                            style={{ textAlign: 'center', padding: '24px', color: '#94a3b8' }}
                          >
                            No responses collected yet.
                          </td>
                        </tr>
                      ) : (
                        previewResponses.map((res, idx) => {
                          const globalRowIndex = startIdx + idx + 1;
                          const originalPos = originalIndexMap.get(res.id);
                          const wasMoved = originalPos !== undefined && originalPos !== globalRowIndex;
                          const ansMap = new Map(res.answers.map(a => [a.field_id, a.value]));

                          return (
                            <tr key={res.id}>
                              {includeIndex && (
                                <td style={{ textAlign: 'center', fontWeight: 600, color: '#64748b', fontSize: '10px' }}>
                                  <div className="docx-table-num-wrap">
                                    <span>{globalRowIndex}</span>
                                    {wasMoved && (
                                      <span className="docx-table-orig-tag" title={`Originally response #${originalPos}`}>
                                        was #{originalPos}
                                      </span>
                                    )}
                                  </div>
                                </td>
                              )}
                              {includeResponseId && (
                                <td style={{ fontFamily: 'monospace', fontSize: '9.5px', color: '#64748b' }}>
                                  {res.id.slice(0, 8)}
                                </td>
                              )}
                              {includeTimestamp && (
                                <td style={{ fontSize: '10px', color: '#64748b', whiteSpace: 'nowrap' }}>
                                  {format(new Date(res.submitted_at), 'yyyy-MM-dd HH:mm')}
                                </td>
                              )}
                              {activeFields.map(field => {
                                const rawCell = ansMap.get(field.id);
                                return (
                                  <td key={field.id}>
                                    {field.type === 'image_upload' && isUploadedImageList(rawCell) ? (
                                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                                        {rawCell.slice(0, 3).map((img, i) =>
                                          embedImages ? (
                                            <img
                                              key={img.media_id || i}
                                              src={img.thumbnail_url || img.url}
                                              alt={img.filename}
                                              loading="lazy"
                                              decoding="async"
                                              width={28}
                                              height={28}
                                              style={{ width: 28, height: 28, objectFit: 'cover', borderRadius: 4, border: '1px solid #cbd5e1' }}
                                            />
                                          ) : (
                                            <span key={img.media_id || i} style={{ color: '#4c3a94', textDecoration: 'underline', fontSize: '9.5px' }}>
                                              {img.filename}
                                            </span>
                                          )
                                        )}
                                        {rawCell.length > 3 && (
                                          <span style={{ fontSize: '9px', color: '#64748b' }}>+{rawCell.length - 3}</span>
                                        )}
                                      </div>
                                    ) : (
                                      formatCellValue(rawCell, field.type)
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Sheet Footer simulation */}
                <footer className="docx-sheet__footer">
                  <span>cnote form responses export</span>
                  <span>
                    Showing {startIdx + 1}–{Math.min(totalResponses, startIdx + previewResponses.length)} of {totalResponses}
                  </span>
                </footer>
              </div>
            </div>
          </div>
        </main>
        </div>

        {/* Modal Footer */}
        <div className="docx-modal__footer">
          <div className="docx-modal__footer-info">
            <span>
              Exporting <strong>{totalResponses} responses</strong> with{' '}
              <strong>
                {(includeIndex ? 1 : 0) + (includeResponseId ? 1 : 0) + (includeTimestamp ? 1 : 0) + activeFields.length} columns
              </strong>{' '}
              in <strong>{orientation}</strong> orientation.
              {hasCustomOrder && (
                <span className="docx-footer-custom-badge">
                  <i className="fa-solid fa-arrow-down-up-across-line" /> Custom Sequence
                </span>
              )}
            </span>
          </div>
          <div className="docx-modal__footer-actions">
            <Button variant="ghost" onClick={onClose} disabled={isExporting}>
              Cancel
            </Button>
            <button
              type="button"
              className="docx-download-btn"
              onClick={handleDownloadDocx}
              disabled={isLoadingAll || isExporting || (activeFields.length === 0 && !includeTimestamp && !includeResponseId && !includeIndex)}
            >
              {isLoadingAll ? (
                <>
                  <i className="fa-solid fa-spinner fa-spin" />
                  <span>Loading responses ({loadedCount})…</span>
                </>
              ) : isExporting ? (
                <>
                  <i className="fa-solid fa-spinner fa-spin" />
                  <span>Generating Word Document…</span>
                </>
              ) : (
                <>
                  <i className="fa-solid fa-file-word" />
                  <span>Download .docx Table</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Dedicated Interactive Response Order Manager */}
      <DocxResponseOrderModal
        isOpen={isOrderModalOpen}
        onClose={() => setIsOrderModalOpen(false)}
        orderedResponses={orderedResponses}
        originalResponses={allResponses}
        form={form}
        onUpdateOrder={newOrder => {
          setOrderedResponses(newOrder);
        }}
        onResetOrder={handleResetOrder}
      />
    </div>
  );
}
