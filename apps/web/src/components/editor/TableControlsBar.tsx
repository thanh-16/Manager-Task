import React from 'react';
import type { Editor } from '@tiptap/react';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Columns3,
  Rows3,
  Table2,
  Trash2
} from 'lucide-react';

export function createTableExtensions() {
  return [
    Table.configure({
      resizable: false,
      renderWrapper: true,
      cellMinWidth: 80,
      HTMLAttributes: {
        class: 'teamdesk-table'
      }
    }),
    TableRow,
    TableHeader,
    TableCell
  ];
}

export interface TableControlsBarProps {
  editor: Editor;
  inHeaderRow: boolean;
}

export function TableControlsBar({ editor, inHeaderRow }: TableControlsBarProps) {
  const buttons: Array<{
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    pressed?: boolean;
    danger?: boolean;
    disabled?: boolean;
    onClick: () => void;
  }> = [
    {
      label: 'Thêm hàng trên',
      shortLabel: '+ Hàng trên',
      icon: ArrowUpToLine,
      disabled: !editor.can().addRowBefore(),
      onClick: () => editor.chain().focus().addRowBefore().run()
    },
    {
      label: 'Thêm hàng dưới',
      shortLabel: '+ Hàng dưới',
      icon: ArrowDownToLine,
      disabled: !editor.can().addRowAfter(),
      onClick: () => editor.chain().focus().addRowAfter().run()
    },
    {
      label: 'Xóa hàng',
      shortLabel: 'Xóa hàng',
      icon: Rows3,
      disabled: !editor.can().deleteRow(),
      onClick: () => editor.chain().focus().deleteRow().run()
    },
    {
      label: 'Thêm cột trái',
      shortLabel: '+ Cột trái',
      icon: ArrowLeftToLine,
      disabled: !editor.can().addColumnBefore(),
      onClick: () => editor.chain().focus().addColumnBefore().run()
    },
    {
      label: 'Thêm cột phải',
      shortLabel: '+ Cột phải',
      icon: ArrowRightToLine,
      disabled: !editor.can().addColumnAfter(),
      onClick: () => editor.chain().focus().addColumnAfter().run()
    },
    {
      label: 'Xóa cột',
      shortLabel: 'Xóa cột',
      icon: Columns3,
      disabled: !editor.can().deleteColumn(),
      onClick: () => editor.chain().focus().deleteColumn().run()
    },
    {
      label: 'Hàng tiêu đề',
      shortLabel: 'Hàng tiêu đề',
      icon: Table2,
      pressed: inHeaderRow,
      disabled: !editor.can().toggleHeaderRow(),
      onClick: () => editor.chain().focus().toggleHeaderRow().run()
    },
    {
      label: 'Xóa bảng',
      shortLabel: 'Xóa bảng',
      icon: Trash2,
      danger: true,
      disabled: !editor.can().deleteTable(),
      onClick: () => editor.chain().focus().deleteTable().run()
    }
  ];

  return (
    <div
      role="group"
      aria-label="Điều khiển bảng"
      className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-surface/70 px-2 py-1"
    >
      <span className="mr-1 text-[11px] font-semibold text-muted">Bảng:</span>
      {buttons.map((btn) => {
        const Icon = btn.icon;
        return (
          <button
            key={btn.label}
            type="button"
            aria-label={btn.label}
            aria-pressed={btn.pressed}
            title={btn.label}
            disabled={btn.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={btn.onClick}
            className={`inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded px-2.5 sm:px-2 py-1.5 sm:py-0.5 text-[11px] font-medium transition-colors disabled:opacity-40 ${
              btn.danger
                ? 'border border-danger/30 bg-bg text-danger hover:bg-danger-soft'
                : btn.pressed
                  ? 'bg-accent text-white'
                  : 'border border-line bg-bg text-muted hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{btn.shortLabel}</span>
          </button>
        );
      })}
    </div>
  );
}
