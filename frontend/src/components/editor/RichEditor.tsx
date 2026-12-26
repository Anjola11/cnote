import { useEditor, EditorContent } from '@tiptap/react';
import { useEffect } from 'react';
import { createEditorExtensions } from './editorExtensions';
import TableBubbleMenu from './TableBubbleMenu';
import './RichEditor.css';

interface RichEditorProps {
  content: object;
  onUpdate: (content: object) => void;
  onEditorReady?: (editor: any) => void;
  editable?: boolean;
}

export default function RichEditor({ content, onUpdate, onEditorReady, editable = true }: RichEditorProps) {
  const editor = useEditor({
    extensions: createEditorExtensions({ editable: true }),
    content: content as any,
    editable,
    onUpdate: ({ editor }) => {
      onUpdate(editor.getJSON());
    },
    editorProps: {
      attributes: {
        class: 'rich-editor__prose',
        'data-gramm': 'false',
        spellcheck: 'true',
      },
      handleClick(_view, _pos, event) {
        const target = (event.target as HTMLElement).closest('a');
        if (!target) return false;

        const href = target.getAttribute('href');
        if (!href) return false;

        event.preventDefault();

        if (href.startsWith('#')) {
          const targetId = href.slice(1);
          const el = document.getElementById(targetId);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        } else {
          window.open(href, '_blank', 'noopener,noreferrer');
        }

        return true;
      },
    },
  });

  useEffect(() => {
    if (editor && onEditorReady) {
      onEditorReady(editor);
    }
  }, [editor, onEditorReady]);

  useEffect(() => {
    if (editor) {
      editor.setEditable(editable);
    }
  }, [editor, editable]);

  return (
    <div className="rich-editor" data-gramm="false" data-enable-grammarly="false">
      <EditorContent editor={editor} />
      {editor && <TableBubbleMenu editor={editor} />}
    </div>
  );
}
