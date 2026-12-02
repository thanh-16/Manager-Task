import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DragEndEvent } from '@dnd-kit/core';
import type { ViewSettingsPopoverProps } from '../src/components/database/ViewSettingsPopover';
import type {
  AuthSession,
  DatabaseItemSummaryDto,
  DatabasePayloadDto,
  DatabasePropertyDto,
  DatabaseViewDto,
  SelectOptionDto
} from '../src/lib/api';

let capturedOnDragEnd: ((event: DragEndEvent) => void) | null = null;
let capturedViewSettingsProps: ViewSettingsPopoverProps | null = null;

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      capturedOnDragEnd = props.onDragEnd ?? null;
      return React.createElement(actual.DndContext, props);
    }
  };
});

vi.mock('../src/components/database/ViewSettingsPopover', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/database/ViewSettingsPopover')>();
  return {
    ...actual,
    ViewSettingsPopover: (props: ViewSettingsPopoverProps) => {
      capturedViewSettingsProps = props;
      return React.createElement(actual.ViewSettingsPopover, props);
    }
  };
});

import { KanbanBoard } from '../src/components/KanbanBoard';
import { TopBarProvider } from '../src/components/TopBarContext';
import { DatabasePage } from '../src/pages/DatabasePage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

const STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

const PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'high', label: 'High', color: 'amber' }
];

const ITEMS: DatabaseItemSummaryDto[] = [
  {
    id: 'it-1',
    databaseId: 'db-rbac',
    pageId: 'pg-1',
    title: 'Viewer Guard Task',
    statusKey: 'todo',
    priorityKey: 'low',
    assigneeId: null,
    assignee: null,
    startDate: null,
    dueDate: null,
    position: 'a0',
    customValues: { squad: 'core' },
    isLocked: false,
    rowVersion: 1,
    openCommentCount: 0,
    updatedAt: '2026-05-10T00:00:00.000Z'
  }
];

const PROPERTIES: DatabasePropertyDto[] = [
  {
    id: 'prop-status',
    databaseId: 'db-rbac',
    key: 'status',
    name: 'Trạng thái',
    type: 'status',
    configJson: { options: STATUS_OPTIONS },
    position: 'a0',
    isSystem: true
  },
  {
    id: 'prop-priority',
    databaseId: 'db-rbac',
    key: 'priority',
    name: 'Độ ưu tiên',
    type: 'select',
    configJson: { options: PRIORITY_OPTIONS },
    position: 'a1',
    isSystem: true
  }
];

const VIEWS: DatabaseViewDto[] = [
  {
    id: 'v-board',
    databaseId: 'db-rbac',
    name: 'Kanban Board',
    type: 'board',
    groupByPropertyId: null,
    filtersJson: [],
    sortsJson: [],
    visiblePropertyKeys: [],
    configJson: {},
    position: 'a0'
  },
  {
    id: 'v-table',
    databaseId: 'db-rbac',
    name: 'Bảng chi tiết',
    type: 'table',
    groupByPropertyId: null,
    filtersJson: [],
    sortsJson: [],
    visiblePropertyKeys: [],
    configJson: {},
    position: 'a1'
  }
];

const VIEWER_SESSION: AuthSession = {
  user: {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'viewer@teamdesk.local',
    displayName: 'Khách Xem',
    avatarUrl: null
  },
  workspace: { id: 'ws-1', name: 'TeamDesk HQ', slug: 'teamdesk-hq' },
  role: 'viewer'
};

describe('M3b Round 2 Defense-in-Depth RBAC Guards', () => {
  beforeEach(() => {
    capturedOnDragEnd = null;
    capturedViewSettingsProps = null;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('KanbanBoard handleDragEnd ignores cross-column drops when canWrite is false (both status and custom grouping) while allowing them when canWrite is true', () => {
    const onMoveItem = vi.fn();
    const onMoveToGroup = vi.fn();

    const { rerender } = render(
      <KanbanBoard
        items={ITEMS}
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        canWrite={false}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn()}
        onMoveItem={onMoveItem}
        onMoveToGroup={onMoveToGroup}
      />
    );

    expect(capturedOnDragEnd).toBeTypeOf('function');
    act(() => {
      capturedOnDragEnd!({
        active: { id: 'it-1' },
        over: { id: 'col:done' }
      } as unknown as DragEndEvent);
    });
    expect(onMoveItem).not.toHaveBeenCalled();

    // Non-status dynamic grouping with canWrite=false also blocks onMoveToGroup
    rerender(
      <KanbanBoard
        items={ITEMS}
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        activeGroupBy={{
          propertyId: 'prop-priority',
          propertyKey: 'priority',
          propertyName: 'Độ ưu tiên',
          kind: 'priority',
          isSystemStatus: false,
          buckets: [
            { key: 'low', label: 'Low', color: 'slate', isEmptyBucket: false, patchValue: 'low' },
            { key: 'high', label: 'High', color: 'amber', isEmptyBucket: false, patchValue: 'high' }
          ]
        }}
        canWrite={false}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn()}
        onMoveItem={onMoveItem}
        onMoveToGroup={onMoveToGroup}
      />
    );

    act(() => {
      capturedOnDragEnd!({
        active: { id: 'it-1' },
        over: { id: 'col:high' }
      } as unknown as DragEndEvent);
    });
    expect(onMoveToGroup).not.toHaveBeenCalled();

    // Positive control: with canWrite=true, the exact same drop succeeds
    rerender(
      <KanbanBoard
        items={ITEMS}
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        canWrite
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn()}
        onMoveItem={onMoveItem}
        onMoveToGroup={onMoveToGroup}
      />
    );

    act(() => {
      capturedOnDragEnd!({
        active: { id: 'it-1' },
        over: { id: 'col:done' }
      } as unknown as DragEndEvent);
    });
    expect(onMoveItem).toHaveBeenCalledTimes(1);
    expect(onMoveItem).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'it-1', statusKey: 'done' })
    );
  });

  it('DatabasePage guards onRename, onChangeLayout, and onRequestDelete callbacks when Viewer cannot write', async () => {
    const writeCalls: Array<{ url: string; method: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method !== 'GET') writeCalls.push({ url, method });

      if (url.endsWith('/api/v1/members')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.endsWith('/api/v1/favorites')) {
        return new Response(JSON.stringify({ favorites: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/api/v1/databases/db-rbac')) {
        const payload: DatabasePayloadDto = {
          database: {
            id: 'db-rbac',
            spaceId: 'sp-1',
            hostPageId: null,
            name: 'RBAC Guard DB',
            icon: 'kanban',
            description: '',
            position: 'a0'
          },
          properties: PROPERTIES,
          views: VIEWS,
          items: ITEMS,
          total: ITEMS.length,
          limit: 50,
          offset: 0,
          hasMore: false
        };
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    useWorkspaceStore.setState({
      session: VIEWER_SESSION,
      activeSpaceId: 'sp-1',
      toasts: [],
      commandPaletteOpen: false
    });
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/databases/db-rbac?view=v-board']}>
          <TopBarProvider>
            <Routes>
              <Route path="/databases/:databaseId" element={<DatabasePage />} />
            </Routes>
          </TopBarProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByRole('heading', { name: 'RBAC Guard DB' });

    // Open View Settings Popover on active tab
    fireEvent.click(screen.getByRole('tab', { name: 'Kanban Board' }));
    expect(capturedViewSettingsProps).not.toBeNull();
    expect(capturedViewSettingsProps!.canWrite).toBe(false);

    // Invoke all 3 write callbacks directly -> defense-in-depth guards must no-op
    act(() => {
      capturedViewSettingsProps!.onRename('Hacked Name');
      capturedViewSettingsProps!.onChangeLayout('calendar');
      capturedViewSettingsProps!.onRequestDelete();
    });

    expect(writeCalls).toHaveLength(0);
    expect(screen.queryByRole('dialog', { name: 'Xác nhận xóa chế độ xem' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('calendar-view')).not.toBeInTheDocument();
  });
});
