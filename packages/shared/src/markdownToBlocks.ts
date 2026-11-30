/**
 * Deterministic Bidirectional Markdown <-> TipTap JSON Document Converter + Plain-Text Extractor.
 * Used identically on apps/api (Agent Push API & PostgreSQL search indexing) and apps/web (TipTap Editor).
 * Blocks unsafe javascript:/data: link schemes to prevent stored XSS.
 */

export interface TipTapMark {
  type: 'bold' | 'italic' | 'strike' | 'code' | 'link';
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
  'hardBreak'
]);

const BLOCK_NODE_TYPES = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'codeBlock',
  'blockquote',
  'horizontalRule'
]);

const INLINE_NODE_TYPES = new Set(['text', 'hardBreak']);

const ALLOWED_CHILDREN_BY_PARENT: Record<string, Set<string>> = {
  doc: BLOCK_NODE_TYPES,
  blockquote: BLOCK_NODE_TYPES,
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
  for (const item of rawMarks) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const type = obj.type;
    if (type === 'bold' || type === 'italic' || type === 'strike' || type === 'code') {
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
    }
  }
  return clean.length > 0 ? clean : undefined;
}

function sanitizeNodeAttrs(type: string, rawAttrs: unknown): Record<string, unknown> | undefined {
  if (!rawAttrs || typeof rawAttrs !== 'object') return undefined;
  const attrs = rawAttrs as Record<string, unknown>;
  if (type === 'heading') {
    const lvl = Number(attrs.level);
    return { level: Number.isInteger(lvl) ? Math.min(6, Math.max(1, lvl)) : 1 };
  }
  if (type === 'taskItem') {
    return { checked: Boolean(attrs.checked) };
  }
  if (type === 'codeBlock') {
    const lang = typeof attrs.language === 'string' ? attrs.language.replace(/[^a-zA-Z0-9_.+-]/g, '').slice(0, 32) : 'plaintext';
    return { language: lang || 'plaintext' };
  }
  if (type === 'blockquote' && typeof attrs.calloutVariant === 'string') {
    const v = attrs.calloutVariant.toLowerCase();
    if (ALLOWED_CALLOUT_VARIANTS.has(v)) {
      return { calloutVariant: v };
    }
  }
  if (type === 'orderedList' && typeof attrs.start === 'number' && Number.isInteger(attrs.start) && attrs.start >= 1) {
    return { start: attrs.start };
  }
  return undefined;
}

/**
 * Strictly sanitizes client-supplied TipTap JSON documents before persistence:
 * - Allow-lists node types, mark types, and node attributes
 * - Enforces valid ProseMirror parent-child node containment
 * - Strips unsafe link href schemes (javascript:, data:, //evil.com, control/C1/Unicode chars)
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

    const attrs = sanitizeNodeAttrs(obj.type, obj.attrs);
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
      if ((obj.type === 'bulletList' || obj.type === 'orderedList' || obj.type === 'taskList') && children.length === 0) {
        return null;
      }
      if ((obj.type === 'blockquote' || obj.type === 'listItem' || obj.type === 'taskItem') && children.length === 0) {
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

function dedupeMarks(marks: TipTapMark[]): TipTapMark[] {
  const seen = new Set<string>();
  const out: TipTapMark[] = [];
  for (const m of marks) {
    const key = m.type === 'link' ? `link:${String(m.attrs?.href ?? '')}` : m.type;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(m);
    }
  }
  return out;
}

function marksEqual(a?: TipTapMark[], b?: TipTapMark[]): boolean {
  const ma = a ?? [];
  const mb = b ?? [];
  if (ma.length !== mb.length) return false;
  for (let i = 0; i < ma.length; i++) {
    if (ma[i]!.type !== mb[i]!.type) return false;
    if (ma[i]!.type === 'link' && ma[i]!.attrs?.href !== mb[i]!.attrs?.href) return false;
  }
  return true;
}

type InlineDelimiter = '***' | '**' | '~~' | '*' | '_';

interface LinkHrefInfo {
  href: string;
  totalEnd: number;
}

interface InlineScanContext {
  text: string;
  noBacktickFrom: number;
  noStarFrom: number;
  noCloserFrom: Record<InlineDelimiter, number>;
  // -2 = uncomputed, -1 = no valid ']' / invalid '](...)' ahead, >= 0 = index of ']'
  linkStopCache: Int32Array | null;
  matchingParen: Int32Array | null;
  linkHrefByClose: Map<number, LinkHrefInfo | null> | null;
}

function createInlineScanContext(text: string): InlineScanContext {
  const len = text.length;
  return {
    text,
    noBacktickFrom: len,
    noStarFrom: len,
    noCloserFrom: {
      '***': len,
      '**': len,
      '~~': len,
      '*': len,
      _: len
    },
    linkStopCache: null,
    matchingParen: null,
    linkHrefByClose: null
  };
}

function findNextBacktick(ctx: InlineScanContext, fromIdx: number): number {
  if (fromIdx >= ctx.noBacktickFrom) return -1;
  const hit = ctx.text.indexOf('`', fromIdx);
  if (hit === -1 && fromIdx < ctx.noBacktickFrom) {
    ctx.noBacktickFrom = fromIdx;
  }
  return hit;
}

function findMatchingParen(ctx: InlineScanContext, openParenIdx: number): number {
  const { text } = ctx;
  if (text.length <= 64) {
    let pIdx = openParenIdx + 1;
    let parenDepth = 1;
    while (pIdx < text.length && parenDepth > 0) {
      const pch = text[pIdx];
      if (pch === '\n') return -1;
      if (pch === '(') parenDepth += 1;
      else if (pch === ')') parenDepth -= 1;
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
      const ch = text[i];
      if (ch === '(') {
        stack.push(i);
      } else if (ch === ')') {
        const openIdx = stack.pop();
        if (openIdx !== undefined) {
          map[openIdx] = i;
        }
      } else if (ch === '\n') {
        stack.length = 0;
      }
    }
    ctx.matchingParen = map;
  }

  return ctx.matchingParen[openParenIdx] ?? -1;
}

function resolveCloseBracketLink(ctx: InlineScanContext, closeBracket: number): LinkHrefInfo | null {
  const { text } = ctx;
  if (ctx.linkHrefByClose) {
    const cached = ctx.linkHrefByClose.get(closeBracket);
    if (cached !== undefined) return cached;
  }

  let resolved: LinkHrefInfo | null = null;
  if (text[closeBracket + 1] === '(') {
    const pIdx = findMatchingParen(ctx, closeBracket + 1);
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

  if (text.length > 64) {
    if (!ctx.linkHrefByClose) {
      ctx.linkHrefByClose = new Map();
    }
    ctx.linkHrefByClose.set(closeBracket, resolved);
  }
  return resolved;
}

function findClosingDelimiter(ctx: InlineScanContext, fromIdx: number, delim: InlineDelimiter): number {
  const { text } = ctx;
  if (fromIdx >= ctx.noCloserFrom[delim]) {
    return -1;
  }

  let idx = fromIdx;
  let insideSingleAsterisk = false;

  while (idx < text.length) {
    if (text[idx] === '`') {
      const nextTick = findNextBacktick(ctx, idx + 1);
      if (nextTick !== -1) {
        idx = nextTick + 1;
        continue;
      }
    }
    if (text[idx] === '[') {
      const linkMatch = findMarkdownLinkEnd(ctx, idx);
      if (linkMatch) {
        idx = linkMatch.totalEnd;
        continue;
      }
    }

    if (delim === '***') {
      if (text.startsWith('***', idx)) {
        return idx;
      }
      if (text.startsWith('**', idx) || text[idx] === '*') {
        return -1;
      }
      idx += 1;
      continue;
    }

    if (delim === '**') {
      if (text.startsWith('**', idx)) {
        // Only treat the last two '*' of '***' as closing '**' when an inner single '*' is still unclosed
        if (text[idx + 2] === '*' && insideSingleAsterisk) {
          return idx + 1;
        }
        return idx;
      }
      if (text[idx] === '*') {
        insideSingleAsterisk = !insideSingleAsterisk;
      }
      idx += 1;
      continue;
    }

    if (delim === '*') {
      if (text[idx] === '*') {
        if (text[idx + 1] === '*') {
          if (text[idx + 2] === '*') {
            return idx;
          }
          const innerBoldClose = text.indexOf('**', idx + 2);
          if (innerBoldClose !== -1) {
            idx = innerBoldClose + 2;
            continue;
          }
          return idx;
        }
        return idx;
      }
      idx += 1;
      continue;
    }

    if (delim === '_') {
      if (text[idx] === '_') {
        const prev = text[idx - 1] ?? '';
        const next = text[idx + 1] ?? '';
        const precededBySpace = !prev || /\s/.test(prev);
        const followedByAlnum = /[a-zA-Z0-9]/.test(next);
        if (!precededBySpace && !followedByAlnum) {
          return idx;
        }
      }
      idx += 1;
      continue;
    }

    if (text.startsWith(delim, idx)) {
      return idx;
    }
    idx += 1;
  }

  if (fromIdx < ctx.noCloserFrom[delim]) {
    ctx.noCloserFrom[delim] = fromIdx;
  }
  return -1;
}

function findMarkdownLinkEnd(
  ctx: InlineScanContext,
  openBracketIdx: number
): { labelEnd: number; href: string; totalEnd: number } | null {
  const { text } = ctx;
  const useCache = text.length > 64;
  if (useCache && !ctx.linkStopCache) {
    ctx.linkStopCache = new Int32Array(text.length);
    ctx.linkStopCache.fill(-2);
  }
  const cache = ctx.linkStopCache;

  let closeBracket = -1;
  let visitedBrackets: number[] | null = null;

  if (cache && cache[openBracketIdx] !== -2) {
    closeBracket = cache[openBracketIdx]!;
    if (closeBracket === -1) return null;
  } else {
    let idx = openBracketIdx + 1;
    visitedBrackets = cache ? [openBracketIdx] : null;

    while (idx < text.length) {
      const ch = text[idx];
      if (ch === '`') {
        const nextTick = findNextBacktick(ctx, idx + 1);
        if (nextTick !== -1) {
          idx = nextTick + 1;
          continue;
        }
      }
      if (ch === '\n') {
        closeBracket = -1;
        break;
      }
      if (ch === ']') {
        closeBracket = idx;
        break;
      }
      if (ch === '[' && cache) {
        const cachedNext = cache[idx]!;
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
        cache[visitedBrackets[v]!] = -1;
      }
    }
    return null;
  }

  const resolved = resolveCloseBracketLink(ctx, closeBracket);
  if (!resolved) {
    if (cache) {
      if (visitedBrackets) {
        for (let v = 0; v < visitedBrackets.length; v++) {
          cache[visitedBrackets[v]!] = -1;
        }
      } else {
        cache[openBracketIdx] = -1;
      }
    }
    return null;
  }

  if (cache && visitedBrackets) {
    for (let v = 0; v < visitedBrackets.length; v++) {
      cache[visitedBrackets[v]!] = closeBracket;
    }
  }

  if (closeBracket > openBracketIdx + 1) {
    return { labelEnd: closeBracket, href: resolved.href, totalEnd: resolved.totalEnd };
  }
  return null;
}

function appendNodes(target: TipTapNode[], items: TipTapNode[]): void {
  for (let i = 0; i < items.length; i++) {
    target.push(items[i]!);
  }
}

function mergeAdjacentTextNodes(nodes: TipTapNode[]): TipTapNode[] {
  const merged: TipTapNode[] = [];
  for (const node of nodes) {
    if (node.type !== 'text' || !node.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.type === 'text' && marksEqual(prev.marks, node.marks)) {
      prev.text = `${prev.text ?? ''}${node.text}`;
    } else {
      merged.push(node);
    }
  }
  return merged;
}

function parseInlineNodes(text: string, inheritedMarks: TipTapMark[] = [], depth = 0): TipTapNode[] {
  if (!text) return [];
  if (depth > MAX_INLINE_DEPTH) {
    const marks = dedupeMarks(inheritedMarks);
    return [{ type: 'text', text, ...(marks.length > 0 ? { marks } : {}) }];
  }

  const ctx = createInlineScanContext(text);
  const nodes: TipTapNode[] = [];
  let plainStart = 0;
  let idx = 0;

  const flushPlain = (endIdx: number) => {
    if (endIdx > plainStart) {
      const marks = dedupeMarks(inheritedMarks);
      nodes.push({
        type: 'text',
        text: text.slice(plainStart, endIdx),
        ...(marks.length > 0 ? { marks } : {})
      });
    }
  };

  while (idx < text.length) {
    const ch = text[idx]!;

    // 1. Atomic inline code span `...`
    if (ch === '`') {
      const closeTick = findNextBacktick(ctx, idx + 1);
      if (closeTick !== -1 && closeTick > idx + 1) {
        flushPlain(idx);
        const marks = dedupeMarks([...inheritedMarks, { type: 'code' }]);
        nodes.push({ type: 'text', text: text.slice(idx + 1, closeTick), marks });
        idx = closeTick + 1;
        plainStart = idx;
        continue;
      }
    }

    // 2. Bold + Italic ***...*** (or outer '*' wrapping inner '**...**' when '**' appears first)
    if (text.startsWith('***', idx)) {
      const close = findClosingDelimiter(ctx, idx + 3, '***');
      if (close > idx + 3) {
        flushPlain(idx);
        appendNodes(
          nodes,
          parseInlineNodes(
            text.slice(idx + 3, close),
            [...inheritedMarks, { type: 'bold' }, { type: 'italic' }],
            depth + 1
          )
        );
        idx = close + 3;
        plainStart = idx;
        continue;
      }
      let hasNextDoubleStar = false;
      if (idx + 3 < ctx.noStarFrom) {
        const firstStar = text.indexOf('*', idx + 3);
        if (firstStar === -1) {
          ctx.noStarFrom = idx + 3;
        } else {
          hasNextDoubleStar = text[firstStar + 1] === '*';
        }
      }
      if (hasNextDoubleStar) {
        const closeOuterItalic = findClosingDelimiter(ctx, idx + 1, '*');
        if (closeOuterItalic > idx + 1) {
          flushPlain(idx);
          appendNodes(
            nodes,
            parseInlineNodes(
              text.slice(idx + 1, closeOuterItalic),
              [...inheritedMarks, { type: 'italic' }],
              depth + 1
            )
          );
          idx = closeOuterItalic + 1;
          plainStart = idx;
          continue;
        }
      }
    }

    // 3. Bold **...**
    if (text.startsWith('**', idx)) {
      const close = findClosingDelimiter(ctx, idx + 2, '**');
      if (close > idx + 2) {
        flushPlain(idx);
        appendNodes(nodes, parseInlineNodes(text.slice(idx + 2, close), [...inheritedMarks, { type: 'bold' }], depth + 1));
        idx = close + 2;
        plainStart = idx;
        continue;
      }
    }

    // 4. Strikethrough ~~...~~
    if (text.startsWith('~~', idx)) {
      const close = findClosingDelimiter(ctx, idx + 2, '~~');
      if (close > idx + 2) {
        flushPlain(idx);
        appendNodes(
          nodes,
          parseInlineNodes(text.slice(idx + 2, close), [...inheritedMarks, { type: 'strike' }], depth + 1)
        );
        idx = close + 2;
        plainStart = idx;
        continue;
      }
    }

    // 5. Italic *...*
    if (ch === '*' && text[idx + 1] !== '*') {
      const close = findClosingDelimiter(ctx, idx + 1, '*');
      if (close > idx + 1) {
        flushPlain(idx);
        appendNodes(
          nodes,
          parseInlineNodes(text.slice(idx + 1, close), [...inheritedMarks, { type: 'italic' }], depth + 1)
        );
        idx = close + 1;
        plainStart = idx;
        continue;
      }
    }

    // 5b. Non-intraword italic _..._
    if (ch === '_') {
      const prev = idx > 0 ? text[idx - 1]! : '';
      const next = text[idx + 1] ?? '';
      if (!/[a-zA-Z0-9]/.test(prev) && next && !/\s/.test(next)) {
        const close = findClosingDelimiter(ctx, idx + 1, '_');
        if (close > idx + 1) {
          flushPlain(idx);
          appendNodes(
            nodes,
            parseInlineNodes(text.slice(idx + 1, close), [...inheritedMarks, { type: 'italic' }], depth + 1)
          );
          idx = close + 1;
          plainStart = idx;
          continue;
        }
      }
    }

    // 6. Link [label](href)
    if (ch === '[') {
      const linkMatch = findMarkdownLinkEnd(ctx, idx);
      if (linkMatch) {
        flushPlain(idx);
        const label = text.slice(idx + 1, linkMatch.labelEnd);
        const nextMarks =
          linkMatch.href && isSafeLinkUrl(linkMatch.href)
            ? [
                ...inheritedMarks,
                { type: 'link' as const, attrs: { href: linkMatch.href, target: '_blank', rel: 'noopener noreferrer' } }
              ]
            : inheritedMarks;
        appendNodes(nodes, parseInlineNodes(label, nextMarks, depth + 1));
        idx = linkMatch.totalEnd;
        plainStart = idx;
        continue;
      }
    }

    idx += 1;
  }

  flushPlain(text.length);
  return mergeAdjacentTextNodes(nodes);
}

function makeParagraphFromLines(rawLines: string[]): TipTapNode {
  const segments: string[] = [];
  let currentParts: string[] = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx]!.replace(/\r$/, '');
    const isLast = idx === rawLines.length - 1;
    const hasHardBreak = !isLast && /(?: {2,}|\\)$/.test(raw);
    const cleaned = raw.replace(/\\$/, '').trim();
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
    appendNodes(content, parseInlineNodes(segments[s]!));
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

function isBlockStarter(trimmed: string): boolean {
  return /^(?:`{3,}[^`]*$|#{1,6}\s+|[-*](?:\s+|$)|\d+\.(?:\s+|$)|>|---+$|\*\*\*+$|___+$)/.test(trimmed);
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

    // Blockquote & GitHub-style Callout (> [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION])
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
    while (i < lines.length && lines[i]!.trim() !== '' && !isBlockStarter(lines[i]!.trim())) {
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
  const normalized = (markdown || '').replace(/\r\n/g, '\n');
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
  bold: 1,
  strike: 2,
  italic: 3,
  code: 4
};

interface ActiveMarkEntry {
  mark: TipTapMark;
  italicDelim?: '*' | '_';
}

function openMarkDelim(entry: ActiveMarkEntry): string {
  switch (entry.mark.type) {
    case 'link':
      return '[';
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
  return mark.type === 'link' ? `link:${String(mark.attrs?.href ?? '')}` : mark.type;
}

function markRunLength(nodes: TipTapNode[], startIdx: number, key: string): number {
  let len = 0;
  for (let j = startIdx; j < nodes.length; j++) {
    const node = nodes[j]!;
    if (node.type === 'hardBreak') break;
    if (!node.text) continue;
    const has = (node.marks ?? []).some((m) => markKey(m) === key);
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
    if (!n.text) continue;

    const target = dedupeMarks(n.marks ?? []);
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
    if (Array.isArray(obj.content)) {
      for (const child of obj.content) {
        walk(child, depth + 1);
      }
    }
  }

  walk(node, 0);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
