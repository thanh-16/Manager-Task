import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates
} from 'y-protocols/awareness';
import * as Y from 'yjs';
import {
  YJS_AWARENESS_MAX_BYTES,
  YJS_BASE64_MAX_LENGTH,
  YJS_STATE_VECTOR_MAX_BYTES,
  YJS_UPDATE_MAX_BYTES,
  type YjsResetMessage
} from '@teamdesk/shared';
import { getTabClientId } from './api';
import {
  realtimeTransport,
  type RealtimeTransport,
  type WsServerYjsEvent
} from '../hooks/useRealtime';

export const REMOTE_ORIGIN = Symbol('teamdesk-yjs-remote');
export const SEED_ORIGIN = Symbol('teamdesk-yjs-seed');

// Strict 6-digit #rrggbb hex palette (required by @tiptap/extension-collaboration-caret & WCAG-AA white-text contrast)
export const COLLABORATOR_COLORS = [
  '#2383e2',
  '#c2410c',
  '#1b7f4d',
  '#6f42c1',
  '#be185d',
  '#0f766e',
  '#b45309',
  '#4338ca'
] as const;

export function getCollaboratorColor(userId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < userId.length; i += 1) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = Math.abs(hash) % COLLABORATOR_COLORS.length;
  return COLLABORATOR_COLORS[index]!;
}

const BASE64_CHUNK_SIZE = 8192;

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_SIZE, bytes.byteLength));
    let chunkStr = '';
    for (let i = 0; i < chunk.length; i += 1) {
      chunkStr += String.fromCharCode(chunk[i]!);
    }
    binary += chunkStr;
  }
  return btoa(binary);
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export interface TeamDeskYjsProviderState {
  synced: boolean;
  resyncing: boolean;
  epoch: number | null;
  isSeeded: boolean;
  shouldSeed: boolean;
  canWrite: boolean;
  isLocked: boolean;
  syncedRowVersion: number;
}

export interface TeamDeskYjsProviderOptions {
  pageId: string;
  transport?: RealtimeTransport;
  readOnly?: boolean;
  updateDebounceMs?: number;
  awarenessThrottleMs?: number;
  destroyDeferMs?: number;
  onStateChange?: (state: TeamDeskYjsProviderState) => void;
  onReset?: (event: YjsResetMessage) => void;
}

export class TeamDeskYjsProvider {
  public readonly doc: Y.Doc;
  public readonly awareness: Awareness;
  public readonly pageId: string;

  private readonly transport: RealtimeTransport;
  private readonly updateDebounceMs: number;
  private readonly awarenessThrottleMs: number;
  private readonly destroyDeferMs: number;
  private readonly onStateChange?: (state: TeamDeskYjsProviderState) => void;
  private readonly onReset?: (event: YjsResetMessage) => void;

  private readOnly: boolean;
  private destroyed = false;
  private seedingInProgress = false;

  private state: TeamDeskYjsProviderState = {
    synced: false,
    resyncing: false,
    epoch: null,
    isSeeded: false,
    shouldSeed: false,
    canWrite: false,
    isLocked: false,
    syncedRowVersion: 1
  };

  private pendingUpdates: Uint8Array[] = [];
  private pendingAwarenessClients = new Set<number>();
  private updateTimer: number | null = null;
  private awarenessTimer: number | null = null;
  private destroyTimer: number | null = null;

  private readonly unsubYjs: () => void;
  private readonly unsubConn: () => void;

  constructor(options: TeamDeskYjsProviderOptions) {
    this.pageId = options.pageId;
    this.transport = options.transport ?? realtimeTransport;
    this.readOnly = Boolean(options.readOnly);
    this.updateDebounceMs = options.updateDebounceMs ?? 30;
    this.awarenessThrottleMs = options.awarenessThrottleMs ?? 50;
    this.destroyDeferMs = options.destroyDeferMs ?? 25;
    this.onStateChange = options.onStateChange;
    this.onReset = options.onReset;

    this.doc = new Y.Doc();
    this.awareness = new Awareness(this.doc);

    this.doc.on('update', this.handleDocUpdate);
    this.awareness.on('update', this.handleAwarenessUpdate);

    this.unsubYjs = this.transport.subscribeYjs(this.pageId, this.handleServerEvent);
    this.unsubConn = this.transport.subscribeConnection(this.handleConnectionChange);

    if (this.transport.isConnected()) {
      this.requestSync();
    }
  }

  public getState(): TeamDeskYjsProviderState {
    return { ...this.state };
  }

  public get epoch(): number | null {
    return this.state.epoch;
  }

  public get synced(): boolean {
    return this.state.synced;
  }

  public get resyncing(): boolean {
    return this.state.resyncing;
  }

  public get isSeeded(): boolean {
    return this.state.isSeeded;
  }

  public get shouldSeed(): boolean {
    return this.state.shouldSeed;
  }

  public get syncedRowVersion(): number {
    return this.state.syncedRowVersion;
  }

  public isWriteBlocked(): boolean {
    return this.readOnly || (this.state.synced && (!this.state.canWrite || this.state.isLocked));
  }

  public setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
    if (readOnly) {
      if (this.updateTimer !== null) {
        window.clearTimeout(this.updateTimer);
        this.updateTimer = null;
      }
      this.pendingUpdates = [];
    }
  }

  public ensureSeededFragment(field = 'default'): void {
    if (this.destroyed || this.isWriteBlocked()) return;
    const fragment = this.doc.getXmlFragment(field);
    if (fragment.length === 0) {
      this.doc.transact(() => {
        if (fragment.length === 0) {
          fragment.insert(0, [new Y.XmlElement('paragraph')]);
        }
      }, SEED_ORIGIN);
    }
  }

  public runSeedTransaction(fn: () => void): void {
    if (this.destroyed || this.isWriteBlocked()) return;
    this.seedingInProgress = true;
    try {
      fn();
    } finally {
      this.seedingInProgress = false;
    }
    this.flushPendingUpdates({ isSeed: true });
    if (!this.state.isSeeded) {
      this.state = {
        ...this.state,
        isSeeded: true,
        shouldSeed: false
      };
      this.emitState();
    }
  }

  public flushPendingUpdates(options?: { isSeed?: boolean }): void {
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    if (this.destroyed || this.isWriteBlocked() || this.pendingUpdates.length === 0) {
      return;
    }
    if (!this.state.synced || this.state.resyncing || this.state.epoch === null || !this.transport.isConnected()) {
      return;
    }

    const merged =
      this.pendingUpdates.length === 1
        ? this.pendingUpdates[0]!
        : Y.mergeUpdates(this.pendingUpdates);
    this.pendingUpdates = [];

    if (merged.byteLength === 0 || merged.byteLength > YJS_UPDATE_MAX_BYTES) {
      return;
    }

    const encoded = uint8ArrayToBase64(merged);
    if (!encoded || encoded.length > YJS_BASE64_MAX_LENGTH) {
      return;
    }

    this.transport.send({
      type: 'yjs:update',
      pageId: this.pageId,
      update: encoded,
      epoch: this.state.epoch,
      ...(options?.isSeed ? { isSeed: true } : {}),
      clientId: getTabClientId()
    });
  }

  public requestSync(): void {
    if (this.destroyed || !this.transport.isConnected()) return;
    this.transport.ensurePageJoined(this.pageId);

    let stateVector: string | undefined;
    if (this.state.synced) {
      try {
        const sv = Y.encodeStateVector(this.doc);
        if (sv.byteLength > 0 && sv.byteLength <= YJS_STATE_VECTOR_MAX_BYTES) {
          stateVector = uint8ArrayToBase64(sv);
        }
      } catch {
        // Fall back to full sync request
      }
    }

    this.transport.send({
      type: 'yjs:sync_request',
      pageId: this.pageId,
      ...(stateVector ? { stateVector } : {}),
      clientId: getTabClientId()
    });
  }

  public destroy(): void {
    if (this.destroyed) return;

    if (!this.isWriteBlocked() && this.state.synced && !this.state.resyncing && this.pendingUpdates.length > 0) {
      this.flushPendingUpdates();
    }

    if (
      this.state.synced &&
      this.state.epoch !== null &&
      this.transport.isConnected() &&
      this.awareness.getLocalState() !== null
    ) {
      try {
        removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
      } catch {
        // Ignore teardown errors
      }
    }

    if (this.transport.isConnected()) {
      this.transport.send({
        type: 'yjs:leave',
        pageId: this.pageId
      });
    }

    this.destroyed = true;
    this.state = {
      ...this.state,
      resyncing: false
    };

    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    if (this.awarenessTimer !== null) {
      window.clearTimeout(this.awarenessTimer);
      this.awarenessTimer = null;
    }

    this.pendingUpdates = [];
    this.pendingAwarenessClients.clear();

    this.doc.off('update', this.handleDocUpdate);
    this.awareness.off('update', this.handleAwarenessUpdate);
    this.unsubYjs();
    this.unsubConn();

    const finishDestroy = () => {
      this.destroyTimer = null;
      try {
        this.awareness.destroy();
      } catch {
        // Ignore teardown errors
      }
      try {
        this.doc.destroy();
      } catch {
        // Ignore teardown errors
      }
    };

    if (this.destroyDeferMs <= 0) {
      finishDestroy();
    } else {
      // Defer doc.destroy() past TipTap's 1ms scheduleDestroy() so plugins unregister without pageerror
      this.destroyTimer = window.setTimeout(finishDestroy, this.destroyDeferMs);
    }
  }

  private emitState(): void {
    this.onStateChange?.(this.getState());
  }

  private clearRemoteAwareness(): void {
    const remoteIds = [...this.awareness.getStates().keys()].filter(
      (id) => id !== this.doc.clientID
    );
    if (remoteIds.length > 0) {
      try {
        removeAwarenessStates(this.awareness, remoteIds, REMOTE_ORIGIN);
      } catch {
        // ignore
      }
    }
  }

  private readonly handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.destroyed || origin === REMOTE_ORIGIN || this.isWriteBlocked()) {
      return;
    }
    if (update.byteLength === 0) return;

    this.pendingUpdates.push(update);

    if (origin === SEED_ORIGIN) {
      this.flushPendingUpdates({ isSeed: true });
      return;
    }
    if (this.seedingInProgress) {
      return;
    }

    if (this.updateTimer === null) {
      this.updateTimer = window.setTimeout(() => {
        this.updateTimer = null;
        this.flushPendingUpdates();
      }, this.updateDebounceMs);
    }
  };

  private readonly handleAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ): void => {
    if (this.destroyed || origin === REMOTE_ORIGIN) {
      return;
    }

    const localClientId = this.doc.clientID;
    const changed = [...changes.added, ...changes.updated, ...changes.removed].filter(
      (id) => id === localClientId
    );
    if (changed.length === 0) return;

    for (const clientId of changed) {
      this.pendingAwarenessClients.add(clientId);
    }

    if (changes.removed.includes(localClientId)) {
      this.flushAwareness();
      return;
    }

    if (this.awarenessTimer === null) {
      this.awarenessTimer = window.setTimeout(() => {
        this.awarenessTimer = null;
        this.flushAwareness();
      }, this.awarenessThrottleMs);
    }
  };

  private flushAwareness(): void {
    if (this.awarenessTimer !== null) {
      window.clearTimeout(this.awarenessTimer);
      this.awarenessTimer = null;
    }
    if (this.destroyed || this.pendingAwarenessClients.size === 0) return;
    if (!this.state.synced || this.state.resyncing || this.state.epoch === null || !this.transport.isConnected()) {
      return;
    }

    const ids = [...this.pendingAwarenessClients].filter((id) => this.awareness.meta.has(id));
    this.pendingAwarenessClients.clear();
    if (ids.length === 0) return;

    try {
      const bytes = encodeAwarenessUpdate(this.awareness, ids);
      if (bytes.byteLength === 0 || bytes.byteLength > YJS_AWARENESS_MAX_BYTES) {
        return;
      }
      const encoded = uint8ArrayToBase64(bytes);
      this.transport.send({
        type: 'yjs:awareness',
        pageId: this.pageId,
        update: encoded,
        epoch: this.state.epoch,
        clientId: getTabClientId()
      });
    } catch {
      // Ignore encoding failures
    }
  }

  private readonly handleConnectionChange = (connected: boolean): void => {
    if (this.destroyed) return;
    if (!connected) {
      if (this.awarenessTimer !== null) {
        window.clearTimeout(this.awarenessTimer);
        this.awarenessTimer = null;
      }
      this.clearRemoteAwareness();
      if (this.state.synced && !this.state.resyncing) {
        this.state = {
          ...this.state,
          resyncing: true
        };
        this.emitState();
      }
      return;
    }
    this.requestSync();
  };

  private readonly handleServerEvent = (event: WsServerYjsEvent): void => {
    if (this.destroyed || event.pageId !== this.pageId) return;

    if (event.type === 'yjs:sync_state') {
      // If server reset while we were disconnected, trigger full reset instead of merging across epochs
      if (
        this.state.synced &&
        this.state.epoch !== null &&
        event.epoch !== undefined &&
        event.epoch !== this.state.epoch
      ) {
        this.handleResetEvent({
          type: 'yjs:reset',
          pageId: this.pageId,
          rowVersion: event.rowVersion,
          epoch: event.epoch,
          reason: 'stale_epoch'
        });
        return;
      }

      const wasSynced = this.state.synced;

      try {
        const updateBytes = base64ToUint8Array(event.update);
        if (updateBytes.byteLength > 0) {
          Y.applyUpdate(this.doc, updateBytes, REMOTE_ORIGIN);
        }
      } catch {
        // Ignore malformed update safely
      }

      if (event.awarenessUpdate) {
        try {
          const awBytes = base64ToUint8Array(event.awarenessUpdate);
          if (awBytes.byteLength > 0) {
            applyAwarenessUpdate(this.awareness, awBytes, REMOTE_ORIGIN);
          }
        } catch {
          // Ignore malformed awareness safely
        }
      }

      const nextEpoch = event.epoch ?? this.state.epoch ?? 1;
      const fragmentHasContent = this.doc.getXmlFragment('default').length > 0;
      const isSeeded = event.isSeeded ?? fragmentHasContent;
      const isLocked = Boolean(event.isLocked);
      const canWrite = event.canWrite ?? (!this.readOnly && !isLocked);

      this.state = {
        synced: true,
        resyncing: false,
        epoch: nextEpoch,
        isSeeded,
        shouldSeed: Boolean(event.shouldSeed),
        canWrite,
        isLocked,
        syncedRowVersion: wasSynced
          ? Math.max(this.state.syncedRowVersion, event.rowVersion)
          : event.rowVersion
      };
      this.emitState();

      // Clear queued writes immediately if server reports read-only/locked; otherwise flush offline catchup on same epoch
      if (this.isWriteBlocked()) {
        if (this.updateTimer !== null) {
          window.clearTimeout(this.updateTimer);
          this.updateTimer = null;
        }
        this.pendingUpdates = [];
      } else {
        if (wasSynced && event.stateVector) {
          try {
            const remoteSv = base64ToUint8Array(event.stateVector);
            const localDiff = Y.encodeStateAsUpdate(this.doc, remoteSv);
            if (localDiff.byteLength > 2) {
              this.pendingUpdates.push(localDiff);
            }
          } catch {
            // Ignore malformed server state vector
          }
        }

        if (this.pendingUpdates.length > 0) {
          this.flushPendingUpdates();
        }
      }

      if (this.awareness.getLocalState() !== null) {
        this.pendingAwarenessClients.add(this.doc.clientID);
        this.flushAwareness();
      }
      return;
    }

    if (event.type === 'yjs:update') {
      if (!this.state.synced || this.state.epoch === null) {
        return;
      }
      if (event.epoch !== undefined && event.epoch !== this.state.epoch) {
        return;
      }

      let appliedBytes = 0;
      try {
        const bytes = base64ToUint8Array(event.update);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(this.doc, bytes, REMOTE_ORIGIN);
          appliedBytes = bytes.byteLength;
        }
      } catch {
        return;
      }

      if (
        !this.state.isSeeded &&
        (this.doc.getXmlFragment('default').length > 0 || appliedBytes > 2)
      ) {
        this.state = {
          ...this.state,
          isSeeded: true,
          shouldSeed: false
        };
        this.emitState();
      }
      return;
    }

    if (event.type === 'yjs:awareness') {
      if (!this.state.synced || this.state.epoch === null) {
        return;
      }
      if (event.epoch !== undefined && event.epoch !== this.state.epoch) {
        return;
      }
      try {
        const bytes = base64ToUint8Array(event.update);
        if (bytes.byteLength > 0) {
          applyAwarenessUpdate(this.awareness, bytes, REMOTE_ORIGIN);
        }
      } catch {
        // Ignore malformed awareness payload safely
      }
      return;
    }

    if (event.type === 'yjs:reset') {
      this.handleResetEvent(event);
    }
  };

  private handleResetEvent(event: YjsResetMessage): void {
    if (this.updateTimer !== null) {
      window.clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    if (this.awarenessTimer !== null) {
      window.clearTimeout(this.awarenessTimer);
      this.awarenessTimer = null;
    }
    this.pendingUpdates = [];
    this.pendingAwarenessClients.clear();
    this.clearRemoteAwareness();

    this.state = {
      ...this.state,
      synced: false,
      resyncing: false,
      shouldSeed: false,
      isSeeded: false
    };
    this.emitState();
    this.onReset?.(event);
  }
}
