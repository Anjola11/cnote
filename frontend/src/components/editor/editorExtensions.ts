import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import Link from '@tiptap/extension-link';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableCell } from '@tiptap/extension-table-cell';
import Heading from '@tiptap/extension-heading';
import Placeholder from '@tiptap/extension-placeholder';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { lowlight } from '../../utils/lowlight';
import CodeBlockComponent from './CodeBlockComponent';
import { CustomImage } from './ImageExtension';
import { Scripture } from './ScriptureExtension';

export const CODE_LANGUAGES = [
  { label: 'Auto', value: 'null' },
  { label: 'JavaScript', value: 'javascript' },
  { label: 'TypeScript', value: 'typescript' },
  { label: 'Python', value: 'python' },
  { label: 'Rust', value: 'rust' },
  { label: 'Go', value: 'go' },
  { label: 'C', value: 'c' },
  { label: 'C++', value: 'cpp' },
  { label: 'C#', value: 'csharp' },
  { label: 'HTML', value: 'html' },
  { label: 'CSS', value: 'css' },
  { label: 'JSON', value: 'json' },
  { label: 'SQL', value: 'sql' },
  { label: 'Bash', value: 'bash' },
  { label: 'Markdown', value: 'markdown' },
  { label: 'Verilog', value: 'verilog' },
  { label: 'VHDL', value: 'vhdl' },
  { label: 'Assembly', value: 'x86asm' },
] as const;

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const HeadingWithId = Heading.extend({
  renderHTML({ node, HTMLAttributes }) {
    const level = node.attrs.level as number;
    const text = node.textContent;
    const id = slugifyHeading(text) || undefined;
    return [`h${level}`, { ...HTMLAttributes, id }, 0];
  },
});

const CustomCodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockComponent);
  },
});

const linkExitPluginKey = new PluginKey('linkExit');

const LinkExitExtension = Extension.create({
  name: 'linkExit',

  addProseMirrorPlugins() {
    const linkType = this.editor.schema.marks.link;
    if (!linkType) return [];

    return [
      new Plugin({
        key: linkExitPluginKey,
        appendTransaction(transactions, _oldState, newState) {
          const docChanged = transactions.some(tr => tr.docChanged);
          if (!docChanged) return null;

          const { tr } = newState;
          let modified = false;

          transactions.forEach(transaction => {
            transaction.steps.forEach((step) => {
              const stepMap = step.getMap();
              stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
                if (newStart >= newEnd) return;
                newState.doc.nodesBetween(newStart, newEnd, (node, pos) => {
                  if (!node.isText) return;
                  const linkMark = node.marks.find(m => m.type === linkType);
                  if (!linkMark) return;

                  const nodeEnd = pos + node.nodeSize;
                  const $end = newState.doc.resolve(nodeEnd);
                  const after = $end.nodeAfter;
                  const isAtLinkEnd = !after || !after.marks.some(m => m.type === linkType);

                  if (isAtLinkEnd) {
                    const removeFrom = Math.max(newStart, pos);
                    const removeTo = Math.min(newEnd, nodeEnd);
                    if (removeFrom < removeTo) {
                      tr.removeMark(removeFrom, removeTo, linkType);
                      modified = true;
                    }
                  }
                });
              });
            });
          });

          return modified ? tr : null;
        },
      }),
    ];
  },
});

export function createEditorExtensions({
  editable,
  placeholder = 'Start writing…',
}: {
  editable: boolean;
  placeholder?: string;
}) {
  return [
    StarterKit.configure({
      codeBlock: false,
      heading: false,
      link: false,
      underline: false,
    }),
    HeadingWithId.configure({
      levels: [1, 2, 3],
    }),
    Underline,
    TextStyle,
    Color,
    Link.configure({
      openOnClick: false,
      HTMLAttributes: {
        target: '_blank',
        rel: 'noopener noreferrer',
        class: 'editor-link',
      },
    }),
    ...(editable ? [LinkExitExtension] : []),
    CustomImage.configure({
      inline: false,
      allowBase64: true,
    }),
    ...(editable ? [Placeholder.configure({ placeholder })] : []),
    CustomCodeBlock.configure({
      lowlight,
    }),
    Scripture,
    Table.configure({
      resizable: editable,
    }),
    TableRow,
    TableHeader,
    TableCell,
  ];
}
