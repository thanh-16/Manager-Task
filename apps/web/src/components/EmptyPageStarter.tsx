import React from 'react';
import { BUILTIN_TEMPLATES, type TipTapDoc } from '@teamdesk/shared';
import { FilePlus2, FileText, Kanban, LayoutTemplate } from 'lucide-react';

export type QuickPageTemplate = (typeof BUILTIN_TEMPLATES)[number];

export function isTipTapDocEmpty(doc: TipTapDoc | null | undefined): boolean {
  if (!doc || !Array.isArray(doc.content) || doc.content.length === 0) return true;
  if (doc.content.length > 1) return false;
  const first = doc.content[0];
  if (!first || first.type !== 'paragraph') return false;
  if (!Array.isArray(first.content) || first.content.length === 0) return true;
  return first.content.every((child) => child.type === 'text' && (!child.text || child.text.length === 0));
}

export const QUICK_PAGE_TEMPLATES: QuickPageTemplate[] = BUILTIN_TEMPLATES.filter(
  (tpl) => tpl.kind === 'page'
).slice(0, 3);

export interface EmptyPageStarterProps {
  onOpenTemplateGallery: () => void;
  onApplyQuickTemplate: (template: QuickPageTemplate) => void;
  onEmbedDatabase: () => void;
  onCreateSubpage: () => void;
  creatingDatabase?: boolean;
  creatingSubpage?: boolean;
}

export function EmptyPageStarter({
  onOpenTemplateGallery,
  onApplyQuickTemplate,
  onEmbedDatabase,
  onCreateSubpage,
  creatingDatabase = false,
  creatingSubpage = false
}: EmptyPageStarterProps) {
  return (
    <div
      data-testid="empty-page-starter"
      data-print-hide="true"
      role="region"
      aria-label="Bắt đầu nhanh với trang trống"
      className="mt-3 max-w-full border-t border-line/70 pt-3"
    >
      <p className="mb-2 text-xs text-muted">Bắt đầu nhanh với mẫu hoặc khối nội dung</p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onOpenTemplateGallery}
          className="inline-flex min-h-[36px] sm:min-h-0 max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface/60 px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-ui hover:bg-surface-hover hover:text-ink"
        >
          <LayoutTemplate className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">Mở kho mẫu</span>
        </button>

        {QUICK_PAGE_TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            onClick={() => onApplyQuickTemplate(tpl)}
            className="inline-flex min-h-[36px] sm:min-h-0 max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface/60 px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-ui hover:bg-surface-hover hover:text-ink"
          >
            <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{tpl.name}</span>
          </button>
        ))}

        <button
          type="button"
          disabled={creatingDatabase}
          onClick={onEmbedDatabase}
          className="inline-flex min-h-[36px] sm:min-h-0 max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface/60 px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-ui hover:bg-surface-hover hover:text-ink disabled:opacity-50"
        >
          <Kanban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{creatingDatabase ? 'Đang tạo bảng...' : 'Nhúng bảng công việc'}</span>
        </button>

        <button
          type="button"
          disabled={creatingSubpage}
          onClick={onCreateSubpage}
          className="inline-flex min-h-[36px] sm:min-h-0 max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface/60 px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-border-ui hover:bg-surface-hover hover:text-ink disabled:opacity-50"
        >
          <FilePlus2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">Tạo trang con</span>
        </button>
      </div>
    </div>
  );
}
