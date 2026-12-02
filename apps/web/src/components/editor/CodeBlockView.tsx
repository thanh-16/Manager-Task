import React, { useEffect, useRef, useState } from 'react';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps
} from '@tiptap/react';
import { Check, Copy } from 'lucide-react';
import { common, createLowlight } from 'lowlight';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { stopNodeViewChromeEvent, useEditorEditable, useEditorSession } from './nodeViewUtils';

export const editorLowlight = createLowlight(common);

export const CODE_BLOCK_LANGUAGES: Array<{ value: string; label: string }> = [
  { value: 'plaintext', label: 'Plain text' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'sql', label: 'SQL' },
  { value: 'bash', label: 'Bash / Shell' },
  { value: 'json', label: 'JSON' },
  { value: 'css', label: 'CSS' },
  { value: 'xml', label: 'HTML / XML' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'yaml', label: 'YAML' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'java', label: 'Java' },
  { value: 'diff', label: 'Diff' }
];

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  py: 'python',
  html: 'xml',
  yml: 'yaml',
  md: 'markdown',
  text: 'plaintext',
  txt: 'plaintext',
  '': 'plaintext'
};

function normalizeCodeLanguage(raw: unknown): string {
  if (typeof raw !== 'string') return 'plaintext';
  const lower = raw.trim().toLowerCase();
  return LANGUAGE_ALIASES[lower] ?? (lower || 'plaintext');
}

export function CodeBlockView({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const editable = useEditorEditable(editor);
  const { epoch, getEpoch } = useEditorSession();
  const selectedLang = normalizeCodeLanguage(node.attrs.language);
  const hasKnownOption = CODE_BLOCK_LANGUAGES.some((opt) => opt.value === selectedLang);

  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setCopied(false);
  }, [epoch]);

  const handleCopyCode = async () => {
    const capturedEpoch = getEpoch();
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(node.textContent);
      if (!mountedRef.current || getEpoch() !== capturedEpoch) return;
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current && getEpoch() === capturedEpoch) {
          setCopied(false);
        }
      }, 1800);
      useWorkspaceStore.getState().pushToast({
        message: 'Đã sao chép đoạn mã.',
        variant: 'success'
      });
    } catch {
      if (!mountedRef.current || getEpoch() !== capturedEpoch) return;
      setCopied(false);
      useWorkspaceStore.getState().pushToast({
        message: 'Không thể sao chép đoạn mã vào clipboard.',
        variant: 'error'
      });
    }
  };

  return (
    <NodeViewWrapper
      as="div"
      className="teamdesk-code-block my-3 max-w-full overflow-hidden rounded-lg border"
    >
      <div
        contentEditable={false}
        data-node-view-chrome="true"
        className="teamdesk-code-block-header flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5"
      >
        <select
          aria-label="Ngôn ngữ mã nguồn"
          value={selectedLang}
          disabled={!editable}
          onChange={(e) => {
            if (!editable || editor.isDestroyed || !editor.isEditable) return;
            updateAttributes({ language: e.target.value });
          }}
          className="teamdesk-code-lang-select min-h-[32px] sm:min-h-0 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-medium focus:border-accent focus:outline-none disabled:cursor-default disabled:opacity-75"
        >
          {!hasKnownOption && <option value={selectedLang}>{selectedLang}</option>}
          {CODE_BLOCK_LANGUAGES.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          aria-label="Sao chép mã"
          title="Sao chép mã"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void handleCopyCode()}
          className="teamdesk-code-copy-btn inline-flex min-h-[32px] sm:min-h-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{copied ? 'Đã sao chép' : 'Sao chép'}</span>
        </button>
      </div>

      {/* TipTap v3 contentDOMElementTag: 'code' mounts <code> directly inside this <pre> */}
      <NodeViewContent<'pre'>
        as="pre"
        className={`teamdesk-code-block-pre language-${selectedLang}`}
      />
    </NodeViewWrapper>
  );
}

export const EnhancedCodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView, {
      contentDOMElementTag: 'code',
      stopEvent: stopNodeViewChromeEvent
    });
  }
}).configure({
  lowlight: editorLowlight,
  defaultLanguage: 'plaintext'
});
