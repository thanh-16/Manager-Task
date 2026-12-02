import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { compareFractionalKeys } from '@teamdesk/shared';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase, type SeedResult } from '../src/db/seed.js';
import { databaseItems, pages } from '../src/db/schema.js';
import { createLogger } from '../src/lib/logger.js';
import { RealtimeHub } from '../src/modules/realtime/hub.js';
import type { AppEnv } from '../src/types.js';

function waitForWsEvent<T extends { type: string }>(
  ws: WebSocket,
  predicate: (evt: T) => boolean,
  timeoutMs = 2500
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket event`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString('utf8')) as T;
        if (predicate(parsed)) {
          cleanup();
          resolve(parsed);
        }
      } catch {
        // ignore non-JSON frames
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
    };

    ws.on('message', onMessage);
  });
}

function expectNoWsEvent<T extends { type: string }>(
  ws: WebSocket,
  predicate: (evt: T) => boolean,
  windowMs = 450
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString('utf8')) as T;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', onMessage);
          reject(new Error(`Unexpected WebSocket event received: ${JSON.stringify(parsed)}`));
        }
      } catch {
        // ignore
      }
    };

    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      resolve();
    }, windowMs);

    ws.on('message', onMessage);
  });
}

function openWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

describe('M3a Backend View Engine, Migration 0008, Bulk Mutations & Upgraded Search Suite', () => {
  let conn: DbConnection;
  let realtime: RealtimeHub;
  let server: HttpServer;
  let app: Hono<AppEnv>;
  let baseUrl: string;
  let wsBaseUrl: string;
  let seed: SeedResult;
  let adminToken: string;
  let memberToken: string;
  let viewerToken: string;
  const openSockets: WebSocket[] = [];

  async function api(path: string, init?: RequestInit & { token?: string }) {
    const headers = new Headers(init?.headers);
    if (init?.token) headers.set('Authorization', `Bearer ${init.token}`);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const json = (await res.json()) as Record<string, unknown>;
    return { status: res.status, headers: res.headers, json };
  }

  beforeAll(async () => {
    process.env.VITEST = 'true';
    const config = loadConfig();
    await runMigrations(config.testDatabaseUrl);
    conn = createDbConnection(config.testDatabaseUrl);

    await conn.pool.query(
      'TRUNCATE TABLE uploads, user_favorites, templates, agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
    );
    seed = await seedDatabase(conn.db);

    const logger = createLogger(true);
    realtime = new RealtimeHub({
      jwtSecret: config.jwtSecret,
      db: conn.db,
      logger,
      allowedOrigins: ['http://localhost:5173']
    });

    app = createApp({
      config: { ...config, databaseUrl: config.testDatabaseUrl },
      db: conn.db,
      pool: conn.pool,
      logger,
      realtime
    });

    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve()) as unknown as HttpServer;
      realtime.attach(server);
    });

    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;

    const loginAdmin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@teamdesk.local', password: 'Admin@123456' })
    });
    expect(loginAdmin.status).toBe(200);
    adminToken = String(loginAdmin.json.token);

    const loginMember = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'member@teamdesk.local', password: 'Member@123456' })
    });
    expect(loginMember.status).toBe(200);
    memberToken = String(loginMember.json.token);

    const loginViewer = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer@teamdesk.local', password: 'Viewer@123456' })
    });
    expect(loginViewer.status).toBe(200);
    viewerToken = String(loginViewer.json.token);
  });

  afterAll(async () => {
    for (const ws of openSockets) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    await realtime?.close();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (conn) {
      await conn.pool.query(
        'TRUNCATE TABLE uploads, user_favorites, templates, agent_idempotency_records, agent_api_keys, comments, database_item_values, database_items, database_views, database_properties, task_databases, pages, space_members, spaces, workspace_members, workspaces, users CASCADE;'
      );
      await seedDatabase(conn.db);
      await conn.close();
    }
  });

  it('verifies migration 0008 constraint, calendar/gallery views, person groupByPropertyId, configJson CRUD & property-delete pruning', async () => {
    const chkRes = await conn.pool.query<{ def: string }>(
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'chk_database_views_type'"
    );
    expect(chkRes.rows).toHaveLength(1);
    const def = chkRes.rows[0]!.def;
    for (const viewType of ['table', 'board', 'list', 'timeline', 'calendar', 'gallery']) {
      expect(def).toContain(viewType);
    }

    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'M3a Views DB', icon: 'calendar' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;
    const props = dbRes.json.properties as Array<{ id: string; key: string; type: string }>;
    const assigneeProp = props.find((p) => p.key === 'assignee')!;
    const dueDateProp = props.find((p) => p.key === 'due_date')!;

    const customPersonRes = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'reviewer', name: 'Reviewer', type: 'person' })
    });
    expect(customPersonRes.status).toBe(201);
    const reviewerPropId = (customPersonRes.json.property as { id: string }).id;

    const customNumRes = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'effort', name: 'Effort', type: 'number' })
    });
    expect(customNumRes.status).toBe(201);
    const effortPropId = (customNumRes.json.property as { id: string }).id;

    // Create calendar view with person groupBy & configJson
    const calRes = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Team Calendar',
        type: 'calendar',
        groupByPropertyId: assigneeProp.id,
        visiblePropertyKeys: ['title', 'status', 'start_date', 'effort'],
        configJson: {
          calendarMode: 'week',
          columnWidths: { title: 280, effort: 110 },
          columnCalculations: { effort: 'sum', status: 'count' },
          hideEmptyGroups: true
        }
      })
    });
    expect(calRes.status).toBe(201);
    const calView = calRes.json.view as { id: string; type: string; groupByPropertyId: string; configJson: Record<string, unknown> };
    expect(calView.type).toBe('calendar');
    expect(calView.groupByPropertyId).toBe(assigneeProp.id);
    expect(calView.configJson).toEqual({
      calendarMode: 'week',
      columnWidths: { title: 280, effort: 110 },
      columnCalculations: { effort: 'sum', status: 'count' },
      hideEmptyGroups: true
    });

    // Create gallery view grouped by custom person property
    const galRes = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Showcase Gallery',
        type: 'gallery',
        groupByPropertyId: reviewerPropId,
        configJson: { galleryCover: 'content', collapsedGroups: ['unassigned'] }
      })
    });
    expect(galRes.status).toBe(201);
    const galView = galRes.json.view as { id: string; type: string; configJson: Record<string, unknown> };
    expect(galView.type).toBe('gallery');
    expect(galView.configJson).toEqual({ galleryCover: 'content', collapsedGroups: ['unassigned'] });

    // Reject non-groupable date/number groupByPropertyId with 422 INVALID_VIEW_CONFIG
    const badGroupDate = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Bad Group', type: 'board', groupByPropertyId: dueDateProp.id })
    });
    expect(badGroupDate.status).toBe(422);
    expect(badGroupDate.json.errorCode).toBe('INVALID_VIEW_CONFIG');

    const badGroupForeign = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'Foreign Group',
        type: 'board',
        groupByPropertyId: '550e8400-e29b-41d4-a716-446655449999'
      })
    });
    expect(badGroupForeign.status).toBe(422);
    expect(badGroupForeign.json.errorCode).toBe('INVALID_GROUP_BY_PROPERTY');

    // PATCH with configJson ONLY succeeds
    const patchCfg = await api(`/api/v1/databases/${dbId}/views/${calView.id}`, {
      method: 'PATCH',
      token: adminToken,
      body: JSON.stringify({
        configJson: {
          calendarMode: 'month',
          timelineShowTable: false,
          columnWidths: { title: 320, effort: 130 },
          columnCalculations: { effort: 'avg', status: 'count' }
        }
      })
    });
    expect(patchCfg.status).toBe(200);
    expect((patchCfg.json.view as { configJson: Record<string, unknown> }).configJson).toEqual({
      calendarMode: 'month',
      timelineShowTable: false,
      columnWidths: { title: 320, effort: 130 },
      columnCalculations: { effort: 'avg', status: 'count' }
    });

    // Deleting custom property 'effort' prunes its key from configJson.columnWidths & columnCalculations
    const delProp = await api(`/api/v1/databases/${dbId}/properties/${effortPropId}`, {
      method: 'DELETE',
      token: adminToken
    });
    expect(delProp.status).toBe(200);

    const fetched = await api(`/api/v1/databases/${dbId}`, { token: adminToken });
    expect(fetched.status).toBe(200);
    const reloadedCal = (fetched.json.views as Array<{ id: string; visiblePropertyKeys: string[]; configJson: Record<string, unknown> }>).find(
      (v) => v.id === calView.id
    )!;
    expect(reloadedCal.visiblePropertyKeys).not.toContain('effort');
    expect(reloadedCal.configJson.columnWidths).toEqual({ title: 320 });
    expect(reloadedCal.configJson.columnCalculations).toEqual({ status: 'count' });
  });

  it('executes all 8 filter operators across core & custom property types, viewId defaults/overrides, and rejects malformed filters with 400', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'M3a Filter Engine DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    // Create custom properties of every supported type
    const propDefs = [
      { key: 'notes', name: 'Notes', type: 'text' },
      { key: 'spec_url', name: 'Spec URL', type: 'url' },
      { key: 'points', name: 'Story Points', type: 'number' },
      {
        key: 'stage',
        name: 'Stage',
        type: 'select',
        configJson: {
          options: [
            { key: 'alpha', label: 'Alpha', color: 'slate' },
            { key: 'beta', label: 'Beta', color: 'blue' },
            { key: 'ga', label: 'GA', color: 'emerald' }
          ]
        }
      },
      {
        key: 'tags',
        name: 'Tags',
        type: 'multi_select',
        configJson: {
          options: [
            { key: 'api', label: 'API', color: 'blue' },
            { key: 'ui', label: 'UI', color: 'purple' },
            { key: 'sec', label: 'Security', color: 'rose' }
          ]
        }
      },
      { key: 'launch_date', name: 'Launch Date', type: 'date' },
      { key: 'approved', name: 'Approved', type: 'checkbox' },
      { key: 'owner', name: 'Owner', type: 'person' }
    ];
    for (const def of propDefs) {
      const r = await api(`/api/v1/databases/${dbId}/properties`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify(def)
      });
      expect(r.status).toBe(201);
    }

    // Create 4 diverse tasks (including 0 number, false/unset checkbox, NULLs, same UTC day different times, special LIKE chars)
    const createItem = async (payload: Record<string, unknown>) => {
      const r = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify(payload)
      });
      expect(r.status).toBe(201);
      return (r.json.item as { id: string; title: string }).id;
    };

    const t1 = await createItem({
      title: 'Alpha 100% Task',
      statusKey: 'todo',
      priorityKey: 'low',
      assigneeId: seed.adminUserId,
      startDate: '2026-06-01T08:00:00.000Z',
      dueDate: '2026-06-05T10:30:00.000Z',
      customValues: {
        notes: 'Contains_underscore and 50% literal',
        spec_url: 'https://example.com/alpha',
        points: 0,
        stage: 'alpha',
        tags: ['api', 'sec'],
        launch_date: '2026-07-10T09:00:00.000Z',
        approved: true,
        owner: seed.adminUserId
      }
    });

    const t2 = await createItem({
      title: 'Beta Release',
      statusKey: 'in_progress',
      priorityKey: 'high',
      assigneeId: seed.memberUserId,
      startDate: '2026-06-05T09:00:00.000Z',
      dueDate: '2026-06-05T18:45:00.000Z',
      customValues: {
        notes: 'Beta rollout',
        spec_url: 'https://example.com/beta',
        points: 8,
        stage: 'beta',
        tags: ['ui'],
        launch_date: '2026-07-10T22:15:00.000Z',
        approved: false,
        owner: seed.memberUserId
      }
    });

    const t3 = await createItem({
      title: 'Gamma Hotfix',
      statusKey: 'done',
      priorityKey: 'urgent',
      assigneeId: null,
      startDate: null,
      dueDate: '2026-06-20T00:00:00.000Z',
      customValues: {
        points: 13,
        stage: 'ga',
        tags: ['api', 'ui'],
        launch_date: '2026-07-15T12:00:00.000Z'
      }
    });

    // t4 has NO customValues at all (tests NULL / absent database_item_values rows)
    const t4 = await createItem({
      title: 'Delta Unset',
      statusKey: 'todo',
      priorityKey: 'medium',
      assigneeId: null,
      startDate: null,
      dueDate: null
    });

    const queryIds = async (filters: unknown[], extraQuery = '') => {
      const qs = `filters=${encodeURIComponent(JSON.stringify(filters))}${extraQuery ? `&${extraQuery}` : ''}`;
      const r = await api(`/api/v1/databases/${dbId}?${qs}`, { token: adminToken });
      expect(r.status).toBe(200);
      const items = r.json.items as Array<{ id: string }>;
      expect(r.json.total).toBe(items.length);
      return items.map((i) => i.id);
    };

    // Core title: eq, neq, contains (with literal % escaping!), in, gt, lt
    expect(await queryIds([{ propertyKey: 'title', operator: 'eq', value: 'Beta Release' }])).toEqual([t2]);
    expect(new Set(await queryIds([{ propertyKey: 'title', operator: 'neq', value: 'Beta Release' }]))).toEqual(
      new Set([t1, t3, t4])
    );
    expect(await queryIds([{ propertyKey: 'title', operator: 'contains', value: '100%' }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'title', operator: 'in', value: ['Beta Release', 'Delta Unset'] }]))).toEqual(
      new Set([t2, t4])
    );
    expect(await queryIds([{ propertyKey: 'title', operator: 'lt', value: 'Beta' }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'title', operator: 'gt', value: 'Delta' }]))).toEqual(
      new Set([t3, t4])
    );

    // Core priority option-rank gt/lt ('low'=0, 'medium'=1, 'high'=2, 'urgent'=3)
    expect(new Set(await queryIds([{ propertyKey: 'priority', operator: 'gt', value: 'medium' }]))).toEqual(
      new Set([t2, t3])
    );
    expect(await queryIds([{ propertyKey: 'priorityKey', operator: 'lt', value: 'medium' }])).toEqual([t1]);

    // Core status & composition with legacy ?status=
    expect(new Set(await queryIds([{ propertyKey: 'status', operator: 'in', value: ['todo', 'done'] }]))).toEqual(
      new Set([t1, t3, t4])
    );
    expect(await queryIds([{ propertyKey: 'priority', operator: 'eq', value: 'low' }], 'status=todo')).toEqual([t1]);

    // Core assignee: eq, neq (includes NULL!), contains (displayName/email), in, is_empty, is_not_empty
    expect(await queryIds([{ propertyKey: 'assignee', operator: 'eq', value: seed.adminUserId }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'assigneeId', operator: 'neq', value: seed.adminUserId }]))).toEqual(
      new Set([t2, t3, t4])
    );
    expect(await queryIds([{ propertyKey: 'assignee', operator: 'contains', value: 'member@teamdesk' }])).toEqual([t2]);
    expect(new Set(await queryIds([{ propertyKey: 'assignee', operator: 'is_empty' }]))).toEqual(new Set([t3, t4]));
    expect(new Set(await queryIds([{ propertyKey: 'assignee', operator: 'is_not_empty' }]))).toEqual(new Set([t1, t2]));

    // Core date: date-only YYYY-MM-DD day range vs full ISO, neq includes NULL, gt/lt
    expect(new Set(await queryIds([{ propertyKey: 'dueDate', operator: 'eq', value: '2026-06-05' }]))).toEqual(
      new Set([t1, t2])
    );
    expect(await queryIds([{ propertyKey: 'due_date', operator: 'eq', value: '2026-06-05T10:30:00.000Z' }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'dueDate', operator: 'neq', value: '2026-06-05' }]))).toEqual(
      new Set([t3, t4])
    );
    expect(await queryIds([{ propertyKey: 'dueDate', operator: 'gt', value: '2026-06-05' }])).toEqual([t3]);
    expect(await queryIds([{ propertyKey: 'startDate', operator: 'lt', value: '2026-06-05' }])).toEqual([t1]);
    expect(await queryIds([{ propertyKey: 'dueDate', operator: 'is_empty' }])).toEqual([t4]);
    expect(new Set(await queryIds([{ propertyKey: 'created_at', operator: 'is_not_empty' }]))).toEqual(
      new Set([t1, t2, t3, t4])
    );
    expect(new Set(await queryIds([{ propertyKey: 'updatedAt', operator: 'gt', value: '2020-01-01' }]))).toEqual(
      new Set([t1, t2, t3, t4])
    );

    // Custom text & url (including escaping _ and % in ILIKE)
    expect(await queryIds([{ propertyKey: 'notes', operator: 'contains', value: 'Contains_underscore' }])).toEqual([t1]);
    expect(await queryIds([{ propertyKey: 'notes', operator: 'contains', value: '50%' }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'notes', operator: 'is_empty' }]))).toEqual(new Set([t3, t4]));
    expect(await queryIds([{ propertyKey: 'spec_url', operator: 'contains', value: '/beta' }])).toEqual([t2]);
    expect(new Set(await queryIds([{ propertyKey: 'spec_url', operator: 'neq', value: 'https://example.com/alpha' }]))).toEqual(
      new Set([t2, t3, t4])
    );

    // Custom number: 0 is NOT empty! neq includes unset! in with numbers! gt/lt!
    expect(await queryIds([{ propertyKey: 'points', operator: 'eq', value: 0 }])).toEqual([t1]);
    expect(await queryIds([{ propertyKey: 'points', operator: 'is_empty' }])).toEqual([t4]);
    expect(new Set(await queryIds([{ propertyKey: 'points', operator: 'is_not_empty' }]))).toEqual(
      new Set([t1, t2, t3])
    );
    expect(new Set(await queryIds([{ propertyKey: 'points', operator: 'neq', value: 8 }]))).toEqual(
      new Set([t1, t3, t4])
    );
    expect(new Set(await queryIds([{ propertyKey: 'points', operator: 'in', value: [0, 13] }]))).toEqual(
      new Set([t1, t3])
    );
    expect(new Set(await queryIds([{ propertyKey: 'points', operator: 'gt', value: 5 }]))).toEqual(new Set([t2, t3]));
    expect(await queryIds([{ propertyKey: 'points', operator: 'lt', value: 8 }])).toEqual([t1]);

    // Custom select: option-order gt/lt
    expect(new Set(await queryIds([{ propertyKey: 'stage', operator: 'gt', value: 'alpha' }]))).toEqual(
      new Set([t2, t3])
    );
    expect(await queryIds([{ propertyKey: 'stage', operator: 'lt', value: 'beta' }])).toEqual([t1]);

    // Custom multi_select: eq (string & exact array), neq (includes unset), contains, in (overlap), is_empty/is_not_empty
    expect(new Set(await queryIds([{ propertyKey: 'tags', operator: 'contains', value: 'api' }]))).toEqual(
      new Set([t1, t3])
    );
    expect(await queryIds([{ propertyKey: 'tags', operator: 'eq', value: ['sec', 'api'] }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'tags', operator: 'neq', value: 'api' }]))).toEqual(
      new Set([t2, t4])
    );
    expect(new Set(await queryIds([{ propertyKey: 'tags', operator: 'in', value: ['sec', 'ui'] }]))).toEqual(
      new Set([t1, t2, t3])
    );
    expect(await queryIds([{ propertyKey: 'tags', operator: 'is_empty' }])).toEqual([t4]);
    expect(new Set(await queryIds([{ propertyKey: 'tags', operator: 'is_not_empty' }]))).toEqual(
      new Set([t1, t2, t3])
    );

    // Custom checkbox: eq false matches BOTH explicit false AND unset! eq true matches only checked!
    expect(await queryIds([{ propertyKey: 'approved', operator: 'eq', value: true }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'approved', operator: 'eq', value: false }]))).toEqual(
      new Set([t2, t3, t4])
    );
    expect(new Set(await queryIds([{ propertyKey: 'approved', operator: 'neq', value: true }]))).toEqual(
      new Set([t2, t3, t4])
    );
    expect(new Set(await queryIds([{ propertyKey: 'approved', operator: 'is_empty' }]))).toEqual(new Set([t3, t4]));
    expect(new Set(await queryIds([{ propertyKey: 'approved', operator: 'is_not_empty' }]))).toEqual(
      new Set([t1, t2])
    );

    // Custom date: day range, instant, neq includes unset, gt, lt, in
    expect(new Set(await queryIds([{ propertyKey: 'launch_date', operator: 'eq', value: '2026-07-10' }]))).toEqual(
      new Set([t1, t2])
    );
    expect(new Set(await queryIds([{ propertyKey: 'launch_date', operator: 'neq', value: '2026-07-10' }]))).toEqual(
      new Set([t3, t4])
    );
    expect(await queryIds([{ propertyKey: 'launch_date', operator: 'gt', value: '2026-07-10' }])).toEqual([t3]);
    expect(await queryIds([{ propertyKey: 'launch_date', operator: 'is_empty' }])).toEqual([t4]);

    // Custom person: eq, neq, contains, in, is_empty
    expect(await queryIds([{ propertyKey: 'owner', operator: 'eq', value: seed.memberUserId }])).toEqual([t2]);
    expect(new Set(await queryIds([{ propertyKey: 'owner', operator: 'neq', value: seed.memberUserId }]))).toEqual(
      new Set([t1, t3, t4])
    );
    expect(await queryIds([{ propertyKey: 'owner', operator: 'contains', value: 'Admin' }])).toEqual([t1]);
    expect(new Set(await queryIds([{ propertyKey: 'owner', operator: 'is_empty' }]))).toEqual(new Set([t3, t4]));

    // Empty `in` array safely returns 0 items (never SQL IN () syntax error)
    expect(await queryIds([{ propertyKey: 'points', operator: 'in', value: [] }])).toEqual([]);
    expect(await queryIds([{ propertyKey: 'tags', operator: 'in', value: [] }])).toEqual([]);

    // SQL injection payload in filter value is safely parameterized
    expect(await queryIds([{ propertyKey: 'title', operator: 'eq', value: "' OR 1=1 --" }])).toEqual([]);

    // Saved view (?viewId=) applies saved filters & sorts, and explicit ?filters=[] / ?sortBy overrides
    const savedViewRes = await api(`/api/v1/databases/${dbId}/views`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        name: 'High Points View',
        type: 'table',
        filtersJson: [{ propertyKey: 'points', operator: 'gt', value: 0 }],
        sortsJson: [{ propertyKey: 'points', direction: 'desc' }]
      })
    });
    expect(savedViewRes.status).toBe(201);
    const savedViewId = (savedViewRes.json.view as { id: string }).id;

    const viaView = await api(`/api/v1/databases/${dbId}?viewId=${savedViewId}`, { token: adminToken });
    expect(viaView.status).toBe(200);
    expect((viaView.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual([t3, t2]);

    // Explicit ?filters=[] overrides saved filters while keeping saved sort (points desc, NULLS LAST -> t3, t2, t1, t4)
    const overrideFilters = await api(
      `/api/v1/databases/${dbId}?viewId=${savedViewId}&filters=${encodeURIComponent('[]')}`,
      { token: adminToken }
    );
    expect(overrideFilters.status).toBe(200);
    expect((overrideFilters.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual([t3, t2, t1, t4]);

    // Explicit ?sortBy=title&sortDir=asc overrides saved sort while keeping saved filter (t2 Beta, t3 Gamma)
    const overrideSort = await api(`/api/v1/databases/${dbId}?viewId=${savedViewId}&sortBy=title&sortDir=asc`, {
      token: adminToken
    });
    expect(overrideSort.status).toBe(200);
    expect((overrideSort.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual([t2, t3]);

    // Invalid viewId -> 400 / 404
    const badViewUuid = await api(`/api/v1/databases/${dbId}?viewId=not-a-uuid`, { token: adminToken });
    expect(badViewUuid.status).toBe(400);
    const missingView = await api(`/api/v1/databases/${dbId}?viewId=550e8400-e29b-41d4-a716-446655449999`, {
      token: adminToken
    });
    expect(missingView.status).toBe(404);
    expect(missingView.json.errorCode).toBe('VIEW_NOT_FOUND');

    // Malformed / invalid filters & sorts -> ALWAYS 400 (never 500)
    const badFilterCases: string[] = [
      '{not-json',
      JSON.stringify([{ propertyKey: 'nonexistent_prop', operator: 'eq', value: 'x' }]),
      JSON.stringify([{ propertyKey: 'title', operator: 'eq', value: 'bad\u0000nul' }]),
      JSON.stringify([{ propertyKey: 'assignee', operator: 'eq', value: 'not-a-uuid' }]),
      JSON.stringify([{ propertyKey: 'owner', operator: 'gt', value: seed.adminUserId }]),
      JSON.stringify([{ propertyKey: 'points', operator: 'contains', value: '5' }]),
      JSON.stringify([{ propertyKey: 'points', operator: 'eq', value: 'not-a-number' }]),
      JSON.stringify([{ propertyKey: 'approved', operator: 'gt', value: true }]),
      JSON.stringify([{ propertyKey: 'tags', operator: 'lt', value: 'api' }]),
      JSON.stringify([{ propertyKey: 'launch_date', operator: 'eq', value: '0000-01-01' }]),
      JSON.stringify([{ propertyKey: 'dueDate', operator: 'eq', value: '2026-02-30' }]),
      JSON.stringify([{ propertyKey: 'dueDate', operator: 'contains', value: '2026' }]),
      JSON.stringify(Array.from({ length: 21 }, () => ({ propertyKey: 'title', operator: 'is_not_empty' })))
    ];
    for (const raw of badFilterCases) {
      const r = await api(`/api/v1/databases/${dbId}?filters=${encodeURIComponent(raw)}`, { token: adminToken });
      expect(r.status).toBe(400);
      expect(r.json.errorCode).toBe('INVALID_FILTERS');
    }

    const badSortCases: string[] = [
      '{bad-json',
      JSON.stringify([{ propertyKey: 'unknown_col', direction: 'asc' }]),
      JSON.stringify(Array.from({ length: 11 }, () => ({ propertyKey: 'title', direction: 'asc' })))
    ];
    for (const raw of badSortCases) {
      const r = await api(`/api/v1/databases/${dbId}?sorts=${encodeURIComponent(raw)}`, { token: adminToken });
      expect(r.status).toBe(400);
      expect(r.json.errorCode).toBe('INVALID_SORTS');
    }
  });

  it('supports multi-level sorting (NULLS LAST) and full v2 keyset cursor walks with zero gaps/duplicates', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'M3a Multi-Sort DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    const pRes = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'score', name: 'Score', type: 'number' })
    });
    expect(pRes.status).toBe(201);

    const specs = [
      { title: 'C-High-10', priorityKey: 'high', score: 10 },
      { title: 'A-High-10', priorityKey: 'high', score: 10 },
      { title: 'B-High-Null', priorityKey: 'high', score: null },
      { title: 'D-High-Null', priorityKey: 'high', score: null },
      { title: 'E-Low-5', priorityKey: 'low', score: 5 },
      { title: 'F-Urgent-2', priorityKey: 'urgent', score: 2 }
    ];
    const idByTitle = new Map<string, string>();
    for (const s of specs) {
      const r = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({
          title: s.title,
          priorityKey: s.priorityKey,
          ...(s.score !== null ? { customValues: { score: s.score } } : {})
        })
      });
      expect(r.status).toBe(201);
      idByTitle.set(s.title, (r.json.item as { id: string }).id);
    }

    // Multi-sort: priority DESC -> custom score ASC (NULLS LAST) -> title ASC
    const sorts = [
      { propertyKey: 'priority', direction: 'desc' },
      { propertyKey: 'score', direction: 'asc' },
      { propertyKey: 'title', direction: 'asc' }
    ];
    const sortsEncoded = encodeURIComponent(JSON.stringify(sorts));

    const allRes = await api(`/api/v1/databases/${dbId}?sorts=${sortsEncoded}&limit=50`, { token: adminToken });
    expect(allRes.status).toBe(200);
    const fullTitles = (allRes.json.items as Array<{ title: string }>).map((i) => i.title);
    expect(fullTitles).toEqual([
      'F-Urgent-2',
      'A-High-10',
      'C-High-10',
      'B-High-Null',
      'D-High-Null',
      'E-Low-5'
    ]);

    // Walk entire result set with limit=1 and limit=2 using v2 keyset cursor
    for (const pageSize of [1, 2]) {
      const walked: string[] = [];
      let cursor: string | null = null;
      let guard = 0;
      while (guard < 20) {
        guard += 1;
        const url = `/api/v1/databases/${dbId}?sorts=${sortsEncoded}&limit=${pageSize}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const pageRes = await api(url, { token: adminToken });
        expect(pageRes.status).toBe(200);
        expect(pageRes.json.total).toBe(6);
        const pageItems = pageRes.json.items as Array<{ title: string }>;
        walked.push(...pageItems.map((i) => i.title));
        cursor = (pageRes.json.nextCursor as string | null) ?? null;
        if (!pageRes.json.hasMore) {
          expect(cursor).toBeNull();
          break;
        }
        expect(cursor).toBeTruthy();
      }
      expect(walked).toEqual(fullTitles);
    }

    // Offset pagination under multi-sort
    const offsetRes = await api(`/api/v1/databases/${dbId}?sorts=${sortsEncoded}&limit=2&offset=2`, {
      token: adminToken
    });
    expect(offsetRes.status).toBe(200);
    expect((offsetRes.json.items as Array<{ title: string }>).map((i) => i.title)).toEqual([
      'C-High-10',
      'B-High-Null'
    ]);

    // Mismatched sort signature with v2 cursor -> 400 INVALID_CURSOR
    const firstPage = await api(`/api/v1/databases/${dbId}?sorts=${sortsEncoded}&limit=2`, { token: adminToken });
    const v2Cursor = firstPage.json.nextCursor as string;
    expect(v2Cursor).toBeTruthy();

    const diffSort = encodeURIComponent(JSON.stringify([{ propertyKey: 'title', direction: 'asc' }]));
    const mismatchRes = await api(
      `/api/v1/databases/${dbId}?sorts=${diffSort}&cursor=${encodeURIComponent(v2Cursor)}`,
      { token: adminToken }
    );
    expect(mismatchRes.status).toBe(400);
    expect(mismatchRes.json.errorCode).toBe('INVALID_CURSOR');

    // v2 cursor passed to legacy single-sort -> 400 INVALID_CURSOR
    const legacyWithV2 = await api(
      `/api/v1/databases/${dbId}?sortBy=title&sortDir=asc&cursor=${encodeURIComponent(v2Cursor)}`,
      { token: adminToken }
    );
    expect(legacyWithV2.status).toBe(400);
    expect(legacyWithV2.json.errorCode).toBe('INVALID_CURSOR');
  });

  it('executes bulk-update and bulk-delete with DAG locking, lock-skipping, merged date atomicity, private isolation, trash, realtime & concurrent stress', async () => {
    // Public DB + Private Space DB + Second Public DB (for cross-DB isolation)
    const db1Res = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'M3a Bulk Main DB' })
    });
    expect(db1Res.status).toBe(201);
    const db1Id = (db1Res.json.database as { id: string }).id;

    const customPts = await api(`/api/v1/databases/${db1Id}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'pts', name: 'Pts', type: 'number' })
    });
    expect(customPts.status).toBe(201);

    const db2Res = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'M3a Bulk Other DB' })
    });
    expect(db2Res.status).toBe(201);
    const db2Id = (db2Res.json.database as { id: string }).id;

    const privSpaceRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'M3a Private Bulk Space', isPrivate: true })
    });
    expect(privSpaceRes.status).toBe(201);
    const privSpaceId = (privSpaceRes.json.space as { id: string }).id;

    const privDbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: privSpaceId, name: 'M3a Private DB' })
    });
    expect(privDbRes.status).toBe(201);
    const privDbId = (privDbRes.json.database as { id: string }).id;

    const mkItem = async (dbId: string, title: string, extra: Record<string, unknown> = {}) => {
      const r = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ title, statusKey: 'todo', priorityKey: 'medium', ...extra })
      });
      expect(r.status).toBe(201);
      return r.json.item as { id: string; pageId: string; rowVersion: number };
    };

    const t1 = await mkItem(db1Id, 'Bulk Task 1', { dueDate: '2026-06-15T00:00:00.000Z', customValues: { pts: 3 } });
    const t2 = await mkItem(db1Id, 'Bulk Task 2 (Locked)', {
      dueDate: '2026-06-01T00:00:00.000Z',
      customValues: { pts: 5 }
    });
    const t3 = await mkItem(db1Id, 'Bulk Task 3', { dueDate: '2026-06-20T00:00:00.000Z', customValues: { pts: 8 } });
    const crossDbItem = await mkItem(db2Id, 'Foreign DB Task');
    const privItem = await mkItem(privDbId, 'Secret Private Task');

    // Lock t2
    const lockRes = await api(`/api/v1/pages/${t2.pageId}/lock`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ isLocked: true })
    });
    expect(lockRes.status).toBe(200);

    // Connect Admin & Member WS clients (Member is NOT in privSpaceId)
    const adminWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${adminToken}` });
    const memberWs = await openWs(wsBaseUrl, { Authorization: `Bearer ${memberToken}` });
    openSockets.push(adminWs, memberWs);

    // 1. Bulk-update happy path + deduplication + locked skip + cross-DB ignore + realtime database:changed
    // Note: t2 (locked) has dueDate 2026-06-01, while startDate is 2026-06-10 — locked item is skipped so unlocked items succeed!
    const wsUpdatePromise = waitForWsEvent<{ type: string; databaseId: string; action?: string; clientId?: string }>(
      memberWs,
      (e) => e.type === 'database:changed' && e.databaseId === db1Id && e.action === 'bulk_update'
    );

    const bulkUpdRes = await api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
      method: 'POST',
      token: adminToken,
      headers: { 'X-Client-Id': 'm3a-bulk-tab' },
      body: JSON.stringify({
        itemIds: [t1.id, t2.id, t3.id, t1.id, crossDbItem.id, '550e8400-e29b-41d4-a716-446655448888'],
        statusKey: 'in_progress',
        priorityKey: 'urgent',
        assigneeId: seed.memberUserId,
        startDate: '2026-06-10T00:00:00.000Z',
        customValues: { pts: 21 }
      })
    });
    expect(bulkUpdRes.status).toBe(200);
    expect(bulkUpdRes.json).toEqual({
      updatedIds: [t1.id, t3.id],
      skippedLockedIds: [t2.id]
    });

    const wsUpdateEvt = await wsUpdatePromise;
    expect(wsUpdateEvt.clientId).toBe('m3a-bulk-tab');

    // Verify DB state: t1 & t3 updated with rowVersion=2 and strictly increasing positions; t2 & crossDbItem untouched
    const db1AfterUpd = await api(`/api/v1/databases/${db1Id}`, { token: adminToken });
    const itemsMap = new Map(
      (
        db1AfterUpd.json.items as Array<{
          id: string;
          statusKey: string;
          priorityKey: string;
          assigneeId: string | null;
          position: string;
          rowVersion: number;
          customValues: Record<string, unknown>;
        }>
      ).map((i) => [i.id, i])
    );
    expect(itemsMap.get(t1.id)?.statusKey).toBe('in_progress');
    expect(itemsMap.get(t1.id)?.priorityKey).toBe('urgent');
    expect(itemsMap.get(t1.id)?.assigneeId).toBe(seed.memberUserId);
    expect(itemsMap.get(t1.id)?.rowVersion).toBe(2);
    expect(itemsMap.get(t1.id)?.customValues.pts).toBe(21);
    expect(itemsMap.get(t3.id)?.rowVersion).toBe(2);
    expect(compareFractionalKeys(itemsMap.get(t1.id)!.position, itemsMap.get(t3.id)!.position)).toBeLessThan(0);

    // Locked t2 remained untouched
    expect(itemsMap.get(t2.id)?.statusKey).toBe('todo');
    expect(itemsMap.get(t2.id)?.priorityKey).toBe('medium');
    expect(itemsMap.get(t2.id)?.rowVersion).toBe(1);
    expect(itemsMap.get(t2.id)?.customValues.pts).toBe(5);

    // Cross-DB item untouched
    const crossCheck = await api(`/api/v1/databases/${db2Id}/items/${crossDbItem.id}`, { token: adminToken });
    expect((crossCheck.json.item as { statusKey: string; rowVersion: number }).statusKey).toBe('todo');
    expect((crossCheck.json.item as { rowVersion: number }).rowVersion).toBe(1);

    // 2. Merged startDate <= dueDate atomicity: t1 dueDate is 2026-06-15, t3 dueDate is 2026-06-20.
    // Setting startDate=2026-06-18 fails 422 and rolls back BOTH t1 & t3 (neither gets priorityKey='low'!)
    const badMergedDate = await api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        itemIds: [t1.id, t3.id],
        priorityKey: 'low',
        startDate: '2026-06-18T00:00:00.000Z'
      })
    });
    expect(badMergedDate.status).toBe(422);
    expect(badMergedDate.json.errorCode).toBe('VALIDATION_ERROR');

    const t3StillUrgent = await api(`/api/v1/databases/${db1Id}/items/${t3.id}`, { token: adminToken });
    expect((t3StillUrgent.json.item as { priorityKey: string; rowVersion: number }).priorityKey).toBe('urgent');
    expect((t3StillUrgent.json.item as { rowVersion: number }).rowVersion).toBe(2);

    // 3. Validation, __proto__ guard, RBAC & private space isolation
    expect(
      (
        await api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
          method: 'POST',
          token: adminToken,
          body: '{"itemIds":["' + t1.id + '"],"customValues":{"__proto__":"evil"}}'
        })
      ).status
    ).toBe(422);
    expect(
      (
        await api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
          method: 'POST',
          token: adminToken,
          body: JSON.stringify({ itemIds: [t1.id], statusKey: 'nonexistent_status' })
        })
      ).status
    ).toBe(422);
    expect(
      (
        await api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
          method: 'POST',
          token: viewerToken,
          body: JSON.stringify({ itemIds: [t1.id], priorityKey: 'low' })
        })
      ).status
    ).toBe(403);
    expect(
      (
        await api(`/api/v1/databases/${privDbId}/items/bulk-update`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ itemIds: [privItem.id], priorityKey: 'high' })
        })
      ).status
    ).toBe(403);

    // 4. Concurrent DAG deadlock stress test (opposing itemIds order mixing status-change bulk-update, field bulk-update, single PATCH)
    const s1 = await mkItem(db1Id, 'Stress 1');
    const s2 = await mkItem(db1Id, 'Stress 2');
    const s3 = await mkItem(db1Id, 'Stress 3');
    const stressResults = await Promise.all([
      api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ itemIds: [s1.id, s2.id, s3.id], statusKey: 'done' })
      }),
      api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
        method: 'POST',
        token: memberToken,
        body: JSON.stringify({ itemIds: [s3.id, s2.id, s1.id], priorityKey: 'high' })
      }),
      api(`/api/v1/databases/${db1Id}/items/bulk-update`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ itemIds: [s2.id, s1.id, s3.id], statusKey: 'in_progress', customValues: { pts: 9 } })
      }),
      api(`/api/v1/databases/${db1Id}/items/${s2.id}`, {
        method: 'PATCH',
        token: memberToken,
        body: JSON.stringify({ priorityKey: 'low', rowVersion: s2.rowVersion })
      })
    ]);
    for (const r of stressResults) {
      expect([200, 409]).toContain(r.status);
    }

    // 5. Bulk-delete mixed locked/unlocked/cross-DB + trash + realtime database:changed & tree:changed
    const wsDelDbPromise = waitForWsEvent<{ type: string; databaseId: string; action?: string }>(
      memberWs,
      (e) => e.type === 'database:changed' && e.databaseId === db1Id && e.action === 'bulk_delete'
    );
    const wsDelTreePromise = waitForWsEvent<{ type: string; spaceId: string }>(
      memberWs,
      (e) => e.type === 'tree:changed' && e.spaceId === seed.spaceId
    );

    const bulkDelRes = await api(`/api/v1/databases/${db1Id}/items/bulk-delete`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ itemIds: [t1.id, t2.id, t3.id, crossDbItem.id] })
    });
    expect(bulkDelRes.status).toBe(200);
    expect(bulkDelRes.json).toEqual({
      deletedIds: [t1.id, t3.id],
      skippedLockedIds: [t2.id]
    });

    await Promise.all([wsDelDbPromise, wsDelTreePromise]);

    // Verify soft-deleted in DB & visible in /api/v1/trash, while t2 & crossDbItem stay active
    const [t1DbRow] = await conn.db.select().from(databaseItems).where(eq(databaseItems.id, t1.id));
    const [t1PageRow] = await conn.db.select().from(pages).where(eq(pages.id, t1.pageId));
    expect(t1DbRow?.deletedAt).not.toBeNull();
    expect(t1PageRow?.deletedAt).not.toBeNull();

    const trashRes = await api('/api/v1/trash', { token: adminToken });
    expect(trashRes.status).toBe(200);
    const trashPageIds = (trashRes.json.items as Array<{ id: string }>).map((p) => p.id);
    expect(trashPageIds).toContain(t1.pageId);
    expect(trashPageIds).toContain(t3.pageId);
    expect(trashPageIds).not.toContain(t2.pageId);

    // Private-space bulk-delete MUST NOT leak database:changed or tree:changed to non-member WS
    const noLeakPromise = expectNoWsEvent<{ type: string; databaseId?: string; spaceId?: string }>(
      memberWs,
      (e) =>
        (e.type === 'database:changed' && e.databaseId === privDbId) ||
        (e.type === 'tree:changed' && e.spaceId === privSpaceId)
    );
    const adminPrivDel = await api(`/api/v1/databases/${privDbId}/items/bulk-delete`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ itemIds: [privItem.id] })
    });
    expect(adminPrivDel.status).toBe(200);
    expect(adminPrivDel.json).toEqual({ deletedIds: [privItem.id], skippedLockedIds: [] });
    await noLeakPromise;

    // RBAC & Private Space checks on bulk-delete
    expect(
      (
        await api(`/api/v1/databases/${db1Id}/items/bulk-delete`, {
          method: 'POST',
          token: viewerToken,
          body: JSON.stringify({ itemIds: [t2.id] })
        })
      ).status
    ).toBe(403);
    expect(
      (
        await api(`/api/v1/databases/${privDbId}/items/bulk-delete`, {
          method: 'POST',
          token: memberToken,
          body: JSON.stringify({ itemIds: [privItem.id] })
        })
      ).status
    ).toBe(403);
  });

  it('supports upgraded GET /api/v1/search with spaceId, kind, strict titleOnly, enriched spaceName/databaseName & private space isolation', async () => {
    const sp1Res = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Alpha Space M3a', isPrivate: false })
    });
    expect(sp1Res.status).toBe(201);
    const sp1Id = (sp1Res.json.space as { id: string }).id;

    const sp2Res = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Beta Space M3a', isPrivate: false })
    });
    expect(sp2Res.status).toBe(201);
    const sp2Id = (sp2Res.json.space as { id: string }).id;

    const privSpRes = await api('/api/v1/spaces', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ name: 'Secret Vault M3a', isPrivate: true })
    });
    expect(privSpRes.status).toBe(201);
    const privSpId = (privSpRes.json.space as { id: string }).id;

    // Space 1: Title-matching page, Body-only matching page, DB with name match, DB with description-only match, Task in DB
    const titlePage = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: sp1Id,
        title: 'Kế hoạch NebulaTitle độc quyền',
        markdown: 'Regular spec content'
      })
    });
    expect(titlePage.status).toBe(201);

    const bodyOnlyPage = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: sp1Id,
        title: 'Unrelated Generic Doc',
        markdown: 'Hidden keyword NebulaTitle inside body paragraph only'
      })
    });
    expect(bodyOnlyPage.status).toBe(201);

    const nameDb = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: sp1Id,
        name: 'NebulaTitle Tracker DB',
        description: 'Normal database'
      })
    });
    expect(nameDb.status).toBe(201);
    const nameDbId = (nameDb.json.database as { id: string }).id;

    const descOnlyDb = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: sp1Id,
        name: 'Plain Operations Board',
        description: 'Contains NebulaTitle only in database description'
      })
    });
    expect(descOnlyDb.status).toBe(201);

    const taskInNameDb = await api(`/api/v1/databases/${nameDbId}/items`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        title: 'NebulaTitle Task Item',
        markdown: 'Task details'
      })
    });
    expect(taskInNameDb.status).toBe(201);

    // Space 2: Page matching same token
    const sp2Page = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: sp2Id,
        title: 'NebulaTitle in Space 2'
      })
    });
    expect(sp2Page.status).toBe(201);

    // Private Space: Page matching same token
    const privPage = await api('/api/v1/pages', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({
        spaceId: privSpId,
        title: 'NebulaTitle Secret Doc'
      })
    });
    expect(privPage.status).toBe(201);

    type Hit = {
      kind: string;
      spaceId: string;
      spaceName: string | null;
      databaseName: string | null;
      title: string;
    };

    // 1. Empty q + spaceId enrichment check
    const recentSp1 = await api(`/api/v1/search?q=&spaceId=${sp1Id}&limit=50`, { token: memberToken });
    expect(recentSp1.status).toBe(200);
    const recentItems = recentSp1.json.items as Hit[];
    expect(recentItems.length).toBeGreaterThanOrEqual(5);
    for (const hit of recentItems) {
      expect(hit.spaceId).toBe(sp1Id);
      expect(hit.spaceName).toBe('Alpha Space M3a');
      if (hit.kind === 'task') {
        expect(hit.databaseName).toBe('NebulaTitle Tracker DB');
      } else {
        expect(hit.databaseName).toBeNull();
      }
    }

    // 2. Non-empty q with titleOnly=false returns ALL 5 matches in Space 1 (including body-only page & desc-only DB)
    const fullSp1 = await api(`/api/v1/search?q=NebulaTitle&spaceId=${sp1Id}&titleOnly=false`, { token: memberToken });
    expect(fullSp1.status).toBe(200);
    const fullTitles = (fullSp1.json.items as Hit[]).map((i) => i.title);
    expect(fullTitles).toEqual(
      expect.arrayContaining([
        'Kế hoạch NebulaTitle độc quyền',
        'Unrelated Generic Doc',
        'NebulaTitle Tracker DB',
        'Plain Operations Board',
        'NebulaTitle Task Item'
      ])
    );

    // 3. Strict titleOnly=true (and titleOnly=1) excludes body-only page & desc-only DB (zero search_tsv leakage!)
    for (const flag of ['true', '1']) {
      const titleOnlyRes = await api(`/api/v1/search?q=NebulaTitle&spaceId=${sp1Id}&titleOnly=${flag}`, {
        token: memberToken
      });
      expect(titleOnlyRes.status).toBe(200);
      const hits = titleOnlyRes.json.items as Hit[];
      const titles = hits.map((h) => h.title);
      expect(titles).toContain('Kế hoạch NebulaTitle độc quyền');
      expect(titles).toContain('NebulaTitle Tracker DB');
      expect(titles).toContain('NebulaTitle Task Item');
      expect(titles).not.toContain('Unrelated Generic Doc');
      expect(titles).not.toContain('Plain Operations Board');
    }

    // Vietnamese unaccented titleOnly search
    const vnTitleRes = await api(
      `/api/v1/search?q=${encodeURIComponent('ke hoach nebulatitle')}&spaceId=${sp1Id}&titleOnly=true`,
      { token: memberToken }
    );
    expect(vnTitleRes.status).toBe(200);
    expect((vnTitleRes.json.items as Hit[]).map((h) => h.title)).toContain('Kế hoạch NebulaTitle độc quyền');

    // 4. Kind filters (both empty q and non-empty q)
    for (const kind of ['page', 'task', 'database'] as const) {
      const byKindQ = await api(`/api/v1/search?q=NebulaTitle&spaceId=${sp1Id}&kind=${kind}`, { token: memberToken });
      expect(byKindQ.status).toBe(200);
      const qHits = byKindQ.json.items as Hit[];
      expect(qHits.length).toBeGreaterThan(0);
      expect(qHits.every((h) => h.kind === kind)).toBe(true);

      const byKindEmpty = await api(`/api/v1/search?q=&spaceId=${sp1Id}&kind=${kind}`, { token: memberToken });
      expect(byKindEmpty.status).toBe(200);
      const eHits = byKindEmpty.json.items as Hit[];
      expect(eHits.length).toBeGreaterThan(0);
      expect(eHits.every((h) => h.kind === kind)).toBe(true);
    }

    // 5. Private space isolation: non-member passing private spaceId gets [] (zero leakage), Admin gets enriched hit
    const memberPrivEmpty = await api(`/api/v1/search?q=&spaceId=${privSpId}`, { token: memberToken });
    expect(memberPrivEmpty.status).toBe(200);
    expect(memberPrivEmpty.json.items).toEqual([]);

    const memberPrivQuery = await api(`/api/v1/search?q=NebulaTitle&spaceId=${privSpId}`, { token: memberToken });
    expect(memberPrivQuery.status).toBe(200);
    expect(memberPrivQuery.json.items).toEqual([]);

    const adminPrivQuery = await api(`/api/v1/search?q=NebulaTitle&spaceId=${privSpId}`, { token: adminToken });
    expect(adminPrivQuery.status).toBe(200);
    const adminHits = adminPrivQuery.json.items as Hit[];
    expect(adminHits).toHaveLength(1);
    expect(adminHits[0]?.spaceName).toBe('Secret Vault M3a');
    expect(adminHits[0]?.title).toBe('NebulaTitle Secret Doc');

    // 6. Invalid query params -> 400
    expect((await api('/api/v1/search?spaceId=not-a-uuid', { token: memberToken })).status).toBe(400);
    expect((await api('/api/v1/search?kind=invalid', { token: memberToken })).status).toBe(400);
    expect((await api('/api/v1/search?titleOnly=maybe', { token: memberToken })).status).toBe(400);
  });

  it('exposes complete OpenAPI parity for all M3a routes, view types/configJson, filter/sort/viewId & search query params', async () => {
    const res = await api('/openapi.json');
    expect(res.status).toBe(200);
    const paths = res.json.paths as Record<string, Record<string, { parameters?: Array<{ name: string }>; requestBody?: { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> } }>>;

    // Bulk routes
    expect(paths['/api/v1/databases/{databaseId}/items/bulk-update']?.post?.requestBody).toBeDefined();
    expect(paths['/api/v1/databases/{databaseId}/items/bulk-delete']?.post?.requestBody).toBeDefined();

    // GET /databases/{databaseId} query params
    const getDbParams = (paths['/api/v1/databases/{databaseId}']?.get?.parameters ?? []).map((p) => p.name);
    expect(getDbParams).toEqual(expect.arrayContaining(['filters', 'sorts', 'viewId', 'cursor', 'sortBy']));

    // View create & patch type enums + configJson
    const postViewProps = paths['/api/v1/databases/{databaseId}/views']?.post?.requestBody?.content?.['application/json']?.schema?.properties as Record<string, { enum?: string[] }>;
    expect(postViewProps.type?.enum).toEqual(expect.arrayContaining(['calendar', 'gallery']));
    expect(postViewProps.configJson).toBeDefined();

    const patchViewProps = paths['/api/v1/databases/{databaseId}/views/{viewId}']?.patch?.requestBody?.content?.['application/json']?.schema?.properties as Record<string, { enum?: string[] }>;
    expect(patchViewProps.type?.enum).toEqual(expect.arrayContaining(['calendar', 'gallery']));
    expect(patchViewProps.configJson).toBeDefined();

    // GET /search params
    const searchParams = (paths['/api/v1/search']?.get?.parameters ?? []).map((p) => p.name);
    expect(searchParams).toEqual(expect.arrayContaining(['q', 'limit', 'spaceId', 'kind', 'titleOnly']));
  });

  it('enforces Round 2 hardening: 9999-12-31 date filters, NUL byte guards, strict rank/size cursor bounds, UTF-8 byte caps, and case-insensitive custom person UUIDs', async () => {
    const dbRes = await api('/api/v1/databases', {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ spaceId: seed.spaceId, name: 'M3a R2 Hardening DB' })
    });
    expect(dbRes.status).toBe(201);
    const dbId = (dbRes.json.database as { id: string }).id;

    // Create custom date & person properties
    const customDateProp = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'launch_date', name: 'Launch Date', type: 'date' })
    });
    expect(customDateProp.status).toBe(201);

    const customPersonProp = await api(`/api/v1/databases/${dbId}/properties`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ key: 'owner', name: 'Owner', type: 'person' })
    });
    expect(customPersonProp.status).toBe(201);

    const mkItem = async (title: string, extra: Record<string, unknown> = {}) => {
      const r = await api(`/api/v1/databases/${dbId}/items`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ title, statusKey: 'todo', priorityKey: 'medium', ...extra })
      });
      expect(r.status).toBe(201);
      return r.json.item as { id: string; title: string; position: string };
    };

    const farFutureItem = await mkItem('Far Future 9999', {
      priorityKey: 'urgent',
      dueDate: '9999-12-31T12:00:00.000Z',
      customValues: {
        launch_date: '9999-12-31T12:00:00.000Z',
        owner: seed.adminUserId
      }
    });
    const normalDateItem = await mkItem('Normal Date 2026', {
      priorityKey: 'high',
      dueDate: '2026-06-15T08:00:00.000Z',
      customValues: {
        launch_date: '2026-06-15T08:00:00.000Z',
        owner: seed.memberUserId
      }
    });
    const unsetDateItem = await mkItem('Unset Date Item', {
      priorityKey: 'low'
    });

    const queryTitles = async (filters: unknown[]) => {
      const qs = encodeURIComponent(JSON.stringify(filters));
      const res = await api(`/api/v1/databases/${dbId}?filters=${qs}`, { token: adminToken });
      return {
        status: res.status,
        json: res.json,
        titles: Array.isArray(res.json.items)
          ? (res.json.items as Array<{ title: string }>).map((i) => i.title)
          : []
      };
    };

    // 1. "9999-12-31" date-only boundary across BOTH core dueDate and custom launch_date for eq, neq, gt, lt, in
    for (const propKey of ['dueDate', 'launch_date']) {
      const eqRes = await queryTitles([{ propertyKey: propKey, operator: 'eq', value: '9999-12-31' }]);
      expect(eqRes.status).toBe(200);
      expect(eqRes.titles).toEqual([farFutureItem.title]);

      const neqRes = await queryTitles([{ propertyKey: propKey, operator: 'neq', value: '9999-12-31' }]);
      expect(neqRes.status).toBe(200);
      expect(neqRes.titles.sort()).toEqual([normalDateItem.title, unsetDateItem.title].sort());

      const gtRes = await queryTitles([{ propertyKey: propKey, operator: 'gt', value: '9999-12-31' }]);
      expect(gtRes.status).toBe(200);
      expect(gtRes.titles).toEqual([]);

      const ltRes = await queryTitles([{ propertyKey: propKey, operator: 'lt', value: '9999-12-31' }]);
      expect(ltRes.status).toBe(200);
      expect(ltRes.titles).toEqual([normalDateItem.title]);

      const inRes = await queryTitles([
        { propertyKey: propKey, operator: 'in', value: ['9999-12-31', '2026-06-15'] }
      ]);
      expect(inRes.status).toBe(200);
      expect(inRes.titles.sort()).toEqual([farFutureItem.title, normalDateItem.title].sort());
    }

    // 2. NUL byte (%00) guards in /api/v1/search and /api/v1/databases/:databaseId -> 400 INVALID_QUERY_PARAM
    for (const url of [
      '/api/v1/search?q=test%00',
      '/api/v1/search?q=%00',
      `/api/v1/databases/${dbId}?q=test%00`,
      `/api/v1/databases/${dbId}?status=todo%00`,
      `/api/v1/databases/${dbId}?statusKey=todo%00`,
      `/api/v1/databases/${dbId}?priority=high%00`,
      `/api/v1/databases/${dbId}?priorityKey=high%00`
    ]) {
      const nulRes = await api(url, { token: adminToken });
      expect(nulRes.status).toBe(400);
      expect(nulRes.json.errorCode).toBe('INVALID_QUERY_PARAM');
    }

    // 3. Strict rank integer bounds + parameterized binding + cursor size bounds (v:2 & v:1)
    const prioritySortsQs = encodeURIComponent(JSON.stringify([{ propertyKey: 'priority', direction: 'asc' }]));
    const encodeCursor = (payload: unknown) =>
      Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');

    // Valid rank integer cursor executes cleanly against PG16 via parameterized ::integer
    const validRankPage1 = await api(`/api/v1/databases/${dbId}?sorts=${prioritySortsQs}&limit=1`, {
      token: adminToken
    });
    expect(validRankPage1.status).toBe(200);
    expect(typeof validRankPage1.json.nextCursor).toBe('string');
    const validRankPage2 = await api(
      `/api/v1/databases/${dbId}?sorts=${prioritySortsQs}&limit=2&cursor=${encodeURIComponent(validRankPage1.json.nextCursor as string)}`,
      { token: adminToken }
    );
    expect(validRankPage2.status).toBe(200);
    expect((validRankPage2.json.items as Array<{ id: string }>).length).toBe(2);

    // Tampered rank values (float, negative, out-of-range, huge scientific notation) -> 400 INVALID_CURSOR
    for (const badRank of [1.5, -1, 10_001, 1e300]) {
      const tamperedCursor = encodeCursor({
        v: 2,
        sig: 'priority:asc',
        vals: [badRank],
        pos: farFutureItem.position,
        id: farFutureItem.id
      });
      const badRankRes = await api(
        `/api/v1/databases/${dbId}?sorts=${prioritySortsQs}&cursor=${encodeURIComponent(tamperedCursor)}`,
        { token: adminToken }
      );
      expect(badRankRes.status).toBe(400);
      expect(badRankRes.json.errorCode).toBe('INVALID_CURSOR');
    }

    // Oversized v:2 cursor (> 8192 bytes), oversized pos (> 256 chars), oversized text val (> 1024 chars) -> 400 INVALID_CURSOR
    const titleSortsQs = encodeURIComponent(JSON.stringify([{ propertyKey: 'title', direction: 'asc' }]));
    const hugeV2Cursor = encodeCursor({
      v: 2,
      sig: 'title:asc',
      vals: ['A'.repeat(10_000)],
      pos: 'a0',
      id: farFutureItem.id
    });
    expect(Buffer.byteLength(hugeV2Cursor, 'utf8')).toBeGreaterThan(8_192);
    const hugeV2Res = await api(
      `/api/v1/databases/${dbId}?sorts=${titleSortsQs}&cursor=${encodeURIComponent(hugeV2Cursor)}`,
      { token: adminToken }
    );
    expect(hugeV2Res.status).toBe(400);
    expect(hugeV2Res.json.errorCode).toBe('INVALID_CURSOR');

    const longPosCursor = encodeCursor({
      v: 2,
      sig: 'title:asc',
      vals: ['Normal'],
      pos: 'a'.repeat(257),
      id: farFutureItem.id
    });
    const longPosRes = await api(
      `/api/v1/databases/${dbId}?sorts=${titleSortsQs}&cursor=${encodeURIComponent(longPosCursor)}`,
      { token: adminToken }
    );
    expect(longPosRes.status).toBe(400);
    expect(longPosRes.json.errorCode).toBe('INVALID_CURSOR');

    const longTextValCursor = encodeCursor({
      v: 2,
      sig: 'title:asc',
      vals: ['T'.repeat(1_025)],
      pos: 'a0',
      id: farFutureItem.id
    });
    const longTextValRes = await api(
      `/api/v1/databases/${dbId}?sorts=${titleSortsQs}&cursor=${encodeURIComponent(longTextValCursor)}`,
      { token: adminToken }
    );
    expect(longTextValRes.status).toBe(400);
    expect(longTextValRes.json.errorCode).toBe('INVALID_CURSOR');

    // Oversized legacy v:1 cursor (> 8192 bytes) -> 400 INVALID_CURSOR
    const hugeV1Cursor = encodeCursor({
      v: 1,
      sortBy: 'title',
      sortDir: 'asc',
      val: 'B'.repeat(10_000),
      id: farFutureItem.id
    });
    expect(Buffer.byteLength(hugeV1Cursor, 'utf8')).toBeGreaterThan(8_192);
    const hugeV1Res = await api(
      `/api/v1/databases/${dbId}?sortBy=title&sortDir=asc&cursor=${encodeURIComponent(hugeV1Cursor)}`,
      { token: adminToken }
    );
    expect(hugeV1Res.status).toBe(400);
    expect(hugeV1Res.json.errorCode).toBe('INVALID_CURSOR');

    // 4. UTF-8 byte-length cap on multi-byte filters & sorts (< UTF-16 char limit, > UTF-8 byte limit)
    // 'ệ' is 1 UTF-16 code unit and 3 UTF-8 bytes.
    const multiByteFiltersRaw = JSON.stringify(
      Array.from({ length: 25 }, () => ({
        propertyKey: 'title',
        operator: 'contains',
        value: 'ệ'.repeat(450)
      }))
    );
    expect(multiByteFiltersRaw.length).toBeLessThan(32_768);
    expect(Buffer.byteLength(multiByteFiltersRaw, 'utf8')).toBeGreaterThan(32_768);
    // Use app.request (full Hono route + auth + DB stack) because >32 KiB percent-encoded UTF-8 (~100 KiB)
    // exceeds Node http.Server's 16 KiB default maxHeaderSize (431) before reaching Hono.
    const multiByteFiltersHttp = await app.request(
      `/api/v1/databases/${dbId}?filters=${encodeURIComponent(multiByteFiltersRaw)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    expect(multiByteFiltersHttp.status).toBe(400);
    expect(((await multiByteFiltersHttp.json()) as Record<string, unknown>).errorCode).toBe('INVALID_FILTERS');

    const multiByteSortsRaw = JSON.stringify(
      Array.from({ length: 10 }, () => ({
        propertyKey: 'ệ'.repeat(300),
        direction: 'asc'
      }))
    );
    expect(multiByteSortsRaw.length).toBeLessThan(8_192);
    expect(Buffer.byteLength(multiByteSortsRaw, 'utf8')).toBeGreaterThan(8_192);
    const multiByteSortsHttp = await app.request(
      `/api/v1/databases/${dbId}?sorts=${encodeURIComponent(multiByteSortsRaw)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    expect(multiByteSortsHttp.status).toBe(400);
    expect(((await multiByteSortsHttp.json()) as Record<string, unknown>).errorCode).toBe('INVALID_SORTS');

    // 5. Case-insensitive UUID normalization on custom person property filters (eq, neq, in)
    const upperAdminId = seed.adminUserId.toUpperCase();
    const personEq = await queryTitles([{ propertyKey: 'owner', operator: 'eq', value: upperAdminId }]);
    expect(personEq.status).toBe(200);
    expect(personEq.titles).toEqual([farFutureItem.title]);

    const personNeq = await queryTitles([{ propertyKey: 'owner', operator: 'neq', value: upperAdminId }]);
    expect(personNeq.status).toBe(200);
    expect(personNeq.titles.sort()).toEqual([normalDateItem.title, unsetDateItem.title].sort());

    const personIn = await queryTitles([{ propertyKey: 'owner', operator: 'in', value: [upperAdminId] }]);
    expect(personIn.status).toBe(200);
    expect(personIn.titles).toEqual([farFutureItem.title]);
  });
});
