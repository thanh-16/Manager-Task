import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import {
  extractPlainTextFromTipTap,
  generateNKeysBetween,
  markdownToTipTapDoc
} from '@teamdesk/shared';
import { loadConfig } from '../config.js';
import { hashPassword } from '../lib/password.js';
import { createDbConnection, type Database } from './client.js';
import {
  databaseItems,
  databaseProperties,
  databaseViews,
  pages,
  spaces,
  taskDatabases,
  users,
  workspaceMembers,
  workspaces
} from './schema.js';

export const DEFAULT_STATUS_OPTIONS = [
  { key: 'backlog', label: 'Backlog', color: 'slate' },
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'review', label: 'In Review', color: 'purple' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

export const DEFAULT_PRIORITY_OPTIONS = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' },
  { key: 'urgent', label: 'Urgent', color: 'rose' }
];

export interface SeedResult {
  workspaceId: string;
  spaceId: string;
  databaseId: string;
  welcomePageId: string;
  adminUserId: string;
  memberUserId: string;
  viewerUserId: string;
}

export async function seedDatabase(db: Database): Promise<SeedResult> {
  // 1. Seed Users (idempotent by email)
  const seedUsersData = [
    { email: 'admin@teamdesk.local', displayName: 'Quang Thanh (Admin)', role: 'admin', pass: 'Admin@123456' },
    { email: 'member@teamdesk.local', displayName: 'Minh Anh (Member)', role: 'member', pass: 'Member@123456' },
    { email: 'viewer@teamdesk.local', displayName: 'Khanh Linh (Viewer)', role: 'viewer', pass: 'Viewer@123456' }
  ] as const;

  const userIds: Record<string, string> = {};
  for (const u of seedUsersData) {
    const existing = await db.select().from(users).where(eq(users.email, u.email)).limit(1);
    if (existing[0]) {
      userIds[u.role] = existing[0].id;
    } else {
      const passwordHash = await hashPassword(u.pass);
      const inserted = await db
        .insert(users)
        .values({ email: u.email, passwordHash, displayName: u.displayName })
        .returning({ id: users.id });
      userIds[u.role] = inserted[0]!.id;
    }
  }

  // 2. Seed Default Workspace
  let workspaceId: string;
  const existingWs = await db.select().from(workspaces).where(eq(workspaces.slug, 'teamdesk-hq')).limit(1);
  if (existingWs[0]) {
    workspaceId = existingWs[0].id;
  } else {
    const inserted = await db
      .insert(workspaces)
      .values({ name: 'TeamDesk HQ', slug: 'teamdesk-hq' })
      .returning({ id: workspaces.id });
    workspaceId = inserted[0]!.id;
  }

  // 3. Seed Memberships
  for (const u of seedUsersData) {
    await db
      .insert(workspaceMembers)
      .values({ workspaceId, userId: userIds[u.role]!, role: u.role })
      .onConflictDoNothing();
  }

  // 4. Seed Default Engineering Space
  let spaceId: string;
  const existingSpace = await db
    .select()
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.slug, 'engineering')))
    .limit(1);
  if (existingSpace[0]) {
    spaceId = existingSpace[0].id;
  } else {
    const inserted = await db
      .insert(spaces)
      .values({
        workspaceId,
        name: 'Engineering',
        slug: 'engineering',
        icon: 'code',
        isPrivate: false,
        position: 'V'
      })
      .returning({ id: spaces.id });
    spaceId = inserted[0]!.id;
  }

  // 5. Seed Welcome Page
  const existingPages = await db.select().from(pages).where(eq(pages.spaceId, spaceId)).limit(1);
  let welcomePageId: string;
  if (existingPages[0]) {
    welcomePageId = existingPages[0].id;
  } else {
    const welcomeMd = [
      '# Chào mừng đến với TeamDesk',
      '',
      'Không gian làm việc nội bộ dành cho team **10–20 thành viên**: tài liệu phân cấp, quản lý Task theo Kanban/Table/List và đường **Agent API** cho Antigravity đẩy task trực tiếp.',
      '',
      '## Mẹo thao tác nhanh',
      '- Gõ `/` trong trình soạn thảo để mở Slash Menu chèn Heading, Checklist, Code Block hoặc Callout.',
      '- Bấm `Ctrl+K` (hoặc `Cmd+K`) để tìm kiếm tức thì toàn bộ tài liệu và task.',
      '- Bấm `Ctrl+\\` để thu gọn hoặc mở rộng Sidebar.',
      '- Vào **Cài đặt & Agent Keys** để tạo API Key cho Antigravity đẩy task tự động.',
      '',
      '> [!TIP] Mọi thẻ Task trên Kanban Board đều mở ra thành một trang tài liệu đầy đủ để viết đặc tả kỹ thuật và thảo luận.'
    ].join('\n');
    const doc = markdownToTipTapDoc(welcomeMd);
    const plain = extractPlainTextFromTipTap(doc);
    const inserted = await db
      .insert(pages)
      .values({
        workspaceId,
        spaceId,
        title: 'Bắt đầu với TeamDesk',
        icon: 'book-open',
        position: 'V',
        contentJson: doc,
        plainText: plain,
        createdById: userIds.admin!,
        updatedById: userIds.admin!
      })
      .returning({ id: pages.id });
    welcomePageId = inserted[0]!.id;
  }

  // 6. Seed Default Sprint Task Database + Properties + Views + Sample Tasks
  const existingDbs = await db.select().from(taskDatabases).where(eq(taskDatabases.spaceId, spaceId)).limit(1);
  let databaseId: string;
  if (existingDbs[0]) {
    databaseId = existingDbs[0].id;
  } else {
    const insertedDb = await db
      .insert(taskDatabases)
      .values({
        workspaceId,
        spaceId,
        name: 'Sprint Tasks',
        icon: 'kanban',
        description: 'Bảng quản lý công việc nội bộ của team — hỗ trợ Antigravity đẩy task tự động.',
        position: 'V',
        createdById: userIds.admin!
      })
      .returning({ id: taskDatabases.id });
    databaseId = insertedDb[0]!.id;

    const propKeys = generateNKeysBetween(null, null, 4);
    const insertedProps = await db
      .insert(databaseProperties)
      .values([
        {
          databaseId,
          key: 'status',
          name: 'Trạng thái',
          type: 'status',
          configJson: { options: DEFAULT_STATUS_OPTIONS },
          position: propKeys[0]!,
          isSystem: true
        },
        {
          databaseId,
          key: 'priority',
          name: 'Độ ưu tiên',
          type: 'select',
          configJson: { options: DEFAULT_PRIORITY_OPTIONS },
          position: propKeys[1]!,
          isSystem: true
        },
        {
          databaseId,
          key: 'assignee',
          name: 'Người phụ trách',
          type: 'person',
          configJson: {},
          position: propKeys[2]!,
          isSystem: true
        },
        {
          databaseId,
          key: 'due_date',
          name: 'Hạn hoàn thành',
          type: 'date',
          configJson: {},
          position: propKeys[3]!,
          isSystem: true
        }
      ])
      .returning({ id: databaseProperties.id, key: databaseProperties.key });

    const statusPropId = insertedProps.find((p) => p.key === 'status')?.id ?? null;
    const viewKeys = generateNKeysBetween(null, null, 3);
    await db.insert(databaseViews).values([
      {
        databaseId,
        name: 'Kanban Board',
        type: 'board',
        groupByPropertyId: statusPropId,
        visiblePropertyKeys: ['status', 'priority', 'assignee', 'due_date'],
        position: viewKeys[0]!
      },
      {
        databaseId,
        name: 'Bảng chi tiết',
        type: 'table',
        groupByPropertyId: null,
        visiblePropertyKeys: ['status', 'priority', 'assignee', 'due_date'],
        position: viewKeys[1]!
      },
      {
        databaseId,
        name: 'Danh sách gọn',
        type: 'list',
        groupByPropertyId: null,
        visiblePropertyKeys: ['status', 'priority', 'assignee'],
        position: viewKeys[2]!
      }
    ]);

    const sampleTasks = [
      {
        title: 'Thiết lập quy trình đẩy task từ Antigravity',
        statusKey: 'in_progress',
        priorityKey: 'high',
        assigneeId: userIds.admin!,
        md: '## Mục tiêu\n- [x] Tạo API Key trong mục Tích hợp\n- [ ] Test gọi `POST /api/v1/agent/tasks` kèm `Idempotency-Key`'
      },
      {
        title: 'Chuẩn hóa tài liệu kiến trúc hệ thống Q4',
        statusKey: 'todo',
        priorityKey: 'medium',
        assigneeId: userIds.member!,
        md: '## Nội dung cần rà soát\n- Kiểm tra sơ đồ ERD 3NF\n- Bật khóa trang (`is_locked`) sau khi team duyệt xong'
      },
      {
        title: 'Nghiệm thu trải nghiệm Kanban & Tìm kiếm Ctrl+K',
        statusKey: 'review',
        priorityKey: 'medium',
        assigneeId: userIds.admin!,
        md: 'Kiểm tra kéo thả giữa các cột và phản hồi realtime trên 2 tab trình duyệt.'
      }
    ];

    const itemPositions = generateNKeysBetween(null, null, sampleTasks.length);
    for (let i = 0; i < sampleTasks.length; i++) {
      const t = sampleTasks[i]!;
      const doc = markdownToTipTapDoc(t.md);
      const insertedTaskPage = await db
        .insert(pages)
        .values({
          workspaceId,
          spaceId,
          title: t.title,
          icon: 'check-square',
          position: itemPositions[i]!,
          contentJson: doc,
          plainText: extractPlainTextFromTipTap(doc),
          createdById: userIds.admin!,
          updatedById: userIds.admin!
        })
        .returning({ id: pages.id });

      await db.insert(databaseItems).values({
        databaseId,
        pageId: insertedTaskPage[0]!.id,
        statusKey: t.statusKey,
        priorityKey: t.priorityKey,
        assigneeId: t.assigneeId,
        position: itemPositions[i]!
      });
    }
  }

  return {
    workspaceId,
    spaceId,
    databaseId,
    welcomePageId,
    adminUserId: userIds.admin!,
    memberUserId: userIds.member!,
    viewerUserId: userIds.viewer!
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PROD_SEED !== 'true') {
    process.stderr.write(
      '[db:seed] Refusing to seed default accounts in production. Set ALLOW_PROD_SEED=true to override.\n'
    );
    process.exit(1);
  }
  const cfg = loadConfig();
  const conn = createDbConnection(cfg.databaseUrl);
  seedDatabase(conn.db)
    .then(async (res) => {
      console.log('[db:seed] Seeded TeamDesk successfully:', JSON.stringify(res));
      await conn.close();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[db:seed] FAILED:', err);
      await conn.close();
      process.exit(1);
    });
}
