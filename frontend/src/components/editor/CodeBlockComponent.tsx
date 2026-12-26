import { NodeViewContent, NodeViewWrapper } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { useState, useRef, useEffect } from 'react';
import toast from 'react-hot-toast';
import ConfirmModal from '../ui/ConfirmModal';
import { CODE_LANGUAGES } from './editorExtensions';
import './CodeBlockComponent.css';

export default function CodeBlockComponent({
  node: { attrs: { language: defaultLanguage } },
  updateAttributes,
  editor,
  getPos,
  deleteNode,
}: NodeViewProps) {
  const [isCopied, setIsCopied] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleLanguageChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    updateAttributes({ language: event.target.value === 'null' ? null : event.target.value });
  };

  const handleCopy = async () => {
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos !== 'number') return;
    const text = editor.state.doc.nodeAt(pos)?.textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setIsCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setIsCopied(false), 2000);
    } catch {
      toast.error('Could not copy code');
    }
  };

  const activeLabel =
    defaultLanguage && defaultLanguage !== 'null'
      ? CODE_LANGUAGES.find(l => l.value === defaultLanguage)?.label || defaultLanguage
      : 'Auto';

  return (
    <NodeViewWrapper className="code-block" data-gramm="false">
      <div className="code-block__header" contentEditable={false}>
        {editor.isEditable ? (
          <select
            className="code-block__language"
            value={defaultLanguage || 'null'}
            onChange={handleLanguageChange}
            aria-label="Select language"
          >
            {CODE_LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>{lang.label}</option>
            ))}
          </select>
        ) : (
          <span className="code-block__language-label">{activeLabel}</span>
        )}
        <div className="code-block__actions">
          <button
            className="code-block__copy"
            onClick={handleCopy}
            title="Copy code"
            aria-label="Copy code"
            type="button"
          >
            <i className={isCopied ? 'fa-solid fa-check' : 'fa-regular fa-copy'} />
            <span>{isCopied ? 'Copied' : ''}</span>
          </button>
          {editor.isEditable && (
            <button
              className="code-block__delete"
              type="button"
              title="Remove code block"
              aria-label="Remove code block"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                (e.currentTarget as HTMLButtonElement).blur();
                setShowDeleteConfirm(true);
              }}
            >
              <i className="fa-solid fa-xmark" />
            </button>
          )}
        </div>
      </div>

      <pre>
        <NodeViewContent as="div" className="code-content" spellCheck={false} />
      </pre>

      <ConfirmModal
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          deleteNode();
        }}
        title="Remove code block?"
        message="This will delete the code block and its contents."
        confirmText="Remove"
        type="danger"
      />
    </NodeViewWrapper>
  );
}
