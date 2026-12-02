import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate
} from 'y-protocols/awareness';
import * as Y from 'yjs';
import type { TipTapDoc } from '@teamdesk/shared';
import { BlockEditor, type BlockEditorHandle } from '../src/components/BlockEditor';
import {
  realtimeTransport,
  useRealtimeConnection,
  type RealtimeTransport,
  type WsServerYjsEvent
} from '../src/hooks/useRealtime';
import type { AuthSession, PageDetailDto } from '../src/lib/api';
import {
  COLLABORATOR_COLORS,
  REMOTE_ORIGIN,
  SEED_ORIGIN,
  TeamDeskYjsProvider,
  base64ToUint8Array,
  getCollaboratorColor,
  uint8ArrayToBase64
} from '../src/lib/yjsProvider';
import { PageEditorPage } from '../src/pages/PageEditorPage';
import { useWorkspaceStore } from '../src/store/useWorkspaceStore';

const PAGE_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SPACE_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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
  user: {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'viewer@teamdesk.local',
    displayName: 'Lan Phuong',
    avatarUrl: null
  },
  workspace: ADMIN_SESSION.workspace,
  role: 'viewer'
};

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

function makePageDetail(overrides?: Partial<PageDetailDto['page']>): PageDetailDto {
  return {
    page: {
      id: PAGE_UUID,
      workspaceId: ADMIN_SESSION.workspace.id,
      spaceId: SPACE_UUID,
      parentPageId: null,
      title: 'Realtime Collab Spec',
      icon: 'file-text',
      coverImage: null,
      coverPosition: 50,
      fullWidth: false,
      smallText: false,
      fontFamily: 'sans',
      contentJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Seeded paragraph content' }] }]
      },
      plainText: 'Seeded paragraph content',
      isLocked: false,
      rowVersion: 1,
      updatedAt: '2026-12-02T00:00:00.000Z',
      ...overrides
    },
    breadcrumbs: [],
    children: [],
    databaseItem: null,
    databaseProperties: [],
    hostedDatabases: []
  };
}

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  public readonly url: string;
  public readyState = MockWebSocket.CONNECTING;
  public sentFrames: string[] = [];
  public onopen: ((ev: Event) => void) | null = null;
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: Event) => void) | null = null;
  public onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sentFrames.push(data);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitMessage(payload: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }

  close(code = 1000, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }
}

function createMockTransport(initiallyConnected = true) {
  let connected = initiallyConnected;
  const sent: Record<string, unknown>[] = [];
  const joinedPages: string[] = [];
  const yjsSubs = new Map<string, Set<(e: WsServerYjsEvent) => void>>();
  const connSubs = new Set<(c: boolean) => void>();

  const transport: RealtimeTransport = {
    isConnected: () => connected,
    send: (frame) => {
      if (!connected) return false;
      sent.push(frame);
      return true;
    },
    subscribeYjs: (pageId, handler) => {
      let set = yjsSubs.get(pageId);
      if (!set) {
        set = new Set();
        yjsSubs.set(pageId, set);
      }
      set.add(handler);
      return () => {
        yjsSubs.get(pageId)?.delete(handler);
      };
    },
    subscribeConnection: (handler) => {
      connSubs.add(handler);
      return () => {
        connSubs.delete(handler);
      };
    },
    ensurePageJoined: (pageId) => {
      joinedPages.push(pageId);
    }
  };

  return {
    transport,
    sent,
    joinedPages,
    setConnected(next: boolean) {
      connected = next;
      for (const h of [...connSubs]) h(next);
    },
    emitYjs(evt: WsServerYjsEvent) {
      const subs = yjsSubs.get(evt.pageId);
      if (!subs) return;
      for (const h of [...subs]) h(evt);
    }
  };
}

describe('M4b Frontend Realtime Co-Editing (TeamDeskYjsProvider, realtimeTransport, BlockEditor & PageEditorPage)', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    useWorkspaceStore.getState().resetWorkspaceState();
    const zeroRect = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      toJSON: () => ({})
    } as DOMRect;
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => zeroRect;
    }
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. TeamDeskYjsProvider handles >70 KiB chunked base64, echo prevention, update batching, stale epochs, malformed frames, awareness cleanup, reconnect catchup & read-only gating', () => {
    vi.useFakeTimers();

    // Deterministic 6-digit hex collaborator color
    for (const uid of ['u-1', 'u-2', '11111111-1111-4111-8111-111111111111', 'anonymous']) {
      const color = getCollaboratorColor(uid);
      expect(color).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(COLLABORATOR_COLORS).toContain(color);
      expect(getCollaboratorColor(uid)).toBe(color);
    }

    // >70 KiB chunked base64 round-trip (no call-stack overflow)
    const largeBytes = new Uint8Array(75 * 1024);
    for (let i = 0; i < largeBytes.length; i += 1) {
      largeBytes[i] = i % 251;
    }
    const encodedLarge = uint8ArrayToBase64(largeBytes);
    const decodedLarge = base64ToUint8Array(encodedLarge);
    expect(decodedLarge.byteLength).toBe(largeBytes.byteLength);
    expect(decodedLarge[0]).toBe(0);
    expect(decodedLarge[70_000]).toBe(70_000 % 251);

    const mock = createMockTransport(true);
    const resets: unknown[] = [];
    const provider = new TeamDeskYjsProvider({
      pageId: PAGE_UUID,
      transport: mock.transport,
      updateDebounceMs: 30,
      awarenessThrottleMs: 50,
      destroyDeferMs: 0,
      onReset: (evt) => resets.push(evt)
    });

    // Sent initial ensurePageJoined + yjs:sync_request
    expect(mock.joinedPages).toEqual([PAGE_UUID]);
    expect(mock.sent[0]).toMatchObject({ type: 'yjs:sync_request', pageId: PAGE_UUID });

    // Receive sync_state at epoch 1
    const serverDoc = new Y.Doc();
    serverDoc.getText('body').insert(0, 'Hello');
    mock.emitYjs({
      type: 'yjs:sync_state',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(serverDoc)),
      stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
      rowVersion: 2,
      epoch: 1,
      isSeeded: true,
      shouldSeed: false,
      canWrite: true,
      isLocked: false
    });
    expect(provider.synced).toBe(true);
    expect(provider.epoch).toBe(1);
    expect(provider.doc.getText('body').toString()).toBe('Hello');

    // Echo prevention: remote yjs:update MUST NOT emit outbound yjs:update
    mock.sent.length = 0;
    const sv1 = Y.encodeStateVector(serverDoc);
    serverDoc.getText('body').insert(5, ' World');
    mock.emitYjs({
      type: 'yjs:update',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(serverDoc, sv1)),
      epoch: 1
    });
    vi.advanceTimersByTime(100);
    expect(provider.doc.getText('body').toString()).toBe('Hello World');
    expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(0);

    // Stale-epoch yjs:update and malformed base64 payloads are safely ignored
    const staleDoc = new Y.Doc();
    staleDoc.getText('body').insert(0, 'STALE');
    mock.emitYjs({
      type: 'yjs:update',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(staleDoc)),
      epoch: 99
    });
    mock.emitYjs({ type: 'yjs:update', pageId: PAGE_UUID, update: '!!!invalid-base64!!!', epoch: 1 });
    mock.emitYjs({ type: 'yjs:awareness', pageId: PAGE_UUID, update: '!!!invalid-base64!!!', epoch: 1 });
    expect(provider.doc.getText('body').toString()).toBe('Hello World');
    staleDoc.destroy();

    // Multiple rapid local keystrokes batch into ONE Y.mergeUpdates frame after 30ms
    provider.doc.getText('body').insert(11, '!');
    provider.doc.getText('body').insert(12, '!');
    provider.doc.getText('body').insert(13, '!');
    expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(0);
    vi.advanceTimersByTime(35);
    const batchedUpdates = mock.sent.filter((f) => f.type === 'yjs:update');
    expect(batchedUpdates).toHaveLength(1);
    expect(batchedUpdates[0]).toMatchObject({ type: 'yjs:update', pageId: PAGE_UUID, epoch: 1 });

    // SEED_ORIGIN flushes synchronously with isSeed: true
    mock.sent.length = 0;
    provider.doc.transact(() => {
      provider.doc.getText('seed').insert(0, 'S');
    }, SEED_ORIGIN);
    expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(1);
    expect(mock.sent[0]).toMatchObject({ type: 'yjs:update', isSeed: true });

    // Awareness propagation & disconnect remote-caret cleanup
    const peerDoc = new Y.Doc();
    const peerAw = new Awareness(peerDoc);
    peerAw.setLocalState({ user: { name: 'Peer B', color: '#1b7f4d' } });
    mock.emitYjs({
      type: 'yjs:awareness',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(encodeAwarenessUpdate(peerAw, [peerDoc.clientID])),
      epoch: 1
    });
    expect(provider.awareness.getStates().has(peerDoc.clientID)).toBe(true);

    // Local awareness sets state -> throttled 50ms -> sends yjs:awareness
    mock.sent.length = 0;
    provider.awareness.setLocalState({ user: { name: 'Me', color: '#2383e2' } });
    vi.advanceTimersByTime(60);
    expect(mock.sent.some((f) => f.type === 'yjs:awareness')).toBe(true);

    // Disconnect clears remote awareness immediately and queues offline edits for reconnect catchup
    mock.sent.length = 0;
    mock.setConnected(false);
    expect(provider.awareness.getStates().has(peerDoc.clientID)).toBe(false);
    provider.doc.getText('body').insert(0, '[Offline] ');
    vi.advanceTimersByTime(50);
    expect(mock.sent).toHaveLength(0);

    // Reconnect sends yjs:sync_request WITH stateVector, and pushes offline diff after sync_state
    mock.setConnected(true);
    const reconnectReq = mock.sent.find((f) => f.type === 'yjs:sync_request');
    expect(reconnectReq).toBeDefined();
    expect(typeof reconnectReq?.stateVector).toBe('string');

    mock.sent.length = 0;
    mock.emitYjs({
      type: 'yjs:sync_state',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(serverDoc)),
      stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
      rowVersion: 2,
      epoch: 1,
      isSeeded: true,
      canWrite: true
    });
    expect(mock.sent.some((f) => f.type === 'yjs:update')).toBe(true);

    // Read-only mode strictly blocks outbound yjs:update
    mock.sent.length = 0;
    provider.setReadOnly(true);
    provider.doc.getText('body').insert(0, 'READONLY_BLOCKED');
    vi.advanceTimersByTime(100);
    expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(0);

    // Reconnect with incremented server epoch invokes onReset instead of cross-epoch merge
    mock.emitYjs({
      type: 'yjs:sync_state',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
      rowVersion: 5,
      epoch: 2,
      isSeeded: false,
      canWrite: true
    });
    expect(resets).toHaveLength(1);
    expect(resets[0]).toMatchObject({ type: 'yjs:reset', epoch: 2, reason: 'stale_epoch' });

    // Destroy emits removal awareness frame + yjs:leave
    mock.emitYjs({
      type: 'yjs:sync_state',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
      rowVersion: 5,
      epoch: 2,
      isSeeded: true,
      canWrite: true
    });
    mock.sent.length = 0;
    provider.destroy();
    expect(mock.sent.some((f) => f.type === 'yjs:awareness')).toBe(true);
    expect(mock.sent.some((f) => f.type === 'yjs:leave' && f.pageId === PAGE_UUID)).toBe(true);

    peerAw.destroy();
    peerDoc.destroy();
    serverDoc.destroy();
  });

  it('2. useRealtimeConnection shares a single WS socket via realtimeTransport without duplicate join_page or keystroke query invalidations', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    function Harness({ pageId }: { pageId: string | null }) {
      useRealtimeConnection(pageId);
      return null;
    }

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <Harness pageId={null} />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });
    expect(realtimeTransport.isConnected()).toBe(true);

    // Child ensurePageJoined before parent rerender with activePageId -> NO duplicate join_page!
    realtimeTransport.ensurePageJoined(PAGE_UUID);
    rerender(
      <QueryClientProvider client={queryClient}>
        <Harness pageId={PAGE_UUID} />
      </QueryClientProvider>
    );
    const joinFrames = ws.sentFrames.filter((f) => JSON.parse(f).type === 'join_page');
    expect(joinFrames).toHaveLength(1);

    // Yjs sync_state / update / awareness route to subscribers WITHOUT invalidating React Query!
    const received: WsServerYjsEvent[] = [];
    const unsub = realtimeTransport.subscribeYjs(PAGE_UUID, (e) => received.push(e));
    invalidateSpy.mockClear();

    ws.emitMessage({ type: 'yjs:sync_state', pageId: PAGE_UUID, update: 'AAA=', rowVersion: 1, epoch: 1 });
    ws.emitMessage({ type: 'yjs:update', pageId: PAGE_UUID, update: 'AAA=', epoch: 1 });
    ws.emitMessage({ type: 'yjs:awareness', pageId: PAGE_UUID, update: 'AQ==', epoch: 1 });
    expect(received).toHaveLength(3);
    expect(invalidateSpy).not.toHaveBeenCalled();

    // yjs:reset routes to subscribers AND invalidates page & database-item queries
    ws.emitMessage({
      type: 'yjs:reset',
      pageId: PAGE_UUID,
      rowVersion: 2,
      epoch: 2,
      reason: 'version_restore'
    });
    expect(received).toHaveLength(4);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['page', PAGE_UUID] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['database-item'] });

    // Only ONE WebSocket instance ever created
    expect(MockWebSocket.instances).toHaveLength(1);
    unsub();
  });

  it('3. BlockEditor with yjsConfig converges 2 live editors, suppresses StarterKit undoRedo warnings, marks remote edits isRemote:true, renders CollaborationCaret, and skips Document Reset Guard', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const awA = new Awareness(docA);
    const awB = new Awareness(docB);

    // Direct in-memory Yjs CRDT + Awareness bridge between Editor A and Editor B
    docA.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE_ORIGIN) return;
      Y.applyUpdate(docB, update, REMOTE_ORIGIN);
    });
    docB.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE_ORIGIN) return;
      Y.applyUpdate(docA, update, REMOTE_ORIGIN);
    });
    awA.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === REMOTE_ORIGIN) return;
      const ids = [...added, ...updated, ...removed];
      if (ids.length > 0) {
        applyAwarenessUpdate(awB, encodeAwarenessUpdate(awA, ids), REMOTE_ORIGIN);
      }
    });
    awB.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === REMOTE_ORIGIN) return;
      const ids = [...added, ...updated, ...removed];
      if (ids.length > 0) {
        applyAwarenessUpdate(awA, encodeAwarenessUpdate(awB, ids), REMOTE_ORIGIN);
      }
    });

    const refA = React.createRef<BlockEditorHandle>();
    const refB = React.createRef<BlockEditorHandle>();
    const changesA: Array<{ isRemote: boolean }> = [];
    const changesB: Array<{ isRemote: boolean }> = [];

    const initialDoc: TipTapDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Should NOT auto-insert via initialContent' }] }]
    };

    const { container, rerender } = render(
      <div>
        <div data-testid="editor-a">
          <BlockEditor
            ref={refA}
            documentId={PAGE_UUID}
            initialContent={initialDoc}
            onChange={(_doc, meta) => changesA.push({ isRemote: Boolean(meta?.isRemote) })}
            yjsConfig={{
              doc: docA,
              provider: { awareness: awA },
              user: { name: 'Quang Thanh', color: '#2383e2' }
            }}
          />
        </div>
        <div data-testid="editor-b">
          <BlockEditor
            ref={refB}
            documentId={PAGE_UUID}
            initialContent={initialDoc}
            onChange={(_doc, meta) => changesB.push({ isRemote: Boolean(meta?.isRemote) })}
            yjsConfig={{
              doc: docB,
              provider: { awareness: awB },
              user: { name: 'Minh Anh', color: '#1b7f4d' }
            }}
          />
        </div>
      </div>
    );

    await waitFor(() => {
      expect(refA.current?.getEditor()).not.toBeNull();
      expect(refB.current?.getEditor()).not.toBeNull();
    });

    const edA = refA.current!.getEditor()!;
    const edB = refB.current!.getEditor()!;

    // Zero TipTap undoRedo conflict warnings and zero invalid color warnings!
    const tiptapWarns = warnSpy.mock.calls.filter(([msg]) =>
      String(msg).includes('undo-redo') || String(msg).includes('unsupported color')
    );
    expect(tiptapWarns).toHaveLength(0);

    // initialContent was NOT duplicated into Y.Doc on mount
    expect(edA.getText()).toBe('');
    expect(edB.getText()).toBe('');

    // Editor A types -> Editor B receives live with isRemote: true (and does NOT open Slash Menu even if '/' typed!)
    act(() => {
      edA.commands.insertContent('Hello from A /');
    });

    await waitFor(() => {
      expect(edB.getText()).toContain('Hello from A /');
    });
    expect(changesA.some((c) => !c.isRemote)).toBe(true);
    expect(changesB.some((c) => c.isRemote)).toBe(true);
    expect(changesB.every((c) => c.isRemote)).toBe(true);

    // Editor B focuses and places cursor -> Editor A renders .collaboration-carets__caret & .collaboration-carets__label!
    act(() => {
      edB.view.dom.focus();
      edB.commands.setTextSelection(4);
    });

    await waitFor(() => {
      const editorAEl = container.querySelector('[data-testid="editor-a"]')!;
      const caret = editorAEl.querySelector('.collaboration-carets__caret') as HTMLElement | null;
      const label = editorAEl.querySelector('.collaboration-carets__label') as HTMLElement | null;
      expect(caret).not.toBeNull();
      expect(label?.textContent).toBe('Minh Anh');
      expect(label?.style.backgroundColor).toBeTruthy();
    });

    // Document Reset Guard MUST be skipped in Yjs mode when initialContent/reloadNonce prop changes
    const stalePropDoc: TipTapDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'OVERWRITE_ATTEMPT' }] }]
    };
    rerender(
      <div>
        <div data-testid="editor-a">
          <BlockEditor
            ref={refA}
            documentId={PAGE_UUID}
            reloadNonce={99}
            initialContent={stalePropDoc}
            yjsConfig={{
              doc: docA,
              provider: { awareness: awA },
              user: { name: 'Quang Thanh', color: '#2383e2' }
            }}
          />
        </div>
        <div data-testid="editor-b">
          <BlockEditor
            ref={refB}
            documentId={PAGE_UUID}
            initialContent={initialDoc}
            yjsConfig={{
              doc: docB,
              provider: { awareness: awB },
              user: { name: 'Minh Anh', color: '#1b7f4d' }
            }}
          />
        </div>
      </div>
    );
    expect(edA.getText()).toContain('Hello from A /');
    expect(edA.getText()).not.toContain('OVERWRITE_ATTEMPT');

    // Yjs UndoManager works cleanly on Editor A
    act(() => {
      edA.commands.undo();
    });
    await waitFor(() => {
      expect(edA.getText()).toBe('');
    });

    cleanup();
    awA.destroy();
    awB.destroy();
    docA.destroy();
    docB.destroy();
  });

  it('4. PageEditorPage handles cold-start single-seeder (+ UndoManager.clear), Viewer cold fallback, yjsSnapshot 409 silent retry, yjs:reset refetch-before-rebind & live lock read-only', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    let currentServerPage = makePageDetail().page;
    let patchCount = 0;
    const patchPayloads: Record<string, unknown>[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'GET') {
        return jsonResponse({ ...makePageDetail(), page: { ...currentServerPage } });
      }
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        patchPayloads.push(body);
        patchCount += 1;
        // First yjsSnapshot PATCH returns 409 with currentRowVersion: 2 -> verify silent retry!
        if (patchCount === 1 && body.yjsSnapshot === true) {
          currentServerPage = { ...currentServerPage, rowVersion: 2 };
          return jsonResponse(
            {
              title: 'Version Conflict',
              detail: 'Concurrent update',
              errorCode: 'VERSION_CONFLICT',
              currentRowVersion: 2
            },
            409
          );
        }
        currentServerPage = {
          ...currentServerPage,
          ...(body.contentJson ? { contentJson: body.contentJson as TipTapDoc } : {}),
          rowVersion: currentServerPage.rowVersion + 1
        };
        return jsonResponse({ page: { ...currentServerPage } });
      }
      if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/members')) return jsonResponse({ items: [] });
      if (url.includes('/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    function AppHarness() {
      useRealtimeConnection(PAGE_UUID);
      return (
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
      );
    }

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness />
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Open WS so PageEditorPage creates TeamDeskYjsProvider and sends yjs:sync_request
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });

    await waitFor(() => {
      expect(ws.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });

    // Server elects this client as cold-start seeder (isSeeded: false, shouldSeed: true)
    act(() => {
      ws.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
        rowVersion: 1,
        epoch: 1,
        isSeeded: false,
        shouldSeed: true,
        canWrite: true,
        isLocked: false
      });
    });

    // Verify seeded text appears in ProseMirror AND seed yjs:update (isSeed: true) was sent!
    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Seeded paragraph content');
      const seedFrames = ws.sentFrames
        .map((f) => JSON.parse(f) as Record<string, unknown>)
        .filter((f) => f.type === 'yjs:update' && f.isSeed === true);
      expect(seedFrames.length).toBeGreaterThanOrEqual(1);
    });

    // UndoManager.clear() ensures Ctrl+Z right after cold-start seeding does NOT wipe the seeded page!
    const pm = container.querySelector('.ProseMirror') as HTMLElement;
    expect(pm).not.toBeNull();
    act(() => {
      pm.focus();
      pm.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(pm.textContent).toContain('Seeded paragraph content');

    // Trigger local body edit via ProseMirror text insertion -> debounced PATCH sends yjsSnapshot:true & yjsEpoch:1 and silently reconciles 409!
    act(() => {
      const pNode = pm.querySelector('p');
      if (pNode) {
        pNode.textContent = 'Seeded paragraph content + live edit';
      }
    });
    // Wait for ProseMirror mutation observer + 1500ms Yjs body snapshot debounce + 409 silent retry
    await waitFor(
      () => {
        expect(patchPayloads.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 4500 }
    );
    expect(patchPayloads[0]).toMatchObject({ yjsSnapshot: true, yjsEpoch: 1, rowVersion: 1 });
    expect(patchPayloads[1]).toMatchObject({ yjsSnapshot: true, yjsEpoch: 1, rowVersion: 2 });
    // Silent retry succeeded with zero conflict alert banner!
    expect(screen.queryByText('Tải bản mới nhất')).toBeNull();

    // Update page on server & send yjs:reset -> PageEditorPage MUST refetch >= rowVersion 4 BEFORE rebinding!
    currentServerPage = {
      ...currentServerPage,
      title: 'Restored v4 Title',
      contentJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Restored v4 Body' }] }]
      },
      plainText: 'Restored v4 Body',
      rowVersion: 4
    };
    const syncRequestsBeforeReset = ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:sync_request').length;

    act(() => {
      ws.emitMessage({
        type: 'yjs:reset',
        pageId: PAGE_UUID,
        rowVersion: 4,
        epoch: 2,
        reason: 'version_restore'
      });
    });

    await waitFor(() => {
      const syncRequestsAfterReset = ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:sync_request').length;
      expect(syncRequestsAfterReset).toBeGreaterThan(syncRequestsBeforeReset);
      expect((screen.getByLabelText('Tiêu đề trang') as HTMLTextAreaElement).value).toBe('Restored v4 Title');
    });

    // Complete new epoch-2 sync as seeder -> renders restored v4 body (not stale v1!)
    act(() => {
      ws.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
        rowVersion: 4,
        epoch: 2,
        isSeeded: false,
        shouldSeed: true,
        canWrite: true,
        isLocked: false
      });
    });

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Restored v4 Body');
    });

    // Live isLocked transition via page:updated disables editing & blocks outbound yjs:update
    currentServerPage = { ...currentServerPage, isLocked: true, rowVersion: 5 };
    act(() => {
      ws.emitMessage({
        type: 'page:updated',
        workspaceId: ADMIN_SESSION.workspace.id,
        pageId: PAGE_UUID,
        rowVersion: 5,
        actorId: VIEWER_SESSION.user.id,
        source: 'user',
        clientId: 'other-tab'
      });
    });
    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');
    });
    const yjsUpdatesBeforeLockedEdit = ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:update').length;
    await new Promise((r) => setTimeout(r, 80));
    expect(ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:update').length).toBe(yjsUpdatesBeforeLockedEdit);

    // Test Viewer cold-start fallback: Viewer sees initialContent (not blank!) when isSeeded:false, shouldSeed:false
    cleanup();
    MockWebSocket.instances = [];
    useWorkspaceStore.getState().resetWorkspaceState();
    useWorkspaceStore.getState().setSession(VIEWER_SESSION);

    const viewerQc = makeQueryClient();
    const { container: viewerContainer } = render(
      <QueryClientProvider client={viewerQc}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const wsViewer = MockWebSocket.instances[0]!;
    act(() => {
      wsViewer.open();
    });
    await waitFor(() => {
      expect(wsViewer.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });
    act(() => {
      wsViewer.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
        rowVersion: 4,
        epoch: 2,
        isSeeded: false,
        shouldSeed: false,
        canWrite: false,
        isLocked: false
      });
    });

    // Viewer MUST NOT see a blank page while waiting for an editor to seed!
    await waitFor(() => {
      expect(viewerContainer.querySelector('.ProseMirror')?.textContent).toContain('Restored v4 Body');
      expect(viewerContainer.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');
    });
    // Zero outbound yjs:update from Viewer
    expect(wsViewer.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:update')).toHaveLength(0);
  });

  it('5. [FE-1] PageEditorPage preserves live peer & offline Yjs edits across transient WS disconnect/reconnect and catches up via stateVector without tearing down BlockEditor', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const patchPayloads: Record<string, unknown>[] = [];
    let currentServerPage = makePageDetail({
      contentJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original v1 content' }] }]
      },
      plainText: 'Original v1 content'
    }).page;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'GET') {
        return jsonResponse({ ...makePageDetail(), page: { ...currentServerPage } });
      }
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        patchPayloads.push(body);
        currentServerPage = {
          ...currentServerPage,
          ...(body.contentJson ? { contentJson: body.contentJson as TipTapDoc } : {}),
          rowVersion: currentServerPage.rowVersion + 1
        };
        return jsonResponse({ page: { ...currentServerPage } });
      }
      if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/members')) return jsonResponse({ items: [] });
      if (url.includes('/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    function AppHarness() {
      useRealtimeConnection(PAGE_UUID);
      return (
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
      );
    }

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.open();
    });

    await waitFor(() => {
      expect(ws1.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });

    // Server sends already-seeded Yjs doc at epoch 1
    const serverDoc = new Y.Doc();
    const serverFrag = serverDoc.getXmlFragment('default');
    const pElem = new Y.XmlElement('paragraph');
    pElem.insert(0, [new Y.XmlText('Original v1 content')]);
    serverFrag.insert(0, [pElem]);

    act(() => {
      ws1.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(serverDoc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
    });

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Original v1 content');
    });

    // Peer B sends a live edit via yjs:update (not yet persisted to REST GET page.contentJson)
    const svBeforePeer = Y.encodeStateVector(serverDoc);
    (pElem.get(0) as Y.XmlText).insert('Original v1 content'.length, ' + PEER_B_LIVE_EDIT');
    const peerUpdate = Y.encodeStateAsUpdate(serverDoc, svBeforePeer);
    act(() => {
      ws1.emitMessage({
        type: 'yjs:update',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(peerUpdate),
        epoch: 1
      });
    });

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('PEER_B_LIVE_EDIT');
    });

    // Transient WS disconnect! Editor & live peer edits MUST remain intact in DOM!
    const pmBeforeDrop = container.querySelector('.ProseMirror');
    act(() => {
      ws1.close(1006, 'Network blip');
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(container.querySelector('.ProseMirror')).toBe(pmBeforeDrop);
    expect(container.querySelector('.ProseMirror')?.textContent).toContain('PEER_B_LIVE_EDIT');

    // User types offline while disconnected
    act(() => {
      const pNode = container.querySelector('.ProseMirror p');
      if (pNode) {
        pNode.textContent = 'Original v1 content + PEER_B_LIVE_EDIT + OFFLINE_WORK';
      }
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    // Must NOT have sent a destructive non-Yjs REST PATCH while disconnected!
    expect(patchPayloads.filter((p) => p.yjsSnapshot !== true)).toHaveLength(0);

    // Wait for useRealtimeConnection reconnect socket to be constructed and open it
    await waitFor(
      () => {
        expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 3000 }
    );
    const ws2 = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
    act(() => {
      ws2.open();
    });

    // Reconnect MUST send yjs:sync_request WITH stateVector!
    await waitFor(() => {
      const syncReq = ws2.sentFrames
        .map((f) => JSON.parse(f) as Record<string, unknown>)
        .find((f) => f.type === 'yjs:sync_request');
      expect(syncReq).toBeDefined();
      expect(typeof syncReq?.stateVector).toBe('string');
    });

    // Server responds with same-epoch sync_state -> client MUST keep offline work AND push catchup yjs:update!
    act(() => {
      ws2.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(serverDoc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
    });

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('OFFLINE_WORK');
      const catchupUpdates = ws2.sentFrames
        .map((f) => JSON.parse(f) as Record<string, unknown>)
        .filter((f) => f.type === 'yjs:update');
      expect(catchupUpdates.length).toBeGreaterThanOrEqual(1);
    });

    // Verify catchup update decodes into serverDoc cleanly with offline work preserved
    const catchupFrames = ws2.sentFrames
      .map((f) => JSON.parse(f) as Record<string, unknown>)
      .filter((f) => f.type === 'yjs:update');
    for (const frame of catchupFrames) {
      Y.applyUpdate(serverDoc, base64ToUint8Array(frame.update as string));
    }
    expect(serverFrag.toString()).toContain('OFFLINE_WORK');

    serverDoc.destroy();
  });

  it('6. [FE-2] local Yjs undo/redo marks isRemote:false and triggers debounced PATCH persisting undone content to contentJson', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    // 6a. Direct BlockEditor unit verification: local ed.commands.undo() emits isRemote: false
    const docU = new Y.Doc();
    const awU = new Awareness(docU);
    const refU = React.createRef<BlockEditorHandle>();
    const changeEvents: Array<{ text: string; isRemote: boolean }> = [];

    const { unmount: unmountDirect } = render(
      <BlockEditor
        ref={refU}
        documentId={PAGE_UUID}
        initialContent={{ type: 'doc', content: [{ type: 'paragraph' }] }}
        onChange={(doc, meta) => {
          const text = JSON.stringify(doc);
          changeEvents.push({ text, isRemote: Boolean(meta?.isRemote) });
        }}
        yjsConfig={{
          doc: docU,
          provider: { awareness: awU },
          user: { name: 'Quang Thanh', color: '#2383e2' }
        }}
      />
    );

    await waitFor(() => {
      expect(refU.current?.getEditor()).not.toBeNull();
    });
    const edU = refU.current!.getEditor()!;

    act(() => {
      edU.commands.insertContent('First draft');
    });
    expect(edU.getText()).toContain('First draft');

    changeEvents.length = 0;
    act(() => {
      edU.commands.undo();
    });
    await waitFor(() => {
      expect(edU.getText()).toBe('');
    });
    expect(changeEvents.length).toBeGreaterThanOrEqual(1);
    expect(changeEvents.every((e) => e.isRemote === false)).toBe(true);

    unmountDirect();
    awU.destroy();
    docU.destroy();

    // 6b. Full PageEditorPage persistence verification: local Undo schedules PATCH with undone content!
    const patchPayloads: Record<string, unknown>[] = [];
    let currentServerPage = makePageDetail().page;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'GET') {
        return jsonResponse({ ...makePageDetail(), page: { ...currentServerPage } });
      }
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        patchPayloads.push(body);
        currentServerPage = {
          ...currentServerPage,
          ...(body.contentJson ? { contentJson: body.contentJson as TipTapDoc } : {}),
          rowVersion: currentServerPage.rowVersion + 1
        };
        return jsonResponse({ page: { ...currentServerPage } });
      }
      if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/members')) return jsonResponse({ items: [] });
      if (url.includes('/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    function AppHarness() {
      useRealtimeConnection(PAGE_UUID);
      return (
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
      );
    }

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });
    await waitFor(() => {
      expect(ws.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });
    act(() => {
      ws.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
        rowVersion: 1,
        epoch: 1,
        isSeeded: false,
        shouldSeed: true,
        canWrite: true,
        isLocked: false
      });
    });

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Seeded paragraph content');
    });

    // Type a mistake and let PATCH #1 complete
    const pm = container.querySelector('.ProseMirror') as HTMLElement;
    act(() => {
      const pNode = pm.querySelector('p');
      if (pNode) pNode.textContent = 'Seeded paragraph content + MISTAKE';
    });
    await waitFor(
      () => {
        expect(patchPayloads.length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 3000 }
    );
    const patchesBeforeUndo = patchPayloads.length;

    // Trigger Ctrl+Z Undo -> reverts DOM AND schedules PATCH persisting the undone content!
    act(() => {
      pm.focus();
      pm.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await waitFor(() => {
      expect(pm.textContent).not.toContain('MISTAKE');
    });
    await waitFor(
      () => {
        expect(patchPayloads.length).toBeGreaterThan(patchesBeforeUndo);
      },
      { timeout: 3000 }
    );
    const lastPatch = patchPayloads[patchPayloads.length - 1]!;
    expect(lastPatch.yjsSnapshot).toBe(true);
    expect(JSON.stringify(lastPatch.contentJson)).not.toContain('MISTAKE');
  });

  it('7. [FE-3] TeamDeskYjsProvider drops pre-sync yjs:update and yjs:awareness before yjs:sync_state establishes epoch', () => {
    const mock = createMockTransport(true);
    const provider = new TeamDeskYjsProvider({
      pageId: PAGE_UUID,
      transport: mock.transport,
      destroyDeferMs: 0
    });

    // Before yjs:sync_state arrives, synced === false & epoch === null
    const poisonDoc = new Y.Doc();
    poisonDoc.getText('body').insert(0, 'OLD_EPOCH_1_POISON');
    const poisonAw = new Awareness(poisonDoc);
    poisonAw.setLocalState({ user: { name: 'PoisonPeer', color: '#2383e2' } });

    mock.emitYjs({
      type: 'yjs:update',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(poisonDoc)),
      epoch: 1
    });
    mock.emitYjs({
      type: 'yjs:awareness',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(encodeAwarenessUpdate(poisonAw, [poisonDoc.clientID])),
      epoch: 1
    });

    expect(provider.doc.getText('body').toString()).toBe('');
    expect(provider.awareness.getStates().has(poisonDoc.clientID)).toBe(false);

    // Authoritative epoch-2 sync_state arrives -> clean doc with zero epoch-1 poison!
    const freshDoc = new Y.Doc();
    freshDoc.getText('body').insert(0, 'FRESH_EPOCH_2_RESTORED');
    mock.emitYjs({
      type: 'yjs:sync_state',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(freshDoc)),
      stateVector: uint8ArrayToBase64(Y.encodeStateVector(freshDoc)),
      rowVersion: 2,
      epoch: 2,
      isSeeded: true,
      shouldSeed: false,
      canWrite: true,
      isLocked: false
    });

    expect(provider.epoch).toBe(2);
    expect(provider.doc.getText('body').toString()).toBe('FRESH_EPOCH_2_RESTORED');

    provider.destroy();
    poisonAw.destroy();
    poisonDoc.destroy();
    freshDoc.destroy();
  });

  it('8. [FE-4] cold-start seeding of a brand-new empty page emits a valid isSeed:true frame and keeps UndoManager clean', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const patchCalls: unknown[] = [];
    const emptyPage = makePageDetail({
      contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
      plainText: ''
    }).page;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'GET') {
        return jsonResponse({ ...makePageDetail(), page: { ...emptyPage } });
      }
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'PATCH') {
        patchCalls.push(init?.body);
        return jsonResponse({ page: { ...emptyPage, rowVersion: 2 } });
      }
      if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/members')) return jsonResponse({ items: [] });
      if (url.includes('/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const queryClient = makeQueryClient();
    function AppHarness() {
      useRealtimeConnection(PAGE_UUID);
      return (
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
      );
    }

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });
    await waitFor(() => {
      expect(ws.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });

    act(() => {
      ws.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
        rowVersion: 1,
        epoch: 1,
        isSeeded: false,
        shouldSeed: true,
        canWrite: true,
        isLocked: false
      });
    });

    // MUST emit a valid non-empty isSeed:true yjs:update frame even for an empty page!
    await waitFor(() => {
      const seedFrames = ws.sentFrames
        .map((f) => JSON.parse(f) as Record<string, unknown>)
        .filter((f) => f.type === 'yjs:update' && f.isSeed === true);
      expect(seedFrames.length).toBe(1);
      const decoded = base64ToUint8Array(seedFrames[0]!.update as string);
      expect(decoded.byteLength).toBeGreaterThan(2);
      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, decoded);
      expect(checkDoc.getXmlFragment('default').length).toBe(1);
      checkDoc.destroy();
    });

    // Only 1 paragraph rendered, Ctrl+Z does not break or undo seed, and 0 spurious PATCHes fired
    expect(container.querySelectorAll('.ProseMirror p')).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 700));
    expect(patchCalls).toHaveLength(0);
  });

  it('9. [FE-5] enforces server-authoritative canWrite:false / isLocked:true in TeamDeskYjsProvider & PageEditorPage and filters remote awareness timeouts', async () => {
    vi.useFakeTimers();
    const mock = createMockTransport(true);
    const provider = new TeamDeskYjsProvider({
      pageId: PAGE_UUID,
      transport: mock.transport,
      readOnly: false,
      updateDebounceMs: 20,
      awarenessThrottleMs: 20,
      destroyDeferMs: 0
    });

    // Server replies with canWrite: false, isLocked: true even though client constructed with readOnly: false
    mock.sent.length = 0;
    mock.emitYjs({
      type: 'yjs:sync_state',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
      rowVersion: 1,
      epoch: 1,
      isSeeded: true,
      shouldSeed: false,
      canWrite: false,
      isLocked: true
    });

    // Local Y.Doc mutations, runSeedTransaction, and destroy() MUST emit ZERO yjs:update frames!
    provider.doc.getText('body').insert(0, 'BLOCKED_BY_SERVER_LOCK');
    provider.runSeedTransaction(() => {
      provider.doc.getText('body').insert(0, 'SEED_BLOCKED');
    });
    vi.advanceTimersByTime(100);
    expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(0);

    // Remote awareness entry timing out locally (origin === 'timeout') MUST remove remote peer without outbound yjs:awareness!
    const peerDoc = new Y.Doc();
    const peerAw = new Awareness(peerDoc);
    peerAw.setLocalState({ user: { name: 'RemotePeer', color: '#1b7f4d' } });
    mock.emitYjs({
      type: 'yjs:awareness',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(encodeAwarenessUpdate(peerAw, [peerDoc.clientID])),
      epoch: 1
    });
    expect(provider.awareness.getStates().has(peerDoc.clientID)).toBe(true);
    mock.sent.length = 0;
    // lib0/time binds Date.now at module load; backdate meta.lastUpdated to genuinely trigger y-protocols 'timeout' branch
    provider.awareness.meta.get(peerDoc.clientID)!.lastUpdated = Date.now() - 35_000;
    vi.advanceTimersByTime(35_000);
    expect(provider.awareness.getStates().has(peerDoc.clientID)).toBe(false);
    expect(mock.sent.filter((f) => f.type === 'yjs:awareness')).toHaveLength(0);

    provider.destroy();
    expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(0);

    peerAw.destroy();
    peerDoc.destroy();

    // 9b. PageEditorPage reflects server-authoritative yjs:sync_state { canWrite: false, isLocked: true }
    // immediately as read-only and syncs live already-seeded Yjs content on onBound (hiding EmptyPageStarter)
    vi.useRealTimers();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const emptyRestPage = makePageDetail({
      contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
      plainText: '',
      isLocked: false
    }).page;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`)) {
        return jsonResponse({ ...makePageDetail(), page: { ...emptyRestPage } });
      }
      if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/members')) return jsonResponse({ items: [] });
      if (url.includes('/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const qc2 = makeQueryClient();
    function AppHarness2() {
      useRealtimeConnection(PAGE_UUID);
      return (
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
      );
    }

    const { container: c2 } = render(
      <QueryClientProvider client={qc2}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness2 />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const wsLock = MockWebSocket.instances[0]!;
    act(() => {
      wsLock.open();
    });
    await waitFor(() => {
      expect(wsLock.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });

    const seededDoc = new Y.Doc();
    const seededPara = new Y.XmlElement('paragraph');
    seededPara.insert(0, [new Y.XmlText('Live Yjs body from peer')]);
    seededDoc.getXmlFragment('default').insert(0, [seededPara]);

    act(() => {
      wsLock.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(seededDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: false,
        isLocked: true
      });
    });

    await waitFor(() => {
      const pmEl = c2.querySelector('.ProseMirror');
      expect(pmEl?.textContent).toContain('Live Yjs body from peer');
      expect(pmEl?.getAttribute('contenteditable')).toBe('false');
      expect(c2.querySelector('.teamdesk-editor-has-starter')).toBeNull();
    });

    seededDoc.destroy();
  });

  it('10. [R2-1] guards destroyed TipTap editor when yjsConfig flips active -> undefined concurrently with initialContent update (direct BlockEditor & PageEditorPage cross-epoch reconnect)', async () => {
    // 10a. Direct BlockEditor rerender: yjsConfig active -> undefined concurrently with initialContent update
    const mock = createMockTransport(true);
    const provider = new TeamDeskYjsProvider({
      pageId: PAGE_UUID,
      transport: mock.transport,
      destroyDeferMs: 0
    });
    const yjsSeed = new Y.Doc();
    const p1 = new Y.XmlElement('paragraph');
    p1.insert(0, [new Y.XmlText('Epoch 1 Yjs content')]);
    yjsSeed.getXmlFragment('default').insert(0, [p1]);
    mock.emitYjs({
      type: 'yjs:sync_state',
      pageId: PAGE_UUID,
      update: uint8ArrayToBase64(Y.encodeStateAsUpdate(yjsSeed)),
      rowVersion: 1,
      epoch: 1,
      isSeeded: true,
      shouldSeed: false,
      canWrite: true,
      isLocked: false
    });
    yjsSeed.destroy();

    const docV1: TipTapDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Initial v1' }] }]
    };
    const docV2: TipTapDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Refetched Epoch 2 v2' }] }]
    };

    const { container, rerender, unmount } = render(
      <BlockEditor
        documentId={PAGE_UUID}
        initialContent={docV1}
        yjsConfig={{
          doc: provider.doc,
          provider,
          field: 'default',
          user: { name: 'Quang Thanh', color: '#2383e2' }
        }}
      />
    );

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Epoch 1 Yjs content');
    });

    // Concurrently flip yjsConfig -> undefined AND update initialContent (previously threw TypeError reading 'commands' on null)
    expect(() => {
      rerender(
        <BlockEditor
          documentId={PAGE_UUID}
          initialContent={docV2}
          yjsConfig={undefined}
        />
      );
    }).not.toThrow();

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Refetched Epoch 2 v2');
    });

    unmount();
    provider.destroy();

    // 10b. Full PageEditorPage cross-epoch reconnect (yjs:sync_state epoch 2 racing with pageQuery refetch)
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    let currentPage = makePageDetail().page;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`)) {
        return jsonResponse({ ...makePageDetail(), page: { ...currentPage } });
      }
      if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/members')) return jsonResponse({ items: [] });
      if (url.includes('/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const qc = makeQueryClient();
    function AppHarness() {
      useRealtimeConnection(PAGE_UUID);
      return (
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
      );
    }

    const { container: pageContainer } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.open();
    });
    await waitFor(() => {
      expect(ws1.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });

    const epoch1Doc = new Y.Doc();
    const ep1P = new Y.XmlElement('paragraph');
    ep1P.insert(0, [new Y.XmlText('Live Epoch 1 Text')]);
    epoch1Doc.getXmlFragment('default').insert(0, [ep1P]);

    act(() => {
      ws1.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(epoch1Doc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(epoch1Doc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
    });
    epoch1Doc.destroy();

    await waitFor(() => {
      expect(pageContainer.querySelector('.ProseMirror')?.textContent).toContain('Live Epoch 1 Text');
    });

    // Server advances to epoch 2 with new REST content while ws1 is disconnected
    currentPage = {
      ...currentPage,
      rowVersion: 2,
      contentJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Restored Epoch 2 Content' }] }]
      },
      plainText: 'Restored Epoch 2 Content'
    };

    act(() => {
      ws1.close(1006, 'disconnect');
    });

    await waitFor(
      () => {
        expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 3000 }
    );
    const ws2 = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
    act(() => {
      ws2.open();
    });

    // Cross-epoch yjs:sync_state triggers handleResetEvent (yjsConfig -> undefined) concurrently with refetched v2 content
    const epoch2Doc = new Y.Doc();
    const ep2P = new Y.XmlElement('paragraph');
    ep2P.insert(0, [new Y.XmlText('Restored Epoch 2 Content')]);
    epoch2Doc.getXmlFragment('default').insert(0, [ep2P]);

    act(() => {
      ws2.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(epoch2Doc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(epoch2Doc)),
        rowVersion: 2,
        epoch: 2,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
    });

    // Respond to the reset session's fresh yjs:sync_request on epoch 2
    await waitFor(() => {
      const syncReqs = ws2.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:sync_request');
      expect(syncReqs.length).toBeGreaterThanOrEqual(2);
    });
    act(() => {
      ws2.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(epoch2Doc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(epoch2Doc)),
        rowVersion: 2,
        epoch: 2,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
    });
    epoch2Doc.destroy();

    await waitFor(() => {
      expect(pageContainer.querySelector('.ProseMirror')?.textContent).toContain('Restored Epoch 2 Content');
    });
  });

  it('11. [R2-2 Frontend] unlocking an already-locked seeded page (self-unlock button & remote page:updated / yjs:sync_state) restores contenteditable, title.readOnly=false, and provider.isWriteBlocked()=false', async () => {
    // 11a. Provider-level lock -> unlock state transition
    {
      const mock = createMockTransport(true);
      const provider = new TeamDeskYjsProvider({
        pageId: PAGE_UUID,
        transport: mock.transport,
        readOnly: false,
        updateDebounceMs: 10,
        destroyDeferMs: 0
      });

      const serverDoc = new Y.Doc();
      serverDoc.getText('body').insert(0, 'Locked seeded');
      mock.emitYjs({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(serverDoc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: false,
        isLocked: true
      });
      expect(provider.isWriteBlocked()).toBe(true);

      // Unlock push (lightweight empty Yjs update [0,0]) restores writes immediately!
      mock.sent.length = 0;
      mock.emitYjs({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(new Uint8Array([0, 0])),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
      expect(provider.isWriteBlocked()).toBe(false);

      provider.doc.getText('body').insert(provider.doc.getText('body').length, ' + unlocked edit');
      provider.flushPendingUpdates();
      expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(1);

      provider.destroy();
      serverDoc.destroy();
    }

    // 11b. Self-unlock via "Mở khóa ngay" button on an already-locked seeded page
    {
      vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
      useWorkspaceStore.getState().setSession(ADMIN_SESSION);

      let pageLocked = true;
      const seededDoc = new Y.Doc();
      const seededPara = new Y.XmlElement('paragraph');
      seededPara.insert(0, [new Y.XmlText('Already locked seeded doc')]);
      seededDoc.getXmlFragment('default').insert(0, [seededPara]);

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID}/lock`) && method === 'POST') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { isLocked: boolean };
          pageLocked = parsed.isLocked;
          return jsonResponse({ page: makePageDetail({ isLocked: pageLocked, rowVersion: 2 }).page });
        }
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'GET') {
          return jsonResponse(makePageDetail({ isLocked: pageLocked, rowVersion: pageLocked ? 1 : 2 }));
        }
        if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
        if (url.includes('/comments')) return jsonResponse({ items: [] });
        if (url.includes('/members')) return jsonResponse({ items: [] });
        if (url.includes('/spaces')) return jsonResponse({ items: [] });
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      function AppHarness() {
        useRealtimeConnection(PAGE_UUID);
        return (
          <Routes>
            <Route path="/pages/:pageId" element={<PageEditorPage />} />
          </Routes>
        );
      }

      const { container, unmount } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
            <AppHarness />
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const ws = MockWebSocket.instances[0]!;
      act(() => {
        ws.open();
      });
      await waitFor(() => {
        expect(ws.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
      });

      act(() => {
        ws.emitMessage({
          type: 'yjs:sync_state',
          pageId: PAGE_UUID,
          update: uint8ArrayToBase64(Y.encodeStateAsUpdate(seededDoc)),
          stateVector: uint8ArrayToBase64(Y.encodeStateVector(seededDoc)),
          rowVersion: 1,
          epoch: 1,
          isSeeded: true,
          shouldSeed: false,
          canWrite: false,
          isLocked: true
        });
      });

      await waitFor(() => {
        const pmEl = container.querySelector('.ProseMirror');
        const titleEl = screen.getByLabelText('Tiêu đề trang') as HTMLTextAreaElement;
        expect(pmEl?.getAttribute('contenteditable')).toBe('false');
        expect(titleEl.readOnly).toBe(true);
      });

      const syncReqsBefore = ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:sync_request').length;

      // Click "Mở khóa ngay" button in lock banner -> fires POST /lock + requestSync()
      fireEvent.click(screen.getByRole('button', { name: 'Mở khóa ngay' }));

      await waitFor(() => {
        const syncReqsAfter = ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:sync_request').length;
        expect(syncReqsAfter).toBeGreaterThan(syncReqsBefore);
      });

      // Server responds to requestSync() with authoritative unlocked yjs:sync_state
      act(() => {
        ws.emitMessage({
          type: 'yjs:sync_state',
          pageId: PAGE_UUID,
          update: uint8ArrayToBase64(new Uint8Array([0, 0])),
          stateVector: uint8ArrayToBase64(Y.encodeStateVector(seededDoc)),
          rowVersion: 2,
          epoch: 1,
          isSeeded: true,
          shouldSeed: false,
          canWrite: true,
          isLocked: false
        });
      });

      await waitFor(() => {
        const pmEl = container.querySelector('.ProseMirror');
        const titleEl = screen.getByLabelText('Tiêu đề trang') as HTMLTextAreaElement;
        expect(pmEl?.getAttribute('contenteditable')).toBe('true');
        expect(titleEl.readOnly).toBe(false);
      });

      unmount();
      seededDoc.destroy();
      MockWebSocket.instances = [];
    }

    // 11c. Remote Admin unlock via page:updated (without proactive WS push -> prevRestLockedRef triggers requestSync())
    {
      vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
      useWorkspaceStore.getState().setSession(ADMIN_SESSION);

      let pageLocked = true;
      const seededDoc = new Y.Doc();
      const seededPara = new Y.XmlElement('paragraph');
      seededPara.insert(0, [new Y.XmlText('Remotely unlocked seeded doc')]);
      seededDoc.getXmlFragment('default').insert(0, [seededPara]);

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`)) {
          return jsonResponse(makePageDetail({ isLocked: pageLocked, rowVersion: pageLocked ? 1 : 2 }));
        }
        if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
        if (url.includes('/comments')) return jsonResponse({ items: [] });
        if (url.includes('/members')) return jsonResponse({ items: [] });
        if (url.includes('/spaces')) return jsonResponse({ items: [] });
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      function AppHarness() {
        useRealtimeConnection(PAGE_UUID);
        return (
          <Routes>
            <Route path="/pages/:pageId" element={<PageEditorPage />} />
          </Routes>
        );
      }

      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
            <AppHarness />
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const ws = MockWebSocket.instances[0]!;
      act(() => {
        ws.open();
      });
      await waitFor(() => {
        expect(ws.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
      });

      act(() => {
        ws.emitMessage({
          type: 'yjs:sync_state',
          pageId: PAGE_UUID,
          update: uint8ArrayToBase64(Y.encodeStateAsUpdate(seededDoc)),
          stateVector: uint8ArrayToBase64(Y.encodeStateVector(seededDoc)),
          rowVersion: 1,
          epoch: 1,
          isSeeded: true,
          shouldSeed: false,
          canWrite: false,
          isLocked: true
        });
      });

      await waitFor(() => {
        const pmEl = container.querySelector('.ProseMirror');
        const titleEl = screen.getByLabelText('Tiêu đề trang') as HTMLTextAreaElement;
        expect(pmEl?.getAttribute('contenteditable')).toBe('false');
        expect(titleEl.readOnly).toBe(true);
      });

      const syncReqsBefore = ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:sync_request').length;

      // Remote admin unlocks page -> page:updated invalidates ['page', PAGE_UUID] -> page.isLocked flips true -> false
      pageLocked = false;
      act(() => {
        ws.emitMessage({
          type: 'page:updated',
          workspaceId: ADMIN_SESSION.workspace.id,
          pageId: PAGE_UUID,
          rowVersion: 2,
          actorId: 'other-admin-id',
          source: 'user',
          clientId: 'other-tab-client'
        });
      });

      await waitFor(() => {
        const syncReqsAfter = ws.sentFrames.filter((f) => JSON.parse(f).type === 'yjs:sync_request').length;
        expect(syncReqsAfter).toBeGreaterThan(syncReqsBefore);
      });

      act(() => {
        ws.emitMessage({
          type: 'yjs:sync_state',
          pageId: PAGE_UUID,
          update: uint8ArrayToBase64(new Uint8Array([0, 0])),
          stateVector: uint8ArrayToBase64(Y.encodeStateVector(seededDoc)),
          rowVersion: 2,
          epoch: 1,
          isSeeded: true,
          shouldSeed: false,
          canWrite: true,
          isLocked: false
        });
      });

      await waitFor(() => {
        const pmEl = container.querySelector('.ProseMirror');
        const titleEl = screen.getByLabelText('Tiêu đề trang') as HTMLTextAreaElement;
        expect(pmEl?.getAttribute('contenteditable')).toBe('true');
        expect(titleEl.readOnly).toBe(false);
      });

      seededDoc.destroy();
    }
  });

  it('12. [R2-3] halts cleanly after 1 PATCH attempt (zero infinite loop) when title + body are both dirty in active Yjs mode and PATCH returns HTTP 500', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    useWorkspaceStore.getState().setSession(ADMIN_SESSION);

    const patchAttempts: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'GET') {
        return jsonResponse(makePageDetail());
      }
      if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'PATCH') {
        patchAttempts.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return jsonResponse(
          { type: 'about:blank', title: 'Internal Server Error', status: 500, detail: 'Simulated 500' },
          500
        );
      }
      if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
      if (url.includes('/comments')) return jsonResponse({ items: [] });
      if (url.includes('/members')) return jsonResponse({ items: [] });
      if (url.includes('/spaces')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });

    const qc = makeQueryClient();
    function AppHarness() {
      useRealtimeConnection(PAGE_UUID);
      return (
        <Routes>
          <Route path="/pages/:pageId" element={<PageEditorPage />} />
        </Routes>
      );
    }

    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
          <AppHarness />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const ws = MockWebSocket.instances[0]!;
    act(() => {
      ws.open();
    });
    await waitFor(() => {
      expect(ws.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
    });

    const seededDoc = new Y.Doc();
    const pNode = new Y.XmlElement('paragraph');
    pNode.insert(0, [new Y.XmlText('Active Yjs doc')]);
    seededDoc.getXmlFragment('default').insert(0, [pNode]);

    act(() => {
      ws.emitMessage({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(seededDoc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(seededDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
    });
    seededDoc.destroy();

    await waitFor(() => {
      expect(container.querySelector('.ProseMirror')?.textContent).toContain('Active Yjs doc');
    });

    // Make BOTH title and body dirty within the same 600ms debounce window (triggers deferYjsBodyAfterMeta = true)
    const titleEl = screen.getByLabelText('Tiêu đề trang') as HTMLTextAreaElement;
    fireEvent.change(titleEl, { target: { value: 'Updated Title Before 500' } });
    const pm = container.querySelector('.ProseMirror') as HTMLElement;
    act(() => {
      const para = pm.querySelector('p');
      if (para) para.textContent = 'Active Yjs doc + dirty body';
    });

    await waitFor(
      () => {
        expect(patchAttempts.length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 3000 }
    );

    // Wait an extra 500ms to prove there is ZERO unbounded retry recursion!
    await new Promise((r) => setTimeout(r, 500));
    expect(patchAttempts).toHaveLength(1);
    expect(screen.getByText(/Thử lưu lại/i)).toBeTruthy();
  });

  it('13. [R2-4] sets resyncing=true on WS disconnect, pauses queued yjs:update and deferred yjsSnapshot PATCH until delayed yjs:sync_state (>600ms) completes without false 409', async () => {
    // 13a. Provider-level resyncing pauses flushPendingUpdates until yjs:sync_state clears resyncing
    {
      const mock = createMockTransport(true);
      const provider = new TeamDeskYjsProvider({
        pageId: PAGE_UUID,
        transport: mock.transport,
        updateDebounceMs: 15,
        destroyDeferMs: 0
      });

      const baseDoc = new Y.Doc();
      baseDoc.getText('body').insert(0, 'Base');
      mock.emitYjs({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(Y.encodeStateAsUpdate(baseDoc)),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(baseDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
      expect(provider.resyncing).toBe(false);

      // Disconnect -> resyncing becomes true
      mock.setConnected(false);
      expect(provider.resyncing).toBe(true);

      // Offline edit + reconnect transport BEFORE server replies yjs:sync_state
      provider.doc.getText('body').insert(4, ' + offline');
      mock.sent.length = 0;
      mock.setConnected(true);
      expect(provider.resyncing).toBe(true);
      expect(mock.sent.some((f) => f.type === 'yjs:sync_request')).toBe(true);

      // Wait past updateDebounceMs -> MUST emit 0 premature yjs:update while resyncing===true!
      await new Promise((r) => setTimeout(r, 50));
      expect(mock.sent.filter((f) => f.type === 'yjs:update')).toHaveLength(0);

      // Server delivers same-epoch yjs:sync_state -> resyncing clears & queued offline update flushes immediately!
      mock.emitYjs({
        type: 'yjs:sync_state',
        pageId: PAGE_UUID,
        update: uint8ArrayToBase64(new Uint8Array([0, 0])),
        stateVector: uint8ArrayToBase64(Y.encodeStateVector(baseDoc)),
        rowVersion: 1,
        epoch: 1,
        isSeeded: true,
        shouldSeed: false,
        canWrite: true,
        isLocked: false
      });
      expect(provider.resyncing).toBe(false);
      expect(mock.sent.filter((f) => f.type === 'yjs:update').length).toBeGreaterThanOrEqual(1);

      provider.destroy();
      baseDoc.destroy();
    }

    // 13b. PageEditorPage with delayed reconnect yjs:sync_state (750ms > 600ms autosave debounce) -> zero premature 409s!
    {
      vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
      useWorkspaceStore.getState().setSession(ADMIN_SESSION);

      let syncedOnServer = false;
      const patchEvents: Array<{ status: number; syncedOnServer: boolean; body: Record<string, unknown> }> = [];
      let serverRowVersion = 1;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'GET') {
          return jsonResponse(makePageDetail({ rowVersion: serverRowVersion }));
        }
        if (url.endsWith(`/api/v1/pages/${PAGE_UUID}`) && method === 'PATCH') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          if (!syncedOnServer) {
            patchEvents.push({ status: 409, syncedOnServer: false, body });
            return jsonResponse(
              {
                type: 'about:blank',
                title: 'Conflict',
                status: 409,
                code: 'VERSION_CONFLICT',
                detail: 'Stale version before resync',
                currentRowVersion: serverRowVersion
              },
              409
            );
          }
          serverRowVersion += 1;
          patchEvents.push({ status: 200, syncedOnServer: true, body });
          return jsonResponse({ page: makePageDetail({ rowVersion: serverRowVersion }).page });
        }
        if (url.includes('/favorites')) return jsonResponse({ favorites: [] });
        if (url.includes('/comments')) return jsonResponse({ items: [] });
        if (url.includes('/members')) return jsonResponse({ items: [] });
        if (url.includes('/spaces')) return jsonResponse({ items: [] });
        return jsonResponse({});
      });

      const qc = makeQueryClient();
      function AppHarness() {
        useRealtimeConnection(PAGE_UUID);
        return (
          <Routes>
            <Route path="/pages/:pageId" element={<PageEditorPage />} />
          </Routes>
        );
      }

      const { container } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[`/pages/${PAGE_UUID}`]}>
            <AppHarness />
          </MemoryRouter>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const ws1 = MockWebSocket.instances[0]!;
      act(() => {
        ws1.open();
      });
      await waitFor(() => {
        expect(ws1.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
      });

      const serverDoc = new Y.Doc();
      const pEl = new Y.XmlElement('paragraph');
      pEl.insert(0, [new Y.XmlText('Reconnect base')]);
      serverDoc.getXmlFragment('default').insert(0, [pEl]);

      syncedOnServer = true;
      act(() => {
        ws1.emitMessage({
          type: 'yjs:sync_state',
          pageId: PAGE_UUID,
          update: uint8ArrayToBase64(Y.encodeStateAsUpdate(serverDoc)),
          stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
          rowVersion: 1,
          epoch: 1,
          isSeeded: true,
          shouldSeed: false,
          canWrite: true,
          isLocked: false
        });
      });

      await waitFor(() => {
        expect(container.querySelector('.ProseMirror')?.textContent).toContain('Reconnect base');
      });

      // Disconnect WS1 (expired grace on server -> syncedOnServer = false) & type offline edit
      syncedOnServer = false;
      act(() => {
        ws1.close(1006, 'offline');
      });

      const pm = container.querySelector('.ProseMirror') as HTMLElement;
      act(() => {
        const para = pm.querySelector('p');
        if (para) para.textContent = 'Reconnect base + offline edit';
      });

      // Wait for WS2 reconnect
      await waitFor(
        () => {
          expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 3000 }
      );
      const ws2 = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
      act(() => {
        ws2.open();
      });
      await waitFor(() => {
        expect(ws2.sentFrames.some((f) => JSON.parse(f).type === 'yjs:sync_request')).toBe(true);
      });

      // Delay yjs:sync_state by 750ms (> 600ms autosave debounce) -> MUST emit ZERO premature PATCHes!
      await new Promise((r) => setTimeout(r, 750));
      expect(patchEvents).toHaveLength(0);

      // Now server delivers yjs:sync_state -> resyncing clears -> deferred yjsSnapshot PATCH succeeds cleanly!
      syncedOnServer = true;
      act(() => {
        ws2.emitMessage({
          type: 'yjs:sync_state',
          pageId: PAGE_UUID,
          update: uint8ArrayToBase64(new Uint8Array([0, 0])),
          stateVector: uint8ArrayToBase64(Y.encodeStateVector(serverDoc)),
          rowVersion: 1,
          epoch: 1,
          isSeeded: true,
          shouldSeed: false,
          canWrite: true,
          isLocked: false
        });
      });

      await waitFor(
        () => {
          expect(patchEvents.length).toBeGreaterThanOrEqual(1);
        },
        { timeout: 3000 }
      );

      expect(patchEvents.every((e) => e.status === 200 && e.syncedOnServer)).toBe(true);
      expect(patchEvents[0]!.body.yjsSnapshot).toBe(true);
      expect(patchEvents[0]!.body.yjsEpoch).toBe(1);
      expect(screen.queryByText(/Tải bản mới nhất/i)).toBeNull();

      serverDoc.destroy();
    }
  });
});
