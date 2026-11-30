import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_TEMPLATES, normalizeDateOnlyToIso, type WorkspaceTemplateDto } from '@teamdesk/shared';
import { SidePeekDrawer } from '../src/components/SidePeekDrawer';
import { TemplateGalleryModal } from '../src/components/TemplateGalleryModal';
import { TimelineView } from '../src/components/TimelineView';
import type {
  AuthSession,
  DatabaseItemDetailDto,
  DatabaseItemSummaryDto,
  DatabasePayloadDto,
  MemberDto,
  SelectOptionDto
} from '../src/lib/api';
import { DatabasePage } from '../src/pages/DatabasePage';
import { SettingsIntegrationsPage } from '../src/pages/SettingsIntegrationsPage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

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

const MEMBERS: MemberDto[] = [
  {
    userId: ADMIN_SESSION.user.id,
    email: ADMIN_SESSION.user.email,
    displayName: ADMIN_SESSION.user.displayName,
    avatarUrl: null,
    isActive: true,
    role: 'admin',
    joinedAt: '2026-01-01T00:00:00Z'
  }
];

const STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

const PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' }
];

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false }
    }
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function renderWithProviders(
  ui: React.ReactElement,
  { initialEntries = ['/'] }: { initialEntries?: string[] } = {}
) {
  const queryClient = makeQueryClient();
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
      </QueryClientProvider>
    )
  };
}

function localOffsetIso(dayOffset: number): string {
  const now = new Date();
  const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return normalizeDateOnlyToIso(`${y}-${m}-${d}`)!;
}

function makeItem(overrides: Partial<DatabaseItemSummaryDto>): DatabaseItemSummaryDto {
  return {
    id: 'item-1',
    databaseId: 'db-1',
    pageId: 'pg-item-1',
    title: 'Sample Task',
    icon: null,
    isLocked: false,
    pageRowVersion: 1,
    statusKey: 'in_progress',
    priorityKey: 'high',
    assigneeId: ADMIN_SESSION.user.id,
    assignee: {
      id: ADMIN_SESSION.user.id,
      displayName: ADMIN_SESSION.user.displayName,
      email: ADMIN_SESSION.user.email
    },
    startDate: null,
    dueDate: null,
    position: 'a0',
    rowVersion: 1,
    openCommentCount: 0,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...overrides
  };
}

function PageRouteEcho() {
  const { pageId } = useParams();
  return <div data-testid="navigated-page">Page: {pageId}</div>;
}

const clipboardWriteMock = vi.fn();

beforeEach(() => {
  clipboardWriteMock.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboardWriteMock }
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn()
  });
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn()
  });
  Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 20,
      y: 40,
      top: 40,
      left: 20,
      bottom: 80,
      right: 600,
      width: 580,
      height: 40,
      toJSON: () => ({})
    })
  });
  if (typeof Range !== 'undefined') {
    Range.prototype.getClientRects = () =>
      ({
        length: 1,
        0: { x: 20, y: 40, top: 40, left: 20, bottom: 60, right: 120, width: 100, height: 20 },
        item: () => null,
        [Symbol.iterator]: function* () {}
      }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 20,
        y: 40,
        top: 40,
        left: 20,
        bottom: 60,
        right: 120,
        width: 100,
        height: 20,
        toJSON: () => ({})
      }) as DOMRect;
  }
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => document.body
  });

  useWorkspaceStore.setState({
    session: ADMIN_SESSION,
    authChecked: true,
    activeSpaceId: 'sp-1',
    sidePeekPageId: null,
    sidebarOpen: true,
    mobileDrawerOpen: false,
    commandPaletteOpen: false,
    wsConnected: false,
    presenceByRoom: {}
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('1. TimelineView Gantt Bars, Today Marker, Zoom & Unscheduled Scheduling', () => {
  it('renders scheduled Gantt bars, milestone bar, Today marker, zoom switches, unscheduled 1-click schedule & click-to-open', async () => {
    const onSelectItem = vi.fn();
    const onScheduleItem = vi.fn().mockResolvedValue(undefined);

    const spanItem = makeItem({
      id: 'it-span',
      title: 'Triển khai Timeline Gantt',
      startDate: localOffsetIso(-1),
      dueDate: localOffsetIso(3),
      statusKey: 'in_progress'
    });
    const milestoneItem = makeItem({
      id: 'it-milestone',
      title: 'Nghiệm thu Sprint 04',
      startDate: null,
      dueDate: localOffsetIso(1),
      statusKey: 'todo'
    });
    const unscheduledItem = makeItem({
      id: 'it-unsched',
      title: 'Tối ưu truy vấn báo cáo',
      startDate: null,
      dueDate: null,
      statusKey: 'todo'
    });

    render(
      <TimelineView
        items={[spanItem, milestoneItem, unscheduledItem]}
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        canWrite={true}
        onSelectItem={onSelectItem}
        onScheduleItem={onScheduleItem}
      />
    );

    // Scheduled count & Today marker
    expect(screen.getByText('Đã lên lịch: 2 / 3')).toBeInTheDocument();
    expect(screen.getByTestId('timeline-today-marker')).toBeInTheDocument();

    // Both scheduled bars rendered & clickable
    const spanBar = screen.getByTestId('timeline-bar-it-span');
    const milestoneBar = screen.getByTestId('timeline-bar-it-milestone');
    expect(spanBar).toBeInTheDocument();
    expect(milestoneBar).toBeInTheDocument();

    fireEvent.click(spanBar);
    expect(onSelectItem).toHaveBeenCalledWith('it-span');

    // Zoom switches update pressed state
    const weekBtn = screen.getByRole('button', { name: 'Tuần' });
    const monthBtn = screen.getByRole('button', { name: 'Tháng' });
    const quarterBtn = screen.getByRole('button', { name: 'Quý' });
    expect(monthBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(weekBtn);
    expect(weekBtn).toHaveAttribute('aria-pressed', 'true');
    expect(monthBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(quarterBtn);
    expect(quarterBtn).toHaveAttribute('aria-pressed', 'true');

    // Window navigation works and returns to Today
    fireEvent.click(screen.getByRole('button', { name: 'Sau' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hôm nay' }));
    expect(screen.getByTestId('timeline-today-marker')).toBeInTheDocument();

    // Unscheduled section lists item & 1-click schedules today -> today + 2d
    const unschedSection = screen.getByRole('region', { name: 'Công việc chưa đặt lịch' });
    expect(within(unschedSection).getByText('Tối ưu truy vấn báo cáo')).toBeInTheDocument();
    fireEvent.click(within(unschedSection).getByRole('button', { name: 'Đặt lịch 3 ngày' }));

    await waitFor(() => {
      expect(onScheduleItem).toHaveBeenCalledTimes(1);
    });
    expect(onScheduleItem).toHaveBeenCalledWith(
      unscheduledItem,
      localOffsetIso(0),
      localOffsetIso(2)
    );

    // Collapsing unscheduled section hides rows
    fireEvent.click(within(unschedSection).getByRole('button', { name: /Chưa đặt lịch/i }));
    expect(within(unschedSection).queryByText('Tối ưu truy vấn báo cáo')).not.toBeInTheDocument();
  });

  it('hides 1-click schedule button for read-only viewers and locked items', () => {
    const lockedUnsched = makeItem({
      id: 'it-locked',
      title: 'Locked Backlog Item',
      isLocked: true
    });

    render(
      <TimelineView
        items={[lockedUnsched]}
        statusOptions={STATUS_OPTIONS}
        priorityOptions={PRIORITY_OPTIONS}
        canWrite={false}
        onSelectItem={vi.fn()}
        onScheduleItem={vi.fn()}
      />
    );

    expect(screen.queryByRole('button', { name: 'Đặt lịch 3 ngày' })).not.toBeInTheDocument();
  });
});

describe('2. TemplateGalleryModal Browse, Filter, Preview, Apply, Create & Delete', () => {
  it('lists built-in & custom templates, filters by kind, previews markdown, creates, deletes, and applies a template', async () => {
    let customTemplates: WorkspaceTemplateDto[] = [
      {
        id: 'tpl-custom-1',
        workspaceId: ADMIN_SESSION.workspace.id,
        kind: 'page',
        category: 'operations',
        name: 'Runbook Triển Khai',
        description: 'Checklist phát hành production an toàn.',
        icon: 'shield',
        defaultTitle: 'Runbook Release',
        markdown: '## Bước chuẩn bị\n- [ ] Sao lưu CSDL',
        defaultStatusKey: null,
        defaultPriorityKey: null,
        isSystem: false,
        createdById: ADMIN_SESSION.user.id,
        createdAt: '2026-11-20T00:00:00Z',
        updatedAt: '2026-11-20T00:00:00Z'
      }
    ];

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.endsWith('/api/v1/templates') && method === 'GET') {
        return jsonResponse({ items: [...BUILTIN_TEMPLATES, ...customTemplates] });
      }
      if (url.endsWith('/api/v1/spaces') && method === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'sp-1',
              workspaceId: ADMIN_SESSION.workspace.id,
              name: 'Engineering',
              slug: 'engineering',
              icon: 'code',
              isPrivate: false,
              position: 'a0'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/databases') && method === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'db-1',
              spaceId: 'sp-1',
              hostPageId: null,
              name: 'Sprint Board',
              icon: 'kanban',
              position: 'a0'
            }
          ]
        });
      }
      if (url.endsWith('/api/v1/templates') && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created: WorkspaceTemplateDto = {
          id: 'tpl-custom-new',
          workspaceId: ADMIN_SESSION.workspace.id,
          kind: body.kind,
          category: body.category,
          name: body.name,
          description: body.description ?? '',
          icon: body.icon ?? 'file-text',
          defaultTitle: body.defaultTitle ?? body.name,
          markdown: body.markdown ?? '',
          defaultStatusKey: body.defaultStatusKey ?? null,
          defaultPriorityKey: body.defaultPriorityKey ?? null,
          isSystem: false,
          createdById: ADMIN_SESSION.user.id,
          createdAt: '2026-11-28T00:00:00Z',
          updatedAt: '2026-11-28T00:00:00Z'
        };
        customTemplates = [...customTemplates, created];
        return jsonResponse({ template: created }, 201);
      }
      if (url.endsWith('/api/v1/templates/tpl-custom-1') && method === 'DELETE') {
        customTemplates = customTemplates.filter((t) => t.id !== 'tpl-custom-1');
        return jsonResponse({ ok: true, id: 'tpl-custom-1' });
      }
      if (url.includes('/api/v1/templates/') && url.endsWith('/apply') && method === 'POST') {
        return jsonResponse({
          kind: 'page',
          page: {
            id: 'pg-from-tpl',
            workspaceId: ADMIN_SESSION.workspace.id,
            spaceId: 'sp-1',
            parentPageId: null,
            title: 'Sprint Spec Q4',
            icon: 'code',
            position: 'a1',
            contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
            plainText: '',
            isLocked: false,
            rowVersion: 1,
            createdAt: '2026-11-28T00:00:00Z',
            updatedAt: '2026-11-28T00:00:00Z'
          }
        });
      }
      return jsonResponse({});
    });

    const onClose = vi.fn();

    renderWithProviders(
      <Routes>
        <Route
          path="/"
          element={
            <TemplateGalleryModal open={true} defaultSpaceId="sp-1" onClose={onClose} />
          }
        />
        <Route path="/pages/:pageId" element={<PageRouteEcho />} />
      </Routes>,
      { initialEntries: ['/'] }
    );

    const dialog = await screen.findByRole('dialog', { name: 'Kho mẫu (Template Gallery)' });
    expect(await within(dialog).findByText('Runbook Triển Khai')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('heading', { name: 'Đặc tả tính năng (Sprint Spec)' })
    ).toBeInTheDocument();

    // Filter to Task templates only
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Task mẫu' }));
    expect(within(dialog).queryByText('Runbook Triển Khai')).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole('heading', { name: 'Báo cáo lỗi (Bug Report)' })
    ).toBeInTheDocument();

    // Switch back to All and preview custom template Markdown
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Tất cả' }));
    fireEvent.click(within(dialog).getByText('Runbook Triển Khai'));
    expect(within(dialog).getByTestId('template-markdown-preview')).toHaveTextContent('Sao lưu CSDL');

    // Delete custom template
    fireEvent.click(within(dialog).getByLabelText('Xóa mẫu Runbook Triển Khai'));
    await waitFor(() => {
      expect(within(dialog).queryByText('Runbook Triển Khai')).not.toBeInTheDocument();
    });

    // Create a new custom template
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo mẫu mới' }));
    fireEvent.change(within(dialog).getByLabelText('Tên mẫu'), {
      target: { value: 'Postmortem Sự Cố' }
    });
    fireEvent.change(within(dialog).getByLabelText('Nội dung cấu trúc (Markdown)'), {
      target: { value: '## Nguyên nhân gốc\nPhân tích 5 Whys.' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu mẫu mới' }));

    expect(
      await within(dialog).findByRole('heading', { name: 'Postmortem Sự Cố' })
    ).toBeInTheDocument();
    expect(within(dialog).getByTestId('template-markdown-preview')).toHaveTextContent('Phân tích 5 Whys.');

    // Apply selected template with custom title override
    fireEvent.change(within(dialog).getByLabelText('Tiêu đề tùy chỉnh (tùy chọn)'), {
      target: { value: 'Sprint Spec Q4' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sử dụng mẫu này' }));

    await waitFor(() => {
      expect(screen.getByTestId('navigated-page')).toHaveTextContent('Page: pg-from-tpl');
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    const applyCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u).includes('/apply') && init?.method === 'POST'
    );
    expect(applyCall).toBeTruthy();
    expect(JSON.parse(String(applyCall?.[1]?.body))).toMatchObject({
      spaceId: 'sp-1',
      title: 'Sprint Spec Q4'
    });
  });
});

describe('3. DatabasePage + Timeline Integration & SidePeekDrawer startDate Validation', () => {
  it('creates Timeline view from + Timeline pill in DatabasePage and validates startDate <= dueDate in SidePeekDrawer', async () => {
    const dbPayload: DatabasePayloadDto = {
      database: {
        id: 'db-1',
        spaceId: 'sp-1',
        hostPageId: null,
        name: 'Sprint Roadmap',
        icon: 'kanban',
        position: 'a0'
      },
      properties: [
        {
          id: 'p-st',
          databaseId: 'db-1',
          key: 'status',
          name: 'Status',
          type: 'status',
          configJson: { options: STATUS_OPTIONS },
          position: 'a0',
          isSystem: true
        },
        {
          id: 'p-pr',
          databaseId: 'db-1',
          key: 'priority',
          name: 'Priority',
          type: 'select',
          configJson: { options: PRIORITY_OPTIONS },
          position: 'a1',
          isSystem: true
        }
      ],
      views: [
        {
          id: 'v-board',
          databaseId: 'db-1',
          name: 'Kanban Board',
          type: 'board',
          position: 'a0'
        }
      ],
      items: [
        makeItem({
          id: 'it-1',
          title: 'Milestone Timeline Task',
          startDate: localOffsetIso(0),
          dueDate: localOffsetIso(2)
        })
      ]
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/databases/db-1/views') && method === 'POST') {
        const createdView = {
          id: 'v-timeline',
          databaseId: 'db-1',
          name: 'Timeline',
          type: 'timeline' as const,
          position: 'a1'
        };
        dbPayload.views = [...dbPayload.views, createdView];
        return jsonResponse({ view: createdView }, 201);
      }
      if (url.includes('/api/v1/databases/db-1') && method === 'GET') {
        return jsonResponse(dbPayload);
      }
      if (url.endsWith('/api/v1/members') && method === 'GET') {
        return jsonResponse({ items: MEMBERS });
      }
      return jsonResponse({});
    });

    renderWithProviders(
      <Routes>
        <Route path="/databases/:databaseId" element={<DatabasePage />} />
      </Routes>,
      { initialEntries: ['/databases/db-1'] }
    );

    const addTimelineBtn = await screen.findByRole('button', { name: '+ Timeline' });
    fireEvent.click(addTimelineBtn);

    await waitFor(() => {
      expect(screen.getByTestId('timeline-bar-it-1')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/databases/db-1/views'),
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('validates startDate <= dueDate inline in SidePeekDrawer without sending invalid PATCH', async () => {
    const detailItem: DatabaseItemDetailDto = {
      ...makeItem({
        id: 'it-1',
        title: 'Task With Dates',
        startDate: '2026-11-10T00:00:00.000Z',
        dueDate: '2026-11-15T00:00:00.000Z'
      }),
      contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Chi tiết' }] }] }
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'GET') {
        return jsonResponse({ item: detailItem });
      }
      if (url.includes('/comments') && method === 'GET') {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith('/api/v1/databases/db-1/items/it-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        return jsonResponse({ item: { ...detailItem, ...body, rowVersion: 2 } });
      }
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

    const startInput = (await screen.findByLabelText('Ngày bắt đầu')) as HTMLInputElement;
    expect(startInput.value).toBe('2026-11-10');

    // Invalid startDate > dueDate shows Vietnamese inline error and blocks PATCH
    fireEvent.change(startInput, { target: { value: '2026-11-20' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Ngày bắt đầu không thể sau hạn hoàn thành.');

    const patchCallsBefore = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH');
    expect(patchCallsBefore).toHaveLength(0);

    // Valid startDate <= dueDate clears error and sends PATCH
    fireEvent.change(startInput, { target: { value: '2026-11-12' } });
    await waitFor(() => {
      const patchCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH');
      expect(patchCalls).toHaveLength(1);
      expect(JSON.parse(String(patchCalls[0]?.[1]?.body))).toMatchObject({
        startDate: '2026-11-12T00:00:00.000Z'
      });
    });
  });
});

describe('4. SettingsIntegrationsPage MCP Server Config Guide', () => {
  it('renders Remote HTTP /mcp and Local Stdio packages/mcp tabs and copies JSON snippet', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/members')) return jsonResponse({ items: MEMBERS });
      if (url.endsWith('/api/v1/integrations/api-keys')) return jsonResponse({ items: [] });
      if (url.endsWith('/api/v1/databases')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    renderWithProviders(<SettingsIntegrationsPage />);

    const mcpSection = await screen.findByRole('region', { name: 'Kết nối MCP Server' });
    const remoteTab = within(mcpSection).getByRole('tab', { name: 'Remote HTTP (/mcp)' });
    const stdioTab = within(mcpSection).getByRole('tab', { name: 'Local Stdio (packages/mcp)' });

    expect(remoteTab).toHaveAttribute('aria-selected', 'true');
    const snippetEl = within(mcpSection).getByTestId('mcp-config-snippet');
    expect(snippetEl.textContent).toContain(`${window.location.origin}/mcp`);
    expect(snippetEl.textContent).toContain('X-API-Key');
    expect(snippetEl.textContent).toContain('<TEAMDESK_AGENT_API_KEY>');

    // Copy Remote config
    fireEvent.click(within(mcpSection).getByRole('button', { name: 'Chép cấu hình MCP' }));
    await waitFor(() => {
      expect(clipboardWriteMock).toHaveBeenCalledTimes(1);
    });
    expect(clipboardWriteMock.mock.calls[0]![0]).toContain('/mcp');
    expect(within(mcpSection).getByRole('button', { name: 'Đã chép cấu hình MCP' })).toBeInTheDocument();

    // Switch to Local Stdio tab
    fireEvent.click(stdioTab);
    expect(stdioTab).toHaveAttribute('aria-selected', 'true');
    expect(snippetEl.textContent).toContain('packages/mcp/dist/index.js');
    expect(snippetEl.textContent).toContain('TEAMDESK_API_URL');
    expect(snippetEl.textContent).toContain('TEAMDESK_AGENT_API_KEY');
  });
});
