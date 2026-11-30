import { count, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  extractPlainTextFromTipTap,
  generateNKeysBetween,
  markdownToTipTapDoc
} from '@teamdesk/shared';
import { hashPassword } from '../lib/password.js';
import type { Database } from './client.js';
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
import { DEFAULT_PRIORITY_OPTIONS, DEFAULT_STATUS_OPTIONS } from './seed.js';

const BOOTSTRAP_LOCK_KEY = 'teamdesk_initial_admin_bootstrap';

const WEAK_BOOTSTRAP_PASSWORDS = new Set([
  'admin@123456',
  'member@123456',
  'viewer@123456',
  'password123',
  'password1234',
  '1234567890',
  'changeme123',
  'change_me_now',
  'admin123456'
]);

const BootstrapEmailSchema = z.string().trim().email().max(255);

export interface BootstrapAdminOptions {
  email: string;
  password: string;
  displayName?: string;
  workspaceName?: string;
}

export interface BootstrapAdminResult {
  bootstrapped: boolean;
  reason?: 'users_already_exist';
  adminUserId?: string;
  workspaceId?: string;
  spaceId?: string;
  databaseId?: string;
}

function slugifyWorkspaceName(raw: string): string {
  const cleaned = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned.length >= 2 ? cleaned : 'teamdesk-workspace';
}

function validateBootstrapCredentials(emailRaw: string, password: string): { email: string } {
  const parsedEmail = BootstrapEmailSchema.safeParse(emailRaw);
  if (!parsedEmail.success) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL must be a valid email address.');
  }
  const trimmed = password.trim();
  if (trimmed.length < 10 || password.length > 128) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD must contain between 10 and 128 non-whitespace characters.');
  }
  const lowered = trimmed.toLowerCase();
  if (WEAK_BOOTSTRAP_PASSWORDS.has(lowered) || /change_me|placeholder|replace_me/i.test(lowered)) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD is too weak or uses a known default/placeholder value.');
  }
  const charClasses = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^a-zA-Z0-9\s]/.test(password)
  ].filter(Boolean).length;
  if (new Set(trimmed).size < 6 || charClasses < 2) {
    throw new Error(
      'BOOTSTRAP_ADMIN_PASSWORD is too weak: use at least 6 distinct characters across at least 2 character classes (letters, digits, or symbols).'
    );
  }
  return { email: parsedEmail.data.toLowerCase() };
}

/**
 * Idempotently initializes the very first Admin account and starter workspace
 * on a brand-new empty PostgreSQL database (e.g. fresh Neon deployment).
 *
 * Security invariants:
 * - Strictly no-op once at least 1 user exists in `users` (never mutates existing accounts).
 * - Uses `pg_advisory_xact_lock` inside a transaction so concurrent cold starts are race-free
 *   and compatible with PgBouncer transaction poolers (Neon `-pooler`).
 * - Creates ZERO hardcoded demo accounts.
 */
export async function bootstrapInitialAdmin(
  db: Database,
  options: BootstrapAdminOptions
): Promise<BootstrapAdminResult> {
  // Fast pre-check avoids spending scrypt CPU on normal restarts once initialized
  const preCheck = await db.select({ value: count() }).from(users);
  if ((preCheck[0]?.value ?? 0) > 0) {
    return { bootstrapped: false, reason: 'users_already_exist' };
  }

  const { email } = validateBootstrapCredentials(options.email, options.password);
  const displayName = (options.displayName?.trim() || 'Workspace Admin').slice(0, 120);
  const workspaceName = (options.workspaceName?.trim() || 'TeamDesk Workspace').slice(0, 120);
  const workspaceSlug = slugifyWorkspaceName(workspaceName);
  const passwordHash = await hashPassword(options.password);

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${BOOTSTRAP_LOCK_KEY}))`);

    const lockedCheck = await tx.select({ value: count() }).from(users);
    if ((lockedCheck[0]?.value ?? 0) > 0) {
      return { bootstrapped: false, reason: 'users_already_exist' };
    }

    const insertedUser = await tx
      .insert(users)
      .values({
        email,
        passwordHash,
        displayName,
        isActive: true
      })
      .returning({ id: users.id });
    const adminUserId = insertedUser[0]!.id;

    const insertedWorkspace = await tx
      .insert(workspaces)
      .values({
        name: workspaceName,
        slug: workspaceSlug
      })
      .returning({ id: workspaces.id });
    const workspaceId = insertedWorkspace[0]!.id;

    await tx.insert(workspaceMembers).values({
      workspaceId,
      userId: adminUserId,
      role: 'admin',
      isActive: true
    });

    const insertedSpace = await tx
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
    const spaceId = insertedSpace[0]!.id;

    const welcomeMd = [
      `# Chào mừng đến với ${workspaceName}`,
      '',
      'Không gian làm việc hợp nhất cho tài liệu phân cấp, bảng công việc Kanban/Table/List và tích hợp **Agent Push API** theo thời gian thực.',
      '',
      '## Bắt đầu nhanh',
      '- Gõ `/` trong trang tài liệu để mở Slash Menu chèn Heading, Checklist, Code Block hoặc Callout.',
      '- Bấm `Ctrl+K` (hoặc `Cmd+K`) để tìm kiếm tức thì toàn bộ tài liệu và task (hỗ trợ tiếng Việt không dấu).',
      '- Vào **Team & Agent Keys** (`/settings/integrations`) để mời thành viên mới hoặc tạo API Key cho AI Agent.'
    ].join('\n');
    const welcomeDoc = markdownToTipTapDoc(welcomeMd);

    await tx.insert(pages).values({
      workspaceId,
      spaceId,
      title: 'Bắt đầu với TeamDesk',
      icon: 'book-open',
      position: 'V',
      contentJson: welcomeDoc,
      plainText: extractPlainTextFromTipTap(welcomeDoc),
      createdById: adminUserId,
      updatedById: adminUserId
    });

    const insertedDb = await tx
      .insert(taskDatabases)
      .values({
        workspaceId,
        spaceId,
        name: 'Sprint Tasks',
        icon: 'kanban',
        description: 'Bảng quản lý công việc nội bộ theo Kanban, Table và List.',
        position: 'V',
        createdById: adminUserId
      })
      .returning({ id: taskDatabases.id });
    const databaseId = insertedDb[0]!.id;

    const propKeys = generateNKeysBetween(null, null, 4);
    const insertedProps = await tx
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
    await tx.insert(databaseViews).values([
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

    const starterTaskDoc = markdownToTipTapDoc(
      [
        '## Danh sách việc khởi tạo',
        '- [x] Khởi chạy TeamDesk trên Render + Neon PostgreSQL',
        '- [ ] Vào **Team & Agent Keys** để tạo tài khoản cho các thành viên trong nhóm',
        '- [ ] Gỡ cả 2 biến `BOOTSTRAP_ADMIN_EMAIL` và `BOOTSTRAP_ADMIN_PASSWORD` khỏi Render Environment sau khi đăng nhập thành công'
      ].join('\n')
    );

    const insertedTaskPage = await tx
      .insert(pages)
      .values({
        workspaceId,
        spaceId,
        title: 'Thiết lập không gian làm việc & mời thành viên',
        icon: 'check-square',
        position: 'V',
        contentJson: starterTaskDoc,
        plainText: extractPlainTextFromTipTap(starterTaskDoc),
        createdById: adminUserId,
        updatedById: adminUserId
      })
      .returning({ id: pages.id });

    await tx.insert(databaseItems).values({
      databaseId,
      pageId: insertedTaskPage[0]!.id,
      statusKey: 'todo',
      priorityKey: 'medium',
      assigneeId: adminUserId,
      position: 'V'
    });

    return {
      bootstrapped: true,
      adminUserId,
      workspaceId,
      spaceId,
      databaseId
    };
  });
}
