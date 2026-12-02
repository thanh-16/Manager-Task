/**
 * Deterministic Bidirectional Markdown <-> TipTap JSON Document Converter + Plain-Text Extractor.
 * Used identically on apps/api (Agent Push API & PostgreSQL search indexing) and apps/web (TipTap Editor).
 * Blocks unsafe javascript:/data: link schemes to prevent stored XSS.
 */

export interface TipTapMark {
  type: 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'underline' | 'textStyle' | 'highlight' | 'commentAnchor';
  attrs?: Record<string, unknown>;
}

export interface TipTapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
  marks?: TipTapMark[];
  text?: string;
}

export interface TipTapDoc {
  type: 'doc';
  content: TipTapNode[];
}

const SAFE_LINK_SCHEME_REGEX = /^(?:https?:\/\/|mailto:|\/|#)/i;
const UNSAFE_URL_CHARS_REGEX = /[\u0000-\u001f\u007f\u0080-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/;

export function isSafeLinkUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  if (UNSAFE_URL_CHARS_REGEX.test(url)) return false;
  const trimmed = url.trim();
  if (!trimmed || UNSAFE_URL_CHARS_REGEX.test(trimmed)) return false;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return false;
  return SAFE_LINK_SCHEME_REGEX.test(trimmed);
}

const SVG_PATH_REGEX = /\.(?:svg|svgz)[\s.]*(?:$|[/?#;])/i;
const PATH_TRAVERSAL_REGEX = /(?:^|[\\/])\.\.(?:[\\/?#;]|$)/;

function hasUnsafeImagePath(candidate: string): boolean {
  if (UNSAFE_URL_CHARS_REGEX.test(candidate)) return true;
  if (candidate.includes('\\')) return true;
  if (PATH_TRAVERSAL_REGEX.test(candidate)) return true;
  if (SVG_PATH_REGEX.test(candidate)) return true;
  return false;
}

export function isSafeImageUrl(url: string): boolean {
  if (!isSafeLinkUrl(url)) return false;
  const trimmed = url.trim();
  if (trimmed.length > 2048) return false;
  if (/[\s"'<>]/.test(trimmed)) return false;
  // Only allow http(s):// or single-slash relative path (blocks mailto:, #anchor, data:, javascript:, vbscript:, blob:, file:)
  if (!/^(?:https?:\/\/|\/)/i.test(trimmed)) return false;
  if (trimmed.includes('\\')) return false;

  const isRelative = trimmed.startsWith('/');
  const pathCandidates: string[] = [];

  if (isRelative) {
    const rawPath = trimmed.split(/[?#]/, 1)[0] ?? '';
    pathCandidates.push(trimmed, rawPath);
  } else {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return false;
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname.length === 0) {
      return false;
    }
    // Extract raw path before URL normalization so unnormalized `..` segments are caught
    const withoutOrigin = trimmed.replace(/^https?:\/\/[^/?#]+/i, '');
    const rawPath = withoutOrigin.split(/[?#]/, 1)[0] ?? '';
    pathCandidates.push(rawPath);
    if (parsed.pathname !== rawPath) {
      pathCandidates.push(parsed.pathname);
    }
  }

  for (const candidate of pathCandidates) {
    if (hasUnsafeImagePath(candidate)) return false;
    // Decode percent-encoding up to 5 passes; fail closed on malformed % sequences or >5 nested encoding layers
    let current = candidate;
    for (let pass = 0; pass <= 5; pass++) {
      if (!current.includes('%')) break;
      let decoded: string;
      try {
        decoded = decodeURIComponent(current);
      } catch {
        return false;
      }
      if (decoded === current) break;
      if (pass === 5) return false;
      if (hasUnsafeImagePath(decoded)) return false;
      if (isRelative && decoded.startsWith('//')) return false;
      current = decoded;
    }
  }

  return true;
}

export const ALLOWED_TEXT_COLORS = new Set<string>([
  // Semantic CSS tokens (adapt cleanly across light & dark mode)
  'var(--editor-text-gray)',
  'var(--editor-text-brown)',
  'var(--editor-text-orange)',
  'var(--editor-text-yellow)',
  'var(--editor-text-green)',
  'var(--editor-text-blue)',
  'var(--editor-text-purple)',
  'var(--editor-text-pink)',
  'var(--editor-text-red)',
  // Canonical Notion & TeamDesk hex colors
  '#787774',
  '#9f6b53',
  '#d9730d',
  '#cb912f',
  '#448361',
  '#337ea9',
  '#9065b0',
  '#c14c8a',
  '#d44c47',
  '#62605a',
  '#2383e2',
  '#1b7f4d',
  '#b26713',
  '#d9483b',
  '#6f42c1',
  // Safe named colors
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red'
]);

export const ALLOWED_HIGHLIGHT_COLORS = new Set<string>([
  // Semantic CSS tokens (adapt cleanly across light & dark mode)
  'var(--editor-highlight-gray)',
  'var(--editor-highlight-brown)',
  'var(--editor-highlight-orange)',
  'var(--editor-highlight-yellow)',
  'var(--editor-highlight-green)',
  'var(--editor-highlight-blue)',
  'var(--editor-highlight-purple)',
  'var(--editor-highlight-pink)',
  'var(--editor-highlight-red)',
  // Canonical Notion & classic highlight hex colors
  '#f1f1ef',
  '#f4eeee',
  '#fbecdd',
  '#fbf3db',
  '#edf3ec',
  '#e7f3f8',
  '#f6f3f9',
  '#faf1f5',
  '#fdebec',
  '#fef08a',
  // Safe named colors
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red'
]);

export const ALLOWED_CALLOUT_COLORS = new Set<string>([
  'default',
  'gray',
  'blue',
  'green',
  'yellow',
  'orange',
  'red',
  'purple',
  'pink',
  'brown'
]);

export const ALLOWED_BLOCK_BG_COLORS = new Set<string>([
  'gray',
  'blue',
  'green',
  'yellow',
  'orange',
  'red',
  'purple',
  'pink',
  'brown'
]);

export const ALLOWED_MENTION_TYPES = new Set<string>(['user', 'page', 'task', 'date']);
const ALLOWED_TABLE_ALIGNS = new Set<string>(['left', 'center', 'right']);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_MENTION_ID_REGEX = /^[a-zA-Z0-9._:-]{1,128}$/;
export const SAFE_COMMENT_ANCHOR_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const MAX_COMMENT_ANCHORS_PER_TEXT_NODE = 20;
const FORBIDDEN_COMMENT_ANCHOR_IDS = new Set([
  '__proto__',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
  'constructor',
  'prototype',
  'tostring',
  'tolocalestring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable'
]);
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isSafeCommentAnchorId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SAFE_COMMENT_ANCHOR_ID_REGEX.test(value) &&
    !FORBIDDEN_COMMENT_ANCHOR_IDS.has(value.toLowerCase())
  );
}

export function sanitizeCommentAnchorId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return isSafeCommentAnchorId(trimmed) ? trimmed : null;
}

export function sanitizeTextColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const norm = value.trim().toLowerCase();
  return ALLOWED_TEXT_COLORS.has(norm) ? norm : null;
}

export function sanitizeHighlightColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const norm = value.trim().toLowerCase();
  return ALLOWED_HIGHLIGHT_COLORS.has(norm) ? norm : null;
}

export function sanitizeCalloutColor(value: unknown): string {
  if (typeof value !== 'string') return 'default';
  const norm = value.trim().toLowerCase();
  if (ALLOWED_CALLOUT_COLORS.has(norm)) return norm;
  // Map legacy callout variant names cleanly if provided on callout node
  if (norm === 'note' || norm === 'info') return 'blue';
  if (norm === 'tip' || norm === 'success') return 'green';
  if (norm === 'important') return 'purple';
  if (norm === 'warning') return 'yellow';
  if (norm === 'caution' || norm === 'danger') return 'red';
  return 'default';
}

export function sanitizeBlockBgColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const norm = value.trim().toLowerCase();
  if (!norm || norm === 'default') return null;
  return ALLOWED_BLOCK_BG_COLORS.has(norm) ? norm : null;
}

function sanitizePlainAttrString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(new RegExp(UNSAFE_URL_CHARS_REGEX.source, 'g'), '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

function parseBoundedDimension(value: unknown, min: number, max: number): number | null {
  let num: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    num = value;
  } else if (typeof value === 'string' && /^\d{1,4}$/.test(value.trim())) {
    num = Number(value.trim());
  }
  if (num === null || !Number.isFinite(num) || num <= 0) return null;
  return Math.min(max, Math.max(min, Math.round(num)));
}

const ALLOWED_NODE_TYPES = new Set([
  'doc',
  'paragraph',
  'text',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'codeBlock',
  'blockquote',
  'horizontalRule',
  'hardBreak',
  // M2 additions:
  'details',
  'detailsSummary',
  'detailsContent',
  'callout',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
  'image',
  'mention',
  'linkedDatabase'
]);

const BLOCK_NODE_TYPES = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'codeBlock',
  'blockquote',
  'horizontalRule',
  'details',
  'callout',
  'table',
  'image',
  'linkedDatabase'
]);

// Table cells allow rich block content except nested tables or embedded databases
const TABLE_CELL_BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'codeBlock',
  'blockquote',
  'horizontalRule',
  'details',
  'callout',
  'image'
]);

const INLINE_NODE_TYPES = new Set(['text', 'hardBreak', 'mention']);

const ALLOWED_CHILDREN_BY_PARENT: Record<string, Set<string>> = {
  doc: BLOCK_NODE_TYPES,
  blockquote: BLOCK_NODE_TYPES,
  callout: BLOCK_NODE_TYPES,
  details: new Set(['detailsSummary', 'detailsContent']),
  detailsSummary: INLINE_NODE_TYPES,
  detailsContent: BLOCK_NODE_TYPES,
  table: new Set(['tableRow']),
  tableRow: new Set(['tableHeader', 'tableCell']),
  tableHeader: TABLE_CELL_BLOCK_TYPES,
  tableCell: TABLE_CELL_BLOCK_TYPES,
  listItem: BLOCK_NODE_TYPES,
  taskItem: BLOCK_NODE_TYPES,
  bulletList: new Set(['listItem']),
  orderedList: new Set(['listItem']),
  taskList: new Set(['taskItem']),
  paragraph: INLINE_NODE_TYPES,
  heading: INLINE_NODE_TYPES,
  codeBlock: new Set(['text'])
};

const ALLOWED_CALLOUT_VARIANTS = new Set(['note', 'tip', 'important', 'warning', 'caution']);
const MAX_SANITIZE_DEPTH = 32;
const MAX_SANITIZE_NODES = 10_000;
const MAX_INLINE_DEPTH = 8;
const MAX_LIST_DEPTH = 16;

function sanitizeMarks(rawMarks: unknown): TipTapMark[] | undefined {
  if (!Array.isArray(rawMarks)) return undefined;
  const clean: TipTapMark[] = [];
  const seenCommentAnchors = new Set<string>();
  for (const item of rawMarks) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const type = obj.type;
    if (type === 'bold' || type === 'italic' || type === 'strike' || type === 'code' || type === 'underline') {
      clean.push({ type });
    } else if (type === 'link') {
      const rawAttrs = obj.attrs as Record<string, unknown> | undefined;
      const rawHref = typeof rawAttrs?.href === 'string' ? rawAttrs.href : '';
      if (isSafeLinkUrl(rawHref)) {
        clean.push({
          type: 'link',
          attrs: { href: rawHref.trim(), target: '_blank', rel: 'noopener noreferrer' }
        });
      }
    } else if (type === 'textStyle') {
      const rawAttrs = obj.attrs as Record<string, unknown> | undefined;
      const color = sanitizeTextColor(rawAttrs?.color);
      if (color) {
        clean.push({ type: 'textStyle', attrs: { color } });
      }
    } else if (type === 'highlight') {
      const rawAttrs = obj.attrs as Record<string, unknown> | undefined;
      if (rawAttrs?.color === undefined || rawAttrs?.color === null || rawAttrs?.color === '') {
        clean.push({ type: 'highlight' });
      } else {
        const color = sanitizeHighlightColor(rawAttrs.color);
        if (color) {
          clean.push({ type: 'highlight', attrs: { color } });
        }
      }
    } else if (type === 'commentAnchor') {
      const rawAttrs = obj.attrs as Record<string, unknown> | undefined;
      const anchorId = sanitizeCommentAnchorId(rawAttrs?.anchorId);
      if (anchorId && !seenCommentAnchors.has(anchorId) && seenCommentAnchors.size < MAX_COMMENT_ANCHORS_PER_TEXT_NODE) {
        seenCommentAnchors.add(anchorId);
        clean.push({ type: 'commentAnchor', attrs: { anchorId } });
      }
    }
  }
  const deduped = dedupeMarks(clean);
  return deduped.length > 0 ? deduped : undefined;
}

const INVALID_NODE_ATTRS = Symbol('INVALID_NODE_ATTRS');

function sanitizeNodeAttrs(
  type: string,
  rawAttrs: unknown
): Record<string, unknown> | undefined | typeof INVALID_NODE_ATTRS {
  const rawObj = rawAttrs && typeof rawAttrs === 'object' ? (rawAttrs as Record<string, unknown>) : undefined;

  if (type === 'details') {
    const bg = sanitizeBlockBgColor(rawObj?.backgroundColor);
    return bg ? { open: Boolean(rawObj?.open), backgroundColor: bg } : { open: Boolean(rawObj?.open) };
  }
  if (type === 'callout') {
    return {
      icon: sanitizePlainAttrString(rawObj?.icon, 16) ?? '💡',
      color: sanitizeCalloutColor(rawObj?.color)
    };
  }
  if (type === 'image') {
    const rawSrc = typeof rawObj?.src === 'string' ? rawObj.src : '';
    if (!isSafeImageUrl(rawSrc)) {
      return INVALID_NODE_ATTRS;
    }
    const result: Record<string, unknown> = { src: rawSrc.trim() };
    const alt = sanitizePlainAttrString(rawObj?.alt, 500);
    if (alt) result.alt = alt;
    const title = sanitizePlainAttrString(rawObj?.title, 300);
    if (title) result.title = title;
    const caption = sanitizePlainAttrString(rawObj?.caption, 500);
    if (caption) result.caption = caption;
    const width = parseBoundedDimension(rawObj?.width, 40, 2400);
    if (width !== null) result.width = width;
    const height = parseBoundedDimension(rawObj?.height, 40, 2400);
    if (height !== null) result.height = height;
    return result;
  }
  if (type === 'mention') {
    const rawType = typeof rawObj?.mentionType === 'string' ? rawObj.mentionType.trim().toLowerCase() : '';
    if (!ALLOWED_MENTION_TYPES.has(rawType)) {
      return INVALID_NODE_ATTRS;
    }
    const rawId = typeof rawObj?.id === 'string' ? rawObj.id.trim() : '';
    const validId =
      rawType === 'date'
        ? ISO_DATE_REGEX.test(rawId) || SAFE_MENTION_ID_REGEX.test(rawId)
        : SAFE_MENTION_ID_REGEX.test(rawId);
    if (!validId) {
      return INVALID_NODE_ATTRS;
    }
    const label = sanitizePlainAttrString(rawObj?.label, 200);
    if (!label) {
      return INVALID_NODE_ATTRS;
    }
    return { id: rawId, label, mentionType: rawType };
  }
  if (type === 'linkedDatabase') {
    const rawDbId = typeof rawObj?.databaseId === 'string' ? rawObj.databaseId.trim() : '';
    if (!UUID_REGEX.test(rawDbId)) {
      return INVALID_NODE_ATTRS;
    }
    const result: Record<string, unknown> = { databaseId: rawDbId.toLowerCase() };
    const rawViewId = typeof rawObj?.viewId === 'string' ? rawObj.viewId.trim() : '';
    if (rawViewId && UUID_REGEX.test(rawViewId)) {
      result.viewId = rawViewId.toLowerCase();
    }
    return result;
  }

  if (!rawObj) return undefined;
  const attrs = rawObj;

  if (type === 'paragraph' || type === 'bulletList' || type === 'taskList') {
    const bg = sanitizeBlockBgColor(attrs.backgroundColor);
    return bg ? { backgroundColor: bg } : undefined;
  }
  if (type === 'heading') {
    const lvl = Number(attrs.level);
    const level = Number.isInteger(lvl) ? Math.min(6, Math.max(1, lvl)) : 1;
    const bg = sanitizeBlockBgColor(attrs.backgroundColor);
    return bg ? { level, backgroundColor: bg } : { level };
  }
  if (type === 'taskItem') {
    return { checked: Boolean(attrs.checked) };
  }
  if (type === 'codeBlock') {
    const lang = typeof attrs.language === 'string' ? attrs.language.replace(/[^a-zA-Z0-9_.+-]/g, '').slice(0, 32) : 'plaintext';
    return { language: lang || 'plaintext' };
  }
  if (type === 'blockquote') {
    const result: Record<string, unknown> = {};
    if (typeof attrs.calloutVariant === 'string') {
      const v = attrs.calloutVariant.toLowerCase();
      if (ALLOWED_CALLOUT_VARIANTS.has(v)) {
        result.calloutVariant = v;
      }
    }
    const bg = sanitizeBlockBgColor(attrs.backgroundColor);
    if (bg) result.backgroundColor = bg;
    return Object.keys(result).length > 0 ? result : undefined;
  }
  if (type === 'orderedList') {
    const result: Record<string, unknown> = {};
    if (typeof attrs.start === 'number' && Number.isInteger(attrs.start) && attrs.start >= 1) {
      result.start = attrs.start;
    }
    const bg = sanitizeBlockBgColor(attrs.backgroundColor);
    if (bg) result.backgroundColor = bg;
    return Object.keys(result).length > 0 ? result : undefined;
  }
  if (type === 'tableHeader' || type === 'tableCell') {
    const result: Record<string, unknown> = {};
    let colspan = 1;
    if (typeof attrs.colspan === 'number' && Number.isFinite(attrs.colspan)) {
      colspan = Math.min(20, Math.max(1, Math.round(attrs.colspan)));
      if (colspan > 1) result.colspan = colspan;
    }
    if (typeof attrs.rowspan === 'number' && Number.isFinite(attrs.rowspan)) {
      const rowspan = Math.min(50, Math.max(1, Math.round(attrs.rowspan)));
      if (rowspan > 1) result.rowspan = rowspan;
    }
    if (Array.isArray(attrs.colwidth)) {
      const widths: number[] = [];
      for (const w of attrs.colwidth) {
        if (widths.length >= Math.min(colspan, 20)) break;
        if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
          widths.push(Math.min(2000, Math.max(40, Math.round(w))));
        }
      }
      if (widths.length > 0) {
        result.colwidth = widths;
      }
    }
    if (typeof attrs.align === 'string') {
      const normAlign = attrs.align.trim().toLowerCase();
      if (ALLOWED_TABLE_ALIGNS.has(normAlign)) {
        result.align = normAlign;
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  }
  return undefined;
}

/**
 * Strictly sanitizes client-supplied TipTap JSON documents before persistence:
 * - Allow-lists node types, mark types, and node attributes
 * - Enforces valid ProseMirror parent-child node containment
 * - Strips unsafe link/image schemes (javascript:, data:, //evil.com, .svg, control/C1/Unicode chars)
 * - Bounds recursion depth (<= 32) and total node count (<= 10,000) against DoS
 */
export function sanitizeTipTapDoc(input: unknown): TipTapDoc {
  let nodeCount = 0;

  function cleanNode(raw: unknown, depth: number, parentType: string): TipTapNode | null {
    if (depth > MAX_SANITIZE_DEPTH || nodeCount >= MAX_SANITIZE_NODES) return null;
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.type !== 'string' || !ALLOWED_NODE_TYPES.has(obj.type) || obj.type === 'doc') {
      return null;
    }

    const allowedForParent = ALLOWED_CHILDREN_BY_PARENT[parentType];
    if (!allowedForParent || !allowedForParent.has(obj.type)) {
      return null;
    }

    const attrs = sanitizeNodeAttrs(obj.type, obj.attrs);
    if (attrs === INVALID_NODE_ATTRS) {
      return null;
    }

    if (obj.type === 'details' && (depth + 2 > MAX_SANITIZE_DEPTH || nodeCount + 3 > MAX_SANITIZE_NODES)) {
      return null;
    }

    nodeCount += 1;
    const node: TipTapNode = { type: obj.type };

    if (obj.type === 'text') {
      if (typeof obj.text !== 'string' || obj.text.length === 0) return null;
      node.text = obj.text;
      if (parentType !== 'codeBlock') {
        const marks = sanitizeMarks(obj.marks);
        if (marks) node.marks = marks;
      }
      return node;
    }

    if (attrs) node.attrs = attrs;

    const childAllowSet = ALLOWED_CHILDREN_BY_PARENT[obj.type];
    if (childAllowSet) {
      const children: TipTapNode[] = [];
      if (Array.isArray(obj.content)) {
        for (const child of obj.content) {
          const cleaned = cleanNode(child, depth + 1, obj.type);
          if (cleaned) children.push(cleaned);
        }
      }

      if (obj.type === 'details') {
        let summary = children.find((c) => c.type === 'detailsSummary');
        let detailsContent = children.find((c) => c.type === 'detailsContent');
        if (!summary) {
          if (nodeCount >= MAX_SANITIZE_NODES) return null;
          nodeCount += 1;
          summary = { type: 'detailsSummary' };
        }
        if (!detailsContent) {
          if (nodeCount + 2 > MAX_SANITIZE_NODES) return null;
          nodeCount += 2;
          detailsContent = { type: 'detailsContent', content: [{ type: 'paragraph' }] };
        }
        node.content = [summary, detailsContent];
        return node;
      }

      if (
        (obj.type === 'bulletList' ||
          obj.type === 'orderedList' ||
          obj.type === 'taskList' ||
          obj.type === 'table' ||
          obj.type === 'tableRow') &&
        children.length === 0
      ) {
        return null;
      }
      if (
        (obj.type === 'blockquote' ||
          obj.type === 'callout' ||
          obj.type === 'detailsContent' ||
          obj.type === 'tableHeader' ||
          obj.type === 'tableCell' ||
          obj.type === 'listItem' ||
          obj.type === 'taskItem') &&
        children.length === 0
      ) {
        if (depth >= MAX_SANITIZE_DEPTH || nodeCount >= MAX_SANITIZE_NODES) {
          return null;
        }
        nodeCount += 1;
        node.content = [{ type: 'paragraph' }];
      } else if (children.length > 0) {
        node.content = children;
      }
    }

    return node;
  }

  if (!input || typeof input !== 'object') {
    return { type: 'doc', content: [{ type: 'paragraph' }] };
  }
  const root = input as Record<string, unknown>;
  const content: TipTapNode[] = [];
  if (Array.isArray(root.content)) {
    for (const child of root.content) {
      const cleaned = cleanNode(child, 1, 'doc');
      if (cleaned) content.push(cleaned);
    }
  }
  return {
    type: 'doc',
    content: content.length > 0 ? content : [{ type: 'paragraph' }]
  };
}

const MARK_BOLD: TipTapMark = Object.freeze({ type: 'bold' });
const MARK_ITALIC: TipTapMark = Object.freeze({ type: 'italic' });
const MARK_STRIKE: TipTapMark = Object.freeze({ type: 'strike' });
const MARK_CODE: TipTapMark = Object.freeze({ type: 'code' });
const MARK_HIGHLIGHT: TipTapMark = Object.freeze({ type: 'highlight' });
const MARK_UNDERLINE: TipTapMark = Object.freeze({ type: 'underline' });

const EMPTY_MARKS: TipTapMark[] = Object.freeze([]) as unknown as TipTapMark[];
const MARKS_BOLD: TipTapMark[] = Object.freeze([MARK_BOLD]) as unknown as TipTapMark[];
const MARKS_ITALIC: TipTapMark[] = Object.freeze([MARK_ITALIC]) as unknown as TipTapMark[];
const MARKS_STRIKE: TipTapMark[] = Object.freeze([MARK_STRIKE]) as unknown as TipTapMark[];
const MARKS_CODE: TipTapMark[] = Object.freeze([MARK_CODE]) as unknown as TipTapMark[];
const MARKS_HIGHLIGHT: TipTapMark[] = Object.freeze([MARK_HIGHLIGHT]) as unknown as TipTapMark[];
const MARKS_UNDERLINE: TipTapMark[] = Object.freeze([MARK_UNDERLINE]) as unknown as TipTapMark[];
const MARKS_BOLD_ITALIC: TipTapMark[] = Object.freeze([MARK_BOLD, MARK_ITALIC]) as unknown as TipTapMark[];

function dedupeMarks(marks: TipTapMark[]): TipTapMark[] {
  if (marks.length === 0) return [];
  if (marks.length === 1) return [marks[0]!];
  const seen = new Set<string>();
  const out: TipTapMark[] = [];
  for (const m of marks) {
    const key =
      m.type === 'link'
        ? `link:${String(m.attrs?.href ?? '')}`
        : m.type === 'commentAnchor'
          ? `commentAnchor:${String(m.attrs?.anchorId ?? '')}`
          : m.type;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(m);
    }
  }
  return out;
}

function marksEqual(a?: TipTapMark[], b?: TipTapMark[]): boolean {
  if (a === b) return true;
  const lenA = a ? a.length : 0;
  const lenB = b ? b.length : 0;
  if (lenA !== lenB) return false;
  if (lenA === 0) return true;
  for (let i = 0; i < lenA; i++) {
    const ma = a![i]!;
    const mb = b![i]!;
    if (ma === mb) continue;
    if (ma.type !== mb.type) return false;
    if (ma.type === 'link') {
      if ((ma.attrs?.href ?? '') !== (mb.attrs?.href ?? '')) return false;
    } else if (ma.type === 'textStyle' || ma.type === 'highlight') {
      if ((ma.attrs?.color ?? '') !== (mb.attrs?.color ?? '')) return false;
    } else if (ma.type === 'commentAnchor') {
      if ((ma.attrs?.anchorId ?? '') !== (mb.attrs?.anchorId ?? '')) return false;
    }
  }
  return true;
}

function appendSimpleMark(baseMarks: TipTapMark[], mark: TipTapMark, singletonMarks: TipTapMark[]): TipTapMark[] {
  const len = baseMarks.length;
  if (len === 0) return singletonMarks;
  const targetType = mark.type;
  for (let i = 0; i < len; i++) {
    if (baseMarks[i]!.type === targetType) return baseMarks;
  }
  const next = baseMarks.slice();
  next.push(mark);
  return next;
}

function appendBoldItalicMarks(baseMarks: TipTapMark[]): TipTapMark[] {
  const len = baseMarks.length;
  if (len === 0) return MARKS_BOLD_ITALIC;
  let hasBold = false;
  let hasItalic = false;
  for (let i = 0; i < len; i++) {
    const t = baseMarks[i]!.type;
    if (t === 'bold') hasBold = true;
    else if (t === 'italic') hasItalic = true;
  }
  if (hasBold && hasItalic) return baseMarks;
  const next = baseMarks.slice();
  if (!hasBold) next.push(MARK_BOLD);
  if (!hasItalic) next.push(MARK_ITALIC);
  return next;
}

function appendLinkMark(baseMarks: TipTapMark[], href: string): TipTapMark[] {
  const linkMark: TipTapMark = {
    type: 'link',
    attrs: { href, target: '_blank', rel: 'noopener noreferrer' }
  };
  const len = baseMarks.length;
  if (len === 0) return [linkMark];
  for (let i = 0; i < len; i++) {
    const m = baseMarks[i]!;
    if (m.type === 'link' && String(m.attrs?.href ?? '') === href) return baseMarks;
  }
  const next = baseMarks.slice();
  next.push(linkMark);
  return next;
}

function pushTextNode(out: TipTapNode[], slice: string, marks: TipTapMark[]): void {
  if (!slice) return;
  const hasMarks = marks.length > 0;
  const len = out.length;
  if (len > 0) {
    const prev = out[len - 1]!;
    if (
      prev.type === 'text' &&
      (hasMarks ? prev.marks !== undefined && marksEqual(prev.marks, marks) : prev.marks === undefined)
    ) {
      prev.text = prev.text! + slice;
      return;
    }
  }
  if (hasMarks) {
    out.push({ type: 'text', text: slice, marks });
  } else {
    out.push({ type: 'text', text: slice });
  }
}

const INLINE_TRIGGER_REGEX = /[`*~=_\[<]/;
const INLINE_TRIGGER_TABLE = new Uint8Array(128);
INLINE_TRIGGER_TABLE[96] = 1; // `
INLINE_TRIGGER_TABLE[42] = 1; // *
INLINE_TRIGGER_TABLE[126] = 1; // ~
INLINE_TRIGGER_TABLE[61] = 1; // =
INLINE_TRIGGER_TABLE[95] = 1; // _
INLINE_TRIGGER_TABLE[91] = 1; // [
INLINE_TRIGGER_TABLE[60] = 1; // <

function hasInlineTriggerInRange(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code < 128 && INLINE_TRIGGER_TABLE[code] === 1) {
      return true;
    }
  }
  return false;
}

function isAsciiAlnum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isWhitespaceAt(text: string, idx: number): boolean {
  const code = text.charCodeAt(idx);
  if (code === 32 || (code >= 9 && code <= 13)) return true;
  if (code < 128) return false;
  return /\s/.test(text[idx]!);
}

function isValidClosingUnderscore(text: string, idx: number, start: number, end: number): boolean {
  const precededBySpace = idx <= start || isWhitespaceAt(text, idx - 1);
  if (precededBySpace) return false;
  return !(idx + 1 < end && isAsciiAlnum(text.charCodeAt(idx + 1)));
}

interface LinkHrefInfo {
  href: string;
  totalEnd: number;
}

interface InlineScanContext {
  text: string;
  scanStart: number;
  scanEnd: number;
  noBacktickFrom: number;
  noLinkFrom: number;
  noStarFrom: number;
  noTripleStarFrom: number;
  noDoubleStarFrom: number;
  noStrikeFrom: number;
  noHighlightFrom: number;
  noUnderlineFrom: number;
  noStarCloserFrom: number;
  noUnderscoreFrom: number;
  // -2 = uncomputed, -1 = no valid ']' / invalid '](...)' ahead, >= 0 = index of ']'
  linkStopCache: Int32Array | null;
  linkStopCacheBase: number;
  matchingParen: Int32Array | null;
  linkHrefByClose: Map<number, LinkHrefInfo | null> | null;
}

function createInlineScanContext(text: string): InlineScanContext {
  const len = text.length;
  const firstTick = text.indexOf('`');
  const firstOpen = text.indexOf('[');
  let noLinkFrom = len;
  if (firstOpen === -1) {
    noLinkFrom = 0;
  } else {
    const firstClose = text.indexOf(']', firstOpen + 1);
    if (firstClose === -1 || text.indexOf(')', firstClose + 2) === -1) {
      noLinkFrom = 0;
    }
  }
  return {
    text,
    scanStart: 0,
    scanEnd: len,
    noBacktickFrom: firstTick === -1 ? 0 : len,
    noLinkFrom,
    noStarFrom: len,
    noTripleStarFrom: len,
    noDoubleStarFrom: len,
    noStrikeFrom: len,
    noHighlightFrom: len,
    noUnderlineFrom: len,
    noStarCloserFrom: len,
    noUnderscoreFrom: len,
    linkStopCache: null,
    linkStopCacheBase: 0,
    matchingParen: null,
    linkHrefByClose: null
  };
}

function findNextBacktick(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noBacktickFrom || fromIdx >= end) return -1;
  const hit = ctx.text.indexOf('`', fromIdx);
  if (hit === -1 || hit >= end) {
    if (fromIdx < ctx.noBacktickFrom) {
      ctx.noBacktickFrom = fromIdx;
    }
    return -1;
  }
  return hit;
}

function findMatchingParen(ctx: InlineScanContext, openParenIdx: number, end: number): number {
  const { text } = ctx;
  if (text.length <= 64) {
    let pIdx = openParenIdx + 1;
    let parenDepth = 1;
    while (pIdx < end && parenDepth > 0) {
      const code = text.charCodeAt(pIdx);
      if (code === 10) return -1;
      if (code === 40) parenDepth += 1;
      else if (code === 41) parenDepth -= 1;
      if (parenDepth === 0) return pIdx;
      pIdx += 1;
    }
    return -1;
  }

  if (!ctx.matchingParen) {
    const map = new Int32Array(text.length);
    map.fill(-1);
    const stack: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 40) {
        stack.push(i);
      } else if (code === 41) {
        const openIdx = stack.pop();
        if (openIdx !== undefined) {
          map[openIdx] = i;
        }
      } else if (code === 10) {
        stack.length = 0;
      }
    }
    ctx.matchingParen = map;
  }

  const match = ctx.matchingParen[openParenIdx];
  return match !== undefined && match !== -1 && match < end ? match : -1;
}

function resolveCloseBracketLink(ctx: InlineScanContext, closeBracket: number, end: number): LinkHrefInfo | null {
  const { text } = ctx;
  const fullLen = text.length;
  const useCache = fullLen > 64;
  if (useCache && ctx.linkHrefByClose) {
    const cached = ctx.linkHrefByClose.get(closeBracket);
    if (cached !== undefined) {
      return cached && cached.totalEnd <= end ? cached : null;
    }
  }

  const scanLimit = useCache ? fullLen : end;
  let resolved: LinkHrefInfo | null = null;
  if (closeBracket + 1 < scanLimit && text.charCodeAt(closeBracket + 1) === 40) {
    const pIdx = findMatchingParen(ctx, closeBracket + 1, scanLimit);
    if (pIdx !== -1) {
      const rawHref = text.slice(closeBracket + 2, pIdx);
      const href = rawHref.trim();
      if (href.length > 0) {
        resolved = {
          href: isSafeLinkUrl(rawHref) ? href : '',
          totalEnd: pIdx + 1
        };
      }
    }
  }

  if (useCache) {
    if (!ctx.linkHrefByClose) {
      ctx.linkHrefByClose = new Map();
    }
    ctx.linkHrefByClose.set(closeBracket, resolved);
  }
  return resolved && resolved.totalEnd <= end ? resolved : null;
}

function findMarkdownLinkEnd(
  ctx: InlineScanContext,
  openBracketIdx: number,
  end: number
): { labelEnd: number; href: string; totalEnd: number } | null {
  if (openBracketIdx >= ctx.noLinkFrom || openBracketIdx >= end) return null;
  const { text } = ctx;
  const base = ctx.scanStart;
  const spanLen = end - base;
  const useCache = spanLen > 64;
  if (useCache && !ctx.linkStopCache) {
    ctx.linkStopCache = new Int32Array(spanLen);
    ctx.linkStopCache.fill(-2);
    ctx.linkStopCacheBase = base;
  }
  const cache = useCache ? ctx.linkStopCache : null;
  const cacheBase = ctx.linkStopCacheBase;
  const scanLimit = end;

  let closeBracket = -1;
  let visitedBrackets: number[] | null = null;

  if (cache && cache[openBracketIdx - cacheBase] !== -2) {
    closeBracket = cache[openBracketIdx - cacheBase]!;
    if (closeBracket === -1) return null;
  } else {
    let idx = openBracketIdx + 1;
    visitedBrackets = cache ? [openBracketIdx] : null;

    while (idx < scanLimit) {
      const code = text.charCodeAt(idx);
      if (code === 96 && idx < ctx.noBacktickFrom) {
        const nextTick = findNextBacktick(ctx, idx + 1, scanLimit);
        if (nextTick !== -1) {
          idx = nextTick + 1;
          continue;
        }
      }
      if (code === 10) {
        closeBracket = -1;
        break;
      }
      if (code === 93) {
        closeBracket = idx;
        break;
      }
      if (code === 91 && cache) {
        const cachedNext = cache[idx - cacheBase]!;
        if (cachedNext !== -2) {
          closeBracket = cachedNext;
          break;
        }
        visitedBrackets!.push(idx);
      }
      idx += 1;
    }
  }

  if (closeBracket === -1) {
    if (cache && visitedBrackets) {
      for (let v = 0; v < visitedBrackets.length; v++) {
        cache[visitedBrackets[v]! - cacheBase] = -1;
      }
    }
    return null;
  }

  const resolvedFull = resolveCloseBracketLink(ctx, closeBracket, scanLimit);
  if (!resolvedFull) {
    if (cache) {
      if (visitedBrackets) {
        for (let v = 0; v < visitedBrackets.length; v++) {
          cache[visitedBrackets[v]! - cacheBase] = -1;
        }
      } else {
        cache[openBracketIdx - cacheBase] = -1;
      }
    }
    return null;
  }

  if (cache && visitedBrackets) {
    for (let v = 0; v < visitedBrackets.length; v++) {
      cache[visitedBrackets[v]! - cacheBase] = closeBracket;
    }
  }

  if (closeBracket >= end || resolvedFull.totalEnd > end) {
    return null;
  }

  if (closeBracket > openBracketIdx + 1) {
    return { labelEnd: closeBracket, href: resolvedFull.href, totalEnd: resolvedFull.totalEnd };
  }
  return null;
}

function findNextUnshieldedStar(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noStarFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    const hit = text.indexOf('*', fromIdx);
    if (hit === -1 || hit >= end) {
      if (fromIdx < ctx.noStarFrom) ctx.noStarFrom = fromIdx;
      return -1;
    }
    return hit;
  }

  const rawHit = text.indexOf('*', fromIdx);
  if (rawHit === -1 || rawHit >= end) {
    if (fromIdx < ctx.noStarFrom) ctx.noStarFrom = fromIdx;
    return -1;
  }

  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 42) {
      return idx;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noStarFrom) {
    ctx.noStarFrom = fromIdx;
  }
  return -1;
}

function findInnerBoldClose(ctx: InlineScanContext, fromIdx: number, end: number): number {
  const { text } = ctx;
  if (fromIdx >= ctx.noLinkFrom) {
    const hit = text.indexOf('**', fromIdx);
    return hit !== -1 && hit + 1 < end ? hit : -1;
  }
  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 42 && idx + 1 < end && text.charCodeAt(idx + 1) === 42) {
      return idx;
    }
    idx += 1;
  }
  return -1;
}

function findClosingTripleStar(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noTripleStarFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    const hit = text.indexOf('*', fromIdx);
    if (hit === -1 || hit >= end) {
      if (fromIdx < ctx.noTripleStarFrom) ctx.noTripleStarFrom = fromIdx;
      if (fromIdx < ctx.noStarFrom) ctx.noStarFrom = fromIdx;
      return -1;
    }
    if (hit + 2 < end && text.charCodeAt(hit + 1) === 42 && text.charCodeAt(hit + 2) === 42) {
      return hit;
    }
    return -1;
  }

  const rawHit = text.indexOf('*', fromIdx);
  if (rawHit === -1 || rawHit >= end) {
    if (fromIdx < ctx.noTripleStarFrom) ctx.noTripleStarFrom = fromIdx;
    if (fromIdx < ctx.noStarFrom) ctx.noStarFrom = fromIdx;
    return -1;
  }

  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 42) {
      if (idx + 2 < end && text.charCodeAt(idx + 1) === 42 && text.charCodeAt(idx + 2) === 42) {
        return idx;
      }
      return -1;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noTripleStarFrom) {
    ctx.noTripleStarFrom = fromIdx;
  }
  if (fromIdx < ctx.noStarFrom) {
    ctx.noStarFrom = fromIdx;
  }
  return -1;
}

function findClosingDoubleStar(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noDoubleStarFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    let insideSingleAsterisk = false;
    let idx = fromIdx;
    while (idx < end) {
      const hit = text.indexOf('*', idx);
      if (hit === -1 || hit >= end) {
        if (fromIdx < ctx.noDoubleStarFrom) ctx.noDoubleStarFrom = fromIdx;
        return -1;
      }
      if (hit + 1 < end && text.charCodeAt(hit + 1) === 42) {
        if (hit + 2 < end && text.charCodeAt(hit + 2) === 42 && insideSingleAsterisk) {
          return hit + 1;
        }
        return hit;
      }
      insideSingleAsterisk = !insideSingleAsterisk;
      idx = hit + 1;
    }
    if (fromIdx < ctx.noDoubleStarFrom) {
      ctx.noDoubleStarFrom = fromIdx;
    }
    return -1;
  }

  const rawHit = text.indexOf('**', fromIdx);
  if (rawHit === -1 || rawHit + 2 > end) {
    if (fromIdx < ctx.noDoubleStarFrom) ctx.noDoubleStarFrom = fromIdx;
    return -1;
  }

  let insideSingleAsterisk = false;
  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 42) {
      if (idx + 1 < end && text.charCodeAt(idx + 1) === 42) {
        // Only treat the last two '*' of '***' as closing '**' when an inner single '*' is still unclosed
        if (idx + 2 < end && text.charCodeAt(idx + 2) === 42 && insideSingleAsterisk) {
          return idx + 1;
        }
        return idx;
      }
      insideSingleAsterisk = !insideSingleAsterisk;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noDoubleStarFrom) {
    ctx.noDoubleStarFrom = fromIdx;
  }
  return -1;
}

function findClosingStar(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noStarCloserFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    let safeCacheFrom = fromIdx;
    let idx = fromIdx;
    while (idx < end) {
      const hit = text.indexOf('*', idx);
      if (hit === -1 || hit >= end) {
        if (safeCacheFrom < ctx.noStarCloserFrom) ctx.noStarCloserFrom = safeCacheFrom;
        return -1;
      }
      if (hit + 1 < end && text.charCodeAt(hit + 1) === 42) {
        if (hit + 2 < end && text.charCodeAt(hit + 2) === 42) {
          return hit;
        }
        const innerBoldClose = text.indexOf('**', hit + 2);
        if (innerBoldClose !== -1 && innerBoldClose + 1 < end) {
          idx = innerBoldClose + 2;
          safeCacheFrom = idx;
          continue;
        }
        return hit;
      }
      return hit;
    }
    if (safeCacheFrom < ctx.noStarCloserFrom) {
      ctx.noStarCloserFrom = safeCacheFrom;
    }
    return -1;
  }

  const rawHit = text.indexOf('*', fromIdx);
  if (rawHit === -1 || rawHit >= end) {
    if (fromIdx < ctx.noStarCloserFrom) ctx.noStarCloserFrom = fromIdx;
    return -1;
  }

  let safeCacheFrom = fromIdx;
  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 42) {
      if (idx + 1 < end && text.charCodeAt(idx + 1) === 42) {
        if (idx + 2 < end && text.charCodeAt(idx + 2) === 42) {
          return idx;
        }
        const innerBoldClose = findInnerBoldClose(ctx, idx + 2, end);
        if (innerBoldClose !== -1 && innerBoldClose + 1 < end) {
          idx = innerBoldClose + 2;
          safeCacheFrom = idx;
          continue;
        }
        return idx;
      }
      return idx;
    }
    idx += 1;
  }

  if (safeCacheFrom < ctx.noStarCloserFrom) {
    ctx.noStarCloserFrom = safeCacheFrom;
  }
  return -1;
}

function findClosingStrike(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noStrikeFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    const hit = text.indexOf('~~', fromIdx);
    if (hit === -1 || hit + 2 > end) {
      if (fromIdx < ctx.noStrikeFrom) ctx.noStrikeFrom = fromIdx;
      return -1;
    }
    return hit;
  }

  const rawHit = text.indexOf('~~', fromIdx);
  if (rawHit === -1 || rawHit + 2 > end) {
    if (fromIdx < ctx.noStrikeFrom) ctx.noStrikeFrom = fromIdx;
    return -1;
  }

  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 126 && idx + 1 < end && text.charCodeAt(idx + 1) === 126) {
      return idx;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noStrikeFrom) {
    ctx.noStrikeFrom = fromIdx;
  }
  return -1;
}

function findClosingHighlight(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noHighlightFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    const hit = text.indexOf('==', fromIdx);
    if (hit === -1 || hit + 2 > end) {
      if (fromIdx < ctx.noHighlightFrom) ctx.noHighlightFrom = fromIdx;
      return -1;
    }
    return hit;
  }

  const rawHit = text.indexOf('==', fromIdx);
  if (rawHit === -1 || rawHit + 2 > end) {
    if (fromIdx < ctx.noHighlightFrom) ctx.noHighlightFrom = fromIdx;
    return -1;
  }

  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 61 && idx + 1 < end && text.charCodeAt(idx + 1) === 61) {
      return idx;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noHighlightFrom) {
    ctx.noHighlightFrom = fromIdx;
  }
  return -1;
}

function findClosingUnderline(ctx: InlineScanContext, fromIdx: number, end: number): number {
  if (fromIdx >= ctx.noUnderlineFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    const hit = text.indexOf('</u>', fromIdx);
    if (hit === -1 || hit + 4 > end) {
      if (fromIdx < ctx.noUnderlineFrom) ctx.noUnderlineFrom = fromIdx;
      return -1;
    }
    return hit;
  }

  const rawHit = text.indexOf('</u>', fromIdx);
  if (rawHit === -1 || rawHit + 4 > end) {
    if (fromIdx < ctx.noUnderlineFrom) ctx.noUnderlineFrom = fromIdx;
    return -1;
  }

  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (
      code === 60 &&
      idx + 3 < end &&
      text.charCodeAt(idx + 1) === 47 &&
      text.charCodeAt(idx + 2) === 117 &&
      text.charCodeAt(idx + 3) === 62
    ) {
      return idx;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noUnderlineFrom) {
    ctx.noUnderlineFrom = fromIdx;
  }
  return -1;
}

function findClosingUnderscore(ctx: InlineScanContext, fromIdx: number, start: number, end: number): number {
  if (fromIdx >= ctx.noUnderscoreFrom || fromIdx >= end) return -1;
  const { text } = ctx;

  if (fromIdx >= ctx.noBacktickFrom && fromIdx >= ctx.noLinkFrom) {
    let idx = fromIdx;
    while (idx < end) {
      const hit = text.indexOf('_', idx);
      if (hit === -1 || hit >= end) {
        if (fromIdx < ctx.noUnderscoreFrom) ctx.noUnderscoreFrom = fromIdx;
        return -1;
      }
      if (isValidClosingUnderscore(text, hit, start, end)) {
        return hit;
      }
      idx = hit + 1;
    }
    if (fromIdx < ctx.noUnderscoreFrom) {
      ctx.noUnderscoreFrom = fromIdx;
    }
    return -1;
  }

  const rawHit = text.indexOf('_', fromIdx);
  if (rawHit === -1 || rawHit >= end) {
    if (fromIdx < ctx.noUnderscoreFrom) ctx.noUnderscoreFrom = fromIdx;
    return -1;
  }

  let idx = fromIdx;
  while (idx < end) {
    const code = text.charCodeAt(idx);
    if (code === 96 && idx < ctx.noBacktickFrom) {
      const nextTick = findNextBacktick(ctx, idx + 1, end);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    } else if (code === 95 && isValidClosingUnderscore(text, idx, start, end)) {
      return idx;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noUnderscoreFrom) {
    ctx.noUnderscoreFrom = fromIdx;
  }
  return -1;
}

function emitInlineRange(
  text: string,
  start: number,
  end: number,
  marks: TipTapMark[],
  depth: number,
  ctx: InlineScanContext,
  out: TipTapNode[]
): void {
  if (depth > MAX_INLINE_DEPTH || !hasInlineTriggerInRange(text, start, end)) {
    pushTextNode(out, text.slice(start, end), marks);
  } else {
    parseInlineRange(text, start, end, marks, depth, ctx, out);
  }
}

function parseInlineRange(
  text: string,
  start: number,
  end: number,
  baseMarks: TipTapMark[],
  depth: number,
  ctx: InlineScanContext,
  out: TipTapNode[]
): void {
  const isBounded = start > ctx.scanStart || end < ctx.scanEnd;
  let savedScanStart = 0;
  let savedScanEnd = 0;
  let savedNoBacktickFrom = 0;
  let savedNoLinkFrom = 0;
  let savedNoStarFrom = 0;
  let savedNoTripleStarFrom = 0;
  let savedNoDoubleStarFrom = 0;
  let savedNoStrikeFrom = 0;
  let savedNoHighlightFrom = 0;
  let savedNoUnderlineFrom = 0;
  let savedNoStarCloserFrom = 0;
  let savedNoUnderscoreFrom = 0;
  let savedLinkStopCache: Int32Array | null = null;
  let savedLinkStopCacheBase = 0;

  if (isBounded) {
    savedScanStart = ctx.scanStart;
    savedScanEnd = ctx.scanEnd;
    savedNoBacktickFrom = ctx.noBacktickFrom;
    savedNoLinkFrom = ctx.noLinkFrom;
    savedNoStarFrom = ctx.noStarFrom;
    savedNoTripleStarFrom = ctx.noTripleStarFrom;
    savedNoDoubleStarFrom = ctx.noDoubleStarFrom;
    savedNoStrikeFrom = ctx.noStrikeFrom;
    savedNoHighlightFrom = ctx.noHighlightFrom;
    savedNoUnderlineFrom = ctx.noUnderlineFrom;
    savedNoStarCloserFrom = ctx.noStarCloserFrom;
    savedNoUnderscoreFrom = ctx.noUnderscoreFrom;
    savedLinkStopCache = ctx.linkStopCache;
    savedLinkStopCacheBase = ctx.linkStopCacheBase;

    ctx.scanStart = start;
    ctx.scanEnd = end;
    ctx.noBacktickFrom = savedNoBacktickFrom < end ? savedNoBacktickFrom : end;
    ctx.noLinkFrom = savedNoLinkFrom < end ? savedNoLinkFrom : end;
    ctx.noStarFrom = end;
    ctx.noTripleStarFrom = end;
    ctx.noDoubleStarFrom = end;
    ctx.noStrikeFrom = end;
    ctx.noHighlightFrom = end;
    ctx.noUnderlineFrom = end;
    ctx.noStarCloserFrom = end;
    ctx.noUnderscoreFrom = end;
    ctx.linkStopCache = null;
    ctx.linkStopCacheBase = start;
  }

  try {
    let plainStart = start;
    let idx = start;
    let cachedCodeMarks: TipTapMark[] | null = null;

    while (idx < end) {
      const code = text.charCodeAt(idx);

      // 1. Atomic inline code span `...`
      if (code === 96) {
        const closeTick = findNextBacktick(ctx, idx + 1, end);
        if (closeTick !== -1 && closeTick > idx + 1) {
          if (idx > plainStart) {
            pushTextNode(out, text.slice(plainStart, idx), baseMarks);
          }
          if (!cachedCodeMarks) {
            cachedCodeMarks = appendSimpleMark(baseMarks, MARK_CODE, MARKS_CODE);
          }
          pushTextNode(out, text.slice(idx + 1, closeTick), cachedCodeMarks);
          idx = closeTick + 1;
          plainStart = idx;
          continue;
        }
      } else if (code === 42) {
        const hasNextStar = idx + 1 < end && text.charCodeAt(idx + 1) === 42;

        // 2. Bold + Italic ***...*** (or outer '*' wrapping inner '**...**' when '**' appears first)
        if (hasNextStar && idx + 2 < end && text.charCodeAt(idx + 2) === 42) {
          const close = findClosingTripleStar(ctx, idx + 3, end);
          if (close > idx + 3) {
            if (idx > plainStart) {
              pushTextNode(out, text.slice(plainStart, idx), baseMarks);
            }
            emitInlineRange(text, idx + 3, close, appendBoldItalicMarks(baseMarks), depth + 1, ctx, out);
            idx = close + 3;
            plainStart = idx;
            continue;
          }
          const firstStar = findNextUnshieldedStar(ctx, idx + 3, end);
          const hasNextDoubleStar =
            firstStar !== -1 && firstStar + 1 < end && text.charCodeAt(firstStar + 1) === 42;
          if (hasNextDoubleStar) {
          const closeOuterItalic = findClosingStar(ctx, idx + 1, end);
          if (closeOuterItalic > idx + 1) {
            if (idx > plainStart) {
              pushTextNode(out, text.slice(plainStart, idx), baseMarks);
            }
            emitInlineRange(
              text,
              idx + 1,
              closeOuterItalic,
              appendSimpleMark(baseMarks, MARK_ITALIC, MARKS_ITALIC),
              depth + 1,
              ctx,
              out
            );
            idx = closeOuterItalic + 1;
            plainStart = idx;
            continue;
          }
        }
      }

      // 3. Bold **...**
      if (hasNextStar) {
        const close = findClosingDoubleStar(ctx, idx + 2, end);
        if (close > idx + 2) {
          if (idx > plainStart) {
            pushTextNode(out, text.slice(plainStart, idx), baseMarks);
          }
          emitInlineRange(
            text,
            idx + 2,
            close,
            appendSimpleMark(baseMarks, MARK_BOLD, MARKS_BOLD),
            depth + 1,
            ctx,
            out
          );
          idx = close + 2;
          plainStart = idx;
          continue;
        }
      } else {
        // 5. Italic *...*
        const close = findClosingStar(ctx, idx + 1, end);
        if (close > idx + 1) {
          if (idx > plainStart) {
            pushTextNode(out, text.slice(plainStart, idx), baseMarks);
          }
          emitInlineRange(
            text,
            idx + 1,
            close,
            appendSimpleMark(baseMarks, MARK_ITALIC, MARKS_ITALIC),
            depth + 1,
            ctx,
            out
          );
          idx = close + 1;
          plainStart = idx;
          continue;
        }
      }
    } else if (code === 126 && idx + 1 < end && text.charCodeAt(idx + 1) === 126) {
      // 4. Strikethrough ~~...~~
      const close = findClosingStrike(ctx, idx + 2, end);
      if (close > idx + 2) {
        if (idx > plainStart) {
          pushTextNode(out, text.slice(plainStart, idx), baseMarks);
        }
        emitInlineRange(
          text,
          idx + 2,
          close,
          appendSimpleMark(baseMarks, MARK_STRIKE, MARKS_STRIKE),
          depth + 1,
          ctx,
          out
        );
        idx = close + 2;
        plainStart = idx;
        continue;
      }
    } else if (code === 61 && idx + 1 < end && text.charCodeAt(idx + 1) === 61) {
      // 4b. Highlight ==...==
      const close = findClosingHighlight(ctx, idx + 2, end);
      if (close > idx + 2) {
        if (idx > plainStart) {
          pushTextNode(out, text.slice(plainStart, idx), baseMarks);
        }
        emitInlineRange(
          text,
          idx + 2,
          close,
          appendSimpleMark(baseMarks, MARK_HIGHLIGHT, MARKS_HIGHLIGHT),
          depth + 1,
          ctx,
          out
        );
        idx = close + 2;
        plainStart = idx;
        continue;
      }
    } else if (code === 60 && idx + 2 < end && text.charCodeAt(idx + 1) === 117 && text.charCodeAt(idx + 2) === 62) {
      // 4c. Underline <u>...</u>
      const close = findClosingUnderline(ctx, idx + 3, end);
      if (close > idx + 3) {
        if (idx > plainStart) {
          pushTextNode(out, text.slice(plainStart, idx), baseMarks);
        }
        emitInlineRange(
          text,
          idx + 3,
          close,
          appendSimpleMark(baseMarks, MARK_UNDERLINE, MARKS_UNDERLINE),
          depth + 1,
          ctx,
          out
        );
        idx = close + 4;
        plainStart = idx;
        continue;
      }
    } else if (code === 95) {
      // 5b. Non-intraword italic _..._
      const prevOk = idx <= start || !isAsciiAlnum(text.charCodeAt(idx - 1));
      const nextOk = idx + 1 < end && !isWhitespaceAt(text, idx + 1);
      if (prevOk && nextOk) {
        const close = findClosingUnderscore(ctx, idx + 1, start, end);
        if (close > idx + 1) {
          if (idx > plainStart) {
            pushTextNode(out, text.slice(plainStart, idx), baseMarks);
          }
          emitInlineRange(
            text,
            idx + 1,
            close,
            appendSimpleMark(baseMarks, MARK_ITALIC, MARKS_ITALIC),
            depth + 1,
            ctx,
            out
          );
          idx = close + 1;
          plainStart = idx;
          continue;
        }
      }
    } else if (code === 91 && idx < ctx.noLinkFrom) {
      // 6. Link [label](href)
      const linkMatch = findMarkdownLinkEnd(ctx, idx, end);
      if (linkMatch) {
        if (idx > plainStart) {
          pushTextNode(out, text.slice(plainStart, idx), baseMarks);
        }
        const nextMarks =
          linkMatch.href && isSafeLinkUrl(linkMatch.href)
            ? appendLinkMark(baseMarks, linkMatch.href)
            : baseMarks;
        emitInlineRange(text, idx + 1, linkMatch.labelEnd, nextMarks, depth + 1, ctx, out);
        idx = linkMatch.totalEnd;
        plainStart = idx;
        continue;
      }
    }

    idx += 1;
  }

    if (end > plainStart) {
      pushTextNode(out, text.slice(plainStart, end), baseMarks);
    }
  } finally {
    if (isBounded) {
      ctx.scanStart = savedScanStart;
      ctx.scanEnd = savedScanEnd;
      ctx.noBacktickFrom = savedNoBacktickFrom;
      ctx.noLinkFrom = savedNoLinkFrom;
      ctx.noStarFrom = savedNoStarFrom;
      ctx.noTripleStarFrom = savedNoTripleStarFrom;
      ctx.noDoubleStarFrom = savedNoDoubleStarFrom;
      ctx.noStrikeFrom = savedNoStrikeFrom;
      ctx.noHighlightFrom = savedNoHighlightFrom;
      ctx.noUnderlineFrom = savedNoUnderlineFrom;
      ctx.noStarCloserFrom = savedNoStarCloserFrom;
      ctx.noUnderscoreFrom = savedNoUnderscoreFrom;
      ctx.linkStopCache = savedLinkStopCache;
      ctx.linkStopCacheBase = savedLinkStopCacheBase;
    }
  }
}

function parseInlineInto(text: string, out: TipTapNode[]): void {
  if (!text) return;
  if (!INLINE_TRIGGER_REGEX.test(text)) {
    pushTextNode(out, text, EMPTY_MARKS);
    return;
  }
  const ctx = createInlineScanContext(text);
  parseInlineRange(text, 0, text.length, EMPTY_MARKS, 0, ctx, out);
}

function parseInlineNodes(text: string): TipTapNode[] {
  if (!text) return [];
  const out: TipTapNode[] = [];
  parseInlineInto(text, out);
  return out;
}

function makeParagraphFromLines(rawLines: string[]): TipTapNode {
  const segments: string[] = [];
  let currentParts: string[] = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const rawLine = rawLines[idx]!;
    const raw = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const isLast = idx === rawLines.length - 1;
    const hasHardBreak = !isLast && /(?: {2,}|\\)$/.test(raw);
    const cleaned = (raw.endsWith('\\') ? raw.slice(0, -1) : raw).trim();
    if (cleaned.length > 0) {
      currentParts.push(cleaned);
    }
    if (hasHardBreak) {
      segments.push(currentParts.join(' '));
      currentParts = [];
    }
  }
  if (currentParts.length > 0 || segments.length === 0) {
    segments.push(currentParts.join(' '));
  }

  const content: TipTapNode[] = [];
  for (let s = 0; s < segments.length; s++) {
    if (s > 0) {
      content.push({ type: 'hardBreak' });
    }
    parseInlineInto(segments[s]!, content);
  }
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

function makeParagraph(text: string): TipTapNode {
  return makeParagraphFromLines(text ? text.split('\n') : ['']);
}

function measureIndent(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === ' ') count += 1;
    else if (ch === '\t') count += 4 - (count % 4);
    else break;
  }
  return count;
}

function stripIndentColumns(line: string, maxCols: number): string {
  let cols = 0;
  let idx = 0;
  while (idx < line.length && cols < maxCols) {
    const ch = line[idx];
    if (ch === ' ') {
      cols += 1;
      idx += 1;
    } else if (ch === '\t') {
      const tabWidth = 4 - (cols % 4);
      if (cols + tabWidth > maxCols) {
        const remaining = cols + tabWidth - maxCols;
        return ' '.repeat(remaining) + line.slice(idx + 1);
      }
      cols += tabWidth;
      idx += 1;
    } else {
      break;
    }
  }
  return line.slice(idx);
}

type ListKind = 'taskList' | 'bulletList' | 'orderedList';

interface ParsedListMarker {
  kind: ListKind;
  checked?: boolean;
  start?: number;
  text: string;
}

function parseListMarker(leadingTrimmed: string): ParsedListMarker | null {
  const trimmedRight = leadingTrimmed.trimEnd();
  const taskMatch = leadingTrimmed.match(/^[-*]\s+\[([ xX])\](?:\s+(.*)|$)/);
  if (taskMatch) {
    return {
      kind: 'taskList',
      checked: taskMatch[1]!.toLowerCase() === 'x',
      text: taskMatch[2] ?? ''
    };
  }
  if (!/^(?:---+|\*\*\*+)$/.test(trimmedRight)) {
    const bulletMatch = leadingTrimmed.match(/^[-*](?:\s+(.*)|$)$/);
    if (bulletMatch) {
      return {
        kind: 'bulletList',
        text: bulletMatch[1] ?? ''
      };
    }
  }
  const orderedMatch = leadingTrimmed.match(/^(\d+)\.(?:\s+(.*)|$)$/);
  if (orderedMatch) {
    return {
      kind: 'orderedList',
      start: Number(orderedMatch[1]),
      text: orderedMatch[2] ?? ''
    };
  }
  return null;
}

function parseCodeFenceOpener(trimmed: string): { fenceLen: number; language: string } | null {
  const match = trimmed.match(/^(`{3,})([^`]*)$/);
  if (!match) return null;
  const fenceLen = match[1]!.length;
  const info = match[2]!.trim();
  const langMatch = info.match(/^([\w.+-]+)/);
  return {
    fenceLen,
    language: langMatch ? langMatch[1]! : 'plaintext'
  };
}

const DETAILS_OPEN_REGEX = /^<details(?:\s+open(?:=""|="true"|='true')?)?\s*>(.*)$/i;
const DETAILS_CLOSE_REGEX = /^<\/details>\s*$/i;
const SUMMARY_LINE_REGEX = /^<summary>([\s\S]*?)<\/summary>(.*)$/i;
const STANDALONE_IMAGE_REGEX = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/;
const LINKED_DATABASE_LINE_REGEX =
  /^<!--\s*linked-database:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\s*-->$/i;
const GFM_TABLE_SEP_MULTI_REGEX = /^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?$/;
const GFM_TABLE_SEP_SINGLE_REGEX = /^\|\s*:?-{3,}:?\s*\|$/;

function isTableSeparatorLine(trimmed: string): boolean {
  return GFM_TABLE_SEP_MULTI_REGEX.test(trimmed) || GFM_TABLE_SEP_SINGLE_REGEX.test(trimmed);
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const headerTrimmed = lines[idx]!.trim();
  const sepTrimmed = lines[idx + 1]!.trim();
  if (!headerTrimmed || !headerTrimmed.includes('|')) return false;
  return isTableSeparatorLine(sepTrimmed);
}

function splitTableRowCells(rawLine: string): string[] {
  const trimmed = rawLine.trim();
  let start = 0;
  let end = trimmed.length;
  if (trimmed.startsWith('|')) start = 1;
  if (end > start && trimmed[end - 1] === '|' && trimmed[end - 2] !== '\\') {
    end -= 1;
  }
  const inner = trimmed.slice(start, end);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\' && inner[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (inner[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += inner[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(sepLine: string): Array<'left' | 'center' | 'right' | undefined> {
  return splitTableRowCells(sepLine).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return undefined;
  });
}

function makeTableCellNode(
  cellType: 'tableHeader' | 'tableCell',
  rawText: string,
  align?: 'left' | 'center' | 'right'
): TipTapNode {
  const parts = rawText.split(/<br\s*\/?>/i);
  const content: TipTapNode[] = [];
  for (let p = 0; p < parts.length; p++) {
    if (p > 0) content.push({ type: 'hardBreak' });
    parseInlineInto(parts[p]!.trim(), content);
  }
  const para: TipTapNode = content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
  return {
    type: cellType,
    ...(align ? { attrs: { align } } : {}),
    content: [para]
  };
}

function isBlockStarter(trimmed: string): boolean {
  return (
    /^(?:`{3,}[^`]*$|#{1,6}\s+|[-*](?:\s+|$)|\d+\.(?:\s+|$)|>|---+$|\*\*\*+$|___+$)/.test(trimmed) ||
    DETAILS_OPEN_REGEX.test(trimmed) ||
    STANDALONE_IMAGE_REGEX.test(trimmed) ||
    LINKED_DATABASE_LINE_REGEX.test(trimmed)
  );
}

function parseBlockquoteLines(quoteLines: string[], quoteDepth = 1): TipTapNode {
  if (quoteDepth > MAX_SANITIZE_DEPTH) {
    throw new RangeError('Markdown nesting depth exceeds maximum allowed limit');
  }
  const firstLine = quoteLines[0] || '';
  const calloutMatch = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
  if (calloutMatch) {
    const variant = calloutMatch[1]!.toLowerCase();
    const innerLines = [calloutMatch[2] || '', ...quoteLines.slice(1)];
    const innerDoc = parseLinesToBlocks(innerLines, 0, quoteDepth);
    return {
      type: 'blockquote',
      attrs: { calloutVariant: variant },
      content: innerDoc.length > 0 ? innerDoc : [makeParagraph('')]
    };
  }
  const enhancedCalloutMatch = firstLine.match(/^\[!CALLOUT(?:\s+([^\]]*))?\]\s*(.*)$/i);
  if (enhancedCalloutMatch) {
    const metaRaw = enhancedCalloutMatch[1] ?? '';
    let color = 'default';
    let icon = '💡';
    for (const token of metaRaw.trim().split(/\s+/).filter(Boolean)) {
      const eqIdx = token.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = token.slice(0, eqIdx).toLowerCase();
      const val = token.slice(eqIdx + 1);
      if (key === 'color') {
        color = sanitizeCalloutColor(val);
      } else if (key === 'icon') {
        icon = sanitizePlainAttrString(val, 16) ?? '💡';
      }
    }
    const firstRest = enhancedCalloutMatch[2] || '';
    const innerLines = firstRest ? [firstRest, ...quoteLines.slice(1)] : quoteLines.slice(1);
    const innerDoc = parseLinesToBlocks(innerLines, 0, quoteDepth);
    return {
      type: 'callout',
      attrs: { icon, color },
      content: innerDoc.length > 0 ? innerDoc : [makeParagraph('')]
    };
  }
  const innerDoc = parseLinesToBlocks(quoteLines, 0, quoteDepth);
  return {
    type: 'blockquote',
    content: innerDoc.length > 0 ? innerDoc : [makeParagraph('')]
  };
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  listDepth: number,
  quoteDepth = 0
): { node: TipTapNode; nextIndex: number } {
  const firstMarker = parseListMarker(lines[startIdx]!.trimStart())!;
  const kind = firstMarker.kind;
  const orderedStart = firstMarker.start ?? 1;
  const items: TipTapNode[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      // Look ahead past blank lines
      let peek = i;
      while (peek < lines.length && lines[peek]!.trim() === '') peek++;
      if (peek >= lines.length) {
        i = peek;
        break;
      }
      const nextIndent = measureIndent(lines[peek]!);
      const nextMarker = parseListMarker(lines[peek]!.trimStart());
      if (nextMarker && nextMarker.kind === kind && Math.abs(nextIndent - baseIndent) <= 1) {
        i = peek;
        continue;
      }
      break;
    }

    const indent = measureIndent(line);
    const marker = parseListMarker(line.trimStart());
    if (!marker || marker.kind !== kind || Math.abs(indent - baseIndent) > 1) {
      break;
    }

    i += 1;
    const itemContent: TipTapNode[] = [];
    const firstParaLines = [marker.text];

    // Coalesce wrapped continuation lines belonging to the initial paragraph
    while (i < lines.length) {
      const nextLine = lines[i]!;
      const nextTrimmed = nextLine.trim();
      if (!nextTrimmed) break;
      const nextIndent = measureIndent(nextLine);
      if (nextIndent <= baseIndent) break;
      if (parseListMarker(nextLine.trimStart()) || isBlockStarter(nextTrimmed)) break;
      firstParaLines.push(nextLine.trimStart());
      i += 1;
    }
    itemContent.push(makeParagraphFromLines(firstParaLines));

    // Parse nested lists and subsequent indented blocks (multi-paragraph list items)
    while (i < lines.length) {
      let peek = i;
      let sawBlank = false;
      while (peek < lines.length && lines[peek]!.trim() === '') {
        sawBlank = true;
        peek += 1;
      }
      if (peek >= lines.length) break;

      const peekLine = lines[peek]!;
      const peekTrimmed = peekLine.trim();
      const peekIndent = measureIndent(peekLine);
      const peekMarker = parseListMarker(peekLine.trimStart());

      // Nested list directly underneath or after blank line
      if (peekMarker && peekIndent > baseIndent && listDepth < MAX_LIST_DEPTH) {
        const nested = parseListBlock(lines, peek, peekIndent, listDepth + 1, quoteDepth);
        itemContent.push(nested.node);
        i = nested.nextIndex;
        continue;
      }

      // Sibling item at baseIndent -> stop extending current item
      if (peekMarker && Math.abs(peekIndent - baseIndent) <= 1) {
        if (sawBlank && peekMarker.kind === kind) {
          i = peek;
        }
        break;
      }

      // Indented continuation block (must be >= baseIndent + 2)
      if (peekIndent >= baseIndent + 2) {
        i = peek;
        const fenceMatch = parseCodeFenceOpener(peekTrimmed);
        if (fenceMatch) {
          const { fenceLen, language } = fenceMatch;
          const codeLines: string[] = [];
          i += 1;
          while (i < lines.length) {
            const closeMatch = lines[i]!.trim().match(/^(`{3,})\s*$/);
            if (closeMatch && closeMatch[1]!.length >= fenceLen) {
              break;
            }
            codeLines.push(stripIndentColumns(lines[i]!, peekIndent));
            i += 1;
          }
          if (i < lines.length) i += 1;
          const codeText = codeLines.join('\n');
          itemContent.push({
            type: 'codeBlock',
            attrs: { language },
            content: codeText ? [{ type: 'text', text: codeText }] : []
          });
          continue;
        }

        if (peekTrimmed.startsWith('>')) {
          const quoteLines: string[] = [];
          while (i < lines.length && lines[i]!.trim().startsWith('>')) {
            quoteLines.push(lines[i]!.trimStart().replace(/^>\s?/, ''));
            i += 1;
          }
          itemContent.push(parseBlockquoteLines(quoteLines, quoteDepth + 1));
          continue;
        }

        const subParaLines: string[] = [];
        while (i < lines.length) {
          const subLine = lines[i]!;
          const subTrimmed = subLine.trim();
          if (!subTrimmed) break;
          const subIndent = measureIndent(subLine);
          if (subIndent < baseIndent + 2) break;
          if (parseListMarker(subLine.trimStart()) || isBlockStarter(subTrimmed)) break;
          subParaLines.push(subLine.trimStart());
          i += 1;
        }
        if (subParaLines.length === 0 && i < lines.length && !parseListMarker(lines[i]!.trimStart())) {
          subParaLines.push(lines[i]!.trimStart());
          i += 1;
        }
        if (subParaLines.length > 0) {
          itemContent.push(makeParagraphFromLines(subParaLines));
          continue;
        }
      }

      break;
    }

    if (kind === 'taskList') {
      items.push({
        type: 'taskItem',
        attrs: { checked: Boolean(marker.checked) },
        content: itemContent
      });
    } else {
      items.push({
        type: 'listItem',
        content: itemContent
      });
    }
  }

  const listNode: TipTapNode = {
    type: kind,
    ...(kind === 'orderedList' && orderedStart !== 1 ? { attrs: { start: orderedStart } } : {}),
    content: items
  };
  return { node: listNode, nextIndex: i };
}

function parseLinesToBlocks(lines: string[], listDepth = 0, quoteDepth = 0): TipTapNode[] {
  const content: TipTapNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (3+ backticks, variable-length fence per CommonMark)
    const fenceMatch = parseCodeFenceOpener(trimmed);
    if (fenceMatch) {
      const { fenceLen, language } = fenceMatch;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeMatch = lines[i]!.trim().match(/^(`{3,})\s*$/);
        if (closeMatch && closeMatch[1]!.length >= fenceLen) {
          break;
        }
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      const codeText = codeLines.join('\n');
      content.push({
        type: 'codeBlock',
        attrs: { language },
        content: codeText ? [{ type: 'text', text: codeText }] : []
      });
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      content.push({ type: 'horizontalRule' });
      i++;
      continue;
    }

    // Headings # .. ###### (H1-H6)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      content.push({
        type: 'heading',
        attrs: { level },
        content: parseInlineNodes(headingMatch[2]!.trim())
      });
      i++;
      continue;
    }

    // Lists (taskList, bulletList, orderedList) with indentation nesting & multi-paragraph items
    if (parseListMarker(line.trimStart())) {
      const parsed = parseListBlock(lines, i, measureIndent(line), listDepth, quoteDepth);
      content.push(parsed.node);
      i = parsed.nextIndex;
      continue;
    }

    // Linked Database comment marker
    const linkedDbMatch = trimmed.match(LINKED_DATABASE_LINE_REGEX);
    if (linkedDbMatch) {
      const databaseId = linkedDbMatch[1]!.toLowerCase();
      const viewId = linkedDbMatch[2]?.toLowerCase();
      content.push({
        type: 'linkedDatabase',
        attrs: { databaseId, ...(viewId ? { viewId } : {}) }
      });
      i++;
      continue;
    }

    // Standalone image line ![alt](src "title")
    const imageMatch = trimmed.match(STANDALONE_IMAGE_REGEX);
    if (imageMatch) {
      const alt = sanitizePlainAttrString(imageMatch[1] ?? '', 500);
      const rawSrc = imageMatch[2] ?? '';
      const title = sanitizePlainAttrString(imageMatch[3] ?? '', 300);
      if (isSafeImageUrl(rawSrc)) {
        content.push({
          type: 'image',
          attrs: {
            src: rawSrc.trim(),
            ...(alt ? { alt } : {}),
            ...(title ? { title } : {})
          }
        });
      } else if (alt) {
        content.push(makeParagraph(alt));
      }
      i++;
      continue;
    }

    // Toggle / Details block (<details> / <details open> ... </details>)
    const detailsOpenMatch = trimmed.match(DETAILS_OPEN_REGEX);
    if (detailsOpenMatch) {
      if (quoteDepth + 1 > MAX_SANITIZE_DEPTH) {
        throw new RangeError('Markdown nesting depth exceeds maximum allowed limit');
      }
      const isOpen = /\bopen\b/i.test(trimmed.slice(0, trimmed.indexOf('>') + 1));
      const inlineAfterOpen = (detailsOpenMatch[1] ?? '').trim();
      const innerLines: string[] = [];
      if (inlineAfterOpen) {
        if (DETAILS_CLOSE_REGEX.test(inlineAfterOpen)) {
          content.push({
            type: 'details',
            attrs: { open: isOpen },
            content: [{ type: 'detailsSummary' }, { type: 'detailsContent', content: [{ type: 'paragraph' }] }]
          });
          i++;
          continue;
        }
        innerLines.push(inlineAfterOpen);
      }
      i++;
      let nestedDetails = 1;
      let inFenceLen = 0;
      while (i < lines.length && nestedDetails > 0) {
        const curLine = lines[i]!;
        const curTrim = curLine.trim();
        if (inFenceLen > 0) {
          const closeFence = curTrim.match(/^(`{3,})\s*$/);
          if (closeFence && closeFence[1]!.length >= inFenceLen) {
            inFenceLen = 0;
          }
          innerLines.push(curLine);
          i++;
          continue;
        }
        const innerFence = parseCodeFenceOpener(curTrim);
        if (innerFence) {
          inFenceLen = innerFence.fenceLen;
          innerLines.push(curLine);
          i++;
          continue;
        }
        if (DETAILS_OPEN_REGEX.test(curTrim)) {
          nestedDetails += 1;
          innerLines.push(curLine);
          i++;
          continue;
        }
        if (DETAILS_CLOSE_REGEX.test(curTrim)) {
          nestedDetails -= 1;
          i++;
          if (nestedDetails === 0) break;
          innerLines.push(curLine);
          continue;
        }
        innerLines.push(curLine);
        i++;
      }

      let summaryNodes: TipTapNode[] = [];
      let bodyStartIdx = 0;
      while (bodyStartIdx < innerLines.length && innerLines[bodyStartIdx]!.trim() === '') {
        bodyStartIdx += 1;
      }
      if (bodyStartIdx < innerLines.length) {
        const sumMatch = innerLines[bodyStartIdx]!.trim().match(SUMMARY_LINE_REGEX);
        if (sumMatch) {
          summaryNodes = parseInlineNodes(sumMatch[1]!.trim());
          const trailingAfterSummary = (sumMatch[2] ?? '').trim();
          if (trailingAfterSummary) {
            innerLines[bodyStartIdx] = trailingAfterSummary;
          } else {
            bodyStartIdx += 1;
          }
        }
      }
      const bodyBlocks = parseLinesToBlocks(innerLines.slice(bodyStartIdx), listDepth, quoteDepth + 1);
      content.push({
        type: 'details',
        attrs: { open: isOpen },
        content: [
          summaryNodes.length > 0 ? { type: 'detailsSummary', content: summaryNodes } : { type: 'detailsSummary' },
          { type: 'detailsContent', content: bodyBlocks.length > 0 ? bodyBlocks : [{ type: 'paragraph' }] }
        ]
      });
      continue;
    }

    // GFM Pipe Table
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRowCells(lines[i]!);
      const alignments = parseTableAlignments(lines[i + 1]!);
      const colCount = Math.max(headerCells.length, alignments.length, 1);
      const rows: TipTapNode[] = [
        {
          type: 'tableRow',
          content: Array.from({ length: colCount }, (_, colIdx) =>
            makeTableCellNode('tableHeader', headerCells[colIdx] ?? '', alignments[colIdx])
          )
        }
      ];
      i += 2;
      while (i < lines.length) {
        const rowTrim = lines[i]!.trim();
        if (!rowTrim || !rowTrim.includes('|')) break;
        if (isBlockStarter(rowTrim) && !rowTrim.startsWith('|')) break;
        const rowCells = splitTableRowCells(lines[i]!);
        rows.push({
          type: 'tableRow',
          content: Array.from({ length: colCount }, (_, colIdx) =>
            makeTableCellNode('tableCell', rowCells[colIdx] ?? '', alignments[colIdx])
          )
        });
        i += 1;
      }
      content.push({ type: 'table', content: rows });
      continue;
    }

    // Blockquote & GitHub-style Callout (> [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION] / [!CALLOUT])
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trimStart().replace(/^>\s?/, ''));
        i++;
      }
      content.push(parseBlockquoteLines(quoteLines, quoteDepth + 1));
      continue;
    }

    // Default paragraph (coalesce consecutive plain lines, preserving trailing spaces for hardBreak)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !isBlockStarter(lines[i]!.trim()) &&
      !isTableStart(lines, i)
    ) {
      paraLines.push(lines[i]!.trimStart());
      i++;
    }
    if (paraLines.length === 0 && i < lines.length) {
      paraLines.push(lines[i]!.trimStart());
      i++;
    }
    content.push(makeParagraphFromLines(paraLines));
  }

  return content;
}

export function markdownToTipTapDoc(markdown: string): TipTapDoc {
  const raw = markdown || '';
  const normalized = raw.includes('\r') ? raw.replace(/\r\n/g, '\n') : raw;
  if (!normalized.trim()) {
    return { type: 'doc', content: [{ type: 'paragraph' }] };
  }

  const content = parseLinesToBlocks(normalized.split('\n'), 0);
  return {
    type: 'doc',
    content: content.length > 0 ? content : [{ type: 'paragraph' }]
  };
}

const MARK_ORDER: Record<TipTapMark['type'], number> = {
  link: 0,
  commentAnchor: 1,
  textStyle: 2,
  highlight: 3,
  underline: 4,
  bold: 5,
  strike: 6,
  italic: 7,
  code: 8
};

interface ActiveMarkEntry {
  mark: TipTapMark;
  italicDelim?: '*' | '_';
}

function openMarkDelim(entry: ActiveMarkEntry): string {
  switch (entry.mark.type) {
    case 'link':
      return '[';
    case 'commentAnchor':
      return '';
    case 'textStyle':
      return '';
    case 'highlight':
      return '==';
    case 'underline':
      return '<u>';
    case 'bold':
      return '**';
    case 'strike':
      return '~~';
    case 'italic':
      return entry.italicDelim ?? '*';
    case 'code':
      return '`';
  }
}

function closeMarkDelim(entry: ActiveMarkEntry): string {
  switch (entry.mark.type) {
    case 'link':
      return `](${String(entry.mark.attrs?.href ?? '')})`;
    case 'commentAnchor':
      return '';
    case 'textStyle':
      return '';
    case 'highlight':
      return '==';
    case 'underline':
      return '</u>';
    case 'bold':
      return '**';
    case 'strike':
      return '~~';
    case 'italic':
      return entry.italicDelim ?? '*';
    case 'code':
      return '`';
  }
}

function markKey(mark: TipTapMark): string {
  if (mark.type === 'link') return `link:${String(mark.attrs?.href ?? '')}`;
  if (mark.type === 'commentAnchor') return `commentAnchor:${String(mark.attrs?.anchorId ?? '')}`;
  if (mark.type === 'textStyle') return `textStyle:${String(mark.attrs?.color ?? '')}`;
  if (mark.type === 'highlight') return `highlight:${String(mark.attrs?.color ?? '')}`;
  return mark.type;
}

function markRunLength(nodes: TipTapNode[], startIdx: number, key: string): number {
  let len = 0;
  for (let j = startIdx; j < nodes.length; j++) {
    const node = nodes[j]!;
    if (node.type === 'hardBreak' || node.type === 'mention') break;
    if (!node.text) continue;
    const has = (node.marks ?? []).some((m) => m.type !== 'textStyle' && m.type !== 'commentAnchor' && markKey(m) === key);
    if (!has) break;
    len += 1;
  }
  return len;
}

function serializeInline(nodes?: TipTapNode[]): string {
  if (!Array.isArray(nodes) || nodes.length === 0) return '';
  let out = '';
  const active: ActiveMarkEntry[] = [];
  let justClosedAsterisk = false;

  const closeFrom = (targetLen: number) => {
    while (active.length > targetLen) {
      const popped = active.pop()!;
      const delim = closeMarkDelim(popped);
      out += delim;
      justClosedAsterisk = delim.endsWith('*');
    }
  };

  for (let idx = 0; idx < nodes.length; idx++) {
    const n = nodes[idx]!;
    if (n.type === 'hardBreak') {
      closeFrom(0);
      out += '  \n';
      justClosedAsterisk = false;
      continue;
    }
    if (n.type === 'mention') {
      closeFrom(0);
      const label = typeof n.attrs?.label === 'string' ? n.attrs.label.trim() : '';
      const mType = typeof n.attrs?.mentionType === 'string' ? n.attrs.mentionType : 'user';
      if (label) {
        out += mType === 'page' || mType === 'task' ? `[[${label}]]` : `@${label}`;
      }
      justClosedAsterisk = false;
      continue;
    }
    if (!n.text) continue;

    // Strip textStyle & commentAnchor in Markdown export so we never emit raw HTML or anchor metadata
    const target = dedupeMarks((n.marks ?? []).filter((m) => m.type !== 'textStyle' && m.type !== 'commentAnchor'));
    const targetKeys = new Set(target.map(markKey));

    let keepCount = 0;
    while (keepCount < active.length) {
      const cur = active[keepCount]!;
      if (!targetKeys.has(markKey(cur.mark))) break;
      if (cur.mark.type === 'code' && target.length > keepCount + 1) break;
      keepCount += 1;
    }

    closeFrom(keepCount);

    const activeKeys = new Set(active.map((e) => markKey(e.mark)));
    const toOpen = target.filter((m) => !activeKeys.has(markKey(m)));
    toOpen.sort((a, b) => {
      if (a.type === 'code' && b.type !== 'code') return 1;
      if (b.type === 'code' && a.type !== 'code') return -1;
      const runDiff = markRunLength(nodes, idx, markKey(b)) - markRunLength(nodes, idx, markKey(a));
      if (runDiff !== 0) return runDiff;
      return MARK_ORDER[a.type] - MARK_ORDER[b.type];
    });

    for (const m of toOpen) {
      const italicDelim: '*' | '_' | undefined =
        m.type === 'italic' ? (justClosedAsterisk ? '_' : '*') : undefined;
      const entry: ActiveMarkEntry = { mark: m, italicDelim };
      const delim = openMarkDelim(entry);
      out += delim;
      active.push(entry);
      justClosedAsterisk = false;
    }

    out += n.text;
    justClosedAsterisk = false;
  }

  closeFrom(0);
  return out;
}

function indentBlockText(blockMd: string, indent: string): string {
  return blockMd
    .split('\n')
    .map((line) => (line.length > 0 ? `${indent}${line}` : ''))
    .join('\n');
}

function indentContinuationLines(md: string, indent: string): string {
  const parts = md.split('\n');
  if (parts.length <= 1) return md;
  return [parts[0]!, ...parts.slice(1).map((l) => (l.length > 0 ? `${indent}${l}` : ''))].join('\n');
}

function serializeListItem(item: TipTapNode, markerPrefix: string, indent: string): string {
  const children = item.content || [];
  const childIndent = `${indent}  `;
  if (children.length === 0) {
    return markerPrefix.trimEnd();
  }

  const first = children[0]!;
  let result: string;
  if (first.type === 'paragraph') {
    const inlineMd = serializeInline(first.content);
    result = inlineMd.length > 0 ? `${markerPrefix}${indentContinuationLines(inlineMd, childIndent)}` : markerPrefix.trimEnd();
  } else {
    result = `${markerPrefix.trimEnd()}\n${indentBlockText(serializeBlockNode(first, childIndent), childIndent)}`;
  }

  for (let idx = 1; idx < children.length; idx++) {
    const child = children[idx]!;
    if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
      const nestedMd = serializeBlockNode(child, childIndent);
      if (nestedMd) {
        result += `\n${nestedMd}`;
      }
    } else {
      const childMd = serializeBlockNode(child, '');
      if (childMd) {
        result += `\n\n${indentBlockText(childMd, childIndent)}`;
      }
    }
  }
  return result;
}

function serializeBlockNode(node: TipTapNode, indent = ''): string {
  if (node.type === 'heading') {
    const lvl = Number(node.attrs?.level || 1);
    return `${'#'.repeat(Math.min(6, Math.max(1, lvl)))} ${serializeInline(node.content)}`;
  }
  if (node.type === 'paragraph') {
    return serializeInline(node.content);
  }
  if (node.type === 'codeBlock') {
    const lang = String(node.attrs?.language || '').replace(/[`\r\n]/g, '');
    const body = (node.content || []).map((c) => c.text || '').join('');
    let maxRun = 0;
    for (const m of body.matchAll(/`+/g)) {
      if (m[0].length > maxRun) maxRun = m[0].length;
    }
    const fence = '`'.repeat(Math.max(3, maxRun + 1));
    return `${fence}${lang}\n${body}\n${fence}`;
  }
  if (node.type === 'horizontalRule') {
    return '---';
  }
  if (node.type === 'bulletList') {
    return (node.content || []).map((li) => serializeListItem(li, `${indent}- `, indent)).join('\n');
  }
  if (node.type === 'orderedList') {
    const start =
      typeof node.attrs?.start === 'number' && Number.isInteger(node.attrs.start) && node.attrs.start >= 1
        ? node.attrs.start
        : 1;
    return (node.content || []).map((li, idx) => serializeListItem(li, `${indent}${start + idx}. `, indent)).join('\n');
  }
  if (node.type === 'taskList') {
    return (node.content || [])
      .map((ti) => {
        const mark = ti.attrs?.checked ? 'x' : ' ';
        return serializeListItem(ti, `${indent}- [${mark}] `, indent);
      })
      .join('\n');
  }
  if (node.type === 'blockquote') {
    const variantRaw = typeof node.attrs?.calloutVariant === 'string' ? node.attrs.calloutVariant.toLowerCase() : '';
    const hasVariant = ALLOWED_CALLOUT_VARIANTS.has(variantRaw);
    const innerChildren = node.content || [];
    const innerMd = serializeBlockNodes(innerChildren);
    const rawLines = innerMd ? innerMd.split('\n') : [];

    if (hasVariant) {
      const tag = `[!${variantRaw.toUpperCase()}]`;
      if (rawLines.length === 0) {
        return `> ${tag}`;
      }
      const firstIsPara = innerChildren[0]?.type === 'paragraph';
      if (firstIsPara && rawLines[0]!.length > 0) {
        const rest = rawLines.slice(1).map((l) => (l.length > 0 ? `> ${l}` : '>'));
        return [`> ${tag} ${rawLines[0]}`, ...rest].join('\n');
      }
      return [`> ${tag}`, ...rawLines.map((l) => (l.length > 0 ? `> ${l}` : '>'))].join('\n');
    }

    return rawLines.map((l) => (l.length > 0 ? `> ${l}` : '>')).join('\n');
  }
  if (node.type === 'callout') {
    const icon = sanitizePlainAttrString(node.attrs?.icon, 16) ?? '💡';
    const color = sanitizeCalloutColor(node.attrs?.color);
    const metaParts: string[] = [];
    if (color !== 'default') metaParts.push(`color=${color}`);
    if (icon !== '💡') metaParts.push(`icon=${icon}`);
    const tag = metaParts.length > 0 ? `[!CALLOUT ${metaParts.join(' ')}]` : '[!CALLOUT]';
    const innerChildren = node.content || [];
    const innerMd = serializeBlockNodes(innerChildren);
    const rawLines = innerMd ? innerMd.split('\n') : [];
    if (rawLines.length === 0) {
      return `> ${tag}`;
    }
    const firstIsPara = innerChildren[0]?.type === 'paragraph';
    if (firstIsPara && rawLines[0]!.length > 0) {
      const rest = rawLines.slice(1).map((l) => (l.length > 0 ? `> ${l}` : '>'));
      return [`> ${tag} ${rawLines[0]}`, ...rest].join('\n');
    }
    return [`> ${tag}`, ...rawLines.map((l) => (l.length > 0 ? `> ${l}` : '>'))].join('\n');
  }
  if (node.type === 'details') {
    const open = Boolean(node.attrs?.open);
    const children = node.content || [];
    const summaryNode = children.find((c) => c.type === 'detailsSummary');
    const contentNode = children.find((c) => c.type === 'detailsContent');
    const summaryMd = serializeInline(summaryNode?.content);
    const bodyMd = serializeBlockNodes(contentNode?.content || []);
    return `<details${open ? ' open' : ''}>\n<summary>${summaryMd}</summary>${bodyMd ? `\n\n${bodyMd}` : ''}\n</details>`;
  }
  if (node.type === 'table') {
    const rows = (node.content || []).filter((r) => r.type === 'tableRow');
    if (rows.length === 0) return '';
    const serializeCell = (cell: TipTapNode): string => {
      const cellMd = serializeBlockNodes(cell.content || []);
      return cellMd.replace(/\s*\n\s*/g, '<br>').replace(/\|/g, '\\|').trim();
    };
    const firstRowCells = rows[0]!.content || [];
    const colCount = Math.max(firstRowCells.length, 1);
    const formatRow = (row: TipTapNode): string => {
      const cells = row.content || [];
      const rendered = Array.from({ length: colCount }, (_, idx) =>
        cells[idx] ? serializeCell(cells[idx]!) : ''
      );
      return `| ${rendered.join(' | ')} |`;
    };
    const sepCells = Array.from({ length: colCount }, (_, idx) => {
      const align = firstRowCells[idx]?.attrs?.align;
      if (align === 'center') return ':---:';
      if (align === 'right') return '---:';
      if (align === 'left') return ':---';
      return '---';
    });
    const outLines = [formatRow(rows[0]!), `| ${sepCells.join(' | ')} |`];
    for (let r = 1; r < rows.length; r++) {
      outLines.push(formatRow(rows[r]!));
    }
    return outLines.join('\n');
  }
  if (node.type === 'image') {
    const rawSrc = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
    if (!isSafeImageUrl(rawSrc)) return '';
    const alt = (sanitizePlainAttrString(node.attrs?.alt, 500) ?? '').replace(/[\[\]]/g, '');
    const title = sanitizePlainAttrString(node.attrs?.title, 300);
    return title
      ? `![${alt}](${rawSrc.trim()} "${title.replace(/"/g, '\\"')}")`
      : `![${alt}](${rawSrc.trim()})`;
  }
  if (node.type === 'linkedDatabase') {
    const rawDbId = typeof node.attrs?.databaseId === 'string' ? node.attrs.databaseId.trim() : '';
    if (!UUID_REGEX.test(rawDbId)) return '';
    const rawViewId = typeof node.attrs?.viewId === 'string' ? node.attrs.viewId.trim() : '';
    const viewSuffix = rawViewId && UUID_REGEX.test(rawViewId) ? `:${rawViewId.toLowerCase()}` : '';
    return `<!-- linked-database:${rawDbId.toLowerCase()}${viewSuffix} -->`;
  }
  return '';
}

function serializeBlockNodes(nodes: TipTapNode[]): string {
  const blocks: string[] = [];
  for (const node of nodes) {
    const md = serializeBlockNode(node, '');
    if (md.length > 0) {
      blocks.push(md);
    }
  }
  return blocks.join('\n\n');
}

export function tipTapDocToMarkdown(doc: TipTapDoc | null | undefined): string {
  if (!doc || !Array.isArray(doc.content)) return '';
  return serializeBlockNodes(doc.content);
}

export function extractPlainTextFromTipTap(node: unknown): string {
  const parts: string[] = [];
  let visited = 0;

  function walk(cur: unknown, depth: number): void {
    if (depth > MAX_SANITIZE_DEPTH || visited >= MAX_SANITIZE_NODES) return;
    if (!cur || typeof cur !== 'object') return;
    visited += 1;
    const obj = cur as Record<string, unknown>;
    if (typeof obj.text === 'string' && obj.text.trim()) {
      parts.push(obj.text);
    }
    if (obj.type === 'image' && obj.attrs && typeof obj.attrs === 'object') {
      const attrs = obj.attrs as Record<string, unknown>;
      const alt = typeof attrs.alt === 'string' ? attrs.alt.trim() : '';
      const caption = typeof attrs.caption === 'string' ? attrs.caption.trim() : '';
      if (alt) parts.push(alt);
      if (caption && caption !== alt) parts.push(caption);
    } else if (obj.type === 'mention' && obj.attrs && typeof obj.attrs === 'object') {
      const attrs = obj.attrs as Record<string, unknown>;
      const label = typeof attrs.label === 'string' ? attrs.label.trim() : '';
      if (label) {
        parts.push(attrs.mentionType === 'user' ? `@${label}` : label);
      }
    }
    if (Array.isArray(obj.content)) {
      for (const child of obj.content) {
        walk(child, depth + 1);
      }
    }
  }

  walk(node, 0);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extracts unique, lowercase-normalized user UUIDs referenced by TipTap `mention` nodes
 * with `mentionType === 'user'`. Strictly bounded by MAX_SANITIZE_DEPTH & MAX_SANITIZE_NODES
 * and filters to valid UUIDs only so downstream PostgreSQL UUID queries never throw 22P02.
 */
export function extractUserMentionIdsFromTipTap(node: unknown): string[] {
  const ids = new Set<string>();
  let visited = 0;

  function walk(cur: unknown, depth: number): void {
    if (depth > MAX_SANITIZE_DEPTH || visited >= MAX_SANITIZE_NODES) return;
    if (!cur || typeof cur !== 'object') return;
    visited += 1;
    const obj = cur as Record<string, unknown>;
    if (obj.type === 'mention' && obj.attrs && typeof obj.attrs === 'object' && !Array.isArray(obj.attrs)) {
      const attrs = obj.attrs as Record<string, unknown>;
      const mType = typeof attrs.mentionType === 'string' ? attrs.mentionType.trim().toLowerCase() : '';
      const rawId = typeof attrs.id === 'string' ? attrs.id.trim() : '';
      if (mType === 'user' && UUID_REGEX.test(rawId)) {
        ids.add(rawId.toLowerCase());
      }
    }
    if (Array.isArray(obj.content)) {
      for (const child of obj.content) {
        walk(child, depth + 1);
      }
    }
  }

  walk(node, 0);
  return Array.from(ids);
}

