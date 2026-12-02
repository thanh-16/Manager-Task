import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckSquare,
  Code2,
  FileText,
  Folder,
  Globe,
  Kanban,
  Layers,
  LayoutTemplate,
  Lock,
  Plus,
  Rocket,
  Search,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  X,
  type LucideIcon
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
  isSafeLinkUrl,
  markdownToTipTapDoc,
  sanitizeTipTapDoc,
  type CreateTemplateRequest,
  type TemplateCategory,
  type TemplateKind,
  type TipTapNode,
  type WorkspaceTemplateDto
} from '@teamdesk/shared';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  ApiClientError,
  api,
  extractAppliedPageId,
  type ApplyTemplateResponse
} from '../lib/api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Badge, type BadgeColor } from './Badge';

const TEMPLATE_ICON_MAP: Record<string, LucideIcon> = {
  'file-text': FileText,
  'book-open': BookOpen,
  code: Code2,
  rocket: Rocket,
  kanban: Kanban,
  'check-square': CheckSquare,
  folder: Folder,
  shield: Shield,
  layers: Layers,
  terminal: Terminal,
  sparkles: Sparkles,
  globe: Globe,
  lock: Lock
};

const TEMPLATE_ICON_CHOICES = [
  'file-text',
  'code',
  'book-open',
  'layers',
  'rocket',
  'shield',
  'check-square',
  'sparkles'
] as const;

const CATEGORY_META: Record<TemplateCategory, { label: string; color: BadgeColor }> = {
  engineering: { label: 'Kỹ thuật', color: 'blue' },
  product: { label: 'Sản phẩm', color: 'purple' },
  meetings: { label: 'Cuộc họp', color: 'amber' },
  operations: { label: 'Vận hành', color: 'emerald' },
  general: { label: 'Chung', color: 'slate' }
};

function renderTemplateIcon(icon: string | null | undefined, className = 'h-4 w-4 shrink-0') {
  const slug = (icon ?? '').trim().toLowerCase();
  const IconComp = TEMPLATE_ICON_MAP[slug] ?? FileText;
  return <IconComp aria-hidden="true" className={className} strokeWidth={1.6} />;
}

function renderInlinePreview(nodes?: TipTapNode[]): React.ReactNode {
  if (!nodes || nodes.length === 0) return null;
  return nodes.map((node, idx) => {
    if (node.type === 'hardBreak') return <br key={idx} />;
    let content: React.ReactNode = node.text ?? '';
    for (const mark of node.marks ?? []) {
      if (mark.type === 'code') {
        content = (
          <code className="rounded bg-[var(--color-code-bg)] px-1 py-0.5 font-mono text-[12px] text-[var(--color-code-ink)]">
            {content}
          </code>
        );
      } else if (mark.type === 'bold') {
        content = <strong className="font-semibold text-ink">{content}</strong>;
      } else if (mark.type === 'italic') {
        content = <em className="italic">{content}</em>;
      } else if (mark.type === 'strike') {
        content = <span className="line-through text-muted">{content}</span>;
      } else if (mark.type === 'link') {
        const rawHref = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '';
        if (rawHref && isSafeLinkUrl(rawHref)) {
          content = (
            <a
              href={rawHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline underline-offset-2"
            >
              {content}
            </a>
          );
        }
      }
    }
    return <React.Fragment key={idx}>{content}</React.Fragment>;
  });
}

function renderPreviewBlock(node: TipTapNode, key: number): React.ReactNode {
  if (node.type === 'heading') {
    const level = Number(node.attrs?.level ?? 2);
    if (level <= 1) {
      return (
        <h3 key={key} className="mt-3 text-base font-semibold text-ink first:mt-0">
          {renderInlinePreview(node.content)}
        </h3>
      );
    }
    return (
      <h4 key={key} className="mt-3 text-sm font-semibold text-ink first:mt-0">
        {renderInlinePreview(node.content)}
      </h4>
    );
  }
  if (node.type === 'paragraph') {
    return (
      <p key={key} className="text-xs leading-relaxed text-ink/90">
        {renderInlinePreview(node.content)}
      </p>
    );
  }
  if (node.type === 'bulletList') {
    return (
      <ul key={key} className="list-disc space-y-1 pl-5 text-xs text-ink/90">
        {(node.content ?? []).map((li, i) => (
          <li key={i}>{(li.content ?? []).map((child, ci) => renderPreviewBlock(child, ci))}</li>
        ))}
      </ul>
    );
  }
  if (node.type === 'orderedList') {
    return (
      <ol key={key} className="list-decimal space-y-1 pl-5 text-xs text-ink/90">
        {(node.content ?? []).map((li, i) => (
          <li key={i}>{(li.content ?? []).map((child, ci) => renderPreviewBlock(child, ci))}</li>
        ))}
      </ol>
    );
  }
  if (node.type === 'taskList') {
    return (
      <ul key={key} className="space-y-1 text-xs text-ink/90">
        {(node.content ?? []).map((ti, i) => {
          const checked = Boolean(ti.attrs?.checked);
          return (
            <li key={i} className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className={`mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                  checked
                    ? 'border-accent bg-accent text-white'
                    : 'border-border-ui bg-bg'
                }`}
              >
                {checked && <Check className="h-2.5 w-2.5" strokeWidth={2.5} />}
              </span>
              <span className={checked ? 'line-through text-muted' : ''}>
                {(ti.content ?? []).map((child, ci) => renderPreviewBlock(child, ci))}
              </span>
            </li>
          );
        })}
      </ul>
    );
  }
  if (node.type === 'blockquote') {
    const variant = typeof node.attrs?.calloutVariant === 'string' ? node.attrs.calloutVariant : '';
    const tint =
      variant === 'important'
        ? 'border-[var(--color-purple)] bg-[var(--color-purple-soft)]'
        : variant === 'warning'
          ? 'border-warning bg-warning-soft'
          : variant === 'caution'
            ? 'border-danger bg-danger-soft'
            : variant === 'tip'
              ? 'border-success bg-success-soft'
              : 'border-accent bg-accent-soft';
    return (
      <blockquote key={key} className={`rounded-md border-l-3 px-3 py-2 text-xs ${tint}`}>
        {(node.content ?? []).map((child, ci) => renderPreviewBlock(child, ci))}
      </blockquote>
    );
  }
  if (node.type === 'codeBlock') {
    const code = (node.content ?? []).map((c) => c.text ?? '').join('');
    return (
      <pre
        key={key}
        className="overflow-x-auto rounded-md border border-line bg-[var(--color-pre-bg)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--color-pre-ink)]"
      >
        <code>{code}</code>
      </pre>
    );
  }
  if (node.type === 'horizontalRule') {
    return <hr key={key} className="border-line my-2" />;
  }
  return null;
}

export interface TemplateGalleryModalProps {
  open: boolean;
  initialKind?: 'all' | TemplateKind;
  defaultSpaceId?: string | null;
  defaultDatabaseId?: string | null;
  onClose: () => void;
  onApplied?: (result: ApplyTemplateResponse) => void;
}

export function TemplateGalleryModal({
  open,
  initialKind = 'all',
  defaultSpaceId = null,
  defaultDatabaseId = null,
  onClose,
  onApplied
}: TemplateGalleryModalProps) {
  const session = useWorkspaceStore((s) => s.session);
  const activeSpaceId = useWorkspaceStore((s) => s.activeSpaceId);
  const canWrite = session?.role === 'admin' || session?.role === 'member';
  const isAdmin = session?.role === 'admin';

  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const modalRef = useRef<HTMLDivElement | null>(null);

  const [mode, setMode] = useState<'browse' | 'create'>('browse');
  const [kindFilter, setKindFilter] = useState<'all' | TemplateKind>(initialKind);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [customTitle, setCustomTitle] = useState('');
  const [targetSpaceId, setTargetSpaceId] = useState(defaultSpaceId || activeSpaceId || '');
  const [targetDatabaseId, setTargetDatabaseId] = useState(defaultDatabaseId || '');
  const [actionError, setActionError] = useState<string | null>(null);

  // Create custom template form state
  const [newKind, setNewKind] = useState<TemplateKind>(initialKind === 'task' ? 'task' : 'page');
  const [newCategory, setNewCategory] = useState<TemplateCategory>('general');
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newIcon, setNewIcon] = useState('file-text');
  const [newDefaultTitle, setNewDefaultTitle] = useState('');
  const [newMarkdown, setNewMarkdown] = useState('');
  const [newDefaultStatus, setNewDefaultStatus] = useState('todo');
  const [newDefaultPriority, setNewDefaultPriority] = useState('medium');

  useFocusTrap(modalRef, {
    isOpen: open,
    onEscape: onClose,
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useEffect(() => {
    if (!open) return;
    setMode('browse');
    setKindFilter(initialKind);
    setNewKind(initialKind === 'task' ? 'task' : 'page');
    setSearchQuery('');
    setCustomTitle('');
    setActionError(null);
    setTargetSpaceId(defaultSpaceId || activeSpaceId || '');
    setTargetDatabaseId(defaultDatabaseId || '');
  }, [open, initialKind, defaultSpaceId, defaultDatabaseId, activeSpaceId]);

  const templatesQuery = useQuery({
    queryKey: ['templates'],
    queryFn: () => api.listTemplates(),
    enabled: open
  });

  const spacesQuery = useQuery({
    queryKey: ['spaces'],
    queryFn: () => api.listSpaces(),
    enabled: open
  });

  const databasesQuery = useQuery({
    queryKey: ['all-databases'],
    queryFn: () => api.listDatabases(),
    enabled: open
  });

  const templates = useMemo(() => templatesQuery.data?.items ?? [], [templatesQuery.data?.items]);
  const spaces = useMemo(() => spacesQuery.data?.items ?? [], [spacesQuery.data?.items]);
  const databases = useMemo(() => databasesQuery.data?.items ?? [], [databasesQuery.data?.items]);

  useEffect(() => {
    if (!open) return;
    if (!targetSpaceId && spaces[0]) {
      setTargetSpaceId(spaces[0].id);
    }
  }, [open, targetSpaceId, spaces]);

  useEffect(() => {
    if (!open) return;
    if (!targetDatabaseId && databases[0]) {
      setTargetDatabaseId(databases[0].id);
    }
  }, [open, targetDatabaseId, databases]);

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (kindFilter !== 'all' && tpl.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        tpl.name.toLowerCase().includes(q) ||
        tpl.description.toLowerCase().includes(q) ||
        tpl.defaultTitle.toLowerCase().includes(q)
      );
    });
  }, [templates, kindFilter, searchQuery]);

  const systemTemplates = useMemo(
    () => filteredTemplates.filter((t) => t.isSystem),
    [filteredTemplates]
  );
  const customTemplates = useMemo(
    () => filteredTemplates.filter((t) => !t.isSystem),
    [filteredTemplates]
  );

  const selectedTemplate: WorkspaceTemplateDto | null = useMemo(() => {
    if (selectedId) {
      const exact = filteredTemplates.find((t) => t.id === selectedId);
      if (exact) return exact;
    }
    return filteredTemplates[0] ?? null;
  }, [filteredTemplates, selectedId]);

  useEffect(() => {
    if (selectedTemplate && selectedTemplate.id !== selectedId) {
      setSelectedId(selectedTemplate.id);
      setCustomTitle('');
    }
  }, [selectedTemplate, selectedId]);

  const previewDoc = useMemo(() => {
    try {
      return sanitizeTipTapDoc(markdownToTipTapDoc(selectedTemplate?.markdown ?? ''));
    } catch {
      return { type: 'doc' as const, content: [] };
    }
  }, [selectedTemplate?.markdown]);

  const applyMutation = useMutation({
    mutationFn: async (tpl: WorkspaceTemplateDto) => {
      const trimmedTitle = customTitle.trim();
      if (tpl.kind === 'page') {
        const sid = targetSpaceId || spaces[0]?.id;
        if (!sid) {
          throw new Error('Hãy chọn không gian (Space) đích trước khi áp dụng mẫu.');
        }
        return api.applyTemplate(tpl.id, {
          spaceId: sid,
          ...(trimmedTitle ? { title: trimmedTitle } : {})
        });
      }
      const did = targetDatabaseId || databases[0]?.id;
      if (!did) {
        throw new Error('Hãy chọn bảng công việc đích trước khi áp dụng mẫu Task.');
      }
      return api.applyTemplate(tpl.id, {
        databaseId: did,
        ...(trimmedTitle ? { title: trimmedTitle } : {})
      });
    },
    onSuccess: (res) => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['space-tree'] });
      void queryClient.invalidateQueries({ queryKey: ['database'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      onApplied?.(res);
      onClose();
      if (res.kind === 'task' && res.item) {
        navigate(`/databases/${res.item.databaseId}?item=${res.item.id}`);
      } else {
        const pageId = extractAppliedPageId(res);
        if (pageId) {
          navigate(`/pages/${pageId}`);
        }
      }
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : 'Không thể áp dụng mẫu lúc này.'
      );
    }
  });

  const createMutation = useMutation({
    mutationFn: () => {
      const payload: CreateTemplateRequest = {
        kind: newKind,
        category: newCategory,
        name: newName.trim(),
        description: newDescription.trim(),
        icon: newIcon,
        defaultTitle: newDefaultTitle.trim() || newName.trim(),
        markdown: newMarkdown,
        ...(newKind === 'task'
          ? {
              defaultStatusKey: newDefaultStatus || 'todo',
              defaultPriorityKey: newDefaultPriority || 'medium'
            }
          : {})
      };
      return api.createTemplate(payload);
    },
    onSuccess: (res) => {
      setActionError(null);
      setNewName('');
      setNewDescription('');
      setNewDefaultTitle('');
      setNewMarkdown('');
      queryClient.setQueryData<{ items: WorkspaceTemplateDto[] }>(['templates'], (old) => {
        if (!old) return { items: [res.template] };
        if (old.items.some((t) => t.id === res.template.id)) return old;
        return { items: [...old.items, res.template] };
      });
      setMode('browse');
      setKindFilter('all');
      setSelectedId(res.template.id);
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiClientError ? err.message : 'Tạo mẫu mới thất bại.'
      );
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (templateId: string) => api.deleteTemplate(templateId),
    onSuccess: (_res, deletedId) => {
      setActionError(null);
      if (selectedId === deletedId) {
        setSelectedId(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiClientError ? err.message : 'Xóa mẫu thất bại.'
      );
    }
  });

  if (!open) return null;

  function renderTemplateItem(tpl: WorkspaceTemplateDto) {
    const active = mode === 'browse' && selectedTemplate?.id === tpl.id;
    const cat = CATEGORY_META[tpl.category] ?? CATEGORY_META.general;
    const canDelete = !tpl.isSystem && canWrite && (isAdmin || tpl.createdById === session?.user.id);

    return (
      <div
        key={tpl.id}
        className={`group flex items-start justify-between gap-2 rounded-lg border px-3 py-2.5 transition-colors ${
          active
            ? 'border-accent/50 bg-accent-soft/70'
            : 'border-transparent hover:border-line hover:bg-surface'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setMode('browse');
            setSelectedId(tpl.id);
            setCustomTitle('');
            setActionError(null);
          }}
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left focus:outline-none"
        >
          <span
            className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
              active
                ? 'border-accent/30 bg-bg text-accent'
                : 'border-line bg-surface text-muted'
            }`}
          >
            {renderTemplateIcon(tpl.icon, 'h-3.5 w-3.5')}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold text-ink">{tpl.name}</span>
            <span className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge color={cat.color}>{cat.label}</Badge>
              <span className="text-[11px] text-muted">
                {tpl.kind === 'task' ? 'Task' : 'Trang'}
              </span>
            </span>
          </span>
        </button>

        {canDelete && (
          <button
            type="button"
            aria-label={`Xóa mẫu ${tpl.name}`}
            disabled={deleteMutation.isPending}
            onClick={() => deleteMutation.mutate(tpl.id)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted opacity-80 transition-colors hover:bg-danger-soft hover:text-danger disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Kho mẫu (Template Gallery)"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line bg-bg shadow-xl"
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-bg text-ink">
              <LayoutTemplate className="h-4 w-4" strokeWidth={1.6} />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">Kho mẫu tài liệu &amp; công việc</h2>
              <p className="text-xs text-muted">
                Khởi tạo nhanh trang tài liệu chuẩn cấu trúc hoặc thẻ Task mẫu cho team.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {canWrite && (
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  setMode((prev) => (prev === 'create' ? 'browse' : 'create'));
                }}
                className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  mode === 'create'
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line bg-bg text-ink hover:bg-surface-hover'
                }`}
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{mode === 'create' ? 'Quay lại kho mẫu' : 'Tạo mẫu mới'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng kho mẫu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {actionError && (
          <div
            role="alert"
            className="mx-5 mt-3 flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs text-danger"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Two-Column Body */}
        <div className="grid min-h-[460px] flex-1 grid-cols-1 overflow-hidden md:grid-cols-[288px_1fr]">
          {/* Left Pane: Filters & Template List */}
          <div className="flex flex-col border-b border-line bg-surface/50 md:border-b-0 md:border-r">
            <div className="space-y-2.5 border-b border-line p-3">
              <div
                role="tablist"
                aria-label="Lọc loại mẫu"
                className="grid grid-cols-3 rounded-lg border border-line bg-bg p-0.5"
              >
                {(
                  [
                    { key: 'all', label: 'Tất cả' },
                    { key: 'page', label: 'Trang tài liệu' },
                    { key: 'task', label: 'Task mẫu' }
                  ] as const
                ).map((tab) => {
                  const active = kindFilter === tab.key;
                  return (
                    <button
                      key={tab.key}
                      role="tab"
                      type="button"
                      aria-selected={active}
                      onClick={() => {
                        setKindFilter(tab.key);
                        setMode('browse');
                      }}
                      className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-surface text-ink shadow-xs'
                          : 'text-muted hover:text-ink'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                  strokeWidth={1.6}
                />
                <input
                  type="text"
                  aria-label="Tìm mẫu"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm mẫu theo tên..."
                  className="w-full rounded-lg border border-line bg-bg py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-3">
              {templatesQuery.isLoading ? (
                <div className="space-y-2">
                  <div className="h-14 rounded-lg bg-surface-hover" />
                  <div className="h-14 rounded-lg bg-surface-hover" />
                  <div className="h-14 rounded-lg bg-surface-hover" />
                </div>
              ) : templatesQuery.isError ? (
                <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-xs text-danger">
                  Không thể tải danh sách mẫu.
                </div>
              ) : filteredTemplates.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-muted">
                  Không tìm thấy mẫu phù hợp.
                </p>
              ) : (
                <>
                  {customTemplates.length > 0 && (
                    <div className="space-y-1">
                      <p className="px-2 text-[11px] font-medium text-muted tabular-nums">
                        Mẫu của Workspace ({customTemplates.length})
                      </p>
                      <div className="space-y-1">
                        {customTemplates.map(renderTemplateItem)}
                      </div>
                    </div>
                  )}

                  {systemTemplates.length > 0 && (
                    <div className="space-y-1">
                      <p className="px-2 text-[11px] font-medium text-muted tabular-nums">
                        Mẫu chuẩn hệ thống ({systemTemplates.length})
                      </p>
                      <div className="space-y-1">
                        {systemTemplates.map(renderTemplateItem)}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Right Pane: Preview & Apply OR Create Form */}
          <div className="flex flex-col overflow-y-auto p-5">
            {mode === 'create' && canWrite ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (newName.trim().length < 2) {
                    setActionError('Tên mẫu cần ít nhất 2 ký tự.');
                    return;
                  }
                  setActionError(null);
                  createMutation.mutate();
                }}
                className="space-y-4"
              >
                <div>
                  <h3 className="text-sm font-semibold text-ink">Tạo mẫu mới cho Workspace</h3>
                  <p className="mt-0.5 text-xs text-muted">
                    Mẫu mới sẽ khả dụng cho toàn bộ thành viên trong Workspace hiện tại.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="tpl-create-kind" className="mb-1 block text-xs font-medium text-ink">
                      Loại mẫu
                    </label>
                    <select
                      id="tpl-create-kind"
                      value={newKind}
                      onChange={(e) => setNewKind(e.target.value as TemplateKind)}
                      className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                    >
                      <option value="page">Trang tài liệu</option>
                      <option value="task">Task mẫu</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="tpl-create-category" className="mb-1 block text-xs font-medium text-ink">
                      Danh mục
                    </label>
                    <select
                      id="tpl-create-category"
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value as TemplateCategory)}
                      className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                    >
                      {(Object.keys(CATEGORY_META) as TemplateCategory[]).map((cat) => (
                        <option key={cat} value={cat}>
                          {CATEGORY_META[cat].label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="tpl-create-name" className="mb-1 block text-xs font-medium text-ink">
                      Tên mẫu
                    </label>
                    <input
                      id="tpl-create-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={120}
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Ví dụ: Incident Postmortem"
                      className="w-full rounded-lg border border-border-ui/70 bg-bg px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="tpl-create-default-title" className="mb-1 block text-xs font-medium text-ink">
                      Tiêu đề mặc định khi tạo
                    </label>
                    <input
                      id="tpl-create-default-title"
                      type="text"
                      maxLength={200}
                      value={newDefaultTitle}
                      onChange={(e) => setNewDefaultTitle(e.target.value)}
                      placeholder="Postmortem — [Ngày sự cố]"
                      className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="tpl-create-desc" className="mb-1 block text-xs font-medium text-ink">
                    Mô tả ngắn
                  </label>
                  <input
                    id="tpl-create-desc"
                    type="text"
                    maxLength={300}
                    value={newDescription}
                    onChange={(e) => setNewDescription(e.target.value)}
                    placeholder="Mục đích sử dụng mẫu này..."
                    className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <span className="mb-1.5 block text-xs font-medium text-ink">Biểu tượng</span>
                  <div className="flex flex-wrap gap-1.5">
                    {TEMPLATE_ICON_CHOICES.map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        onClick={() => setNewIcon(choice)}
                        aria-label={`Biểu tượng mẫu ${choice}`}
                        aria-pressed={newIcon === choice}
                        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                          newIcon === choice
                            ? 'border-accent bg-accent-soft text-accent'
                            : 'border-line bg-surface text-muted hover:text-ink'
                        }`}
                      >
                        {renderTemplateIcon(choice, 'h-4 w-4')}
                      </button>
                    ))}
                  </div>
                </div>

                {newKind === 'task' && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="tpl-create-status" className="mb-1 block text-xs font-medium text-ink">
                        Trạng thái mặc định
                      </label>
                      <select
                        id="tpl-create-status"
                        value={newDefaultStatus}
                        onChange={(e) => setNewDefaultStatus(e.target.value)}
                        className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink"
                      >
                        <option value="backlog">Backlog</option>
                        <option value="todo">Todo</option>
                        <option value="in_progress">In Progress</option>
                        <option value="review">In Review</option>
                        <option value="done">Done</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="tpl-create-priority" className="mb-1 block text-xs font-medium text-ink">
                        Độ ưu tiên mặc định
                      </label>
                      <select
                        id="tpl-create-priority"
                        value={newDefaultPriority}
                        onChange={(e) => setNewDefaultPriority(e.target.value)}
                        className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="urgent">Urgent</option>
                      </select>
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="tpl-create-markdown" className="mb-1 block text-xs font-medium text-ink">
                    Nội dung cấu trúc (Markdown)
                  </label>
                  <textarea
                    id="tpl-create-markdown"
                    rows={7}
                    value={newMarkdown}
                    onChange={(e) => setNewMarkdown(e.target.value)}
                    placeholder={'## Bối cảnh\n...\n\n## Checklist\n- [ ] Mục 1\n- [ ] Mục 2'}
                    className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setMode('browse')}
                    className="rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={createMutation.isPending || newName.trim().length < 2}
                    className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
                  >
                    {createMutation.isPending ? 'Đang lưu mẫu...' : 'Lưu mẫu mới'}
                  </button>
                </div>
              </form>
            ) : !selectedTemplate ? (
              <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
                <LayoutTemplate className="mb-2 h-7 w-7 text-muted" strokeWidth={1.5} />
                <p className="text-sm font-medium text-ink">Chọn một mẫu để xem trước</p>
                <p className="mt-1 text-xs text-muted">
                  Hoặc tạo mẫu tùy chỉnh mới cho nhóm của bạn.
                </p>
              </div>
            ) : (
              <div className="flex flex-1 flex-col justify-between gap-5">
                <div className="space-y-4">
                  {/* Template Header */}
                  <div className="flex items-start gap-3">
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink">
                      {renderTemplateIcon(selectedTemplate.icon, 'h-5 w-5')}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-ink">{selectedTemplate.name}</h3>
                        <Badge color={CATEGORY_META[selectedTemplate.category]?.color ?? 'slate'}>
                          {CATEGORY_META[selectedTemplate.category]?.label ?? selectedTemplate.category}
                        </Badge>
                        <Badge color={selectedTemplate.kind === 'task' ? 'amber' : 'blue'}>
                          {selectedTemplate.kind === 'task' ? 'Task mẫu' : 'Trang tài liệu'}
                        </Badge>
                      </div>
                      {selectedTemplate.description && (
                        <p className="mt-1 text-xs leading-relaxed text-muted">
                          {selectedTemplate.description}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Rendered Markdown Structure Preview */}
                  <div className="rounded-lg border border-line bg-surface/60 p-4">
                    <p className="mb-2 text-[11px] font-medium text-muted">Xem trước cấu trúc</p>
                    <div
                      data-testid="template-markdown-preview"
                      className="max-h-56 space-y-2 overflow-y-auto rounded-md border border-line/80 bg-bg p-3.5"
                    >
                      {previewDoc.content.map((node, idx) => renderPreviewBlock(node, idx))}
                    </div>
                  </div>
                </div>

                {/* Apply Controls */}
                <div className="space-y-3 border-t border-line pt-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="tpl-apply-title" className="mb-1 block text-xs font-medium text-ink">
                        Tiêu đề tùy chỉnh (tùy chọn)
                      </label>
                      <input
                        id="tpl-apply-title"
                        type="text"
                        maxLength={200}
                        value={customTitle}
                        onChange={(e) => setCustomTitle(e.target.value)}
                        placeholder={selectedTemplate.defaultTitle}
                        className="w-full rounded-lg border border-border-ui/70 bg-bg px-3 py-1.5 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none"
                      />
                    </div>

                    {selectedTemplate.kind === 'page' ? (
                      <div>
                        <label htmlFor="tpl-apply-space" className="mb-1 block text-xs font-medium text-ink">
                          Không gian đích
                        </label>
                        <select
                          id="tpl-apply-space"
                          value={targetSpaceId}
                          onChange={(e) => setTargetSpaceId(e.target.value)}
                          className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                        >
                          {spaces.length === 0 ? (
                            <option value="">Chưa có không gian</option>
                          ) : (
                            spaces.map((sp) => (
                              <option key={sp.id} value={sp.id}>
                                {sp.name}
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="tpl-apply-database" className="mb-1 block text-xs font-medium text-ink">
                          Bảng công việc đích
                        </label>
                        <select
                          id="tpl-apply-database"
                          value={targetDatabaseId}
                          onChange={(e) => setTargetDatabaseId(e.target.value)}
                          className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                        >
                          {databases.length === 0 ? (
                            <option value="">Chưa có bảng công việc</option>
                          ) : (
                            databases.map((db) => (
                              <option key={db.id} value={db.id}>
                                {db.name}
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted">
                      {!canWrite
                        ? 'Tài khoản Viewer chỉ có thể xem trước mẫu.'
                        : selectedTemplate.kind === 'task'
                          ? 'Tạo Task mới kèm nội dung cấu trúc sẵn trong bảng đã chọn.'
                          : 'Tạo trang tài liệu mới trong không gian đã chọn.'}
                    </span>
                    <button
                      type="button"
                      disabled={
                        !canWrite ||
                        applyMutation.isPending ||
                        (selectedTemplate.kind === 'page' && !targetSpaceId && spaces.length === 0) ||
                        (selectedTemplate.kind === 'task' && !targetDatabaseId && databases.length === 0)
                      }
                      onClick={() => applyMutation.mutate(selectedTemplate)}
                      className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
                    >
                      <span>{applyMutation.isPending ? 'Đang khởi tạo...' : 'Sử dụng mẫu này'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface SaveAsTemplateModalProps {
  open: boolean;
  kind: TemplateKind;
  defaultName: string;
  defaultTitle: string;
  markdown: string;
  defaultStatusKey?: string | null;
  defaultPriorityKey?: string | null;
  onClose: () => void;
  onSaved?: (template: WorkspaceTemplateDto) => void;
}

export function SaveAsTemplateModal({
  open,
  kind,
  defaultName,
  defaultTitle,
  markdown,
  defaultStatusKey = null,
  defaultPriorityKey = null,
  onClose,
  onSaved
}: SaveAsTemplateModalProps) {
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement | null>(null);

  const [name, setName] = useState(defaultName);
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<TemplateCategory>('general');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useFocusTrap(formRef, {
    isOpen: open,
    onEscape: onClose,
    ignoreEscapeWhen: () => useWorkspaceStore.getState().commandPaletteOpen,
    captureEscape: true
  });

  useEffect(() => {
    if (!open) return;
    setName(defaultName);
    setDescription('');
    setCategory('general');
    setErrorMsg(null);
  }, [open, defaultName]);

  const saveMutation = useMutation({
    mutationFn: () =>
      api.createTemplate({
        kind,
        category,
        name: name.trim(),
        description: description.trim(),
        icon: kind === 'task' ? 'check-square' : 'file-text',
        defaultTitle: defaultTitle.trim() || name.trim(),
        markdown,
        ...(kind === 'task'
          ? {
              defaultStatusKey: defaultStatusKey ?? 'todo',
              defaultPriorityKey: defaultPriorityKey ?? 'medium'
            }
          : {})
      }),
    onSuccess: (res) => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      onSaved?.(res.template);
      onClose();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Lưu thành mẫu thất bại.');
    }
  });

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Lưu thành mẫu"
      className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-[var(--color-backdrop)] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim().length < 2) {
            setErrorMsg('Tên mẫu cần ít nhất 2 ký tự.');
            return;
          }
          setErrorMsg(null);
          saveMutation.mutate();
        }}
        className="w-full max-w-md rounded-xl border border-line bg-bg p-5 shadow-xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink">Lưu thành mẫu Workspace</h2>
            <p className="mt-0.5 text-xs text-muted">
              Lưu nội dung hiện tại làm {kind === 'task' ? 'Task mẫu' : 'mẫu trang tài liệu'} để tái sử dụng.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại lưu mẫu"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" strokeWidth={1.6} />
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div>
          <label htmlFor="save-tpl-name" className="mb-1 block text-xs font-medium text-ink">
            Tên mẫu
          </label>
          <input
            id="save-tpl-name"
            autoFocus
            type="text"
            required
            minLength={2}
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ví dụ: Quy trình triển khai API"
            className="w-full rounded-lg border border-border-ui/70 bg-bg px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="save-tpl-category" className="mb-1 block text-xs font-medium text-ink">
            Danh mục
          </label>
          <select
            id="save-tpl-category"
            value={category}
            onChange={(e) => setCategory(e.target.value as TemplateCategory)}
            className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none"
          >
            {(Object.keys(CATEGORY_META) as TemplateCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_META[cat].label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="save-tpl-desc" className="mb-1 block text-xs font-medium text-ink">
            Mô tả ngắn (tùy chọn)
          </label>
          <input
            id="save-tpl-desc"
            type="text"
            maxLength={300}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Ghi chú ngắn gọn khi nào nên dùng mẫu này..."
            className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover"
          >
            Hủy
          </button>
          <button
            type="submit"
            disabled={saveMutation.isPending || name.trim().length < 2}
            className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
          >
            {saveMutation.isPending ? 'Đang lưu...' : 'Lưu mẫu'}
          </button>
        </div>
      </form>
    </div>
  );
}
