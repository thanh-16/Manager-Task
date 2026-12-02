import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipTapDoc } from '@teamdesk/shared';
import { KanbanBoard } from '../src/components/KanbanBoard';
import { SidePeekDrawer } from '../src/components/SidePeekDrawer';
import { ToastViewport } from '../src/components/ToastViewport';
import type {
  AuthSession,
  DatabaseItemDetailDto,
  DatabaseItemSummaryDto,
  DatabasePropertyDto,
  MemberDto,
  PageDetailDto,
  SelectOptionDto,
  WorkspaceTemplateDto
} from '../src/lib/api';
import { DatabasePage } from '../src/pages/DatabasePage';
import { PageEditorPage } from '../src/pages/PageEditorPage';
import {
  SIDE_PEEK_MODE_STORAGE_KEY,
  SIDE_PEEK_WIDTH_DEFAULT,
  SIDE_PEEK_WIDTH_STORAGE_KEY,
  useWorkspaceStore
} from '../src/store/useWorkspaceStore';

const ADMIN_SESSION: AuthSession = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@teamdesk.local',
    displayName: 'Quang Thanh',
    avatarUrl: null
  },
  workspace: {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'TeamDesk HQ',
    slug: 'teamdesk-hq'
  },
  role: 'admin'
};

const VIEWER_SESSION: AuthSession = {
  ...ADMIN_SESSION,
  user: {
    ...ADMIN_SESSION.user,
    id: '44444444-4444-4444-8444-444444444444',
    email: 'viewer@teamdesk.local',
    displayName: 'Lan Phuong'
  },
  role: 'viewer'
};

const MEMBERS: MemberDto[] = [
  {
    userId: ADMIN_SESSION.user.id,
    email: ADMIN_SESSION.user.email,
    displayName: ADMIN_SESSION.user.displayName,
    avatarUrl: null,
    role: 'admin',
    joinedAt: '2026-01-01T00:00:00.000Z'
  },
  {
    userId: '33333333-3333-4333-8333-333333333333',
    email: 'member@teamdesk.local',
    displayName: 'Minh Anh',
    avatarUrl: null,
    role: 'member',
    joinedAt: '2026-01-02T00:00:00.000Z'
  }
];

const STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'backlog', label: 'Backlog', color: 'slate' },
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'review', label: 'In Review', color: 'purple' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

const PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' },
  { key: 'urgent', label: 'Urgent', color: 'rose' }
];

const SYSTEM_PROPERTIES: DatabasePropertyDto[] = [
  {
    id: 'sys-status',
    databaseId: 'db-1',
    key: 'status',
    name: 'Trạng thái',
    type: 'status',
    configJson: { options: STATUS_OPTIONS },
    isSystem: true,
    position: 'a0'
  },
  {
    id: 'sys-priority',
    databaseId: 'db-1',
    key: 'priority',
    name: 'Độ ưu tiên',
    type: 'select',
    configJson: { options: PRIORITY_OPTIONS },
    isSystem: true,
    position: 'a1'
  }
];

const ALL_CUSTOM_PROPERTIES: DatabasePropertyDto[] = [
  {
    id: 'prop-select',
    databaseId: 'db-1',
    key: 'component',
    name: 'Phân hệ',
    type: 'select',
    configJson: {
      options: [
        { key: 'backend', label: 'Backend API', color: 'blue' },
        { key: 'frontend', label: 'Frontend Web', color: 'purple' }
      ]
    },
    isSystem: false,
    position: 'b0'
  },
  {
    id: 'prop-multi',
    databaseId: 'db-1',
    key: 'tags',
    name: 'Nhãn',
    type: 'multi_select',
    configJson: {
      options: [
        { key: 'urgent_tag', label: 'Khẩn cấp', color: 'rose' },
        { key: 'v2', label: 'Bản v2', color: 'emerald' }
      ]
    },
    isSystem: false,
    position: 'b1'
  },
  {
    id: 'prop-person',
    databaseId: 'db-1',
    key: 'reviewer',
    name: 'Người duyệt',
    type: 'person',
    configJson: {},
    isSystem: false,
    position: 'b2'
  },
  {
    id: 'prop-date',
    databaseId: 'db-1',
    key: 'release_date',
    name: 'Ngày phát hành',
    type: 'date',
    configJson: {},
    isSystem: false,
    position: 'b3'
  },
  {
    id: 'prop-check',
    databaseId: 'db-1',
    key: 'verified',
    name: 'Đã kiểm thử',
    type: 'checkbox',
    configJson: {},
    isSystem: false,
    position: 'b4'
  },
  {
    id: 'prop-num',
    databaseId: 'db-1',
    key: 'points',
    name: 'Story Points',
    type: 'number',
    configJson: {},
    isSystem: false,
    position: 'b5'
  },
  {
    id: 'prop-url',
    databaseId: 'db-1',
    key: 'spec_url',
    name: 'Liên kết Spec',
    type: 'url',
    configJson: {},
    isSystem: false,
    position: 'b6'
  },
  {
    id: 'prop-text',
    databaseId: 'db-1',
    key: 'notes',
    name: 'Ghi chú phụ',
    type: 'text',
    configJson: {},
    isSystem: false,
    position: 'b7'
  }
];

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeDoc(text = 'Spec body'): TipTapDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
  };
}

function makeItemSummary(overrides: Partial<DatabaseItemSummaryDto> = {}): DatabaseItemSummaryDto {
  return {
    id: 'it-1',
    databaseId: 'db-1',
    pageId: 'pg-it-1',
    title: 'Task Alpha',
    isLocked: false,
    statusKey: 'todo',
    priorityKey: 'medium',
    assigneeId: null,
    assignee: null,
    startDate: null,
    dueDate: null,
    position: 'a0',
    rowVersion: 1,
    openCommentCount: 2,
    customValues: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

function makeItemDetail(overrides: Partial<DatabaseItemDetailDto> = {}): DatabaseItemDetailDto {
  return {
    ...makeItemSummary(overrides),
    contentJson: makeDoc('Task Alpha body'),
    plainText: 'Task Alpha body',
    pageRowVersion: 1,
    ...overrides
  };
}

function renderWithProviders(
  ui: React.ReactElement,
  options?: { initialEntries?: string[]; session?: AuthSession; queryClient?: QueryClient }
) {
  useWorkspaceStore.setState({
    session: options?.session ?? ADMIN_SESSION,
    authChecked: true
  });
  const queryClient =
    options?.queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false }
      }
    });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={options?.initialEntries ?? ['/']}>
          {ui}
          <ToastViewport />
        </MemoryRouter>
      </QueryClientProvider>
    )
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

beforeEach(() => {
  window.localStorage.clear();
  useWorkspaceStore.getState().resetWorkspaceState();
  useWorkspaceStore.setState({
    session: ADMIN_SESSION,
    authChecked: true,
    sidePeekMode: 'side',
    sidePeekWidth: SIDE_PEEK_WIDTH_DEFAULT
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

// ============================================================================
// Group 1 — F09: Shared PropertiesList (SidePeekDrawer & PageEditorPage)
// ============================================================================
describe('F09 — Shared Notion-Style PropertiesList', () => {
  it('F09-1: renders 2-column vertical PropertiesList in BOTH SidePeekDrawer and PageEditorPage with zero native <select> elements and fallback options', async () => {
    const detail = makeItemDetail({
      id: 'it-1',
      statusKey: 'todo',
      priorityKey: 'high',
      assigneeId: MEMBERS[1]!.userId,
      startDate: '2026-11-10T00:00:00.000Z',
      dueDate: '2026-11-25T23:30:00.000Z',
      customValues: {
        component: 'backend',
        tags: ['v2'],
        reviewer: MEMBERS[0]!.userId,
        release_date: '2026-12-01T00:00:00.000Z',
        verified: true,
        points: 8,
        spec_url: 'https://teamdesk.local/spec',
        notes: 'Initial note'
      }
    });

    const pageDetail: PageDetailDto = {
      page: {
        id: 'pg-it-1',
        workspaceId: ADMIN_SESSION.workspace.id,
        spaceId: 'sp-1',
        parentPageId: null,
        title: 'Task Alpha',
        icon: 'file-text',
        coverImage: null,
        coverPosition: 50,
        fullWidth: false,
        smallText: false,
        fontFamily: 'sans',
        position: 'a0',
        contentJson: makeDoc('Task body'),
        plainText: 'Task body',
        isLocked: false,
        rowVersion: 1,
        deletedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      breadcrumbs: [],
      children: [],
      hostedDatabases: [],
      databaseItem: {
        id: 'it-1',
        databaseId: 'db-1',
        databaseName: 'Sprint Board',
        statusKey: 'todo',
        priorityKey: 'high',
        assigneeId: MEMBERS[1]!.userId,
        startDate: '2026-11-10T00:00:00.000Z',
        dueDate: '2026-11-25T23:30:00.000Z',
        rowVersion: 1,
        customValues: {}
      },
      databaseProperties: [] // Empty properties tests fallback default options!
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/databases/db-1/items/it-1')) return jsonResponse({ item: detail });
      if (url.includes('/api/v1/pages/pg-it-1/comments')) return jsonResponse({ items: [] });
      if (url.includes('/api/v1/pages/pg-it-1')) return jsonResponse(pageDetail);
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: { id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Sprint Board', icon: 'kanban', description: '', position: 'a0' },
          properties: [],
          views: [],
          items: []
        });
      }
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      return jsonResponse({});
    });

    // 1. SidePeekDrawer
    const { unmount } = renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        properties={[...SYSTEM_PROPERTIES, ...ALL_CUSTOM_PROPERTIES]}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    const peekSection = await screen.findByRole('region', { name: 'Thuộc tính công việc' });
    expect(peekSection.querySelectorAll('select')).toHaveLength(0);
    expect(within(peekSection).getByLabelText('Trạng thái')).toHaveTextContent('Todo');
    expect(within(peekSection).getByLabelText('Độ ưu tiên')).toHaveTextContent('High');
    expect(within(peekSection).getByLabelText('Người phụ trách')).toHaveTextContent('Minh Anh');
    expect(within(peekSection).getByLabelText('Ngày bắt đầu')).toHaveTextContent('10/11/2026');
    expect(within(peekSection).getByLabelText('Hạn hoàn thành')).toHaveTextContent('25/11/2026');
    expect(within(peekSection).getByLabelText('Phân hệ')).toHaveTextContent('Backend API');
    expect(within(peekSection).getByLabelText('Nhãn')).toHaveTextContent('Bản v2');
    expect(within(peekSection).getByLabelText('Người duyệt')).toHaveTextContent('Quang Thanh');
    expect(within(peekSection).getByLabelText('Ngày phát hành')).toHaveTextContent('01/12/2026');
    expect(within(peekSection).getByLabelText('Đã kiểm thử')).toBeChecked();
    expect((within(peekSection).getByLabelText('Story Points') as HTMLInputElement).value).toBe('8');
    expect((within(peekSection).getByLabelText('Liên kết Spec') as HTMLInputElement).value).toBe(
      'https://teamdesk.local/spec'
    );
    expect((within(peekSection).getByLabelText('Ghi chú phụ') as HTMLInputElement).value).toBe(
      'Initial note'
    );
    unmount();

    // 2. PageEditorPage with empty databaseProperties -> fallback default options & link intact
    renderWithProviders(
      <Routes>
        <Route path="/pages/:pageId" element={<PageEditorPage />} />
      </Routes>,
      { initialEntries: ['/pages/pg-it-1'] }
    );

    const pageSection = await screen.findByRole('region', { name: 'Thuộc tính công việc' });
    expect(pageSection.querySelectorAll('select')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Mở trong Bảng Task' })).toBeInTheDocument();
    fireEvent.click(within(pageSection).getByLabelText('Trạng thái'));
    expect(within(screen.getByRole('listbox')).getByRole('option', { name: 'Done' })).toBeInTheDocument();
  });

  it('F09-2: all Popover Pickers & inline editors emit exact PATCH payloads (including UTC+7, startDate <= dueDate, numeric normalization, and strict http(s)-only URL XSS guard)', async () => {
    let currentItem = makeItemDetail({
      id: 'it-1',
      statusKey: 'todo',
      priorityKey: 'medium',
      assigneeId: null,
      startDate: '2026-11-10T00:00:00.000Z',
      dueDate: '2026-11-25T23:30:00.000Z',
      rowVersion: 1,
      customValues: {
        component: null,
        tags: [],
        reviewer: null,
        release_date: null,
        verified: false,
        points: 42,
        spec_url: 'javascript:alert(1)',
        notes: ''
      }
    });
    const sentPatches: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: currentItem });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPatches.push(body);
        const nextCustom = body.customValues
          ? { ...(currentItem.customValues as Record<string, unknown>), ...(body.customValues as Record<string, unknown>) }
          : currentItem.customValues;
        currentItem = {
          ...currentItem,
          ...(body.statusKey !== undefined ? { statusKey: String(body.statusKey) } : {}),
          ...(body.priorityKey !== undefined ? { priorityKey: String(body.priorityKey) } : {}),
          ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId as string | null } : {}),
          ...(body.startDate !== undefined ? { startDate: body.startDate as string | null } : {}),
          ...(body.dueDate !== undefined ? { dueDate: body.dueDate as string | null } : {}),
          customValues: nextCustom as Record<string, any>,
          rowVersion: currentItem.rowVersion + 1
        };
        return jsonResponse({ item: currentItem });
      }
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        properties={[...SYSTEM_PROPERTIES, ...ALL_CUSTOM_PROPERTIES]}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    // Wait for hydration; verify UTC+7 formatting (25/11/2026 never 26/11/2026) and blocked server javascript: URL (no <a>)
    const dueBtn = await screen.findByLabelText('Hạn hoàn thành');
    expect(dueBtn).toHaveTextContent('25/11/2026');
    expect(screen.queryByRole('link', { name: 'Mở liên kết Liên kết Spec' })).not.toBeInTheDocument();

    // 1. Status & Priority & Custom Select
    fireEvent.click(screen.getByLabelText('Trạng thái'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'In Progress' }));
    await waitFor(() => expect(sentPatches.some((p) => p.statusKey === 'in_progress')).toBe(true));

    fireEvent.click(screen.getByLabelText('Độ ưu tiên'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Urgent' }));
    await waitFor(() => expect(sentPatches.some((p) => p.priorityKey === 'urgent')).toBe(true));

    fireEvent.click(screen.getByLabelText('Phân hệ'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Backend API' }));
    await waitFor(() =>
      expect(sentPatches.some((p) => (p.customValues as any)?.component === 'backend')).toBe(true)
    );

    // 2. MultiSelect stays open across multiple toggles
    fireEvent.click(screen.getByLabelText('Nhãn'));
    const multiBox = screen.getByRole('listbox');
    fireEvent.click(within(multiBox).getByRole('option', { name: 'Khẩn cấp' }));
    await waitFor(() =>
      expect(sentPatches.some((p) => JSON.stringify((p.customValues as any)?.tags) === '["urgent_tag"]')).toBe(true)
    );
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Bản v2' }));
    await waitFor(() =>
      expect(
        sentPatches.some(
          (p) => JSON.stringify((p.customValues as any)?.tags) === '["urgent_tag","v2"]'
        )
      ).toBe(true)
    );
    fireEvent.keyDown(document, { key: 'Escape' });

    // 3. Person (assign Minh Anh -> clear Chưa gán)
    fireEvent.click(screen.getByLabelText('Người phụ trách'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: /Minh Anh/i }));
    await waitFor(() => expect(sentPatches.some((p) => p.assigneeId === MEMBERS[1]!.userId)).toBe(true));

    fireEvent.click(screen.getByLabelText('Người phụ trách'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Chưa gán' }));
    await waitFor(() => expect(sentPatches.some((p) => p.assigneeId === null)).toBe(true));

    // 4. Date: startDate > dueDate rejected with alert & 0 PATCHes; valid startDate & Xóa ngày succeed
    const countBeforeInvalidDate = sentPatches.length;
    fireEvent.click(screen.getByLabelText('Ngày bắt đầu'));
    fireEvent.change(screen.getByLabelText('Chọn ngày'), { target: { value: '2026-12-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Ngày bắt đầu không thể sau hạn hoàn thành.');
    expect(sentPatches.length).toBe(countBeforeInvalidDate);

    fireEvent.change(screen.getByLabelText('Chọn ngày'), { target: { value: '2026-11-15' } });
    await waitFor(() =>
      expect(sentPatches.some((p) => p.startDate === '2026-11-15T00:00:00.000Z')).toBe(true)
    );

    fireEvent.click(screen.getByLabelText('Hạn hoàn thành'));
    fireEvent.click(screen.getByRole('button', { name: 'Xóa ngày' }));
    await waitFor(() => expect(sentPatches.some((p) => p.dueDate === null)).toBe(true));

    // 5. Checkbox
    fireEvent.click(screen.getByLabelText('Đã kiểm thử'));
    await waitFor(() =>
      expect(sentPatches.some((p) => (p.customValues as any)?.verified === true)).toBe(true)
    );

    // 6. Number normalization ('42.0' -> 0 PATCHes) & NaN rejection
    const countBeforeNorm = sentPatches.length;
    const pointsInput = screen.getByLabelText('Story Points') as HTMLInputElement;
    fireEvent.change(pointsInput, { target: { value: '42.0' } });
    fireEvent.blur(pointsInput);
    expect(sentPatches.length).toBe(countBeforeNorm);
    expect(pointsInput.value).toBe('42');

    fireEvent.change(pointsInput, { target: { value: 'not-a-num' } });
    fireEvent.blur(pointsInput);
    expect(screen.getByRole('alert')).toHaveTextContent('phải là số hợp lệ');
    expect(sentPatches.length).toBe(countBeforeNorm);

    // Restore valid number
    fireEvent.change(pointsInput, { target: { value: '55' } });
    fireEvent.blur(pointsInput);
    await waitFor(() =>
      expect(sentPatches.some((p) => (p.customValues as any)?.points === 55)).toBe(true)
    );

    // 7. URL XSS guard: reject javascript: & data:, accept https:// and render clickable <a>
    const urlInput = screen.getByLabelText('Liên kết Spec') as HTMLInputElement;
    const countBeforeBadUrl = sentPatches.length;
    fireEvent.change(urlInput, { target: { value: 'data:text/html,<script>alert(1)</script>' } });
    fireEvent.blur(urlInput);
    expect(screen.getByRole('alert')).toHaveTextContent('Chỉ chấp nhận http:// hoặc https://');
    expect(sentPatches.length).toBe(countBeforeBadUrl);
    expect(screen.queryByRole('link', { name: 'Mở liên kết Liên kết Spec' })).not.toBeInTheDocument();

    fireEvent.change(urlInput, { target: { value: 'https://teamdesk.local/rfc-42' } });
    fireEvent.blur(urlInput);
    await waitFor(() =>
      expect(
        sentPatches.some((p) => (p.customValues as any)?.spec_url === 'https://teamdesk.local/rfc-42')
      ).toBe(true)
    );
    const safeLink = screen.getByRole('link', { name: 'Mở liên kết Liên kết Spec' });
    expect(safeLink).toHaveAttribute('href', 'https://teamdesk.local/rfc-42');
    expect(safeLink).toHaveAttribute('target', '_blank');
  });

  it('F09-3: "Ẩn thuộc tính trống" defaults to showing all properties and toggles hiding/restoring empty fields', async () => {
    const detail = makeItemDetail({
      assigneeId: null,
      startDate: null,
      dueDate: null,
      customValues: {
        notes: 'Populated note',
        points: null
      }
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/databases/db-1/items/it-1')) return jsonResponse({ item: detail });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const props = [
      ...SYSTEM_PROPERTIES,
      ALL_CUSTOM_PROPERTIES.find((p) => p.key === 'notes')!,
      ALL_CUSTOM_PROPERTIES.find((p) => p.key === 'points')!
    ];

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        properties={props}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    // Default: all properties visible (hideEmpty = false)
    await screen.findByLabelText('Hạn hoàn thành');
    expect(screen.getByLabelText('Người phụ trách')).toBeInTheDocument();
    expect(screen.getByLabelText('Ngày bắt đầu')).toBeInTheDocument();
    expect(screen.getByLabelText('Story Points')).toBeInTheDocument();
    expect(screen.getByLabelText('Ghi chú phụ')).toBeInTheDocument();

    // Hide empty (4 empty: assignee, startDate, dueDate, points)
    fireEvent.click(screen.getByRole('button', { name: 'Ẩn thuộc tính trống' }));
    expect(screen.queryByLabelText('Người phụ trách')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Ngày bắt đầu')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Hạn hoàn thành')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Story Points')).not.toBeInTheDocument();
    // Core status/priority & populated notes remain visible
    expect(screen.getByLabelText('Trạng thái')).toBeInTheDocument();
    expect(screen.getByLabelText('Độ ưu tiên')).toBeInTheDocument();
    expect(screen.getByLabelText('Ghi chú phụ')).toBeInTheDocument();

    // Restore empty properties
    const showBtn = screen.getByRole('button', { name: 'Hiện 4 thuộc tính trống' });
    fireEvent.click(showBtn);
    expect(screen.getByLabelText('Hạn hoàn thành')).toBeInTheDocument();
    expect(screen.getByLabelText('Story Points')).toBeInTheDocument();
  });

  it('F09-4: Escape closes open property popover WITHOUT closing SidePeekDrawer; Viewer and locked task block all edits while keeping safe URL clickable', async () => {
    const onClose = vi.fn();
    let patchCount = 0;
    let isLocked = false;
    const makeCurrent = () =>
      makeItemDetail({
        isLocked,
        customValues: { spec_url: 'https://teamdesk.local/safe', verified: false }
      });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'PATCH') {
        patchCount += 1;
        return jsonResponse({ item: makeCurrent() });
      }
      if (url.includes('/api/v1/databases/db-1/items/it-1')) return jsonResponse({ item: makeCurrent() });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const props = [
      ...SYSTEM_PROPERTIES,
      ALL_CUSTOM_PROPERTIES.find((p) => p.key === 'spec_url')!,
      ALL_CUSTOM_PROPERTIES.find((p) => p.key === 'verified')!
    ];

    const { unmount } = renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        properties={props}
        canWrite={true}
        onClose={onClose}
      />
    );

    // Open status popover -> Escape #1 closes ONLY popover, NOT SidePeekDrawer
    const statusBtn = await screen.findByLabelText('Trạng thái');
    fireEvent.click(statusBtn);
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Escape #2 (no popover open) closes SidePeekDrawer
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    // Viewer mode: zero popovers open, inputs disabled, safe URL still clickable
    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        properties={props}
        canWrite={false}
        onClose={vi.fn()}
      />,
      { session: VIEWER_SESSION }
    );
    const viewerStatus = await screen.findByLabelText('Trạng thái');
    expect(viewerStatus).toBeDisabled();
    fireEvent.click(viewerStatus);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Đã kiểm thử')).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Mở liên kết Liên kết Spec' })).toHaveAttribute(
      'href',
      'https://teamdesk.local/safe'
    );
    cleanup();

    // Locked task even for Admin: zero popovers open, inputs disabled, 0 PATCHes
    isLocked = true;
    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        properties={props}
        canWrite={true}
        onClose={vi.fn()}
      />
    );
    const lockedStatus = await screen.findByLabelText('Trạng thái');
    expect(lockedStatus).toBeDisabled();
    fireEvent.click(lockedStatus);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(patchCount).toBe(0);
  });
});

// ============================================================================
// Group 2 — F10: Flat Table View & Inline Creation (DatabasePage.tsx)
// ============================================================================
describe('F10 — Flat Table View & Inline Creation', () => {
  function makeTableDbPayload(items: DatabaseItemSummaryDto[]) {
    return {
      database: {
        id: 'db-1',
        spaceId: 'sp-1',
        hostPageId: null,
        name: 'Sprint Board',
        icon: 'kanban',
        description: '',
        position: 'a0'
      },
      properties: [...SYSTEM_PROPERTIES, ...ALL_CUSTOM_PROPERTIES],
      views: [
        {
          id: 'view-table',
          databaseId: 'db-1',
          name: 'Bảng chi tiết',
          type: 'table',
          filtersJson: [],
          sortsJson: [],
          visiblePropertyKeys: [],
          position: 'a0'
        }
      ],
      items,
      total: items.length,
      limit: 50,
      offset: 0,
      nextCursor: null,
      hasMore: false
    };
  }

  it('F10-1: renders borderless Badge/Avatar/Date cells (zero default <select>/<input type=text|date>) and updates via click-to-edit popovers & inline inputs', async () => {
    const sentPatches: Array<Record<string, unknown>> = [];
    let task = makeItemSummary({
      id: 'it-1',
      title: 'Flat Table Task',
      statusKey: 'todo',
      priorityKey: 'medium',
      assigneeId: MEMBERS[1]!.userId,
      assignee: {
        id: MEMBERS[1]!.userId,
        displayName: MEMBERS[1]!.displayName,
        email: MEMBERS[1]!.email,
        avatarUrl: null
      },
      dueDate: '2026-11-25T23:00:00.000Z',
      customValues: {
        component: 'backend',
        tags: ['v2'],
        reviewer: MEMBERS[0]!.userId,
        release_date: '2026-12-01T00:00:00.000Z',
        verified: false,
        points: 5,
        spec_url: 'https://teamdesk.local/doc',
        notes: 'Note A'
      }
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPatches.push(body);
        task = {
          ...task,
          ...(body.statusKey !== undefined ? { statusKey: String(body.statusKey) } : {}),
          ...(body.priorityKey !== undefined ? { priorityKey: String(body.priorityKey) } : {}),
          ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId as string | null } : {}),
          ...(body.dueDate !== undefined ? { dueDate: body.dueDate as string | null } : {}),
          customValues: body.customValues
            ? { ...(task.customValues as Record<string, unknown>), ...(body.customValues as Record<string, unknown>) }
            : task.customValues,
          rowVersion: task.rowVersion + 1
        } as DatabaseItemSummaryDto;
        return jsonResponse({ item: task });
      }
      if (url.includes('/api/v1/databases/db-1')) return jsonResponse(makeTableDbPayload([task]));
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    const statusBtn = await screen.findByLabelText('Đổi trạng thái cho Flat Table Task');
    const tbody = document.querySelector('tbody')!;
    expect(tbody.querySelectorAll('select')).toHaveLength(0);
    // Only checkbox input exists at rest; zero text/date/number inputs
    expect(tbody.querySelectorAll('input:not([type="checkbox"])')).toHaveLength(0);

    // Status popover update
    fireEvent.click(statusBtn);
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Done' }));
    await waitFor(() => expect(sentPatches.some((p) => p.statusKey === 'done')).toBe(true));

    // Priority popover update
    fireEvent.click(screen.getByLabelText('Đổi ưu tiên cho Flat Table Task'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Urgent' }));
    await waitFor(() => expect(sentPatches.some((p) => p.priorityKey === 'urgent')).toBe(true));

    // Assignee popover update
    fireEvent.click(screen.getByLabelText('Đổi người phụ trách cho Flat Table Task'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Chưa gán' }));
    await waitFor(() => expect(sentPatches.some((p) => p.assigneeId === null)).toBe(true));

    // DueDate popover update
    fireEvent.click(screen.getByLabelText('Đổi hạn hoàn thành cho Flat Table Task'));
    fireEvent.change(screen.getByLabelText('Chọn ngày'), { target: { value: '2026-12-20' } });
    await waitFor(() =>
      expect(sentPatches.some((p) => p.dueDate === '2026-12-20T00:00:00.000Z')).toBe(true)
    );

    // Custom URL rejects javascript: with 0 PATCHes
    const beforeBadUrl = sentPatches.length;
    fireEvent.click(screen.getByLabelText('Liên kết Spec cho Flat Table Task'));
    const urlInput = screen.getByLabelText('Liên kết Spec cho Flat Table Task') as HTMLInputElement;
    fireEvent.change(urlInput, { target: { value: 'javascript:alert(1)' } });
    fireEvent.blur(urlInput);
    expect(screen.getByRole('alert')).toHaveTextContent('Chỉ chấp nhận http:// hoặc https://');
    expect(sentPatches.length).toBe(beforeBadUrl);

    // Custom Select popover update
    fireEvent.click(screen.getByLabelText('Phân hệ cho Flat Table Task'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Frontend Web' }));
    await waitFor(() =>
      expect(sentPatches.some((p) => (p.customValues as any)?.component === 'frontend')).toBe(true)
    );
  });

  it('F10-2: "+ Tạo mới" bottom row in tfoot creates task inline (Escape cancels, Enter commits once) and "+" header button opens Property Manager', async () => {
    const createdPayloads: Array<Record<string, unknown>> = [];
    const itemsList = [makeItemSummary({ id: 'it-1', title: 'Existing Task' })];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.endsWith('/api/v1/databases/db-1/items') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        createdPayloads.push(body);
        const created = makeItemDetail({
          id: 'it-new',
          pageId: 'pg-it-new',
          title: String(body.title),
          statusKey: String(body.statusKey ?? 'todo'),
          priorityKey: String(body.priorityKey ?? 'medium')
        });
        itemsList.push(created);
        return jsonResponse({ item: created }, 201);
      }
      if (url.includes('/api/v1/databases/db-1')) return jsonResponse(makeTableDbPayload([...itemsList]));
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    await screen.findByText('Existing Task');
    const tfoot = document.querySelector('tfoot')!;
    const addRowBtn = within(tfoot).getByRole('button', { name: '+ Tạo mới' });

    // Click -> Escape cancels with 0 POSTs
    fireEvent.click(addRowBtn);
    const input1 = screen.getByLabelText('Tiêu đề công việc mới');
    fireEvent.change(input1, { target: { value: 'Aborted Task' } });
    fireEvent.keyDown(input1, { key: 'Escape' });
    expect(createdPayloads).toHaveLength(0);
    expect(screen.queryByLabelText('Tiêu đề công việc mới')).not.toBeInTheDocument();

    // Click -> type -> Enter commits exactly 1 POST and renders new row
    fireEvent.click(within(tfoot).getByRole('button', { name: '+ Tạo mới' }));
    const input2 = screen.getByLabelText('Tiêu đề công việc mới');
    fireEvent.change(input2, { target: { value: 'New Table Task' } });
    fireEvent.keyDown(input2, { key: 'Enter' });
    fireEvent.blur(input2); // double-submit guard prevents duplicate POST!

    await waitFor(() => {
      expect(createdPayloads).toHaveLength(1);
      expect(createdPayloads[0]).toMatchObject({ title: 'New Table Task', statusKey: 'todo' });
    });
    await screen.findByText('New Table Task');

    // Click "+" add-column button in thead -> opens Property Manager modal
    fireEvent.click(screen.getByRole('button', { name: 'Thêm cột thuộc tính' }));
    expect(screen.getByRole('dialog', { name: 'Quản lý thuộc tính' })).toBeInTheDocument();
  });

  it('F10-3: Viewer read-only gating hides "+ Tạo mới", hides "+" add-column, blocks popovers, and formats safe/unsafe URLs cleanly', async () => {
    let patchCount = 0;
    const itemsList = [
      makeItemSummary({
        id: 'it-1',
        title: 'Viewer Row',
        customValues: {
          spec_url: 'https://teamdesk.local/ok',
          notes: 'Read only text'
        }
      }),
      makeItemSummary({
        id: 'it-2',
        title: 'Unsafe Row',
        customValues: {
          spec_url: 'javascript:alert(1)'
        }
      })
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'PATCH' || init?.method === 'POST') {
        patchCount += 1;
      }
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/api/v1/databases/db-1')) return jsonResponse(makeTableDbPayload(itemsList));
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'], session: VIEWER_SESSION }
    );

    await screen.findByText('Viewer Row');
    expect(screen.queryByRole('button', { name: '+ Tạo mới' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Thêm cột thuộc tính' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Đổi trạng thái cho Viewer Row')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://teamdesk.local/ok' })).toHaveAttribute(
      'href',
      'https://teamdesk.local/ok'
    );
    expect(screen.queryByRole('link', { name: 'javascript:alert(1)' })).not.toBeInTheDocument();
    expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument();
    expect(patchCount).toBe(0);
  });
});

// ============================================================================
// Group 3 — F11: Kanban Card Whole-Card Click/Drag & Quick-Action ••• Menu
// ============================================================================
describe('F11 — Kanban Card UX & Quick-Action ••• Menu', () => {
  it('F11-1: clicking anywhere on Kanban card opens Side-Peek once, while nested handle/menu clicks do NOT trigger onSelectItem', () => {
    const onSelectItem = vi.fn();
    const item = makeItemSummary({
      id: 'it-1',
      title: 'Clickable Card',
      priorityKey: 'high',
      dueDate: '2026-12-10T00:00:00.000Z'
    });

    renderWithProviders(
      <KanbanBoard
        items={[item]}
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        canWrite={true}
        onSelectItem={onSelectItem}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
      />
    );

    // 1. Click priority badge area inside card -> calls onSelectItem once
    fireEvent.click(screen.getByText('High'));
    expect(onSelectItem).toHaveBeenCalledTimes(1);
    expect(onSelectItem).toHaveBeenLastCalledWith('it-1');

    // 2. Click card title button -> calls onSelectItem once (no double fire)
    fireEvent.click(screen.getByRole('button', { name: 'Clickable Card' }));
    expect(onSelectItem).toHaveBeenCalledTimes(2);

    // 3. Click drag handle -> does NOT call onSelectItem
    fireEvent.click(screen.getByLabelText('Kéo thẻ Clickable Card'));
    expect(onSelectItem).toHaveBeenCalledTimes(2);

    // 4. Click quick-action ••• -> opens menu, does NOT call onSelectItem
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Clickable Card'));
    expect(screen.getByRole('menu', { name: 'Menu thao tác Clickable Card' })).toBeInTheDocument();
    expect(onSelectItem).toHaveBeenCalledTimes(2);
  });

  it('F11-2: Kanban ••• quick action menu supports Side-Peek, Full Page, Move Status, Copy Link + Toast, Move to Trash + Undo Toast, Escape, and Viewer/Locked gating', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true
    });

    const deletedIds: string[] = [];
    const restoredPageIds: string[] = [];
    const movedPayloads: Array<Record<string, unknown>> = [];
    const task1 = makeItemSummary({ id: 'it-1', pageId: 'pg-it-1', title: 'Board Task 1', statusKey: 'todo' });
    const lockedTask = makeItemSummary({
      id: 'it-locked',
      pageId: 'pg-it-locked',
      title: 'Locked Board Task',
      statusKey: 'todo',
      isLocked: true
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.endsWith('/api/v1/items/it-1/move') && method === 'POST') {
        movedPayloads.push(JSON.parse(String(init?.body)));
        return jsonResponse({ item: { ...task1, statusKey: 'done' } });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'DELETE') {
        deletedIds.push('it-1');
        return jsonResponse({ ok: true, id: 'it-1' });
      }
      if (url.endsWith('/api/v1/pages/pg-it-1/restore') && method === 'POST') {
        restoredPageIds.push('pg-it-1');
        return jsonResponse({ page: { id: 'pg-it-1' } });
      }
      if (url.includes('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: makeItemDetail(task1) });
      }
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: { id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Board DB', icon: 'kanban', description: '', position: 'a0' },
          properties: SYSTEM_PROPERTIES,
          views: [{ id: 'v-board', databaseId: 'db-1', name: 'Board', type: 'board', filtersJson: [], sortsJson: [], visiblePropertyKeys: [], position: 'a0' }],
          items: [task1, lockedTask],
          total: 2,
          limit: 50,
          offset: 0,
          nextCursor: null,
          hasMore: false
        });
      }
      return jsonResponse({});
    });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<><DatabasePage /><LocationProbe /></>} />
        <Route path="/pages/:pageId" element={<LocationProbe />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    await screen.findByText('Board Task 1');

    // Escape closes ••• menu
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Board Task 1'));
    expect(screen.getByRole('menu', { name: 'Menu thao tác Board Task 1' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Menu thao tác Board Task 1' })).not.toBeInTheDocument();

    // Mở xem nhanh
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Board Task 1'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mở xem nhanh' }));
    await screen.findByRole('dialog', { name: 'Chi tiết công việc' });
    fireEvent.click(screen.getByLabelText('Đóng bảng chi tiết'));

    // Chuyển trạng thái -> Done
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Board Task 1'));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Done' }));
    await waitFor(() => expect(movedPayloads).toContainEqual(expect.objectContaining({ statusKey: 'done' })));

    // Sao chép liên kết + Toast
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Board Task 1'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sao chép liên kết' }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(expect.stringContaining('/databases/db-1?item=it-1'));
      expect(
        screen.getAllByRole('status').some((el) => el.textContent?.includes('Đã sao chép liên kết'))
      ).toBe(true);
    });

    // Chuyển vào thùng rác + Undo Toast -> restorePage
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Board Task 1'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chuyển vào thùng rác' }));
    await waitFor(() => expect(deletedIds).toEqual(['it-1']));
    const undoBtn = await screen.findByRole('button', { name: 'Hoàn tác' });
    fireEvent.click(undoBtn);
    await waitFor(() => expect(restoredPageIds).toEqual(['pg-it-1']));

    // Locked card: Chuyển trạng thái & Chuyển vào thùng rác hidden
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Locked Board Task'));
    const lockedMenu = screen.getByRole('menu', { name: 'Menu thao tác Locked Board Task' });
    expect(within(lockedMenu).getByRole('menuitem', { name: 'Mở xem nhanh' })).toBeInTheDocument();
    expect(within(lockedMenu).getByRole('menuitem', { name: 'Mở toàn trang' })).toBeInTheDocument();
    expect(within(lockedMenu).getByRole('menuitem', { name: 'Sao chép liên kết' })).toBeInTheDocument();
    expect(within(lockedMenu).queryByText('Chuyển trạng thái')).not.toBeInTheDocument();
    expect(within(lockedMenu).queryByRole('menuitem', { name: 'Chuyển vào thùng rác' })).not.toBeInTheDocument();

    // Mở toàn trang navigates
    fireEvent.click(within(lockedMenu).getByRole('menuitem', { name: 'Mở toàn trang' }));
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent('/pages/pg-it-locked'));
    unmount();

    // Viewer gating: read-only actions only
    renderWithProviders(
      <KanbanBoard
        items={[task1]}
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        canWrite={false}
        onSelectItem={vi.fn()}
        onQuickCreate={vi.fn().mockResolvedValue(undefined)}
        onMoveItem={vi.fn()}
        onOpenFullPage={vi.fn()}
        onChangeStatus={vi.fn()}
        onCopyLink={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
      { session: VIEWER_SESSION }
    );
    fireEvent.click(screen.getByLabelText('Thao tác nhanh cho Board Task 1'));
    const viewerMenu = screen.getByRole('menu');
    expect(within(viewerMenu).getByRole('menuitem', { name: 'Mở xem nhanh' })).toBeInTheDocument();
    expect(within(viewerMenu).getByRole('menuitem', { name: 'Mở toàn trang' })).toBeInTheDocument();
    expect(within(viewerMenu).getByRole('menuitem', { name: 'Sao chép liên kết' })).toBeInTheDocument();
    expect(within(viewerMenu).queryByText('Chuyển trạng thái')).not.toBeInTheDocument();
    expect(within(viewerMenu).queryByRole('menuitem', { name: 'Chuyển vào thùng rác' })).not.toBeInTheDocument();
  });
});

// ============================================================================
// Group 4 — F12: Non-Blocking Desktop Side-Peek, Modes, Resize, ↑ ↓ & Split Create
// ============================================================================
describe('F12 — Non-Blocking Desktop Side-Peek, Modes, Resize, Adjacent Nav & Split Tạo mới ▾', () => {
  it('F12-1: desktop non-blocking Side-Peek switches tasks directly, flushes outgoing dirty edits, prevents cross-task draft leak, and renders md:hidden mobile backdrop', async () => {
    const taskA = makeItemDetail({ id: 'it-a', pageId: 'pg-a', title: 'Task A', rowVersion: 2, position: 'a0' });
    const taskB = makeItemDetail({ id: 'it-b', pageId: 'pg-b', title: 'Task B', rowVersion: 7, position: 'a1' });
    const sentPatches: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/databases/db-1/items/it-a') && method === 'GET') {
        return jsonResponse({ item: taskA });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-b') && method === 'GET') {
        return jsonResponse({ item: taskB });
      }
      if (method === 'PATCH' && url.includes('/api/v1/databases/db-1/items/')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPatches.push({ url, body });
        const base = url.endsWith('it-a') ? taskA : taskB;
        return jsonResponse({ item: { ...base, ...body, rowVersion: base.rowVersion + 1 } });
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: { id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Board DB', icon: 'kanban', description: '', position: 'a0' },
          properties: [...SYSTEM_PROPERTIES, ALL_CUSTOM_PROPERTIES.find((p) => p.key === 'notes')!],
          views: [{ id: 'v-board', databaseId: 'db-1', name: 'Board', type: 'board', filtersJson: [], sortsJson: [], visiblePropertyKeys: [], position: 'a0' }],
          items: [taskA, taskB],
          total: 2,
          limit: 50,
          offset: 0,
          nextCursor: null,
          hasMore: false
        });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    // Open Task A
    fireEvent.click(await screen.findByText('Task A'));
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết công việc' });
    // Desktop side mode: NO blocking aria-modal, mobile backdrop is md:hidden
    expect(drawer).not.toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('side-peek-mobile-backdrop').className).toContain('md:hidden');

    // Edit Task A title without waiting 500ms, then click Task B directly behind the drawer!
    const titleInputA = (await within(drawer).findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(titleInputA.value).toBe('Task A');
    fireEvent.change(titleInputA, { target: { value: 'Task A Dirty' } });

    fireEvent.click(screen.getByText('Task B'));

    // Task A flushes PATCH with rowVersion 2, and Side-Peek loads Task B cleanly with zero leak!
    await waitFor(() => {
      expect(
        sentPatches.some(
          (p) => p.url.endsWith('/items/it-a') && p.body.title === 'Task A Dirty' && p.body.rowVersion === 2
        )
      ).toBe(true);
    });
    await waitFor(() => {
      const titleInputB = screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement;
      expect(titleInputB.value).toBe('Task B');
    });

    // Editing Task B uses Task B's rowVersion: 7
    fireEvent.click(screen.getByLabelText('Trạng thái'));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Done' }));
    await waitFor(() => {
      expect(
        sentPatches.some(
          (p) => p.url.endsWith('/items/it-b') && p.body.statusKey === 'done' && p.body.rowVersion === 7
        )
      ).toBe(true);
    });
  });

  it('F12-2: Peek Mode switcher (Side / Center / Full) persists to localStorage and Full mode flushes before navigating', async () => {
    const onClose = vi.fn();
    const sentPatches: Array<Record<string, unknown>> = [];
    const item = makeItemDetail({ id: 'it-1', pageId: 'pg-it-1', title: 'Mode Test Task', rowVersion: 3 });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPatches.push(body);
        return jsonResponse({ item: { ...item, ...body, rowVersion: 4 } });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route
          path="/"
          element={
            <>
              <SidePeekDrawer
                databaseId="db-1"
                itemId="it-1"
                statusOptions={STATUS_OPTIONS}
                priorityOptions={PRIORITY_OPTIONS}
                members={MEMBERS}
                canWrite={true}
                onClose={onClose}
              />
              <LocationProbe />
            </>
          }
        />
        <Route path="/pages/:pageId" element={<LocationProbe />} />
      </Routes>,
      { initialEntries: ['/'] }
    );

    await screen.findByLabelText('Tiêu đề Task');

    // Switch to Center Peek -> persists to localStorage, sets aria-modal="true", backdrop click closes
    fireEvent.click(screen.getByRole('button', { name: 'Xem dạng cửa sổ giữa' }));
    expect(window.localStorage.getItem(SIDE_PEEK_MODE_STORAGE_KEY)).toBe('center');
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toHaveAttribute('aria-modal', 'true');
    fireEvent.mouseDown(screen.getByTestId('side-peek-center-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Switch back to Side Peek -> persists 'side'
    fireEvent.click(screen.getByRole('button', { name: 'Xem dạng bảng bên' }));
    expect(window.localStorage.getItem(SIDE_PEEK_MODE_STORAGE_KEY)).toBe('side');

    // Edit title -> click Full Page ("Mở toàn trang") -> flushes PATCH before navigating
    fireEvent.change(screen.getByLabelText('Tiêu đề Task'), { target: { value: 'Flushed Before Full' } });
    fireEvent.click(screen.getByRole('link', { name: 'Mở toàn trang' }));
    await waitFor(() => {
      expect(sentPatches).toContainEqual(expect.objectContaining({ title: 'Flushed Before Full', rowVersion: 3 }));
      expect(screen.getByTestId('location-probe')).toHaveTextContent('/pages/pg-it-1');
    });
  });

  it('F12-3: desktop Side-Peek width resize handle clamps to [420, 860]px, persists in localStorage, resets on double-click, and hides in Center mode', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/databases/db-1/items/it-1')) {
        return jsonResponse({ item: makeItemDetail() });
      }
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true });

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    const separator = await screen.findByRole('separator', { name: 'Thay đổi độ rộng bảng chi tiết' });

    // Drag far left -> clamps to 860px
    fireEvent.mouseDown(separator, { button: 0, clientX: 800 });
    fireEvent.mouseMove(window, { clientX: 100 });
    fireEvent.mouseUp(window);
    expect(window.localStorage.getItem(SIDE_PEEK_WIDTH_STORAGE_KEY)).toBe('860');
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toHaveStyle({ width: '860px' });

    // Drag far right -> clamps to 420px
    fireEvent.mouseDown(separator, { button: 0, clientX: 580 });
    fireEvent.mouseMove(window, { clientX: 1400 });
    fireEvent.mouseUp(window);
    expect(window.localStorage.getItem(SIDE_PEEK_WIDTH_STORAGE_KEY)).toBe('420');
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toHaveStyle({ width: '420px' });

    // Double-click resets to 640px
    fireEvent.doubleClick(separator);
    expect(window.localStorage.getItem(SIDE_PEEK_WIDTH_STORAGE_KEY)).toBe(String(SIDE_PEEK_WIDTH_DEFAULT));

    // Switching to Center mode hides resize separator
    fireEvent.click(screen.getByRole('button', { name: 'Xem dạng cửa sổ giữa' }));
    expect(screen.queryByRole('separator', { name: 'Thay đổi độ rộng bảng chi tiết' })).not.toBeInTheDocument();
  });

  it('F12-4: ↑ ↓ adjacent task navigation traverses ordered item list with boundary disabled states and flushes pending edits', async () => {
    const itemsMap: Record<string, DatabaseItemDetailDto> = {
      'it-1': makeItemDetail({ id: 'it-1', pageId: 'pg-1', title: 'Item One', rowVersion: 1 }),
      'it-2': makeItemDetail({ id: 'it-2', pageId: 'pg-2', title: 'Item Two', rowVersion: 1 }),
      'it-3': makeItemDetail({ id: 'it-3', pageId: 'pg-3', title: 'Item Three', rowVersion: 1 })
    };
    const flushedTitles: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      for (const id of ['it-1', 'it-2', 'it-3']) {
        if (url.endsWith(`/api/v1/databases/db-1/items/${id}`) && method === 'GET') {
          return jsonResponse({ item: itemsMap[id] });
        }
        if (url.endsWith(`/api/v1/databases/db-1/items/${id}`) && method === 'PATCH') {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          if (typeof body.title === 'string') flushedTitles.push(`${id}:${body.title}`);
          itemsMap[id] = { ...itemsMap[id]!, ...body, rowVersion: itemsMap[id]!.rowVersion + 1 } as DatabaseItemDetailDto;
          return jsonResponse({ item: itemsMap[id] });
        }
      }
      return jsonResponse({});
    });

    function AdjacentHarness() {
      const [activeId, setActiveId] = React.useState('it-1');
      return (
        <SidePeekDrawer
          key={`db-1-${activeId}`}
          databaseId="db-1"
          itemId={activeId}
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          canWrite={true}
          onClose={vi.fn()}
          orderedItemIds={['it-1', 'it-2', 'it-3']}
          onSelectItem={setActiveId}
        />
      );
    }

    renderWithProviders(<AdjacentHarness />);

    // 1st item: ↑ disabled, ↓ enabled
    const title1 = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(title1.value).toBe('Item One');
    expect(screen.getByRole('button', { name: 'Công việc trước' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Công việc tiếp theo' })).toBeEnabled();

    // Edit title of it-1 -> click ↓ -> flushes it-1 and navigates to it-2
    fireEvent.change(title1, { target: { value: 'Item One Edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Công việc tiếp theo' }));

    await waitFor(() => {
      expect(flushedTitles).toContain('it-1:Item One Edited');
      expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Item Two');
    });
    expect(screen.getByRole('button', { name: 'Công việc trước' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Công việc tiếp theo' })).toBeEnabled();

    // Click ↓ -> it-3 (↓ now disabled, ↑ enabled)
    fireEvent.click(screen.getByRole('button', { name: 'Công việc tiếp theo' }));
    await waitFor(() => {
      expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Item Three');
    });
    expect(screen.getByRole('button', { name: 'Công việc tiếp theo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Công việc trước' })).toBeEnabled();

    // Click ↑ -> returns to it-2
    fireEvent.click(screen.getByRole('button', { name: 'Công việc trước' }));
    await waitFor(() => {
      expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Item Two');
    });
  });

  it('F12-5: Split Button "Tạo mới ▾" instant-creates + opens Side-Peek, lists/applies Task Templates, opens TemplateGalleryModal, and hides for Viewer with zero template fetches', async () => {
    const taskTemplates: WorkspaceTemplateDto[] = [
      {
        id: 'tpl-task-bug',
        workspaceId: ADMIN_SESSION.workspace.id,
        kind: 'task',
        name: 'Báo cáo lỗi (Bug Report)',
        description: 'Mẫu bug chuẩn',
        icon: 'bug',
        defaultTitle: 'Bug Report',
        defaultStatusKey: 'todo',
        defaultPriorityKey: 'high',
        markdown: '## Steps',
        isSystem: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      {
        id: 'tpl-page-only',
        workspaceId: ADMIN_SESSION.workspace.id,
        kind: 'page',
        name: 'Meeting Notes Page Only',
        description: 'Should be excluded from task menu',
        icon: 'file-text',
        defaultTitle: 'Meeting Notes',
        defaultStatusKey: null,
        defaultPriorityKey: null,
        markdown: '# Notes',
        isSystem: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ];

    const createdRequests: Array<Record<string, unknown>> = [];
    const appliedTemplateCalls: Array<{ id: string; body: Record<string, unknown> }> = [];
    let templateListCalls = 0;

    const itemById: Record<string, DatabaseItemDetailDto> = {
      'it-instant': makeItemDetail({ id: 'it-instant', pageId: 'pg-instant', title: 'Công việc mới' }),
      'it-tpl': makeItemDetail({ id: 'it-tpl', pageId: 'pg-tpl', title: 'Bug Report' })
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/api/v1/spaces')) return jsonResponse({ items: [{ id: 'sp-1', name: 'Engineering' }] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/api/v1/templates/tpl-task-bug/apply') && method === 'POST') {
        appliedTemplateCalls.push({ id: 'tpl-task-bug', body: JSON.parse(String(init?.body)) });
        return jsonResponse(
          {
            kind: 'task',
            item: itemById['it-tpl'],
            page: { id: 'pg-tpl', title: 'Bug Report', spaceId: 'sp-1' }
          },
          201
        );
      }
      if (url.includes('/api/v1/templates') && method === 'GET') {
        templateListCalls += 1;
        return jsonResponse({ items: taskTemplates });
      }
      if (url.endsWith('/api/v1/databases/db-1/items') && method === 'POST') {
        createdRequests.push(JSON.parse(String(init?.body)));
        return jsonResponse({ item: itemById['it-instant'] }, 201);
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-instant')) {
        return jsonResponse({ item: itemById['it-instant'] });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-tpl')) {
        return jsonResponse({ item: itemById['it-tpl'] });
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: { id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Sprint Board', icon: 'kanban', description: '', position: 'a0' },
          properties: SYSTEM_PROPERTIES,
          views: [{ id: 'v-board', databaseId: 'db-1', name: 'Board', type: 'board', filtersJson: [], sortsJson: [], visiblePropertyKeys: [], position: 'a0' }],
          items: [],
          total: 0,
          limit: 50,
          offset: 0,
          nextCursor: null,
          hasMore: false
        });
      }
      return jsonResponse({});
    });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    // 1. Left click "Tạo mới" -> instant POST + opens Side-Peek
    const createBtn = await screen.findByRole('button', { name: 'Tạo mới' });
    fireEvent.click(createBtn);
    await waitFor(() => {
      expect(createdRequests).toHaveLength(1);
      expect(createdRequests[0]).toMatchObject({ title: 'Công việc mới', statusKey: 'todo' });
    });
    const drawer1 = await screen.findByRole('dialog', { name: 'Chi tiết công việc' });
    const title1 = (await within(drawer1).findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(title1.value).toBe('Công việc mới');
    fireEvent.click(within(drawer1).getByLabelText('Đóng bảng chi tiết'));

    // 2. Chevron "Tạo mới từ mẫu" -> fetches templates, shows Task templates only (excludes Page template)
    fireEvent.click(screen.getByRole('button', { name: 'Tạo mới từ mẫu' }));
    const bugTplBtn = await screen.findByRole('menuitem', { name: 'Báo cáo lỗi (Bug Report)' });
    expect(screen.queryByText('Meeting Notes Page Only')).not.toBeInTheDocument();

    // 3. Apply Task Template -> calls /templates/:id/apply and opens Side-Peek
    fireEvent.click(bugTplBtn);
    await waitFor(() => {
      expect(appliedTemplateCalls).toHaveLength(1);
      expect(appliedTemplateCalls[0]?.body).toMatchObject({ databaseId: 'db-1', spaceId: 'sp-1' });
    });
    const drawer2 = await screen.findByRole('dialog', { name: 'Chi tiết công việc' });
    await waitFor(() => {
      expect((within(drawer2).getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).value).toBe('Bug Report');
    });
    fireEvent.click(within(drawer2).getByLabelText('Đóng bảng chi tiết'));

    // 4. Open chevron again -> "Mở kho mẫu" opens TemplateGalleryModal
    fireEvent.click(screen.getByRole('button', { name: 'Tạo mới từ mẫu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mở kho mẫu' }));
    expect(await screen.findByRole('dialog', { name: 'Kho mẫu (Template Gallery)' })).toBeInTheDocument();
    unmount();

    // 5. Viewer role: Split Button completely hidden & zero /api/v1/templates calls
    const countBeforeViewer = templateListCalls;
    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'], session: VIEWER_SESSION }
    );
    await screen.findByRole('heading', { name: 'Sprint Board' });
    expect(screen.queryByRole('button', { name: 'Tạo mới' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tạo mới từ mẫu' })).not.toBeInTheDocument();
    expect(templateListCalls).toBe(countBeforeViewer);
  });
});

// ============================================================================
// Group 5 — M1b Round 2 Hardening Regressions (R2-1 .. R2-6)
// ============================================================================
describe('M1b Round 2 Hardening Regressions', () => {
  it('R2-1: custom field blur + immediate ↓ click when PATCH returns HTTP 409 aborts navigation and preserves draft + conflict banner', async () => {
    const onSelectItem = vi.fn();
    const taskA = makeItemDetail({
      id: 'it-a',
      pageId: 'pg-a',
      title: 'Task A',
      rowVersion: 3,
      customValues: { notes: 'Original A' }
    });
    const notesProp = ALL_CUSTOM_PROPERTIES.find((p) => p.key === 'notes')!;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/databases/db-1/items/it-a') && method === 'GET') {
        return jsonResponse({ item: taskA });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-a') && method === 'PATCH') {
        return jsonResponse(
          {
            status: 409,
            title: 'Conflict',
            errorCode: 'VERSION_CONFLICT',
            detail: 'Xung đột phiên bản dữ liệu.'
          },
          409
        );
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-a"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        properties={[...SYSTEM_PROPERTIES, notesProp]}
        canWrite={true}
        onClose={vi.fn()}
        orderedItemIds={['it-a', 'it-b']}
        onSelectItem={onSelectItem}
      />
    );

    const notesInput = (await screen.findByLabelText('Ghi chú phụ')) as HTMLInputElement;
    expect(notesInput.value).toBe('Original A');

    // Edit custom field, blur, and immediately click ↓ in the same tick (no microtask flush between blur & click)
    fireEvent.change(notesInput, { target: { value: 'Edited Custom A' } });
    fireEvent.blur(notesInput);
    fireEvent.click(screen.getByRole('button', { name: 'Công việc tiếp theo' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Tải bản mới nhất' })).toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Xung đột phiên bản dữ liệu.');
    expect(onSelectItem).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Ghi chú phụ') as HTMLInputElement).value).toBe('Edited Custom A');
  });

  it('R2-2: "+ Thêm thuộc tính" inside Center Peek stacks Quản lý thuộc tính (z-[60]) above SidePeekDrawer (z-50), and Escape closes ONLY Quản lý thuộc tính', async () => {
    useWorkspaceStore.setState({ sidePeekMode: 'center' });
    const taskA = makeItemDetail({ id: 'it-a', pageId: 'pg-a', title: 'Center Peek Task' });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/databases/db-1/items/it-a')) return jsonResponse({ item: taskA });
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: { id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Board DB', icon: 'kanban', description: '', position: 'a0' },
          properties: SYSTEM_PROPERTIES,
          views: [{ id: 'v-board', databaseId: 'db-1', name: 'Board', type: 'board', filtersJson: [], sortsJson: [], visiblePropertyKeys: [], position: 'a0' }],
          items: [taskA],
          total: 1,
          limit: 50,
          offset: 0,
          nextCursor: null,
          hasMore: false
        });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1?item=it-a'] }
    );

    const centerBackdrop = await screen.findByTestId('side-peek-center-backdrop');
    expect(centerBackdrop.className).toContain('z-50');
    const drawer = screen.getByRole('dialog', { name: 'Chi tiết công việc' });

    fireEvent.click(await within(drawer).findByRole('button', { name: 'Thêm thuộc tính' }));
    const propsModal = await screen.findByRole('dialog', { name: 'Quản lý thuộc tính' });
    expect(propsModal.className).toContain('z-[60]');

    // Escape #1 closes ONLY Quản lý thuộc tính; SidePeekDrawer stays open!
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Quản lý thuộc tính' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Chi tiết công việc' })).toBeInTheDocument();

    // Escape #2 now closes SidePeekDrawer cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Chi tiết công việc' })).not.toBeInTheDocument();
    });
  });

  it('R2-3: Table MultiSelectPopover rapid second click while PATCH #1 is in flight does NOT fire a duplicate rowVersion PATCH', async () => {
    const multiProp = ALL_CUSTOM_PROPERTIES.find((p) => p.key === 'tags')!;
    const sentPatches: Array<Record<string, unknown>> = [];
    let task = makeItemSummary({
      id: 'it-1',
      title: 'Rapid Multi Task',
      rowVersion: 1,
      customValues: { tags: [] }
    });
    let resolveFirstPatch!: () => void;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.includes('/api/v1/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPatches.push(body);
        if (sentPatches.length === 1) {
          await new Promise<void>((resolve) => {
            resolveFirstPatch = resolve;
          });
        }
        task = {
          ...task,
          customValues: {
            ...(task.customValues as Record<string, unknown>),
            ...(body.customValues as Record<string, unknown>)
          } as Record<string, any>,
          rowVersion: task.rowVersion + 1
        };
        return jsonResponse({ item: task });
      }
      if (url.includes('/api/v1/databases/db-1')) {
        return jsonResponse({
          database: { id: 'db-1', spaceId: 'sp-1', hostPageId: null, name: 'Table DB', icon: 'kanban', description: '', position: 'a0' },
          properties: [...SYSTEM_PROPERTIES, multiProp],
          views: [{ id: 'v-table', databaseId: 'db-1', name: 'Bảng chi tiết', type: 'table', filtersJson: [], sortsJson: [], visiblePropertyKeys: [], position: 'a0' }],
          items: [task],
          total: 1,
          limit: 50,
          offset: 0,
          nextCursor: null,
          hasMore: false
        });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    const tagsCellBtn = await screen.findByLabelText('Nhãn cho Rapid Multi Task');
    fireEvent.click(tagsCellBtn);
    const listbox = screen.getByRole('listbox');
    const opt1 = within(listbox).getByRole('option', { name: 'Khẩn cấp' });
    const opt2 = within(listbox).getByRole('option', { name: 'Bản v2' });

    // Rapid back-to-back clicks before PATCH #1 resolves
    fireEvent.click(opt1);
    fireEvent.click(opt2);

    await waitFor(() => {
      expect(sentPatches).toHaveLength(1);
      expect(opt2).toBeDisabled();
    });
    // Clicking again while disabled still emits 0 duplicate PATCHes
    fireEvent.click(opt2);
    expect(sentPatches).toHaveLength(1);
    expect(sentPatches[0]).toMatchObject({ rowVersion: 1, customValues: { tags: ['urgent_tag'] } });

    // Once PATCH #1 settles with rowVersion: 2, second option re-enables and sends updated rowVersion: 2
    await act(async () => {
      resolveFirstPatch();
    });
    await waitFor(() => expect(opt2).toBeEnabled());
    fireEvent.click(opt2);
    await waitFor(() => {
      expect(sentPatches).toHaveLength(2);
      expect(sentPatches[1]).toMatchObject({
        rowVersion: 2,
        customValues: { tags: ['urgent_tag', 'v2'] }
      });
    });
  });

  it('R2-4: unkeyed SidePeekDrawer switch from writable Task A to cached locked Task B still flushes Task A unsaved title', async () => {
    const taskA = makeItemDetail({
      id: 'it-a',
      pageId: 'pg-a',
      title: 'Writable Task A',
      isLocked: false,
      rowVersion: 4
    });
    const taskBLocked = makeItemDetail({
      id: 'it-b',
      pageId: 'pg-b',
      title: 'Cached Locked Task B',
      isLocked: true,
      rowVersion: 9
    });
    const sentPatches: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/databases/db-1/items/it-a') && method === 'GET') {
        return jsonResponse({ item: taskA });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-b') && method === 'GET') {
        return jsonResponse({ item: taskBLocked });
      }
      if (method === 'PATCH' && url.includes('/api/v1/databases/db-1/items/')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPatches.push({ url, body });
        return jsonResponse({ item: { ...taskA, ...body, rowVersion: taskA.rowVersion + 1 } });
      }
      return jsonResponse({});
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } }
    });
    // Pre-cache locked Task B so Task B is available synchronously during render!
    queryClient.setQueryData(['database-item', 'db-1', 'it-b'], { item: taskBLocked });

    const { rerender } = renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-a"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        canWrite={true}
        onClose={vi.fn()}
      />,
      { queryClient }
    );

    const titleA = (await screen.findByLabelText('Tiêu đề Task')) as HTMLTextAreaElement;
    expect(titleA.value).toBe('Writable Task A');
    fireEvent.change(titleA, { target: { value: 'Task A Unsaved Before Locked B' } });

    // Unkeyed rerender directly to cached locked Task B
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SidePeekDrawer
            databaseId="db-1"
            itemId="it-b"
            statusOptions={STATUS_OPTIONS}
            priorityOptions={PRIORITY_OPTIONS}
            members={MEMBERS}
            canWrite={true}
            onClose={vi.fn()}
          />
          <ToastViewport />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(
        sentPatches.some(
          (p) =>
            p.url.endsWith('/items/it-a') &&
            p.body.title === 'Task A Unsaved Before Locked B' &&
            p.body.rowVersion === 4
        )
      ).toBe(true);
    });
    expect(sentPatches.some((p) => p.url.endsWith('/items/it-b'))).toBe(false);
    expect((screen.getByLabelText('Tiêu đề Task') as HTMLTextAreaElement).readOnly).toBe(true);
  });

  it('R2-5: persisted sidePeekMode="center" renders full-width side drawer on mobile while preserving "center" in localStorage', async () => {
    window.localStorage.setItem(SIDE_PEEK_MODE_STORAGE_KEY, 'center');
    useWorkspaceStore.setState({ sidePeekMode: 'center', sidePeekWidth: 780 });

    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('767px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn()
      }))
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/databases/db-1/items/it-1')) {
        return jsonResponse({ item: makeItemDetail() });
      }
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    try {
      renderWithProviders(
        <SidePeekDrawer
          databaseId="db-1"
          itemId="it-1"
          statusOptions={STATUS_OPTIONS}
          priorityOptions={PRIORITY_OPTIONS}
          members={MEMBERS}
          canWrite={true}
          onClose={vi.fn()}
        />
      );

      const dialog = await screen.findByRole('dialog', { name: 'Chi tiết công việc' });
      expect(screen.queryByTestId('side-peek-center-backdrop')).not.toBeInTheDocument();
      expect(screen.getByTestId('side-peek-mobile-backdrop')).toBeInTheDocument();
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog.className).toContain('w-full');
      expect(dialog.style.width).toBe('');
      // Desktop preference preserved untouched in localStorage and store
      expect(window.localStorage.getItem(SIDE_PEEK_MODE_STORAGE_KEY)).toBe('center');
      expect(useWorkspaceStore.getState().sidePeekMode).toBe('center');
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia
      });
    }
  });

  it('R2-6: switching sidePeekMode to "center" mid-resize-drag clears document.body.style.cursor/userSelect and removes window listeners', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/databases/db-1/items/it-1')) {
        return jsonResponse({ item: makeItemDetail() });
      }
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    renderWithProviders(
      <SidePeekDrawer
        databaseId="db-1"
        itemId="it-1"
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        members={MEMBERS}
        canWrite={true}
        onClose={vi.fn()}
      />
    );

    const separator = await screen.findByRole('separator', { name: 'Thay đổi độ rộng bảng chi tiết' });
    fireEvent.mouseDown(separator, { button: 0, clientX: 800 });
    expect(document.body.style.cursor).toBe('col-resize');
    expect(document.body.style.userSelect).toBe('none');

    // Switch to Center mode mid-drag before mouseup
    act(() => {
      useWorkspaceStore.getState().setSidePeekMode('center');
    });

    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');

    // Verify window mousemove listener was actually removed
    const widthAfterSwitch = useWorkspaceStore.getState().sidePeekWidth;
    fireEvent.mouseMove(window, { clientX: 200 });
    expect(useWorkspaceStore.getState().sidePeekWidth).toBe(widthAfterSwitch);
  });
});

