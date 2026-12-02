/**
 * Strips the internal binary Yjs CRDT column (`pages.ydoc`, PostgreSQL BYTEA / Node Buffer)
 * from public REST and Agent JSON page responses so binary bytes never leak or bloat JSON.
 */
export function stripPageYdoc<T extends { ydoc?: unknown }>(page: T): Omit<T, 'ydoc'> {
  const { ydoc: _ydoc, ...rest } = page;
  return rest;
}
