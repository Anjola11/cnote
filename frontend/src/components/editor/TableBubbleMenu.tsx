import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import ConfirmModal from '../ui/ConfirmModal';
import './TableBubbleMenu.css';

interface TableBubbleMenuProps {
  editor: Editor;
}

export default function TableBubbleMenu({ editor }: TableBubbleMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const [anchorRect, setAnchorRect] = useState<{
    tableTop: number;
    tableRight: number;
    editorTop: number;
    editorLeft: number;
    editorWidth: number;
  } | null>(null);

  useEffect(() => {
    let rafId = 0;

    const update = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (!editor.isEditable || !editor.isActive('table')) {
          setVisible(false);
          setAnchorRect(null);
          return;
        }

        const { view } = editor;
        const { from } = view.state.selection;
        const domAtPos = view.domAtPos(from);
        const node = domAtPos.node as HTMLElement;

        const tableEl =
          node.nodeType === 1
            ? (node as HTMLElement).closest('table')
            : node.parentElement?.closest('table');

        if (!tableEl) {
          setVisible(false);
          return;
        }

        const tableRect = tableEl.getBoundingClientRect();
        const editorRect = view.dom.getBoundingClientRect();

        setAnchorRect(prev => {
          if (
            prev &&
            prev.tableTop === tableRect.top &&
            prev.tableRight === tableRect.right &&
            prev.editorTop === editorRect.top &&
            prev.editorLeft === editorRect.left &&
            prev.editorWidth === editorRect.width
          ) {
            return prev;
          }
          return {
            tableTop: tableRect.top,
            tableRight: tableRect.right,
            editorTop: editorRect.top,
            editorLeft: editorRect.left,
            editorWidth: editorRect.width,
          };
        });
        setVisible(true);
      });
    };

    const handleTransaction = ({ transaction }: { transaction: any }) => {
      if (transaction.docChanged || transaction.selectionSet) {
        update();
      }
    };

    editor.on('selectionUpdate', update);
    editor.on('transaction', handleTransaction);
    window.addEventListener('resize', update);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      editor.off('selectionUpdate', update);
      editor.off('transaction', handleTransaction);
      window.removeEventListener('resize', update);
    };
  }, [editor]);

  // Clamp coordinates within editor bounds so narrow viewports never clip the menu
  useLayoutEffect(() => {
    if (!visible || !anchorRect) return;
    const menuWidth = menuRef.current?.offsetWidth ?? 220;
    const rawTop = anchorRect.tableTop - anchorRect.editorTop - 40;
    const rawLeft = anchorRect.tableRight - anchorRect.editorLeft - menuWidth;
    const maxLeft = Math.max(8, anchorRect.editorWidth - menuWidth - 8);
    setPos({
      top: Math.max(8, rawTop),
      left: Math.max(8, Math.min(rawLeft, maxLeft)),
    });
  }, [visible, anchorRect]);

  if (!visible && !showDeleteConfirm) return null;

  const run = (cmd: () => boolean) => {
    cmd();
    editor.commands.focus();
  };

  return (
    <>
      {visible && (
        <div
          ref={menuRef}
          className="table-bubble"
          style={{ top: pos.top, left: pos.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <MenuBtn icon="fa-solid fa-arrow-left" label="Insert column left" onClick={() => run(() => editor.chain().focus().addColumnBefore().run())} />
          <MenuBtn icon="fa-solid fa-arrow-right" label="Insert column right" onClick={() => run(() => editor.chain().focus().addColumnAfter().run())} />
          <MenuBtn icon="fa-solid fa-xmark" label="Delete column" onClick={() => run(() => editor.chain().focus().deleteColumn().run())} danger />

          <Divider />

          <MenuBtn icon="fa-solid fa-arrow-up" label="Insert row above" onClick={() => run(() => editor.chain().focus().addRowBefore().run())} />
          <MenuBtn icon="fa-solid fa-arrow-down" label="Insert row below" onClick={() => run(() => editor.chain().focus().addRowAfter().run())} />
          <MenuBtn icon="fa-solid fa-minus" label="Delete row" onClick={() => run(() => editor.chain().focus().deleteRow().run())} danger />

          <Divider />

          <MenuBtn
            icon="fa-solid fa-trash-can"
            label="Delete table"
            onClick={() => setShowDeleteConfirm(true)}
            danger
          />
        </div>
      )}

      <ConfirmModal
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          run(() => editor.chain().focus().deleteTable().run());
        }}
        title="Delete table?"
        message="This will remove the entire table and all of its contents."
        confirmText="Delete table"
        type="danger"
      />
    </>
  );
}

function MenuBtn({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      className={`table-bubble__btn ${danger ? 'table-bubble__btn--danger' : ''}`}
      title={label}
      aria-label={label}
      onClick={onClick}
      type="button"
    >
      <i className={icon} aria-hidden="true" />
    </button>
  );
}

function Divider() {
  return <span className="table-bubble__divider" />;
}
