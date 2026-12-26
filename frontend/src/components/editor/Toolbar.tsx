import { useState, useCallback, useRef, useEffect, forwardRef } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { CODE_LANGUAGES, slugifyHeading } from './editorExtensions';
import './Toolbar.css';
import ImageUploadModal from './ImageUploadModal';
import ScriptureBlock from './ScriptureBlock';
import TablePicker from './TablePicker';

interface ToolbarProps {
  editor: Editor | null;
  noteId: string;
  disabled?: boolean;
  onScriptureClick?: () => void;
}

function getEditorHeadings(editor: Editor): { level: number; text: string; id: string }[] {
  const headings: { level: number; text: string; id: string }[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'heading') {
      const text = node.textContent;
      const id = slugifyHeading(text);
      if (id) {
        headings.push({ level: node.attrs.level, text, id });
      }
    }
  });
  return headings;
}

const PRESET_COLORS = [
  { value: '#111110', className: 'toolbar__color-swatch--ink' },
  { value: '#DC2626', className: 'toolbar__color-swatch--red' },
  { value: '#F97316', className: 'toolbar__color-swatch--orange' },
  { value: '#EAB308', className: 'toolbar__color-swatch--yellow' },
  { value: '#16A34A', className: 'toolbar__color-swatch--green' },
  { value: '#2563EB', className: 'toolbar__color-swatch--blue' },
  { value: '#7C3AED', className: 'toolbar__color-swatch--violet' },
  { value: '#EC4899', className: 'toolbar__color-swatch--pink' },
];

const ToolBtn = forwardRef<
  HTMLButtonElement,
  {
    active?: boolean;
    disabled?: boolean;
    onClick: () => void;
    children: React.ReactNode;
    title: string;
  }
>(({ active, disabled, onClick, children, title }, ref) => {
  return (
    <button
      ref={ref}
      className={`toolbar__btn ${active ? 'toolbar__btn--active' : ''}`}
      disabled={disabled}
      aria-pressed={active !== undefined ? active : undefined}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        (e.currentTarget as HTMLButtonElement).blur();
        onClick();
      }}
      title={title}
      aria-label={title}
      type="button"
    >
      {children}
    </button>
  );
});

function ToolbarPopover({
  children,
  anchorRef,
  onClose,
}: {
  children: React.ReactNode;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const [pos, setPos] = useState({ top: 0, left: 0, placement: 'bottom' as 'top' | 'bottom' });
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const updatePosition = () => {
      if (!anchorRef.current) return;
      const rect = anchorRef.current.getBoundingClientRect();
      const isMobile = window.innerWidth <= 768;
      const popoverWidth = popoverRef.current?.offsetWidth || 260;

      let left = rect.left;
      if (left + popoverWidth > window.innerWidth - 10) {
        left = window.innerWidth - popoverWidth - 10;
      }
      if (left < 10) left = 10;

      setPos({
        top: isMobile ? rect.top - 8 : rect.bottom + 8,
        left,
        placement: isMobile ? 'top' : 'bottom',
      });
    };

    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);

    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        anchorRef.current &&
        !anchorRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [anchorRef, onClose]);

  useEffect(() => {
    if (!popoverRef.current) return;
    popoverRef.current.style.top = `${pos.top}px`;
    popoverRef.current.style.left = `${pos.left}px`;
  }, [pos.top, pos.left]);

  return createPortal(
    <div
      ref={popoverRef}
      className={`toolbar__popover-portal toolbar__popover-portal--${pos.placement}`}
    >
      {children}
    </div>,
    document.body
  );
}

export default function Toolbar({ editor, noteId, disabled = false }: ToolbarProps) {
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [showLangPicker, setShowLangPicker] = useState(false);
  const [showImageModal, setShowImageModal] = useState(false);
  const [showAnchorPicker, setShowAnchorPicker] = useState(false);
  const [showTablePicker, setShowTablePicker] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');

  const linkBtnRef = useRef<HTMLButtonElement>(null);
  const colorBtnRef = useRef<HTMLButtonElement>(null);
  const langBtnRef = useRef<HTMLButtonElement>(null);
  const scriptureBtnRef = useRef<HTMLButtonElement>(null);
  const anchorBtnRef = useRef<HTMLButtonElement>(null);
  const tableBtnRef = useRef<HTMLButtonElement>(null);

  const [showScripturePopover, setShowScripturePopover] = useState(false);

  const openLinkEditor = useCallback(() => {
    if (!editor) return;
    const existingHref = editor.getAttributes('link')?.href || '';
    setLinkUrl(existingHref);
    setShowLinkInput(prev => !prev);
  }, [editor]);

  const applyLink = useCallback(() => {
    if (!editor) return;
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      let url = trimmed;
      if (!url.startsWith('#') && !/^https?:\/\//i.test(url) && !/^mailto:/i.test(url)) {
        url = 'https://' + url;
      }
      const isInternalOrMail = url.startsWith('#') || /^mailto:/i.test(url);
      editor.chain().focus().extendMarkRange('link').setLink({
        href: url,
        target: isInternalOrMail ? null : '_blank',
      }).run();
    }
    setShowLinkInput(false);
    setLinkUrl('');
  }, [editor, linkUrl]);

  const removeLink = useCallback(() => {
    if (!editor) return;
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    setShowLinkInput(false);
    setLinkUrl('');
  }, [editor]);

  const applyAnchorLink = useCallback(
    (headingId: string) => {
      if (!editor) return;
      editor.chain().focus().extendMarkRange('link').setLink({
        href: `#${headingId}`,
        target: null,
      }).run();
      setShowAnchorPicker(false);
    },
    [editor]
  );

  // Visual Viewport logic for mobile keyboard positioning
  useEffect(() => {
    if (window.visualViewport && window.innerWidth <= 768) {
      const updateToolbarPosition = () => {
        const toolbar = document.querySelector('.toolbar') as HTMLElement;
        if (!toolbar) return;
        const viewport = window.visualViewport;
        if (!viewport) return;
        const offsetBottom = Math.max(0, window.innerHeight - (viewport.height + viewport.offsetTop));
        toolbar.style.bottom = `${offsetBottom + 12}px`;
        toolbar.style.transition = 'bottom 0.1s ease-out';
      };

      updateToolbarPosition();
      window.visualViewport.addEventListener('resize', updateToolbarPosition);
      window.visualViewport.addEventListener('scroll', updateToolbarPosition);
      return () => {
        window.visualViewport?.removeEventListener('resize', updateToolbarPosition);
        window.visualViewport?.removeEventListener('scroll', updateToolbarPosition);
      };
    }
  }, []);

  if (!editor) return null;

  const isInLink = editor.isActive('link');

  return (
    <div
      className={`toolbar ${disabled ? 'toolbar--disabled' : ''}`}
      role="toolbar"
      aria-label="Formatting toolbar"
    >
      {/* Undo / Redo */}
      <ToolBtn
        disabled={!editor.can().undo()}
        onClick={() => editor.chain().focus().undo().run()}
        title="Undo"
      >
        <i className="fa-solid fa-rotate-left" />
      </ToolBtn>
      <ToolBtn
        disabled={!editor.can().redo()}
        onClick={() => editor.chain().focus().redo().run()}
        title="Redo"
      >
        <i className="fa-solid fa-rotate-right" />
      </ToolBtn>

      <span className="toolbar__divider" />

      {/* Headings */}
      <ToolBtn active={editor.isActive('heading', { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} title="Heading 1">
        <span className="toolbar__text-btn">H1</span>
      </ToolBtn>
      <ToolBtn active={editor.isActive('heading', { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} title="Heading 2">
        <span className="toolbar__text-btn">H2</span>
      </ToolBtn>
      <ToolBtn active={editor.isActive('heading', { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} title="Heading 3">
        <span className="toolbar__text-btn">H3</span>
      </ToolBtn>

      <span className="toolbar__divider" />

      {/* Formatting */}
      <ToolBtn active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()} title="Bold">
        <i className="fa-solid fa-bold" />
      </ToolBtn>
      <ToolBtn active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()} title="Italic">
        <i className="fa-solid fa-italic" />
      </ToolBtn>
      <ToolBtn active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()} title="Underline">
        <i className="fa-solid fa-underline" />
      </ToolBtn>
      <ToolBtn active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()} title="Strikethrough">
        <i className="fa-solid fa-strikethrough" />
      </ToolBtn>
      <ToolBtn active={editor.isActive('code')} onClick={() => editor.chain().focus().toggleCode().run()} title="Inline Code">
        <i className="fa-solid fa-code" />
      </ToolBtn>

      <span className="toolbar__divider" />

      {/* Link (supports editing & unlinking existing link) */}
      <div className="toolbar__link-wrapper">
        <ToolBtn
          ref={linkBtnRef}
          active={isInLink || showLinkInput}
          onClick={openLinkEditor}
          title={isInLink ? 'Edit Link' : 'Insert Link'}
        >
          <i className="fa-solid fa-link" />
        </ToolBtn>
        {showLinkInput && (
          <ToolbarPopover anchorRef={linkBtnRef} onClose={() => setShowLinkInput(false)}>
            <div className="toolbar__link-popover">
              <input
                type="url"
                placeholder="https://example.com"
                value={linkUrl}
                onChange={e => setLinkUrl(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') applyLink();
                  if (e.key === 'Escape') setShowLinkInput(false);
                }}
                className="toolbar__link-input"
                autoFocus
              />
              <button
                className="toolbar__link-apply"
                onClick={applyLink}
                type="button"
                title="Apply link"
                aria-label="Apply link"
              >
                <i className="fa-solid fa-check" />
              </button>
              {isInLink && (
                <button
                  className="toolbar__link-apply"
                  onClick={removeLink}
                  type="button"
                  title="Remove link"
                  aria-label="Remove link"
                  style={{ color: 'var(--danger)' }}
                >
                  <i className="fa-solid fa-link-slash" />
                </button>
              )}
            </div>
          </ToolbarPopover>
        )}
      </div>

      {/* Color picker with reset option */}
      <div className="toolbar__color-wrapper">
        <ToolBtn
          ref={colorBtnRef}
          active={showColorPicker}
          onClick={() => setShowColorPicker(!showColorPicker)}
          title="Text Color"
        >
          <i className="fa-solid fa-palette" />
        </ToolBtn>
        {showColorPicker && (
          <ToolbarPopover anchorRef={colorBtnRef} onClose={() => setShowColorPicker(false)}>
            <div className="toolbar__color-popover">
              <button
                type="button"
                className="toolbar__color-swatch"
                title="Default color (reset)"
                aria-label="Reset text color"
                onClick={() => {
                  editor.chain().focus().unsetColor().run();
                  setShowColorPicker(false);
                }}
                style={{
                  background: 'var(--bg-card)',
                  border: '1px solid var(--border)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 10,
                  color: 'var(--text-secondary)',
                }}
              >
                <i className="fa-solid fa-droplet-slash" />
              </button>
              {PRESET_COLORS.map(c => (
                <button
                  key={c.value}
                  className={`toolbar__color-swatch ${c.className}`}
                  onClick={() => {
                    editor.chain().focus().setColor(c.value).run();
                    setShowColorPicker(false);
                  }}
                  aria-label={`Color ${c.value}`}
                  type="button"
                />
              ))}
              <div className="toolbar__color-native-wrapper" title="Custom color">
                <input
                  type="color"
                  className="toolbar__color-native"
                  onChange={e => {
                    editor.chain().focus().setColor(e.target.value).run();
                    setShowColorPicker(false);
                  }}
                  title="Custom color"
                />
              </div>
            </div>
          </ToolbarPopover>
        )}
      </div>

      {/* Anchor / Jump-to link */}
      <div className="toolbar__anchor-wrapper">
        <ToolBtn
          ref={anchorBtnRef}
          active={showAnchorPicker}
          onClick={() => setShowAnchorPicker(!showAnchorPicker)}
          title="Jump to Section"
        >
          <i className="fa-solid fa-hashtag" />
        </ToolBtn>
        {showAnchorPicker && (
          <ToolbarPopover anchorRef={anchorBtnRef} onClose={() => setShowAnchorPicker(false)}>
            <div className="toolbar__anchor-popover">
              {(() => {
                const headings = editor ? getEditorHeadings(editor) : [];
                if (headings.length === 0) {
                  return (
                    <div className="toolbar__anchor-empty">
                      No headings found.<br />Add H1, H2, or H3 headings first.
                    </div>
                  );
                }
                return headings.map((h, i) => (
                  <button
                    key={`${h.id}-${i}`}
                    className={`toolbar__anchor-option toolbar__anchor-option--h${h.level}`}
                    onClick={() => applyAnchorLink(h.id)}
                    type="button"
                    title={`Link to: ${h.text}`}
                  >
                    <span className="toolbar__anchor-level">H{h.level}</span>
                    <span className="toolbar__anchor-text">{h.text}</span>
                  </button>
                ));
              })()}
            </div>
          </ToolbarPopover>
        )}
      </div>

      <span className="toolbar__divider" />

      {/* Lists & blockquote */}
      <ToolBtn active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()} title="Bullet List">
        <i className="fa-solid fa-list-ul" />
      </ToolBtn>
      <ToolBtn active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()} title="Ordered List">
        <i className="fa-solid fa-list-ol" />
      </ToolBtn>
      <ToolBtn active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()} title="Blockquote">
        <i className="fa-solid fa-quote-left" />
      </ToolBtn>

      {/* Table */}
      <div className="toolbar__table-wrapper">
        <ToolBtn
          ref={tableBtnRef}
          active={editor.isActive('table') || showTablePicker}
          onClick={() => setShowTablePicker(!showTablePicker)}
          title="Insert Table"
        >
          <i className="fa-solid fa-table" />
        </ToolBtn>
        {showTablePicker && (
          <ToolbarPopover anchorRef={tableBtnRef} onClose={() => setShowTablePicker(false)}>
            <TablePicker editor={editor} onClose={() => setShowTablePicker(false)} />
          </ToolbarPopover>
        )}
      </div>

      <span className="toolbar__divider" />

      {/* Image */}
      <ToolBtn active={false} onClick={() => setShowImageModal(true)} title="Insert Image">
        <i className="fa-solid fa-image" />
      </ToolBtn>

      <ImageUploadModal
        isOpen={showImageModal}
        onClose={() => setShowImageModal(false)}
        onInsert={(attrs) => editor.chain().focus().setImage(attrs as any).run()}
        noteId={noteId}
      />

      {/* Code Block (shared CODE_LANGUAGES) */}
      <div className="toolbar__lang-wrapper">
        <ToolBtn
          ref={langBtnRef}
          active={editor.isActive('codeBlock')}
          onClick={() => {
            if (editor.isActive('codeBlock')) {
              editor.chain().focus().toggleCodeBlock().run();
            } else {
              setShowLangPicker(!showLangPicker);
            }
          }}
          title="Code Block"
        >
          <i className="fa-solid fa-terminal" />
        </ToolBtn>
        {showLangPicker && (
          <ToolbarPopover anchorRef={langBtnRef} onClose={() => setShowLangPicker(false)}>
            <div className="toolbar__lang-popover">
              {CODE_LANGUAGES.map(lang => (
                <button
                  key={lang.value}
                  className="toolbar__lang-option"
                  onClick={() => {
                    editor
                      .chain()
                      .focus()
                      .toggleCodeBlock(lang.value === 'null' ? undefined : { language: lang.value })
                      .run();
                    setShowLangPicker(false);
                  }}
                  type="button"
                >
                  {lang.label}
                </button>
              ))}
            </div>
          </ToolbarPopover>
        )}
      </div>

      {/* Scripture */}
      <div className="toolbar__scripture-wrapper">
        <ToolBtn
          ref={scriptureBtnRef}
          active={showScripturePopover}
          onClick={() => setShowScripturePopover(!showScripturePopover)}
          title="Insert Scripture"
        >
          <i className="fa-solid fa-book-bible" />
        </ToolBtn>

        <ScriptureBlock
          isOpen={showScripturePopover}
          onClose={() => setShowScripturePopover(false)}
          onInsert={(verse) => {
            if (!editor) return;
            editor.chain().focus().insertContent({
              type: 'scripture',
              attrs: {
                reference: verse.reference,
                translation: verse.translation,
                text: verse.text,
              },
            }).run();
            setShowScripturePopover(false);
          }}
          anchorRef={scriptureBtnRef}
        />
      </div>
    </div>
  );
}
