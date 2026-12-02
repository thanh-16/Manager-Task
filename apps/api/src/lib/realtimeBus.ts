import { and, eq } from 'drizzle-orm';
import type { RealtimeEvent, YjsResetReason } from '@teamdesk/shared';
import type { Database } from '../db/client.js';
import { spaceMembers, spaces, users, workspaceMembers } from '../db/schema.js';

export interface BroadcastScope {
  spaceId?: string;
  isPrivate?: boolean;
  allowedUserIds?: string[];
}

export interface YjsResetCommitOptions {
  workspaceId: string;
  rowVersion: number;
  reason: YjsResetReason;
  actorId?: string | null;
  scope?: BroadcastScope;
}

export interface YjsResetGuard {
  commit: (opts: YjsResetCommitOptions) => Promise<void>;
  abort: () => void;
}

export interface RealtimePublisher {
  broadcastWorkspace: (workspaceId: string, event: RealtimeEvent, scope?: BroadcastScope) => void;
  broadcastPage: (pageId: string, event: RealtimeEvent, scope?: BroadcastScope) => void;
  evictSpaceUnauthorized?: (spaceId: string, allowedUserIds: string[], pageIds?: string[]) => void;
  syncUserAccess?: (
    workspaceId: string,
    userId: string,
    options?: { disconnect?: boolean; disconnectWorkspaceOnly?: boolean }
  ) => Promise<void>;
  revokeUserTokenVersion?: (userId: string, minTokenVersion: number, reason?: string) => void;
  beginYjsReset?: (pageId: string) => YjsResetGuard;
  resetYjsRoom?: (pageId: string, opts: YjsResetCommitOptions) => Promise<void>;
  isActiveYjsEditor?: (pageId: string, userId: string, workspaceId: string, epoch: number) => boolean;
  notifyYjsPageLocked?: (pageId: string, isLocked: boolean) => void;
  evictYjsPages?: (pageIds: string[]) => void;
}

const noopResetGuard: YjsResetGuard = {
  commit: async () => undefined,
  abort: () => undefined
};

export const noopRealtimePublisher: RealtimePublisher = {
  broadcastWorkspace: () => undefined,
  broadcastPage: () => undefined,
  evictSpaceUnauthorized: () => undefined,
  syncUserAccess: async () => undefined,
  revokeUserTokenVersion: () => undefined,
  beginYjsReset: () => noopResetGuard,
  resetYjsRoom: async () => undefined,
  isActiveYjsEditor: () => false,
  notifyYjsPageLocked: () => undefined,
  evictYjsPages: () => undefined
};

type DbSelectLike = Pick<Database, 'select'>;

export async function resolvePrivateSpaceAudience(
  db: DbSelectLike,
  workspaceId: string,
  spaceId: string
): Promise<string[]> {
  const [adminRows, memberRows] = await Promise.all([
    db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.role, 'admin'),
          eq(workspaceMembers.isActive, true),
          eq(users.isActive, true)
        )
      ),
    db
      .select({ userId: spaceMembers.userId })
      .from(spaceMembers)
      .innerJoin(
        workspaceMembers,
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, spaceMembers.userId))
      )
      .innerJoin(users, eq(users.id, spaceMembers.userId))
      .where(
        and(
          eq(spaceMembers.spaceId, spaceId),
          eq(workspaceMembers.isActive, true),
          eq(users.isActive, true)
        )
      )
  ]);

  return [...new Set([...adminRows.map((r) => r.userId), ...memberRows.map((r) => r.userId)])];
}

export async function resolveSpaceBroadcastScope(
  db: DbSelectLike,
  workspaceId: string,
  spaceId: string
): Promise<BroadcastScope> {
  const spaceRows = await db
    .select({ isPrivate: spaces.isPrivate })
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), eq(spaces.workspaceId, workspaceId)))
    .limit(1);

  const space = spaceRows[0];
  if (!space) {
    return { spaceId, isPrivate: true, allowedUserIds: [] };
  }
  if (!space.isPrivate) {
    return { spaceId, isPrivate: false };
  }

  const allowedUserIds = await resolvePrivateSpaceAudience(db, workspaceId, spaceId);
  return { spaceId, isPrivate: true, allowedUserIds };
}
