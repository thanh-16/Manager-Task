import { describe, expect, it } from 'vitest';
import {
  ActivityEntityTypeSchema,
  ActivityListResponseSchema,
  ActivityLogSchema,
  AddFavoriteSchema,
  AdminResetPasswordSchema,
  AgentCreateCommentSchema,
  AgentPushTaskSchema,
  AgentUpdatePageSchema,
  AgentUpdateTaskSchema,
  BULK_ITEM_MAX_BATCH,
  BulkDeleteItemsResponseSchema,
  BulkDeleteItemsSchema,
  BulkUpdateItemsResponseSchema,
  BulkUpdateItemsSchema,
  ChangePasswordSchema,
  CommentAnchorIdSchema,
  CommentSchema,
  CoverImageSchema,
  CoverPositionSchema,
  CreateApiKeySchema,
  CreateCommentSchema,
  CreateDatabaseItemSchema,
  CreatePageSchema,
  CreatePageVersionSchema,
  CreatePropertySchema,
  CreateSpaceSchema,
  CreateViewSchema,
  DatabaseColumnCalculationSchema,
  DatabasePropertyConfigSchema,
  DatabaseViewCalendarModeSchema,
  DatabaseViewConfigSchema,
  DatabaseViewFilterSchema,
  DatabaseViewFiltersQuerySchema,
  DatabaseViewGalleryCoverSchema,
  DatabaseViewSchema,
  DatabaseViewSortsQuerySchema,
  DatabaseViewTypeSchema,
  FavoriteItemSchema,
  FavoriteTargetTypeSchema,
  ListActivityQuerySchema,
  ListNotificationsQuerySchema,
  ListPageVersionsQuerySchema,
  LoginRequestSchema,
  MAX_CANONICAL_DEPTH,
  MAX_COMMENT_ANCHORS_PER_TEXT_NODE,
  MarkAllNotificationsReadResponseSchema,
  MarkNotificationReadSchema,
  MoveDatabaseItemSchema,
  NotificationSchema,
  NotificationTypeSchema,
  NotificationsListResponseSchema,
  PageDetailSchema,
  PageFontFamilySchema,
  PageVersionDetailSchema,
  PageVersionSnapshotReasonSchema,
  PageVersionSummarySchema,
  PageVersionsListResponseSchema,
  ProblemDetailsSchema,
  REBALANCE_KEY_LENGTH_THRESHOLD,
  RestorePageVersionResponseSchema,
  isSafeCommentAnchorId,
  isValidCoverImage,
  RealtimeEventSchema,
  RealtimeEventSourceSchema,
  RegisterUserRequestSchema,
  SearchHitSchema,
  SearchKindSchema,
  SearchQuerySchema,
  SearchResponseSchema,
  SwitchWorkspaceSchema,
  UnreadCountResponseSchema,
  UpdateCommentSchema,
  UpdateDatabaseItemSchema,
  UpdateDatabaseSchema,
  UpdateMemberRoleSchema,
  UpdateMemberSchema,
  UpdatePageSchema,
  UpdateProfileSchema,
  UpdatePropertySchema,
  UpdateSpaceSchema,
  UpdateViewSchema,
  UpdateWorkspaceSchema,
  WS_MAX_PAYLOAD_BYTES,
  WsClientYjsMessageSchema,
  WsServerYjsMessageSchema,
  YJS_AWARENESS_MAX_BYTES,
  YJS_BASE64_MAX_LENGTH,
  YJS_STATE_VECTOR_MAX_BYTES,
  YJS_UPDATE_MAX_BYTES,
  YjsAwarenessBase64Schema,
  YjsBase64PayloadSchema,
  YjsEpochSchema,
  YjsLeaveMessageSchema,
  YjsResetReasonSchema,
  YjsStateVectorBase64Schema,
  decodedBase64ByteLength,
  canonicalJsonSha256Hex,
  canonicalJsonStringify,
  ALLOWED_BLOCK_BG_COLORS,
  ALLOWED_CALLOUT_COLORS,
  ALLOWED_HIGHLIGHT_COLORS,
  ALLOWED_MENTION_TYPES,
  ALLOWED_TEXT_COLORS,
  UploadSchema,
  sanitizeBlockBgColor,
  sanitizeCommentAnchorId,
  canonicalizeJsonValue,
  compareFractionalKeys,
  addDaysDateOnly,
  extractDateOnlyInput,
  extractPlainTextFromTipTap,
  extractUserMentionIdsFromTipTap,
  formatDateOnlyVi,
  generateKeyBetween,
  generateNKeysBetween,
  generateRebalancedKeys,
  getIsoWeekBoundsDateOnly,
  getTodayDateOnlyUtc7,
  isKeyNearLimit,
  isSafeImageUrl,
  isSafeLinkUrl,
  markdownToTipTapDoc,
  normalizeDateOnlyToIso,
  sanitizeCalloutColor,
  sanitizeHighlightColor,
  sanitizeTextColor,
  sanitizeTipTapDoc,
  tipTapDocToMarkdown,
  type CreatePageVersionRequest,
  type MarkNotificationReadRequest
} from '../src/index.js';

describe('fractionalIndex', () => {
  it('generates valid initial, head, tail, and midpoint keys in strict ASCII order', () => {
    const first = generateKeyBetween(null, null);
    const before = generateKeyBetween(null, first);
    const after = generateKeyBetween(first, null);
    const mid = generateKeyBetween(first, after);

    expect(compareFractionalKeys(before, first)).toBe(-1);
    expect(compareFractionalKeys(first, mid)).toBe(-1);
    expect(compareFractionalKeys(mid, after)).toBe(-1);
  });

  it('subdivides adjacent keys infinitely without collisions and never generates trailing MIN_CHAR', () => {
    let lo = 'a1';
    const hi = 'a2';
    for (let i = 0; i < 20; i++) {
      const next = generateKeyBetween(lo, hi);
      expect(next > lo).toBe(true);
      expect(next < hi).toBe(true);
      expect(next.endsWith('0')).toBe(false);
      lo = next;
    }
  });

  it('handles lower/upper alphabet boundary keys cleanly and fails closed on trailing MIN_CHAR (anti-DoS)', () => {
    const beforeOne = generateKeyBetween(null, '1');
    expect(beforeOne < '1').toBe(true);
    expect(beforeOne.endsWith('0')).toBe(false);
    const afterZ = generateKeyBetween('z', null);
    expect(afterZ > 'z').toBe(true);
    expect(() => generateKeyBetween(null, '0')).toThrow(RangeError);
    expect(() => generateKeyBetween('V', 'V0')).toThrow(RangeError);
  });

  it('generates N strictly ascending batch keys with short balanced lengths', () => {
    const keys = generateNKeysBetween(null, null, 25);
    expect(keys).toHaveLength(25);
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i - 1]! < keys[i]!).toBe(true);
      expect(keys[i]!.endsWith('0')).toBe(false);
    }
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(8);
  });

  it('handles count=0 and count=1 edge cases in generateNKeysBetween', () => {
    expect(generateNKeysBetween(null, null, 0)).toEqual([]);
    const single = generateNKeysBetween('V1', 'V5', 1);
    expect(single).toHaveLength(1);
    expect(single[0]! > 'V1' && single[0]! < 'V5').toBe(true);
  });

  it('rejects reversed bounds, equal bounds, trailing zero, and invalid characters (fail-closed)', () => {
    expect(() => generateKeyBetween('b1', 'a1')).toThrow(RangeError);
    expect(() => generateKeyBetween('a1', 'a1')).toThrow(RangeError);
    expect(() => generateKeyBetween('a$1', null)).toThrow(RangeError);
    expect(() => generateNKeysBetween(null, null, -1)).toThrow(RangeError);
  });
});

describe('markdownToTipTapDoc & tipTapDocToMarkdown', () => {
  it('converts headings, task lists, code blocks, quotes, and inline marks accurately', () => {
    const md = [
      '# Sprint 01 Plan',
      '',
      'Build **TeamDesk** with *TipTap*, ~~legacy~~, and `PostgreSQL` plus [Docs](https://example.com).',
      '',
      '- [x] Setup DB 3NF',
      '- [ ] Build Kanban',
      '',
      '```ts',
      'const ok = true;',
      '```',
      '',
      '> [!NOTE] Internal team spec',
      '---'
    ].join('\n');

    const doc = markdownToTipTapDoc(md);
    expect(doc.type).toBe('doc');
    expect(doc.content.map((n) => n.type)).toEqual([
      'heading',
      'paragraph',
      'taskList',
      'codeBlock',
      'blockquote',
      'horizontalRule'
    ]);

    const taskList = doc.content[2]!;
    expect(taskList.content).toHaveLength(2);
    expect(taskList.content![0]!.attrs).toEqual({ checked: true });
    expect(taskList.content![1]!.attrs).toEqual({ checked: false });

    const plain = extractPlainTextFromTipTap(doc);
    expect(plain).toContain('Sprint 01 Plan');
    expect(plain).toContain('TeamDesk');
    expect(plain).toContain('Build Kanban');

    const roundTrip = tipTapDocToMarkdown(doc);
    expect(roundTrip).toContain('# Sprint 01 Plan');
    expect(roundTrip).toContain('- [x] Setup DB 3NF');
    expect(roundTrip).toContain('```ts');
    expect(roundTrip).toContain('~~legacy~~');
  });

  it('converts bullet lists, ordered lists, and Vietnamese text cleanly across CRLF line endings', () => {
    const md = '## Kế hoạch tuần\r\n- Kiểm tra phân quyền\r\n- Tối ưu chỉ mục\r\n\r\n1. Mở Docker\r\n2. Chạy migration';
    const doc = markdownToTipTapDoc(md);
    expect(doc.content.map((n) => n.type)).toEqual(['heading', 'bulletList', 'orderedList']);
    expect(extractPlainTextFromTipTap(doc)).toContain('Kiểm tra phân quyền');
    expect(tipTapDocToMarkdown(doc)).toContain('1. Mở Docker');
  });

  it('strips dangerous javascript:, data:, protocol-relative //, and control-character links in both Markdown and raw TipTap JSON', () => {
    expect(isSafeLinkUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeLinkUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeLinkUrl('//evil.com/phish')).toBe(false);
    expect(isSafeLinkUrl('/\\evil.com/phish')).toBe(false);
    expect(isSafeLinkUrl('https://ok.local/\u0007bad')).toBe(false);
    expect(isSafeLinkUrl('https://team.local/docs')).toBe(true);
    expect(isSafeLinkUrl('/pages/abc')).toBe(true);

    const doc = markdownToTipTapDoc('Click [evil](javascript:alert(1)) now');
    const para = doc.content[0]!;
    const evilNode = para.content!.find((n) => n.text === 'evil');
    expect(evilNode?.marks).toBeUndefined();

    // Raw TipTap JSON sanitization blocks stored XSS links & unknown node types
    const dirtyDoc = {
      type: 'doc',
      content: [
        { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'XSS Link',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(document.cookie)' } }]
            },
            {
              type: 'text',
              text: 'Safe Link',
              marks: [{ type: 'link', attrs: { href: 'https://team.local/spec' } }]
            }
          ]
        }
      ]
    };
    const sanitized = sanitizeTipTapDoc(dirtyDoc);
    expect(sanitized.content).toHaveLength(1);
    expect(sanitized.content[0]?.content?.[0]?.marks).toBeUndefined();
    expect(sanitized.content[0]?.content?.[1]?.marks?.[0]?.attrs?.href).toBe('https://team.local/spec');
  });

  it('handles empty, whitespace, and null inputs gracefully without throwing', () => {
    const doc = markdownToTipTapDoc('   \r\n  ');
    expect(doc).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(extractPlainTextFromTipTap(null)).toBe('');
    expect(tipTapDocToMarkdown(null)).toBe('');
  });

  it('parses callout variants and preserves callout metadata', () => {
    const doc = markdownToTipTapDoc('> [!WARNING] Không chỉnh sửa bảng khi đã khóa');
    expect(doc.content[0]?.type).toBe('blockquote');
    expect(doc.content[0]?.attrs).toEqual({ calloutVariant: 'warning' });
  });

  it('losslessly round-trips callouts (all 5 variants, single and multi-paragraph)', () => {
    const variants = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const;
    for (const v of variants) {
      const md = `> [!${v}] Line one\n>\n> Line two`;
      const doc = markdownToTipTapDoc(md);
      expect(doc.content[0]?.attrs).toEqual({ calloutVariant: v.toLowerCase() });
      expect(doc.content[0]?.content).toHaveLength(2);
      const out = tipTapDocToMarkdown(doc);
      expect(out).toBe(md);
    }
  });

  it('supports H1-H6 headings and clamps sanitizeTipTapDoc heading levels to 1..6', () => {
    const md = '#### Heading 4\n\n##### Heading 5\n\n###### Heading 6';
    const doc = markdownToTipTapDoc(md);
    expect(doc.content.map((n) => [n.type, n.attrs?.level])).toEqual([
      ['heading', 4],
      ['heading', 5],
      ['heading', 6]
    ]);
    expect(tipTapDocToMarkdown(doc)).toBe(md);

    const clamped = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 0 }, content: [{ type: 'text', text: 'Zero' }] },
        { type: 'heading', attrs: { level: 9 }, content: [{ type: 'text', text: 'Nine' }] }
      ]
    });
    expect(clamped.content[0]?.attrs).toEqual({ level: 1 });
    expect(clamped.content[1]?.attrs).toEqual({ level: 6 });
  });

  it('losslessly round-trips indented nested lists, ordered list start, and multi-paragraph list items', () => {
    const md = [
      '- Top bullet',
      '  - Nested bullet',
      '    1. Deep ordered',
      '    2. Deep ordered 2',
      '  - [ ] Nested task',
      '',
      '3. Third item',
      '',
      '  Second paragraph inside item 3',
      '4. Fourth item'
    ].join('\n');

    const doc = markdownToTipTapDoc(md);
    expect(doc.content).toHaveLength(2);
    expect(doc.content[0]?.type).toBe('bulletList');
    const topLi = doc.content[0]!.content![0]!;
    expect(topLi.content?.[1]?.type).toBe('bulletList');
    const nestedBulletLi = topLi.content![1]!.content![0]!;
    expect(nestedBulletLi.content?.[1]?.type).toBe('orderedList');
    expect(topLi.content?.[2]?.type).toBe('taskList');

    const ordered = doc.content[1]!;
    expect(ordered.type).toBe('orderedList');
    expect(ordered.attrs).toEqual({ start: 3 });
    expect(ordered.content![0]!.content).toHaveLength(2);

    const roundTrip = tipTapDocToMarkdown(doc);
    expect(roundTrip).toBe(md);
  });

  it('parses and serializes nested inline marks while preserving XSS stripping inside nested marks', () => {
    const md = 'Use **bold `code`** and ***bold italic*** and **[Docs](https://example.com)**';
    const doc = markdownToTipTapDoc(md);
    const para = doc.content[0]!;
    const boldCodeNode = para.content!.find((n) => n.text === 'code');
    expect(boldCodeNode?.marks?.map((m) => m.type).sort()).toEqual(['bold', 'code']);

    const boldItalicNode = para.content!.find((n) => n.text === 'bold italic');
    expect(boldItalicNode?.marks?.map((m) => m.type).sort()).toEqual(['bold', 'italic']);

    const boldLinkNode = para.content!.find((n) => n.text === 'Docs');
    expect(boldLinkNode?.marks?.some((m) => m.type === 'bold')).toBe(true);
    expect(boldLinkNode?.marks?.some((m) => m.type === 'link' && m.attrs?.href === 'https://example.com')).toBe(true);

    const roundTrip = tipTapDocToMarkdown(doc);
    expect(roundTrip).toContain('**bold `code`**');
    expect(roundTrip).toContain('***bold italic***');
    expect(tipTapDocToMarkdown(markdownToTipTapDoc(roundTrip))).toBe(roundTrip);

    // Unsafe javascript: link inside **bold** must strip link mark while preserving bold text
    const xssDoc = markdownToTipTapDoc('Click **[evil](javascript:alert(1))** safely');
    const evilText = xssDoc.content[0]!.content!.find((n) => n.text === 'evil');
    expect(evilText?.marks).toEqual([{ type: 'bold' }]);
  });

  it('round-trips nested marks (*italic **bold** italic*, **bold [link](...) end**), **a***b*, tab-indented code in lists, backtick fences, empty list items, and hardBreak inside marks', () => {
    // 1. Italic wrapping bold must not emit invalid '****' and must preserve both marks
    const nestedItalicBold = '*italic **bold** italic*';
    const doc1 = markdownToTipTapDoc(nestedItalicBold);
    const md1 = tipTapDocToMarkdown(doc1);
    expect(md1).not.toContain('****');
    expect(md1).toBe(nestedItalicBold);
    expect(markdownToTipTapDoc(md1)).toEqual(doc1);

    // 2. Bold wrapping link must not emit spurious '** **'
    const boldLink = '**bold [link](https://example.com) end**';
    const doc2 = markdownToTipTapDoc(boldLink);
    const md2 = tipTapDocToMarkdown(doc2);
    expect(md2).toBe(boldLink);
    expect(markdownToTipTapDoc(md2)).toEqual(doc2);

    // 3. Adjacent bold + italic '**a***b*'
    const adjDoc = markdownToTipTapDoc('**a***b*');
    expect(adjDoc.content[0]?.content).toEqual([
      { type: 'text', text: 'a', marks: [{ type: 'bold' }] },
      { type: 'text', text: 'b', marks: [{ type: 'italic' }] }
    ]);

    // 4. Overlapping bold -> bold+italic -> italic avoids '****'
    const overlapDoc = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'bold', marks: [{ type: 'bold' as const }] },
            { type: 'text', text: 'both', marks: [{ type: 'bold' as const }, { type: 'italic' as const }] },
            { type: 'text', text: 'italic', marks: [{ type: 'italic' as const }] }
          ]
        }
      ]
    };
    const overlapMd = tipTapDocToMarkdown(overlapDoc);
    expect(overlapMd).not.toContain('****');
    const reparsedOverlap = markdownToTipTapDoc(overlapMd);
    expect(reparsedOverlap.content[0]?.content?.map((n) => n.text)).toEqual(['bold', 'both', 'italic']);
    expect(reparsedOverlap.content[0]?.content?.[2]?.marks).toEqual([{ type: 'italic' }]);

    // 5. Tab-indented code block inside list item preserves code text intact
    const tabListMd = '- Item\n\n\t```ts\n\tconst x = 1;\n\t```';
    const tabListDoc = markdownToTipTapDoc(tabListMd);
    const codeInList = tabListDoc.content[0]?.content?.[0]?.content?.[1];
    expect(codeInList?.type).toBe('codeBlock');
    expect(codeInList?.content?.[0]?.text).toBe('const x = 1;');

    // 6. Code block containing literal triple backticks uses variable-length fence and round-trips cleanly
    const tripleBacktickDoc = {
      type: 'doc' as const,
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'md' },
          content: [{ type: 'text', text: '```js\nconsole.log(1);\n```' }]
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'after' }]
        }
      ]
    };
    const fencedMd = tipTapDocToMarkdown(tripleBacktickDoc);
    expect(fencedMd.startsWith('````md\n')).toBe(true);
    const reparsedFence = markdownToTipTapDoc(fencedMd);
    expect(reparsedFence.content.map((n) => n.type)).toEqual(['codeBlock', 'paragraph']);
    expect(reparsedFence.content[0]?.content?.[0]?.text).toBe('```js\nconsole.log(1);\n```');
    expect(reparsedFence.content[1]?.content?.[0]?.text).toBe('after');

    // 7. Empty list item round-trips without collapsing into '-' paragraph
    const emptyLiDoc = {
      type: 'doc' as const,
      content: [
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph' }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] }
          ]
        }
      ]
    };
    const emptyLiMd = tipTapDocToMarkdown(emptyLiDoc);
    const reparsedEmptyLi = markdownToTipTapDoc(emptyLiMd);
    expect(reparsedEmptyLi.content).toHaveLength(1);
    expect(reparsedEmptyLi.content[0]?.type).toBe('bulletList');
    expect(reparsedEmptyLi.content[0]?.content).toHaveLength(2);

    // 8. hardBreak inside marks preserves marks and line break without stray space
    const hbDoc = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'line1', marks: [{ type: 'bold' as const }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'line2', marks: [{ type: 'bold' as const }] }
          ]
        }
      ]
    };
    const hbMd = tipTapDocToMarkdown(hbDoc);
    expect(hbMd).toBe('**line1**  \n**line2**');
    expect(markdownToTipTapDoc(hbMd)).toEqual(hbDoc);
  });

  it('rejects raw/C1/Unicode control chars in isSafeLinkUrl and enforces ProseMirror parent-child containment in sanitizeTipTapDoc', () => {
    expect(isSafeLinkUrl('https://evil.com/\n')).toBe(false);
    expect(isSafeLinkUrl('\nhttps://evil.com/')).toBe(false);
    expect(isSafeLinkUrl('https://evil.com/\u0085')).toBe(false);
    expect(isSafeLinkUrl('https://evil.com/\u2028')).toBe(false);
    expect(isSafeLinkUrl('https://evil.com/\u200b')).toBe(false);

    const badControlLinkDoc = markdownToTipTapDoc('[x](https://a.com/\u0085)');
    expect(badControlLinkDoc.content[0]?.content?.[0]?.marks).toBeUndefined();

    const invalidContainment = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1 },
          content: [
            { type: 'text', text: 'Valid' },
            { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'weird' }] }] }
          ]
        },
        {
          type: 'bulletList',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'invalid direct child' }] }]
        }
      ]
    });
    expect(invalidContainment.content).toHaveLength(1);
    expect(invalidContainment.content[0]?.type).toBe('heading');
    expect(invalidContainment.content[0]?.content).toEqual([{ type: 'text', text: 'Valid' }]);
  });

  it('parses fenced code blocks with attributed/multi-word info strings and handles backtick-containing or malformed fence lines without hanging', () => {
    const startMs = Date.now();

    // 1. Fenced code block with attribute info string
    const attrDoc = markdownToTipTapDoc('```ts title="example"\nconst x = 1;\n```');
    expect(attrDoc.content).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: 'ts' },
        content: [{ type: 'text', text: 'const x = 1;' }]
      }
    ]);

    // 2. Fenced code block with space-separated extra token
    const pyDoc = markdownToTipTapDoc('```python foo\nprint(1)\n```');
    expect(pyDoc.content).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: 'python' },
        content: [{ type: 'text', text: 'print(1)' }]
      }
    ]);

    // 3. Backtick in info string (CommonMark: not a code fence opener) falls through safely as paragraph
    const inlineFenceLikeDoc = markdownToTipTapDoc('```js ```');
    expect(inlineFenceLikeDoc.content[0]?.type).toBe('paragraph');

    // 4. Nested list fenced block with multi-word info string
    const listFenceDoc = markdownToTipTapDoc('- item\n\n  ```ts foo\n  x\n  ```');
    expect(listFenceDoc.content[0]?.type).toBe('bulletList');
    const listItemChildren = listFenceDoc.content[0]?.content?.[0]?.content ?? [];
    expect(listItemChildren).toHaveLength(2);
    expect(listItemChildren[0]?.type).toBe('paragraph');
    expect(listItemChildren[1]).toEqual({
      type: 'codeBlock',
      attrs: { language: 'ts' },
      content: [{ type: 'text', text: 'x' }]
    });

    // 5. Unusual/punctuation/Unicode fence-like prefixes & indented edge cases complete linearly without stalling
    const edgeInputs = [
      '``` {title="bar"}\ncode\n```',
      '```---',
      '```日本語\nhello\n```',
      '````foo`bar',
      '~~~ts\nconst y = 2;\n~~~',
      '- item\n\n  ```js ```\n\n  ```!@#\n  plain\n  ```'
    ];
    for (const input of edgeInputs) {
      const parsed = markdownToTipTapDoc(input);
      expect(parsed.type).toBe('doc');
      expect(parsed.content.length).toBeGreaterThan(0);
    }

    const punctuationFenceDoc = markdownToTipTapDoc('``` {title="bar"}\ncode\n```');
    expect(punctuationFenceDoc.content[0]).toEqual({
      type: 'codeBlock',
      attrs: { language: 'plaintext' },
      content: [{ type: 'text', text: 'code' }]
    });

    expect(Date.now() - startMs).toBeLessThan(100);
  });

  it('parses pathological 200KB unclosed delimiter and link patterns in linear O(N) time without silent truncation', () => {
    const cases: Array<{ name: string; input: string; minNodeTextLen: number }> = [
      { name: 'open_brackets_200k', input: '['.repeat(200_000), minNodeTextLen: 200_000 },
      { name: 'unclosed_link_href_200k', input: '[a]('.repeat(50_000), minNodeTextLen: 200_000 },
      { name: 'unclosed_link_href_char_200k', input: '[a](b'.repeat(40_000), minNodeTextLen: 200_000 },
      { name: 'underscore_200k', input: '_a '.repeat(66_666), minNodeTextLen: 199_997 },
      { name: 'star_200k', input: '*a '.repeat(66_666), minNodeTextLen: 133_331 },
      { name: 'bold_200k', input: '**a '.repeat(50_000), minNodeTextLen: 99_999 },
      { name: 'strike_200k', input: '~~a '.repeat(50_000), minNodeTextLen: 99_999 },
      { name: 'backtick_200k', input: '`a '.repeat(66_666), minNodeTextLen: 133_331 },
      { name: 'link_wrapping_underscore_180k', input: `[a](${'_a '.repeat(60_000)})`, minNodeTextLen: 1 },
      { name: 'brackets_empty_href_spaces_100k', input: `${'['.repeat(50_000)}](${' '.repeat(50_000)})`, minNodeTextLen: 100_003 },
      { name: 'many_inline_code_inside_italic', input: `*${'`a` '.repeat(70_000)}*`, minNodeTextLen: 140_000 }
    ];

    const sumTextLen = (nodes: Array<{ text?: string; content?: Array<unknown> }> | undefined): number => {
      if (!Array.isArray(nodes)) return 0;
      let total = 0;
      const stack: Array<{ text?: string; content?: Array<unknown> }> = [...nodes];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (typeof cur.text === 'string') total += cur.text.length;
        if (Array.isArray(cur.content)) {
          for (const child of cur.content) {
            stack.push(child as { text?: string; content?: Array<unknown> });
          }
        }
      }
      return total;
    };

    for (const tc of cases) {
      const t0 = performance.now();
      const doc = markdownToTipTapDoc(tc.input);
      const elapsedMs = performance.now() - t0;

      expect(doc.type).toBe('doc');
      expect(doc.content.length).toBeGreaterThan(0);
      expect(elapsedMs, `${tc.name} took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(200);
      expect(sumTextLen(doc.content)).toBeGreaterThanOrEqual(tc.minNodeTextLen);
      expect(extractPlainTextFromTipTap(doc).length).toBeGreaterThan(0);
    }

    const tDeep = performance.now();
    expect(() => markdownToTipTapDoc(`${'> '.repeat(5_000)}deep`)).toThrow(RangeError);
    expect(performance.now() - tDeep).toBeLessThan(50);
  });

  it('preserves exact inline AST equality for complex nested delimiters, code/link shielding, intraword underscores, and adjacent mark merging', () => {
    const linkMark = (href: string) => ({
      type: 'link' as const,
      attrs: { href, target: '_blank', rel: 'noopener noreferrer' }
    });

    const astCases: Array<{ md: string; expected: unknown[] }> = [
      {
        md: '***a***',
        expected: [{ type: 'text', text: 'a', marks: [{ type: 'bold' }, { type: 'italic' }] }]
      },
      {
        md: '*a **b** c*',
        expected: [
          { type: 'text', text: 'a ', marks: [{ type: 'italic' }] },
          { type: 'text', text: 'b', marks: [{ type: 'italic' }, { type: 'bold' }] },
          { type: 'text', text: ' c', marks: [{ type: 'italic' }] }
        ]
      },
      {
        md: '*a `b*c` d*',
        expected: [
          { type: 'text', text: 'a ', marks: [{ type: 'italic' }] },
          { type: 'text', text: 'b*c', marks: [{ type: 'italic' }, { type: 'code' }] },
          { type: 'text', text: ' d', marks: [{ type: 'italic' }] }
        ]
      },
      {
        md: '*a [b*c](https://x.com) d*',
        expected: [
          { type: 'text', text: 'a ', marks: [{ type: 'italic' }] },
          { type: 'text', text: 'b*c', marks: [{ type: 'italic' }, linkMark('https://x.com')] },
          { type: 'text', text: ' d', marks: [{ type: 'italic' }] }
        ]
      },
      {
        md: 'foo_bar_baz',
        expected: [{ type: 'text', text: 'foo_bar_baz' }]
      },
      {
        md: '_italic_ and foo_bar_baz and _ok_!',
        expected: [
          { type: 'text', text: 'italic', marks: [{ type: 'italic' }] },
          { type: 'text', text: ' and foo_bar_baz and ' },
          { type: 'text', text: 'ok', marks: [{ type: 'italic' }] },
          { type: 'text', text: '!' }
        ]
      },
      {
        md: '[**==<u>~~*deep*~~</u>==**](https://example.com)',
        expected: [
          {
            type: 'text',
            text: 'deep',
            marks: [
              linkMark('https://example.com'),
              { type: 'bold' },
              { type: 'highlight' },
              { type: 'underline' },
              { type: 'strike' },
              { type: 'italic' }
            ]
          }
        ]
      },
      {
        md: '***a** b*',
        expected: [
          { type: 'text', text: 'a', marks: [{ type: 'italic' }, { type: 'bold' }] },
          { type: 'text', text: ' b', marks: [{ type: 'italic' }] }
        ]
      },
      {
        md: '***a* b**',
        expected: [
          { type: 'text', text: 'a', marks: [{ type: 'bold' }, { type: 'italic' }] },
          { type: 'text', text: ' b', marks: [{ type: 'bold' }] }
        ]
      },
      // Adjacent identical marks merge; adjacent different marks stay distinct
      {
        md: '**a****b**',
        expected: [{ type: 'text', text: 'ab', marks: [{ type: 'bold' }] }]
      },
      {
        md: '**a***b*',
        expected: [
          { type: 'text', text: 'a', marks: [{ type: 'bold' }] },
          { type: 'text', text: 'b', marks: [{ type: 'italic' }] }
        ]
      },
      {
        md: '[a](https://x.com)[b](https://x.com)',
        expected: [{ type: 'text', text: 'ab', marks: [linkMark('https://x.com')] }]
      },
      {
        md: '[a](https://x.com)[b](https://y.com)',
        expected: [
          { type: 'text', text: 'a', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'b', marks: [linkMark('https://y.com')] }
        ]
      },
      {
        md: '`code *not* **bold** [link](https://x.com)`',
        expected: [{ type: 'text', text: 'code *not* **bold** [link](https://x.com)', marks: [{ type: 'code' }] }]
      },
      {
        md: '<u>under</u> and <U>NOT</U> and ==hi== and ~~strike~~',
        expected: [
          { type: 'text', text: 'under', marks: [{ type: 'underline' }] },
          { type: 'text', text: ' and <U>NOT</U> and ' },
          { type: 'text', text: 'hi', marks: [{ type: 'highlight' }] },
          { type: 'text', text: ' and ' },
          { type: 'text', text: 'strike', marks: [{ type: 'strike' }] }
        ]
      },
      {
        md: '[wiki](https://en.wikipedia.org/wiki/Foo_(bar))',
        expected: [{ type: 'text', text: 'wiki', marks: [linkMark('https://en.wikipedia.org/wiki/Foo_(bar)')] }]
      },
      {
        md: '**[xss](javascript:alert(1))**',
        expected: [{ type: 'text', text: 'xss', marks: [{ type: 'bold' }] }]
      },
      {
        md: '**unclosed bold and *italic*',
        expected: [
          { type: 'text', text: '*' },
          { type: 'text', text: 'unclosed bold and ', marks: [{ type: 'italic' }] },
          { type: 'text', text: 'italic*' }
        ]
      }
    ];

    for (const tc of astCases) {
      const doc = markdownToTipTapDoc(tc.md);
      expect(doc.content[0]?.content, `AST mismatch for: ${tc.md}`).toEqual(tc.expected);
    }

    // Verify adjacent textStyle/highlight color attrs are never erroneously merged by sanitizeTipTapDoc
    const colorDoc = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'red', marks: [{ type: 'textStyle', attrs: { color: '#d44c47' } }] },
            { type: 'text', text: 'blue', marks: [{ type: 'textStyle', attrs: { color: '#337ea9' } }] },
            { type: 'text', text: 'hi1', marks: [{ type: 'highlight', attrs: { color: '#fef08a' } }] },
            { type: 'text', text: 'hi2', marks: [{ type: 'highlight' }] }
          ]
        }
      ]
    });
    expect(colorDoc.content[0]?.content).toEqual([
      { type: 'text', text: 'red', marks: [{ type: 'textStyle', attrs: { color: '#d44c47' } }] },
      { type: 'text', text: 'blue', marks: [{ type: 'textStyle', attrs: { color: '#337ea9' } }] },
      { type: 'text', text: 'hi1', marks: [{ type: 'highlight', attrs: { color: '#fef08a' } }] },
      { type: 'text', text: 'hi2', marks: [{ type: 'highlight' }] }
    ]);
  });
});

describe('canonicalJson', () => {
  it('preserves __proto__ as an own enumerable property without prototype mutation or SHA-256 collision', async () => {
    const protoObj = JSON.parse('{"__proto__":{"role":"admin"}}') as Record<string, unknown>;
    const canonicalized = canonicalizeJsonValue(protoObj) as Record<string, unknown>;
    expect(Object.getPrototypeOf(canonicalized)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(canonicalized, '__proto__')).toBe(true);
    expect(canonicalJsonStringify(protoObj)).toBe('{"__proto__":{"role":"admin"}}');

    const emptyHash = await canonicalJsonSha256Hex({});
    const protoHash = await canonicalJsonSha256Hex(protoObj);
    expect(protoHash).not.toBe(emptyHash);
  });
  it('produces identical canonical JSON regardless of object key insertion order', async () => {
    const a = { z: 1, nested: { b: 'two', a: [3, 2, 1] }, omitted: undefined, date: new Date('2026-01-02T03:04:05.000Z') };
    const b = { date: new Date('2026-01-02T03:04:05.000Z'), nested: { a: [3, 2, 1], b: 'two' }, z: 1 };
    expect(canonicalJsonStringify(a)).toBe(canonicalJsonStringify(b));
    expect(canonicalJsonStringify(a)).toBe('{"date":"2026-01-02T03:04:05.000Z","nested":{"a":[3,2,1],"b":"two"},"z":1}');

    const hashA = await canonicalJsonSha256Hex(a);
    const hashB = await canonicalJsonSha256Hex(b);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it('normalizes non-finite numbers and undefined array items and rejects excessive nesting depth', () => {
    expect(canonicalJsonStringify({ a: Number.NaN, b: Number.POSITIVE_INFINITY, arr: [1, undefined, () => 1] })).toBe(
      '{"a":null,"arr":[1,null,null],"b":null}'
    );
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 70; i++) {
      deep = { child: deep };
    }
    expect(() => canonicalizeJsonValue(deep)).toThrow(RangeError);
  });

  it('supports custom maxDepth for deep sanitized TipTap docs and rejects invalid maxDepth/depth values', async () => {
    expect(MAX_CANONICAL_DEPTH).toBe(64);

    // 70-level nested object fails at default maxDepth=64 and maxDepth=69, succeeds at maxDepth=128
    let deep: Record<string, unknown> = { z: 2, a: 1 };
    let deepReordered: Record<string, unknown> = { a: 1, z: 2 };
    for (let i = 0; i < 70; i++) {
      deep = { child: deep };
      deepReordered = { child: deepReordered };
    }
    expect(() => canonicalizeJsonValue(deep)).toThrow(
      new RangeError('Canonical JSON exceeded maximum nesting depth of 64')
    );
    expect(() => canonicalJsonStringify(deep)).toThrow(
      new RangeError('Canonical JSON exceeded maximum nesting depth of 64')
    );
    expect(() => canonicalJsonStringify(deep, 69)).toThrow(
      new RangeError('Canonical JSON exceeded maximum nesting depth of 69')
    );
    expect(canonicalizeJsonValue(deep, 0, 128)).toEqual(deepReordered);
    expect(canonicalJsonStringify(deep, 128)).toBe(canonicalJsonStringify(deepReordered, 128));
    const deepHash = await canonicalJsonSha256Hex(deep, 128);
    expect(deepHash).toMatch(/^[0-9a-f]{64}$/);
    expect(deepHash).toBe(await canonicalJsonSha256Hex(deepReordered, 128));

    // Reject invalid/non-positive/non-integer/NaN/Infinity maxDepth and invalid depth to prevent stack-overflow bypass
    for (const badMaxDepth of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => canonicalizeJsonValue({}, 0, badMaxDepth), `canonicalizeJsonValue maxDepth=${String(badMaxDepth)}`).toThrow(
        RangeError
      );
      expect(() => canonicalJsonStringify({}, badMaxDepth), `canonicalJsonStringify maxDepth=${String(badMaxDepth)}`).toThrow(
        RangeError
      );
      await expect(canonicalJsonSha256Hex({}, badMaxDepth)).rejects.toThrow(RangeError);
    }
    for (const badDepth of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => canonicalizeJsonValue({}, badDepth, 64), `canonicalizeJsonValue depth=${String(badDepth)}`).toThrow(
        RangeError
      );
    }

    // Worst-case sanitizeTipTapDoc output #1: 30 nested blockquotes + paragraph + text with commentAnchor mark (canonical depth 68)
    let bq30: Record<string, unknown> = {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'deep anchor',
          marks: [{ type: 'commentAnchor', attrs: { anchorId: 'anc_deep_1' } }]
        }
      ]
    };
    let bq30Reordered: Record<string, unknown> = {
      content: [
        {
          marks: [{ attrs: { anchorId: 'anc_deep_1' }, type: 'commentAnchor' }],
          text: 'deep anchor',
          type: 'text'
        }
      ],
      type: 'paragraph'
    };
    for (let i = 0; i < 30; i++) {
      bq30 = { type: 'blockquote', content: [bq30] };
      bq30Reordered = { content: [bq30Reordered], type: 'blockquote' };
    }
    const sanitizedBq30 = sanitizeTipTapDoc({ type: 'doc', content: [bq30] });
    const sanitizedBq30Reordered = sanitizeTipTapDoc({ content: [bq30Reordered], type: 'doc' });
    expect(() => canonicalJsonStringify(sanitizedBq30)).toThrow(RangeError);
    expect(canonicalJsonStringify(sanitizedBq30, 128)).toBe(canonicalJsonStringify(sanitizedBq30Reordered, 128));

    // Worst-case sanitizeTipTapDoc output #2: 15 nested bulletList/listItem pairs + paragraph + text with link mark (canonical depth 68)
    let nestedList: Record<string, unknown> = {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'deep link',
          marks: [{ type: 'link', attrs: { href: 'https://example.com' } }]
        }
      ]
    };
    for (let i = 0; i < 15; i++) {
      nestedList = {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [nestedList] }]
      };
    }
    const sanitizedList15 = sanitizeTipTapDoc({ type: 'doc', content: [nestedList] });
    expect(() => canonicalJsonStringify(sanitizedList15)).toThrow(RangeError);
    expect(canonicalJsonStringify(sanitizedList15, 128)).toContain('https://example.com');

    // Worst-case sanitizeTipTapDoc output #3: 50 nested blockquotes clipped to MAX_SANITIZE_DEPTH=32 (canonical depth 65)
    let bq50: Record<string, unknown> = {
      type: 'paragraph',
      content: [{ type: 'text', text: 'clipped' }]
    };
    for (let i = 0; i < 50; i++) {
      bq50 = { type: 'blockquote', content: [bq50] };
    }
    const sanitizedBq50 = sanitizeTipTapDoc({ type: 'doc', content: [bq50] });
    expect(() => canonicalJsonStringify(sanitizedBq50)).toThrow(RangeError);
    expect(canonicalJsonStringify(sanitizedBq50, 128)).toContain('"paragraph"');

    // Worst-case sanitizeTipTapDoc output #4: 28 nested blockquotes + table + tableRow + tableCell(colwidth) + paragraph (canonical depth 65)
    let bq28Table: Record<string, unknown> = {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            {
              type: 'tableCell',
              attrs: { colwidth: [120] },
              content: [{ type: 'paragraph' }]
            }
          ]
        }
      ]
    };
    for (let i = 0; i < 28; i++) {
      bq28Table = { type: 'blockquote', content: [bq28Table] };
    }
    const sanitizedBq28Table = sanitizeTipTapDoc({ type: 'doc', content: [bq28Table] });
    expect(() => canonicalJsonStringify(sanitizedBq28Table)).toThrow(RangeError);
    expect(canonicalJsonStringify(sanitizedBq28Table, 128)).toContain('"colwidth":[120]');
  });
});

describe('Shared Zod Schemas', () => {
  it('validates LoginRequestSchema and rejects malformed email or short password', () => {
    const parsed = LoginRequestSchema.parse({ email: '  admin@teamdesk.local ', password: 'Password123' });
    expect(parsed.email).toBe('admin@teamdesk.local');
    expect(() => LoginRequestSchema.parse({ email: 'bad-email', password: 'Password123' })).toThrow();
    expect(() => LoginRequestSchema.parse({ email: 'a@b.com', password: '123' })).toThrow();
  });

  it('validates CreatePageSchema and UpdatePageSchema optimistic concurrency rowVersion', () => {
    const created = CreatePageSchema.parse({ spaceId: '550e8400-e29b-41d4-a716-446655440000' });
    expect(created.title).toBe('Untitled');
    expect(() => UpdatePageSchema.parse({ title: 'Updated', rowVersion: 0 })).toThrow();
    expect(UpdatePageSchema.parse({ title: 'Updated', rowVersion: 2 }).rowVersion).toBe(2);
  });

  it('validates CreateDatabaseItemSchema and MoveDatabaseItemSchema', () => {
    const item = CreateDatabaseItemSchema.parse({ title: 'Fix Kanban sort' });
    expect(item.statusKey).toBe('todo');
    expect(item.priorityKey).toBe('medium');

    const move = MoveDatabaseItemSchema.parse({
      statusKey: 'in_progress',
      beforeItemId: null,
      afterItemId: '550e8400-e29b-41d4-a716-446655440000'
    });
    expect(move.statusKey).toBe('in_progress');
  });

  it('validates CreateApiKeySchema scopes and rejects empty or unknown scopes', () => {
    const ok = CreateApiKeySchema.parse({ name: 'Antigravity Bot', scopes: ['tasks:write', 'pages:write'] });
    expect(ok.scopes).toHaveLength(2);
    expect(() => CreateApiKeySchema.parse({ name: 'Bad', scopes: [] })).toThrow();
    expect(() => CreateApiKeySchema.parse({ name: 'Bad', scopes: ['admin:root'] })).toThrow();
  });

  it('validates AgentPushTaskSchema and AgentUpdateTaskSchema', () => {
    const valid = AgentPushTaskSchema.parse({
      databaseId: '550e8400-e29b-41d4-a716-446655440000',
      title: 'Implement OAuth callback',
      markdown: '## Acceptance Criteria\n- [ ] Pass tests'
    });
    expect(valid.statusKey).toBe('todo');
    expect(valid.priorityKey).toBe('medium');

    const updated = AgentUpdateTaskSchema.parse({
      statusKey: 'done',
      appendMarkdown: '- [x] Verified on PostgreSQL'
    });
    expect(updated.statusKey).toBe('done');

    expect(() =>
      AgentPushTaskSchema.parse({
        databaseId: 'not-a-uuid',
        title: ''
      })
    ).toThrow();
  });

  it('validates RealtimeEventSchema discriminated union and ProblemDetailsSchema RFC 7807', () => {
    const evt = RealtimeEventSchema.parse({
      type: 'kanban:item_moved',
      workspaceId: '550e8400-e29b-41d4-a716-446655440000',
      databaseId: '550e8400-e29b-41d4-a716-446655440001',
      itemId: '550e8400-e29b-41d4-a716-446655440002',
      statusKey: 'in_progress',
      position: 'V0',
      actorId: null
    });
    expect(evt.type).toBe('kanban:item_moved');

    const problem = ProblemDetailsSchema.parse({
      title: 'Conflict',
      status: 409,
      detail: 'Page was modified by another user',
      errorCode: 'VERSION_CONFLICT',
      traceId: 'trace-123'
    });
    expect(problem.type).toBe('about:blank');

    // comment:updated and optional actorId on comment:created
    const commentCreated = RealtimeEventSchema.parse({
      type: 'comment:created',
      workspaceId: '550e8400-e29b-41d4-a716-446655440000',
      pageId: '550e8400-e29b-41d4-a716-446655440001',
      commentId: '550e8400-e29b-41d4-a716-446655440002'
    });
    expect(commentCreated.type).toBe('comment:created');

    const commentUpdated = RealtimeEventSchema.parse({
      type: 'comment:updated',
      workspaceId: '550e8400-e29b-41d4-a716-446655440000',
      pageId: '550e8400-e29b-41d4-a716-446655440001',
      commentId: '550e8400-e29b-41d4-a716-446655440002',
      actorId: null
    });
    expect(commentUpdated.type).toBe('comment:updated');
  });

  it('validates all M1 Auth, Space, Database Property/View/CustomValues, Comment, and Agent schemas', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    expect(LoginRequestSchema.parse({ email: 'a@b.com', password: 'Password123', workspaceSlug: 'teamdesk-hq' }).workspaceSlug).toBe(
      'teamdesk-hq'
    );
    expect(RegisterUserRequestSchema.parse({ email: 'existing@teamdesk.local', role: 'viewer' }).role).toBe('viewer');
    expect(UpdateProfileSchema.parse({ displayName: 'Quang Thanh' }).displayName).toBe('Quang Thanh');
    expect(ChangePasswordSchema.parse({ currentPassword: 'old', newPassword: 'NewPassword@123' }).newPassword).toBe('NewPassword@123');
    expect(SwitchWorkspaceSchema.parse({ workspaceSlug: 'hq' }).workspaceSlug).toBe('hq');
    expect(() => SwitchWorkspaceSchema.parse({})).toThrow();

    expect(UpdateMemberRoleSchema.parse({ role: 'admin' }).role).toBe('admin');
    expect(UpdateMemberSchema.parse({ isActive: false }).isActive).toBe(false);
    expect(() => UpdateMemberSchema.parse({})).toThrow();
    expect(UpdateWorkspaceSchema.parse({ name: 'TeamDesk Prod' }).name).toBe('TeamDesk Prod');

    const space = CreateSpaceSchema.parse({ name: 'Private Ops', isPrivate: true, memberUserIds: [uuid] });
    expect(space.isPrivate).toBe(true);
    expect(UpdateSpaceSchema.parse({ name: 'Updated Space' }).name).toBe('Updated Space');
    expect(() => UpdateSpaceSchema.parse({})).toThrow();

    expect(UpdateDatabaseSchema.parse({ name: 'Q1 Roadmap' }).name).toBe('Q1 Roadmap');
    const prop = CreatePropertySchema.parse({ name: 'Story Points', type: 'number' });
    expect(prop.type).toBe('number');
    expect(UpdatePropertySchema.parse({ name: 'Points' }).name).toBe('Points');
    const view = CreateViewSchema.parse({
      name: 'Urgent Board',
      type: 'board',
      filtersJson: [{ propertyKey: 'priority', operator: 'eq', value: 'urgent' }],
      sortsJson: [{ propertyKey: 'due_date', direction: 'asc' }],
      visiblePropertyKeys: ['status', 'priority']
    });
    expect(view.type).toBe('board');
    expect(UpdateViewSchema.parse({ name: 'Renamed View' }).name).toBe('Renamed View');

    const itemWithCustom = CreateDatabaseItemSchema.parse({
      title: 'Custom Task',
      customValues: { story_points: 5, tags: ['api', 'db'], ready: true }
    });
    expect(itemWithCustom.customValues?.story_points).toBe(5);
    expect(UpdateDatabaseItemSchema.parse({ rowVersion: 1, customValues: { story_points: 8 } }).customValues?.story_points).toBe(8);

    const pageDetail = PageDetailSchema.parse({
      id: uuid,
      workspaceId: uuid,
      spaceId: uuid,
      parentPageId: null,
      title: 'Spec',
      icon: null,
      position: 'V',
      contentJson: { type: 'doc', content: [] },
      plainText: '',
      isLocked: false,
      rowVersion: 1,
      deletedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    expect(pageDetail.hostedDatabases).toEqual([]);

    expect(UpdateCommentSchema.parse({ body: 'Updated comment' }).body).toBe('Updated comment');
    expect(AgentCreateCommentSchema.parse({ body: 'Agent note', parentCommentId: null }).body).toBe('Agent note');
    expect(AgentUpdatePageSchema.parse({ appendMarkdown: '## Notes' }).appendMarkdown).toBe('## Notes');
    expect(() => AgentUpdatePageSchema.parse({})).toThrow();

    // BUG-4 boundary checks: AgentUpdateTaskSchema non-empty + non-empty trimmed icon strings
    expect(AgentUpdateTaskSchema.safeParse({}).success).toBe(false);
    expect(CreateSpaceSchema.safeParse({ name: 'Ops', icon: '   ' }).success).toBe(false);
    expect(UpdateSpaceSchema.safeParse({ icon: '' }).success).toBe(false);
    expect(UpdateSpaceSchema.safeParse({ icon: '   ' }).success).toBe(false);
    expect(UpdateDatabaseSchema.safeParse({ icon: '' }).success).toBe(false);
    expect(AgentUpdatePageSchema.safeParse({ icon: '   ' }).success).toBe(false);
    expect(AgentUpdatePageSchema.safeParse({ icon: null }).success).toBe(true);
  });

  it('validates AdminResetPasswordSchema, strips arbitrary passthrough junk in DatabasePropertyConfigSchema, and validates RealtimeEventSchema source & clientId', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';

    // 1. AdminResetPasswordSchema boundaries (8..128 chars)
    expect(AdminResetPasswordSchema.parse({ newPassword: 'ValidPass@1' }).newPassword).toBe('ValidPass@1');
    expect(AdminResetPasswordSchema.safeParse({ newPassword: '1234567' }).success).toBe(false);
    expect(AdminResetPasswordSchema.safeParse({ newPassword: '' }).success).toBe(false);
    expect(AdminResetPasswordSchema.safeParse({ newPassword: 'a'.repeat(129) }).success).toBe(false);
    expect(AdminResetPasswordSchema.safeParse({ newPassword: 'a'.repeat(128) }).success).toBe(true);
    expect(AdminResetPasswordSchema.safeParse({}).success).toBe(false);

    // 2. DatabasePropertyConfigSchema: no arbitrary passthrough junk survives parsing
    const parsedWithJunk = DatabasePropertyConfigSchema.parse({
      options: [{ key: 'todo', label: 'Todo', color: 'blue' }],
      arbitraryJunk: 'should-be-stripped',
      nestedEvil: { admin: true }
    }) as Record<string, unknown>;
    expect(Object.keys(parsedWithJunk)).toEqual(['options']);
    expect('arbitraryJunk' in parsedWithJunk).toBe(false);
    expect('nestedEvil' in parsedWithJunk).toBe(false);

    const junkOnly = DatabasePropertyConfigSchema.parse({ unknownKey: 123, __extra: 'x' }) as Record<string, unknown>;
    expect(junkOnly).toEqual({});
    expect(Object.keys(junkOnly)).toHaveLength(0);

    // Rejects invalid colors, empty option keys, and >100 options
    expect(
      DatabasePropertyConfigSchema.safeParse({
        options: [{ key: 'bad', label: 'Bad', color: 'neon' }]
      }).success
    ).toBe(false);
    expect(
      DatabasePropertyConfigSchema.safeParse({
        options: [{ key: '   ', label: 'Empty Key', color: 'slate' }]
      }).success
    ).toBe(false);
    expect(
      DatabasePropertyConfigSchema.safeParse({
        options: Array.from({ length: 101 }, (_, i) => ({ key: `k${i}`, label: `L${i}`, color: 'blue' }))
      }).success
    ).toBe(false);

    // 3. RealtimeEventSourceSchema & RealtimeEventSchema with source & clientId
    expect(RealtimeEventSourceSchema.parse('user')).toBe('user');
    expect(RealtimeEventSourceSchema.parse('agent')).toBe('agent');
    expect(RealtimeEventSourceSchema.safeParse('system').success).toBe(false);

    const movedUser = RealtimeEventSchema.parse({
      type: 'kanban:item_moved',
      workspaceId: uuid,
      databaseId: uuid,
      itemId: uuid,
      statusKey: 'in_progress',
      position: 'V',
      actorId: uuid,
      source: 'user',
      clientId: 'tab-session-01'
    });
    expect(movedUser.type === 'kanban:item_moved' && movedUser.source).toBe('user');
    expect(movedUser.type === 'kanban:item_moved' && movedUser.clientId).toBe('tab-session-01');

    const upsertedAgent = RealtimeEventSchema.parse({
      type: 'item:upserted',
      workspaceId: uuid,
      databaseId: uuid,
      itemId: uuid,
      actorId: uuid,
      source: 'agent',
      clientId: null
    });
    expect(upsertedAgent.type === 'item:upserted' && upsertedAgent.source).toBe('agent');
    expect(upsertedAgent.type === 'item:upserted' && upsertedAgent.clientId).toBeNull();

    const pageUpdated = RealtimeEventSchema.parse({
      type: 'page:updated',
      workspaceId: uuid,
      pageId: uuid,
      rowVersion: 3,
      source: 'user',
      clientId: 'client_abc-123'
    });
    expect(pageUpdated.type === 'page:updated' && pageUpdated.clientId).toBe('client_abc-123');

    const commentCreated = RealtimeEventSchema.parse({
      type: 'comment:created',
      workspaceId: uuid,
      pageId: uuid,
      commentId: uuid,
      source: 'agent',
      clientId: null
    });
    expect(commentCreated.type === 'comment:created' && commentCreated.source).toBe('agent');

    // Rejects invalid source or oversized clientId (>128 chars)
    expect(
      RealtimeEventSchema.safeParse({
        type: 'item:deleted',
        workspaceId: uuid,
        databaseId: uuid,
        itemId: uuid,
        source: 'bot'
      }).success
    ).toBe(false);
    expect(
      RealtimeEventSchema.safeParse({
        type: 'comment:updated',
        workspaceId: uuid,
        pageId: uuid,
        commentId: uuid,
        source: 'user',
        clientId: 'c'.repeat(129)
      }).success
    ).toBe(false);
  });
});

describe('dateOnly utilities (UTC+7 safe, leap years & invalid calendar dates)', () => {
  it('normalizes valid YYYY-MM-DD and leap-year dates to UTC midnight ISO-8601 and rejects invalid dates', () => {
    expect(normalizeDateOnlyToIso('2026-05-01')).toBe('2026-05-01T00:00:00.000Z');
    expect(normalizeDateOnlyToIso('  2026-12-31  ')).toBe('2026-12-31T00:00:00.000Z');
    expect(normalizeDateOnlyToIso('2026-05-01T23:59:59.000Z')).toBe('2026-05-01T00:00:00.000Z');

    // Leap years: divisible by 4 (2024) & divisible by 400 (2000) valid; non-leap (2025) & 1900 invalid
    expect(normalizeDateOnlyToIso('2024-02-29')).toBe('2024-02-29T00:00:00.000Z');
    expect(normalizeDateOnlyToIso('2000-02-29')).toBe('2000-02-29T00:00:00.000Z');
    expect(normalizeDateOnlyToIso('2025-02-29')).toBeNull();
    expect(normalizeDateOnlyToIso('1900-02-29')).toBeNull();

    // Impossible calendar dates & malformed/empty/null inputs
    expect(normalizeDateOnlyToIso('2026-04-31')).toBeNull();
    expect(normalizeDateOnlyToIso('2026-02-30')).toBeNull();
    expect(normalizeDateOnlyToIso('2026-13-01')).toBeNull();
    expect(normalizeDateOnlyToIso('2026-00-10')).toBeNull();
    expect(normalizeDateOnlyToIso('2026-01-00')).toBeNull();
    expect(normalizeDateOnlyToIso('not-a-date')).toBeNull();
    expect(normalizeDateOnlyToIso('01/05/2026')).toBeNull();
    expect(normalizeDateOnlyToIso('')).toBeNull();
    expect(normalizeDateOnlyToIso('   ')).toBeNull();
    expect(normalizeDateOnlyToIso(null)).toBeNull();
    expect(normalizeDateOnlyToIso(undefined)).toBeNull();
  });

  it('extracts YYYY-MM-DD and formats dd/mm/yyyy safely without UTC+7 off-by-one-day shifts', () => {
    // Late UTC timestamp (23:30Z = next day 06:30 in Asia/Ho_Chi_Minh UTC+7) must NOT shift to 02/05/2026
    expect(extractDateOnlyInput('2026-05-01T23:30:00.000Z')).toBe('2026-05-01');
    expect(formatDateOnlyVi('2026-05-01T23:30:00.000Z')).toBe('01/05/2026');

    // Early UTC midnight (00:00Z = previous day in UTC-5) must NOT shift to 30/04/2026
    expect(extractDateOnlyInput('2026-05-01T00:00:00.000Z')).toBe('2026-05-01');
    expect(formatDateOnlyVi('2026-05-01T00:00:00.000Z')).toBe('01/05/2026');

    // Leap day round-trip
    expect(extractDateOnlyInput('2024-02-29T17:00:00.000Z')).toBe('2024-02-29');
    expect(formatDateOnlyVi('2024-02-29T17:00:00.000Z')).toBe('29/02/2024');
    expect(formatDateOnlyVi('2026-11-05')).toBe('05/11/2026');

    // Null, empty & malformed inputs return ''
    expect(extractDateOnlyInput(null)).toBe('');
    expect(extractDateOnlyInput(undefined)).toBe('');
    expect(extractDateOnlyInput('')).toBe('');
    expect(extractDateOnlyInput('invalid')).toBe('');
    expect(formatDateOnlyVi(null)).toBe('');
    expect(formatDateOnlyVi(undefined)).toBe('');
    expect(formatDateOnlyVi('')).toBe('');
    expect(formatDateOnlyVi('05/11/2026')).toBe('');
  });
});

describe('fractionalIndex auto-rebalance helpers', () => {
  it('detects near-limit keys at REBALANCE_KEY_LENGTH_THRESHOLD and supports custom thresholds', () => {
    expect(REBALANCE_KEY_LENGTH_THRESHOLD).toBe(96);
    expect(isKeyNearLimit(null)).toBe(false);
    expect(isKeyNearLimit(undefined)).toBe(false);
    expect(isKeyNearLimit('')).toBe(false);
    expect(isKeyNearLimit('a'.repeat(REBALANCE_KEY_LENGTH_THRESHOLD - 1))).toBe(false);
    expect(isKeyNearLimit('a'.repeat(REBALANCE_KEY_LENGTH_THRESHOLD))).toBe(true);
    expect(isKeyNearLimit('z'.repeat(128))).toBe(true);
    expect(isKeyNearLimit('a'.repeat(9), 10)).toBe(false);
    expect(isKeyNearLimit('a'.repeat(10), 10)).toBe(true);
  });

  it('generates short strictly ascending rebalanced keys across empty, single, and large batches', () => {
    expect(generateRebalancedKeys(0)).toEqual([]);
    expect(generateRebalancedKeys(1)).toEqual(['V']);
    expect(() => generateRebalancedKeys(-1)).toThrow(RangeError);

    const batch = generateRebalancedKeys(100);
    expect(batch).toHaveLength(100);
    expect(new Set(batch).size).toBe(100);
    for (let i = 0; i < batch.length; i++) {
      expect(batch[i]!.endsWith('0')).toBe(false);
      expect(batch[i]!.length).toBeLessThanOrEqual(8);
      if (i > 0) {
        expect(compareFractionalKeys(batch[i - 1]!, batch[i]!)).toBe(-1);
      }
    }
  });
});

describe('Page appearance & favorites schemas (M1a)', () => {
  const VALID_UUID = '11111111-1111-4111-8111-111111111111';

  it('validates CoverImageSchema & isValidCoverImage (allows safe presets/URLs, blocks XSS/injection)', () => {
    const validCases = [
      'gradient:ocean-blue',
      'gradient:warm_stone_1',
      'https://images.example.com/bg.jpg',
      'http://127.0.0.1:4000/api/v1/uploads/abc.png',
      '/api/v1/uploads/1234'
    ];
    for (const val of validCases) {
      expect(isValidCoverImage(val)).toBe(true);
      expect(CoverImageSchema.safeParse(val).success).toBe(true);
    }
    expect(CoverImageSchema.safeParse(null).success).toBe(true);

    const invalidCases = [
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:image/svg+xml,<svg/>',
      'data:text/html,hi',
      'mailto:user@example.com',
      '#anchor-only',
      '//evil.example.com/x.png',
      '/\\evil.example.com/x.png',
      'gradient:bad);url(x)',
      'gradient:-leading-hyphen',
      'https://example.com/\u202eoverlay.png',
      '   ',
      '',
      `https://example.com/${'a'.repeat(500)}`
    ];
    for (const val of invalidCases) {
      expect(isValidCoverImage(val)).toBe(false);
      expect(CoverImageSchema.safeParse(val).success).toBe(false);
    }
  });

  it('validates CoverPositionSchema, PageFontFamilySchema, CreatePageSchema, and UpdatePageSchema', () => {
    expect(CoverPositionSchema.safeParse(0).success).toBe(true);
    expect(CoverPositionSchema.safeParse(50).success).toBe(true);
    expect(CoverPositionSchema.safeParse(100).success).toBe(true);
    expect(CoverPositionSchema.safeParse(-1).success).toBe(false);
    expect(CoverPositionSchema.safeParse(101).success).toBe(false);
    expect(CoverPositionSchema.safeParse(50.5).success).toBe(false);

    expect(PageFontFamilySchema.safeParse('sans').success).toBe(true);
    expect(PageFontFamilySchema.safeParse('serif').success).toBe(true);
    expect(PageFontFamilySchema.safeParse('mono').success).toBe(true);
    expect(PageFontFamilySchema.safeParse('comic').success).toBe(false);

    const created = CreatePageSchema.safeParse({
      spaceId: VALID_UUID,
      title: 'Styled Doc',
      coverImage: 'gradient:ocean-blue',
      coverPosition: 35,
      fullWidth: true,
      smallText: true,
      fontFamily: 'serif'
    });
    expect(created.success).toBe(true);

    const updated = UpdatePageSchema.safeParse({
      coverImage: null,
      coverPosition: 80,
      fullWidth: false,
      smallText: true,
      fontFamily: 'mono',
      rowVersion: 2
    });
    expect(updated.success).toBe(true);

    expect(UpdatePageSchema.safeParse({ fullWidth: true }).success).toBe(false);
    expect(UpdatePageSchema.safeParse({ fullWidth: true, rowVersion: 0 }).success).toBe(false);

    const detail = PageDetailSchema.parse({
      id: VALID_UUID,
      workspaceId: VALID_UUID,
      spaceId: VALID_UUID,
      parentPageId: null,
      title: 'Default Appearance',
      icon: null,
      position: 'a0',
      contentJson: { type: 'doc', content: [] },
      plainText: '',
      isLocked: false,
      rowVersion: 1,
      deletedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    expect(detail.coverImage).toBeNull();
    expect(detail.coverPosition).toBe(50);
    expect(detail.fullWidth).toBe(false);
    expect(detail.smallText).toBe(false);
    expect(detail.fontFamily).toBe('sans');
  });

  it('validates FavoriteTargetTypeSchema, AddFavoriteSchema, and FavoriteItemSchema', () => {
    expect(FavoriteTargetTypeSchema.safeParse('page').success).toBe(true);
    expect(FavoriteTargetTypeSchema.safeParse('database').success).toBe(true);
    expect(FavoriteTargetTypeSchema.safeParse('space').success).toBe(false);

    expect(AddFavoriteSchema.safeParse({ targetType: 'page', targetId: VALID_UUID }).success).toBe(true);
    expect(AddFavoriteSchema.safeParse({ targetType: 'database', targetId: 'not-a-uuid' }).success).toBe(false);

    const parsedFav = FavoriteItemSchema.safeParse({
      targetType: 'page',
      targetId: VALID_UUID,
      title: 'Starred Page',
      icon: '🚀',
      spaceId: VALID_UUID,
      databaseId: null,
      createdAt: '2026-01-01T00:00:00.000Z'
    });
    expect(parsedFav.success).toBe(true);
  });
});

describe('M2a F13 — Extended TipTap Sanitizer & Markdown Round-Trip', () => {
  const DB_UUID = '11111111-1111-4111-8111-111111111111';
  const VIEW_UUID = '22222222-2222-4222-8222-222222222222';

  it('sanitizes underline, textStyle, and highlight marks idempotently while strictly rejecting CSS injection', () => {
    expect(ALLOWED_TEXT_COLORS.has('var(--editor-text-blue)')).toBe(true);
    expect(ALLOWED_HIGHLIGHT_COLORS.has('var(--editor-highlight-yellow)')).toBe(true);
    expect(ALLOWED_CALLOUT_COLORS.has('blue')).toBe(true);
    expect(ALLOWED_MENTION_TYPES.has('user')).toBe(true);

    expect(sanitizeTextColor('VAR(--EDITOR-TEXT-BLUE)')).toBe('var(--editor-text-blue)');
    expect(sanitizeTextColor('#337EA9')).toBe('#337ea9');
    expect(sanitizeTextColor('red; background: url(https://evil.com)')).toBeNull();
    expect(sanitizeTextColor('url(javascript:alert(1))')).toBeNull();
    expect(sanitizeTextColor('expression(alert(1))')).toBeNull();
    expect(sanitizeTextColor('var(--evil-custom)')).toBeNull();
    expect(sanitizeTextColor('#123456')).toBeNull();
    expect(sanitizeTextColor('rgb(1,2,3)')).toBeNull();

    expect(sanitizeHighlightColor('var(--editor-highlight-green)')).toBe('var(--editor-highlight-green)');
    expect(sanitizeHighlightColor('#FEF08A')).toBe('#fef08a');
    expect(sanitizeHighlightColor('yellow; position: fixed')).toBeNull();
    expect(sanitizeHighlightColor('#abcdef')).toBeNull();

    const doc = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Valid styled',
              marks: [
                { type: 'underline' },
                { type: 'textStyle', attrs: { color: 'var(--editor-text-blue)' } },
                { type: 'textStyle', attrs: { color: '#d44c47' } }, // duplicate singleton deduped
                { type: 'highlight', attrs: { color: '#fef08a' } },
                { type: 'highlight', attrs: { color: '#edf3ec' } } // duplicate singleton deduped
              ]
            },
            {
              type: 'text',
              text: 'Default highlight',
              marks: [{ type: 'highlight' }]
            },
            {
              type: 'text',
              text: 'Injected CSS',
              marks: [
                { type: 'textStyle', attrs: { color: 'red; background: url(https://evil.com)' } },
                { type: 'highlight', attrs: { color: 'expression(alert(1))' } },
                { type: 'textStyle', attrs: { color: '#123456' } },
                { type: 'highlight', attrs: { color: 'var(--evil-var)' } }
              ]
            }
          ]
        }
      ]
    });

    const para = doc.content[0]!;
    expect(para.content?.[0]?.marks).toEqual([
      { type: 'underline' },
      { type: 'textStyle', attrs: { color: 'var(--editor-text-blue)' } },
      { type: 'highlight', attrs: { color: '#fef08a' } }
    ]);
    expect(para.content?.[1]?.marks).toEqual([{ type: 'highlight' }]);
    expect(para.content?.[2]?.marks).toBeUndefined();

    // Strict idempotence
    expect(sanitizeTipTapDoc(doc)).toEqual(doc);

    // Markdown round-trip for underline & highlight; textStyle strips wrapper cleanly
    const md = tipTapDocToMarkdown({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Under', marks: [{ type: 'underline' }] },
            { type: 'text', text: ' and ' },
            { type: 'text', text: 'Glow', marks: [{ type: 'highlight' }] },
            { type: 'text', text: ' and ' },
            { type: 'text', text: 'ColoredBold', marks: [{ type: 'textStyle', attrs: { color: 'blue' } }, { type: 'bold' }] }
          ]
        }
      ]
    });
    expect(md).toBe('<u>Under</u> and ==Glow== and **ColoredBold**');
    const reparsed = markdownToTipTapDoc(md);
    expect(tipTapDocToMarkdown(reparsed)).toBe(md);
  });

  it('normalizes details/detailsSummary/detailsContent, round-trips Markdown, and enforces nesting caps', () => {
    const malformed = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'details',
          attrs: { open: true },
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'illegal direct child' }] },
            { type: 'detailsSummary', content: [{ type: 'text', text: 'First summary' }] },
            { type: 'detailsSummary', content: [{ type: 'text', text: 'Duplicate summary' }] }
          ]
        },
        {
          type: 'details',
          content: []
        }
      ]
    });

    expect(malformed.content).toHaveLength(2);
    expect(malformed.content[0]).toEqual({
      type: 'details',
      attrs: { open: true },
      content: [
        { type: 'detailsSummary', content: [{ type: 'text', text: 'First summary' }] },
        { type: 'detailsContent', content: [{ type: 'paragraph' }] }
      ]
    });
    expect(malformed.content[1]).toEqual({
      type: 'details',
      attrs: { open: false },
      content: [{ type: 'detailsSummary' }, { type: 'detailsContent', content: [{ type: 'paragraph' }] }]
    });
    expect(sanitizeTipTapDoc(malformed)).toEqual(malformed);

    const toggleMd = '<details open>\n<summary>Click **here**</summary>\n\nHidden body paragraph.\n</details>';
    const parsed = markdownToTipTapDoc(toggleMd);
    expect(parsed.content[0]?.type).toBe('details');
    expect(parsed.content[0]?.attrs).toEqual({ open: true });
    expect(tipTapDocToMarkdown(parsed)).toBe(toggleMd);
    expect(extractPlainTextFromTipTap(parsed)).toContain('Click here');
    expect(extractPlainTextFromTipTap(parsed)).toContain('Hidden body paragraph.');

    const closedMd = '<details>\n<summary>Collapsed</summary>\n\nSecret note\n</details>';
    expect(tipTapDocToMarkdown(markdownToTipTapDoc(closedMd))).toBe(closedMd);

    // Anti-DoS: >32 nested <details> throws RangeError rapidly
    const deepDetails = '<details>\n<summary>d</summary>\n'.repeat(40) + 'leaf\n' + '</details>\n'.repeat(40);
    const t0 = performance.now();
    expect(() => markdownToTipTapDoc(deepDetails)).toThrow(RangeError);
    expect(performance.now() - t0).toBeLessThan(150);
  });

  it('sanitizes enhanced callout blocks and preserves 100% legacy blockquote[calloutVariant] compatibility', () => {
    expect(sanitizeCalloutColor('BLUE')).toBe('blue');
    expect(sanitizeCalloutColor('tip')).toBe('green');
    expect(sanitizeCalloutColor('red; url(evil)')).toBe('default');

    const doc = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'callout',
          attrs: { icon: '🚀', color: 'blue' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Launch notes' }] }]
        },
        {
          type: 'callout',
          attrs: { icon: 'x'.repeat(40), color: 'red; url(evil)' },
          content: []
        },
        {
          type: 'blockquote',
          attrs: { calloutVariant: 'warning' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Legacy warning' }] }]
        }
      ]
    });

    expect(doc.content[0]).toEqual({
      type: 'callout',
      attrs: { icon: '🚀', color: 'blue' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Launch notes' }] }]
    });
    expect(doc.content[1]).toEqual({
      type: 'callout',
      attrs: { icon: 'x'.repeat(16), color: 'default' },
      content: [{ type: 'paragraph' }]
    });
    expect(doc.content[2]).toEqual({
      type: 'blockquote',
      attrs: { calloutVariant: 'warning' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Legacy warning' }] }]
    });
    expect(sanitizeTipTapDoc(doc)).toEqual(doc);

    const calloutMd = '> [!CALLOUT color=blue icon=🚀] Launch notes';
    const parsedCallout = markdownToTipTapDoc(calloutMd);
    expect(parsedCallout.content[0]?.type).toBe('callout');
    expect(parsedCallout.content[0]?.attrs).toEqual({ icon: '🚀', color: 'blue' });
    expect(tipTapDocToMarkdown(parsedCallout)).toBe(calloutMd);

    // Legacy [!TIP] stays blockquote
    const legacyMd = '> [!TIP] Legacy tip';
    const parsedLegacy = markdownToTipTapDoc(legacyMd);
    expect(parsedLegacy.content[0]?.type).toBe('blockquote');
    expect(parsedLegacy.content[0]?.attrs).toEqual({ calloutVariant: 'tip' });
    expect(tipTapDocToMarkdown(parsedLegacy)).toBe(legacyMd);
  });

  it('sanitizes tables, clamps span/colwidth attrs, drops invalid nesting, and round-trips GFM pipe tables', () => {
    const gfmTable = [
      '| Name | Score | Notes |',
      '| :--- | :---: | ---: |',
      '| Alice | **98** | A \\| B |',
      '| Bob | 85 | Plain |'
    ].join('\n');

    const parsed = markdownToTipTapDoc(gfmTable);
    expect(parsed.content[0]?.type).toBe('table');
    expect(tipTapDocToMarkdown(parsed)).toBe(gfmTable);
    expect(extractPlainTextFromTipTap(parsed)).toBe('Name Score Notes Alice 98 A | B Bob 85 Plain');
    expect(sanitizeTipTapDoc(parsed)).toEqual(parsed);

    const sanitized = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        { type: 'table', content: [] }, // empty table dropped
        {
          type: 'table',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'invalid direct child' }] },
            { type: 'tableRow', content: [] }, // empty row dropped
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  attrs: { colspan: 99, rowspan: 999, colwidth: [10, 5000, '100px;background:url(x)', -5, NaN], align: 'CENTER' },
                  content: []
                },
                {
                  type: 'tableCell',
                  attrs: { colspan: 1, rowspan: 1, colwidth: null },
                  content: [
                    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [] }] }] }, // nested table dropped
                    { type: 'paragraph', content: [{ type: 'text', text: 'Safe cell' }] }
                  ]
                }
              ]
            }
          ]
        }
      ]
    });

    expect(sanitized.content).toHaveLength(1);
    const row = sanitized.content[0]!.content![0]!;
    expect(row.content?.[0]).toEqual({
      type: 'tableHeader',
      attrs: { colspan: 20, rowspan: 50, colwidth: [40, 2000], align: 'center' },
      content: [{ type: 'paragraph' }]
    });
    expect(row.content?.[1]).toEqual({
      type: 'tableCell',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Safe cell' }] }]
    });
    expect(sanitizeTipTapDoc(sanitized)).toEqual(sanitized);
  });

  it('strictly validates image URLs via isSafeImageUrl, clamps dimensions, and drops unsafe image nodes', () => {
    const safeUrls = [
      `/api/v1/uploads/${DB_UUID}`,
      '/api/v1/uploads/test%20image.png',
      'https://cdn.example.com/photo.png?w=600',
      'https://cdn.example.com/icon.svg.png',
      'https://cdn.example.com/icon.svg_preview.webp',
      'https://cdn.example.com/photo..png',
      'http://127.0.0.1:4000/api/v1/uploads/abc',
      'http://localhost:3000/img/test.webp#v=2'
    ];
    for (const u of safeUrls) {
      expect(isSafeImageUrl(u), `expected safe URL: ${u}`).toBe(true);
    }

    const unsafeUrls = [
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg onload=alert(1)/>',
      'data:image/png;base64,iVBORw0KGgo=',
      'https://evil.example/x.svg',
      'https://evil.example/x.svg?cache=1',
      'https://evil.example/x.SVG?foo=1',
      '/api/v1/uploads/x.svg',
      '//evil.example/a.png',
      '/\\evil.example/a.png',
      'mailto:a@b.com',
      '#anchor',
      '/api/v1/uploads/../../etc/passwd',
      'https://evil.example/a\u202epng',
      // Percent-encoded traversal, query/hash traversal, and SVG/SVGZ bypass vectors
      '/api/v1/uploads/%2e%2e/secret',
      '/api/v1/uploads/%2E%2E/secret',
      '/api/v1/uploads/%2e%2e%2fsecret',
      '/api/v1/uploads/..%2fsecret',
      '/api/v1/uploads/..%5csecret',
      '/api/v1/uploads/..?foo=1',
      '/api/v1/uploads/..#hash',
      'https://evil.com/x.%73vg',
      'https://evil.com/x.svg/',
      'https://evil.com/x.svg%00',
      '/api/v1/uploads/x.svgz',
      '/api/v1/uploads/%252e%252e/secret',
      'https://evil.com/x.%2573vg',
      '/api/v1/uploads/%ZZbad-percent',
      // Round 3 defense-in-depth: semicolon matrix params, trailing whitespace/dot after .svg/.svgz, and >=3x percent-encoding
      'https://evil.com/a.svg;v=1',
      'https://evil.com/a.svg%3bv=1',
      '/api/v1/uploads/..;foo=1/secret',
      '/api/v1/uploads/..%3bfoo=1/secret',
      '/api/v1/uploads/%25252e%25252e/secret',
      '/%25252f/evil.com/a.png',
      'https://evil.com/a.%252573vg',
      '/api/v1/uploads/%2525252525252e%2525252525252e/secret',
      'https://evil.com/a.svg%20',
      'https://evil.com/a.svg.',
      'https://evil.com/a.svg./foo',
      'https://evil.com/a.svg%20/foo',
      'https://evil.com/a.svgz;v=1',
      'https://evil.com/a.svgz%20',
      'https://evil.com/a.svgz.'
    ];
    for (const u of unsafeUrls) {
      expect(isSafeImageUrl(u), `expected unsafe URL: ${u}`).toBe(false);
      // Verify sanitizeTipTapDoc drops image nodes with every unsafe URL
      const sanitizedUnsafe = sanitizeTipTapDoc({
        type: 'doc',
        content: [{ type: 'image', attrs: { src: u, alt: 'bypass' } }]
      });
      expect(sanitizedUnsafe.content.some((n) => n.type === 'image'), `sanitizeTipTapDoc leaked: ${u}`).toBe(false);
      // Verify markdownToTipTapDoc never emits an image node for any unsafe URL
      const mdDoc = markdownToTipTapDoc(`![alt](${u})`);
      expect(mdDoc.content.some((n) => n.type === 'image'), `markdownToTipTapDoc leaked: ${u}`).toBe(false);
    }

    // Verify isSafeLinkUrl behavior stays untouched
    expect(isSafeLinkUrl('https://example.com/doc')).toBe(true);
    expect(isSafeLinkUrl('mailto:team@example.com')).toBe(true);
    expect(isSafeLinkUrl('#section-1')).toBe(true);
    expect(isSafeLinkUrl('/pages/123')).toBe(true);
    expect(isSafeLinkUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeLinkUrl('//evil.example/x')).toBe(false);
    expect(isSafeLinkUrl('/\\evil.example/x')).toBe(false);

    const doc = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'image',
          attrs: {
            src: `/api/v1/uploads/${DB_UUID}`,
            alt: 'Architecture diagram',
            title: 'System Overview',
            caption: 'Fig 1: Core architecture',
            width: 5000,
            height: 10
          }
        },
        {
          type: 'image',
          attrs: { src: 'javascript:alert(1)', alt: 'XSS' }
        },
        {
          type: 'image',
          attrs: { src: 'data:image/svg+xml,<svg/>', alt: 'SVG XSS' }
        }
      ]
    });

    expect(doc.content).toHaveLength(1);
    expect(doc.content[0]).toEqual({
      type: 'image',
      attrs: {
        src: `/api/v1/uploads/${DB_UUID}`,
        alt: 'Architecture diagram',
        title: 'System Overview',
        caption: 'Fig 1: Core architecture',
        width: 2400,
        height: 40
      }
    });
    expect(sanitizeTipTapDoc(doc)).toEqual(doc);
    expect(extractPlainTextFromTipTap(doc)).toBe('Architecture diagram Fig 1: Core architecture');

    const imgMd = `![Architecture](/api/v1/uploads/${DB_UUID})`;
    const parsedImg = markdownToTipTapDoc(imgMd);
    expect(parsedImg.content[0]).toEqual({
      type: 'image',
      attrs: { src: `/api/v1/uploads/${DB_UUID}`, alt: 'Architecture' }
    });
    expect(tipTapDocToMarkdown(parsedImg)).toBe(imgMd);

    // Unsafe image in Markdown never produces an image node
    const unsafeImgDoc = markdownToTipTapDoc('![Evil](javascript:alert(1))\n\n![Svg](https://evil.com/x.svg)');
    expect(unsafeImgDoc.content.some((n) => n.type === 'image')).toBe(false);
  });

  it('validates mention & linkedDatabase nodes and UploadSchema cleanly', () => {
    const doc = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Ping ' },
            { type: 'mention', attrs: { id: 'user-1', label: 'Alice', mentionType: 'user', href: 'javascript:alert(1)' } },
            { type: 'text', text: ' see ' },
            { type: 'mention', attrs: { id: DB_UUID, label: 'Sprint Plan', mentionType: 'page' } },
            { type: 'mention', attrs: { id: 'bad', label: 'Invalid', mentionType: 'evil' } }
          ]
        },
        {
          type: 'linkedDatabase',
          attrs: { databaseId: DB_UUID.toUpperCase(), viewId: VIEW_UUID.toUpperCase() }
        },
        {
          type: 'linkedDatabase',
          attrs: { databaseId: DB_UUID, viewId: 'not-a-uuid' }
        },
        {
          type: 'linkedDatabase',
          attrs: { databaseId: 'not-a-uuid' }
        }
      ]
    });

    expect(doc.content).toHaveLength(3);
    expect(doc.content[0]?.content).toEqual([
      { type: 'text', text: 'Ping ' },
      { type: 'mention', attrs: { id: 'user-1', label: 'Alice', mentionType: 'user' } },
      { type: 'text', text: ' see ' },
      { type: 'mention', attrs: { id: DB_UUID, label: 'Sprint Plan', mentionType: 'page' } }
    ]);
    expect(doc.content[1]).toEqual({
      type: 'linkedDatabase',
      attrs: { databaseId: DB_UUID, viewId: VIEW_UUID }
    });
    expect(doc.content[2]).toEqual({
      type: 'linkedDatabase',
      attrs: { databaseId: DB_UUID }
    });
    expect(sanitizeTipTapDoc(doc)).toEqual(doc);

    expect(tipTapDocToMarkdown(doc)).toBe(
      `Ping @Alice see [[Sprint Plan]]\n\n<!-- linked-database:${DB_UUID}:${VIEW_UUID} -->\n\n<!-- linked-database:${DB_UUID} -->`
    );
    const plain = extractPlainTextFromTipTap(doc);
    expect(plain).toContain('@Alice');
    expect(plain).toContain('Sprint Plan');
    expect(plain).not.toContain(DB_UUID);

    const linkedMd = `<!-- linked-database:${DB_UUID}:${VIEW_UUID} -->`;
    expect(tipTapDocToMarkdown(markdownToTipTapDoc(linkedMd))).toBe(linkedMd);

    expect(
      UploadSchema.safeParse({
        id: DB_UUID,
        url: `/api/v1/uploads/${DB_UUID}`,
        mimeType: 'image/png',
        sizeBytes: 1024,
        filename: 'shot.png'
      }).success
    ).toBe(true);
    expect(
      UploadSchema.safeParse({
        id: DB_UUID,
        url: `/api/v1/uploads/${DB_UUID}`,
        mimeType: 'image/svg+xml',
        sizeBytes: 128,
        filename: 'xss.svg'
      }).success
    ).toBe(false);
  });

  it('maintains O(N) linear time on 200KB unclosed highlight/underline inputs and respects sanitizer depth/node caps', () => {
    const hugeHighlight = '==a '.repeat(50_000);
    const unclosedHighlight = '==' + 'a '.repeat(100_000);
    const hugeUnderline = '<u>a '.repeat(50_000);

    const t0 = performance.now();
    const d1 = markdownToTipTapDoc(hugeHighlight);
    const d2 = markdownToTipTapDoc(unclosedHighlight);
    const d3 = markdownToTipTapDoc(hugeUnderline);
    const elapsed = performance.now() - t0;

    expect(d1.content.length).toBe(1);
    expect(d2.content.length).toBe(1);
    expect(d3.content.length).toBe(1);
    expect(elapsed).toBeLessThan(300);

    // Exceeding MAX_SANITIZE_NODES (10,000) with callouts/tables is strictly bounded
    const manyCallouts = Array.from({ length: 6000 }, (_, idx) => ({
      type: 'callout',
      attrs: { icon: '💡', color: 'blue' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `Item ${idx}` }] }]
    }));
    const bounded = sanitizeTipTapDoc({ type: 'doc', content: manyCallouts });
    expect(bounded.content.length).toBeLessThan(4000);
  });

  it('preserves exact AST on skipped bold/link spans under unclosed outer delimiters across all 7 delimiters (Round 4)', () => {
    const linkMark = (href: string) => ({
      type: 'link' as const,
      attrs: { href, target: '_blank', rel: 'noopener noreferrer' }
    });

    const skippedSpanCases: Array<{ name: string; md: string; expected: unknown[] }> = [
      {
        name: 'star_skip_bold',
        md: '*a **b *c* d**',
        expected: [
          { type: 'text', text: '*a ' },
          { type: 'text', text: 'b ', marks: [{ type: 'bold' }] },
          { type: 'text', text: 'c', marks: [{ type: 'bold' }, { type: 'italic' }] },
          { type: 'text', text: ' d', marks: [{ type: 'bold' }] }
        ]
      },
      {
        name: 'star_skip_bold_trailing',
        md: '*a **b *c* d** e',
        expected: [
          { type: 'text', text: '*a ' },
          { type: 'text', text: 'b ', marks: [{ type: 'bold' }] },
          { type: 'text', text: 'c', marks: [{ type: 'bold' }, { type: 'italic' }] },
          { type: 'text', text: ' d', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' e' }
        ]
      },
      {
        name: 'star_skip_link',
        md: '*a [b *c* d](https://x.com)',
        expected: [
          { type: 'text', text: '*a ' },
          { type: 'text', text: 'b ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'c', marks: [linkMark('https://x.com'), { type: 'italic' }] },
          { type: 'text', text: ' d', marks: [linkMark('https://x.com')] }
        ]
      },
      {
        name: 'dstar_skip_link',
        md: '**a [b **c** d](https://x.com)',
        expected: [
          { type: 'text', text: '**a ' },
          { type: 'text', text: 'b ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'c', marks: [linkMark('https://x.com'), { type: 'bold' }] },
          { type: 'text', text: ' d', marks: [linkMark('https://x.com')] }
        ]
      },
      {
        name: 'tstar_skip_link',
        md: '***a [b ***c*** d](https://x.com)',
        expected: [
          { type: 'text', text: '***a ' },
          { type: 'text', text: 'b ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'c', marks: [linkMark('https://x.com'), { type: 'bold' }, { type: 'italic' }] },
          { type: 'text', text: ' d', marks: [linkMark('https://x.com')] }
        ]
      },
      {
        name: 'strike_skip_link',
        md: '~~a [b ~~c~~ d](https://x.com)',
        expected: [
          { type: 'text', text: '~~a ' },
          { type: 'text', text: 'b ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'c', marks: [linkMark('https://x.com'), { type: 'strike' }] },
          { type: 'text', text: ' d', marks: [linkMark('https://x.com')] }
        ]
      },
      {
        name: 'highlight_skip_link',
        md: '==a [b ==c== d](https://x.com)',
        expected: [
          { type: 'text', text: '==a ' },
          { type: 'text', text: 'b ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'c', marks: [linkMark('https://x.com'), { type: 'highlight' }] },
          { type: 'text', text: ' d', marks: [linkMark('https://x.com')] }
        ]
      },
      {
        name: 'underline_skip_link',
        md: '<u>a [b <u>c</u> d](https://x.com)',
        expected: [
          { type: 'text', text: '<u>a ' },
          { type: 'text', text: 'b ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'c', marks: [linkMark('https://x.com'), { type: 'underline' }] },
          { type: 'text', text: ' d', marks: [linkMark('https://x.com')] }
        ]
      },
      {
        name: 'underscore_skip_link',
        md: '_a [b _c_ d](https://x.com)',
        expected: [
          { type: 'text', text: '_a ' },
          { type: 'text', text: 'b ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'c', marks: [linkMark('https://x.com'), { type: 'italic' }] },
          { type: 'text', text: ' d', marks: [linkMark('https://x.com')] }
        ]
      },
      {
        name: 'star_skip_bold_split_by_highlight',
        md: '*a ==b **c == d *e* f**',
        expected: [
          { type: 'text', text: '*a ' },
          { type: 'text', text: 'b **c ', marks: [{ type: 'highlight' }] },
          { type: 'text', text: ' d ' },
          { type: 'text', text: 'e', marks: [{ type: 'italic' }] },
          { type: 'text', text: ' f**' }
        ]
      },
      {
        name: 'underline_star_inner_bold_does_not_pierce_link',
        md: '<u>a *b **[c ** * <u>d</u>](https://x.com)',
        expected: [
          { type: 'text', text: '<u>a ' },
          { type: 'text', text: 'b ', marks: [{ type: 'italic' }] },
          { type: 'text', text: '*' },
          { type: 'text', text: 'c *', marks: [linkMark('https://x.com')] },
          { type: 'text', text: ' ', marks: [linkMark('https://x.com'), { type: 'italic' }] },
          { type: 'text', text: ' ', marks: [linkMark('https://x.com')] },
          { type: 'text', text: 'd', marks: [linkMark('https://x.com'), { type: 'underline' }] }
        ]
      }
    ];

    for (const tc of skippedSpanCases) {
      const doc = markdownToTipTapDoc(tc.md);
      expect(doc.content[0]?.content, `AST mismatch for ${tc.name} (${tc.md})`).toEqual(tc.expected);
      expect(sanitizeTipTapDoc(doc)).toEqual(doc);
    }
  });

  it('maintains O(N) linear time inside bounded spans and keeps len <= 64 vs len > 64 link AST identical (Round 4)', () => {
    const boundedPerfCases: Array<{ name: string; input: string }> = [
      { name: 'bounded_underscore_fast', input: '==' + '_a '.repeat(16_000) + '==' + '_' },
      { name: 'bounded_underline_fast', input: '==' + '<u>a '.repeat(16_000) + '==' + '</u>' },
      { name: 'bounded_underscore_slow_js', input: '*' + '_a '.repeat(8_000) + '`a`*' },
      { name: 'bounded_underline_slow_js', input: '*' + '<u>a '.repeat(8_000) + '`a`*' },
      { name: 'bounded_link_underline_slow', input: '[' + '<u>a '.repeat(8_000) + '](https://x.com)</u>' },
      { name: 'unclosed_underline_before_link_with_underline', input: '<u>a '.repeat(16_000) + '[b <u>c</u>](https://x.com)' },
      { name: 'unclosed_underscore_before_link_with_underscore', input: '_a '.repeat(16_000) + '[b _c_](https://x.com)' },
      { name: 'bounded_bracket_flood', input: '*' + '['.repeat(10_000) + '](' + ' '.repeat(10_000) + '*)' }
    ];

    for (const tc of boundedPerfCases) {
      const t0 = performance.now();
      const doc = markdownToTipTapDoc(tc.input);
      const elapsedMs = performance.now() - t0;
      expect(doc.content.length).toBeGreaterThan(0);
      expect(elapsedMs, `${tc.name} took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(200);
    }

    // Verify inner formatting inside link after 16k unclosed outer delimiters is intact
    const linkUnderlineDoc = markdownToTipTapDoc('<u>a '.repeat(16_000) + '[b <u>c</u>](https://x.com)');
    const lastNode = linkUnderlineDoc.content[0]?.content?.at(-1);
    expect(lastNode).toEqual({
      type: 'text',
      text: 'c',
      marks: [
        { type: 'link', attrs: { href: 'https://x.com', target: '_blank', rel: 'noopener noreferrer' } },
        { type: 'underline' }
      ]
    });

    // Exact len <= 64 vs len > 64 consistency for findMarkdownLinkEnd
    const suffix = '*a **[b `c](https://x.com)** d* `';
    expect(suffix.length).toBeLessThanOrEqual(64);
    const prefix = 'x'.repeat(70);
    expect((prefix + suffix).length).toBeGreaterThan(64);

    const shortNodes = markdownToTipTapDoc(suffix).content[0]?.content ?? [];
    const longNodes = markdownToTipTapDoc(prefix + suffix).content[0]?.content ?? [];

    expect(shortNodes).toEqual([
      { type: 'text', text: 'a ', marks: [{ type: 'italic' }] },
      {
        type: 'text',
        text: 'b `c',
        marks: [
          { type: 'italic' },
          { type: 'bold' },
          { type: 'link', attrs: { href: 'https://x.com', target: '_blank', rel: 'noopener noreferrer' } }
        ]
      },
      { type: 'text', text: ' d', marks: [{ type: 'italic' }] },
      { type: 'text', text: ' `' }
    ]);
    expect(longNodes[0]).toEqual({ type: 'text', text: prefix });
    expect(longNodes.slice(1)).toEqual(shortNodes);
  });
});

describe('Block backgroundColor allow-list & sanitization (M2b F16)', () => {
  it('allows the closed 9-color set, strips default/invalid/CSS-injection values, is idempotent, and omits backgroundColor in Markdown export', () => {
    expect(ALLOWED_BLOCK_BG_COLORS.size).toBe(9);
    for (const color of ['gray', 'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'pink', 'brown']) {
      expect(ALLOWED_BLOCK_BG_COLORS.has(color)).toBe(true);
      expect(sanitizeBlockBgColor(color)).toBe(color);
      expect(sanitizeBlockBgColor(`  ${color.toUpperCase()}  `)).toBe(color);
    }

    // Strips default, empty, non-string, and CSS injection attempts
    for (const bad of [
      'default',
      'DEFAULT',
      '',
      '   ',
      null,
      undefined,
      123,
      'red; background:url(javascript:alert(1))',
      'var(--editor-highlight-red)',
      '#ff0000',
      'transparent',
      'expression(alert(1))'
    ]) {
      expect(sanitizeBlockBgColor(bad)).toBeNull();
    }

    const inputDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { backgroundColor: 'blue', evil: '1' }, content: [{ type: 'text', text: 'Blue para' }] },
        { type: 'paragraph', attrs: { backgroundColor: 'default' }, content: [{ type: 'text', text: 'Default para' }] },
        { type: 'paragraph', attrs: { backgroundColor: 'red; position:fixed' }, content: [{ type: 'text', text: 'Injected para' }] },
        { type: 'heading', attrs: { level: 2, backgroundColor: 'yellow' }, content: [{ type: 'text', text: 'Yellow H2' }] },
        {
          type: 'bulletList',
          attrs: { backgroundColor: 'green' },
          content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bullet' }] }] }]
        },
        {
          type: 'orderedList',
          attrs: { start: 3, backgroundColor: 'orange' },
          content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ordered' }] }] }]
        },
        {
          type: 'taskList',
          attrs: { backgroundColor: 'purple' },
          content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task' }] }] }]
        },
        {
          type: 'blockquote',
          attrs: { calloutVariant: 'note', backgroundColor: 'pink' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted' }] }]
        },
        {
          type: 'details',
          attrs: { open: true, backgroundColor: 'brown' },
          content: [
            { type: 'detailsSummary', content: [{ type: 'text', text: 'Toggle head' }] },
            { type: 'detailsContent', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Toggle body' }] }] }
          ]
        }
      ]
    };

    const sanitized = sanitizeTipTapDoc(inputDoc);
    expect(sanitized.content[0]?.attrs).toEqual({ backgroundColor: 'blue' });
    // Default & invalid backgroundColor omit attrs completely for 100% backward compatibility
    expect(sanitized.content[1]?.attrs).toBeUndefined();
    expect(sanitized.content[2]?.attrs).toBeUndefined();
    expect(sanitized.content[3]?.attrs).toEqual({ level: 2, backgroundColor: 'yellow' });
    expect(sanitized.content[4]?.attrs).toEqual({ backgroundColor: 'green' });
    expect(sanitized.content[5]?.attrs).toEqual({ start: 3, backgroundColor: 'orange' });
    expect(sanitized.content[6]?.attrs).toEqual({ backgroundColor: 'purple' });
    expect(sanitized.content[7]?.attrs).toEqual({ calloutVariant: 'note', backgroundColor: 'pink' });
    expect(sanitized.content[8]?.attrs).toEqual({ open: true, backgroundColor: 'brown' });

    // Strict idempotence
    expect(sanitizeTipTapDoc(sanitized)).toEqual(sanitized);

    // Markdown export omits backgroundColor cleanly (zero raw HTML style injection)
    const md = tipTapDocToMarkdown(sanitized);
    expect(md).toContain('Blue para');
    expect(md).toContain('## Yellow H2');
    expect(md).not.toContain('backgroundColor');
    expect(md).not.toContain('data-block-bg');
    expect(md).not.toContain('style=');
  });
});

describe('M3a Database View Config, Bulk Mutations, Search & Realtime Schemas', () => {
  const uuid1 = '550e8400-e29b-41d4-a716-446655440001';
  const uuid2 = '550e8400-e29b-41d4-a716-446655440002';

  it('validates all 6 DatabaseViewTypeSchema values and widened DatabaseViewFilterSchema values', () => {
    for (const viewType of ['table', 'board', 'list', 'timeline', 'calendar', 'gallery'] as const) {
      expect(DatabaseViewTypeSchema.parse(viewType)).toBe(viewType);
    }
    expect(DatabaseViewTypeSchema.safeParse('gantt').success).toBe(false);
    expect(DatabaseViewTypeSchema.safeParse('').success).toBe(false);

    // Widened filter array accepts string, finite number, and boolean elements
    const numInFilter = DatabaseViewFilterSchema.parse({
      propertyKey: 'points',
      operator: 'in',
      value: [1, 2, 3]
    });
    expect(numInFilter.value).toEqual([1, 2, 3]);

    const boolInFilter = DatabaseViewFilterSchema.parse({
      propertyKey: 'done',
      operator: 'in',
      value: [true, false]
    });
    expect(boolInFilter.value).toEqual([true, false]);

    expect(
      DatabaseViewFiltersQuerySchema.safeParse(
        Array.from({ length: 21 }, (_, i) => ({ propertyKey: `p${i}`, operator: 'is_not_empty' }))
      ).success
    ).toBe(false);
    expect(
      DatabaseViewSortsQuerySchema.safeParse(
        Array.from({ length: 11 }, (_, i) => ({ propertyKey: `p${i}`, direction: 'asc' }))
      ).success
    ).toBe(false);
  });

  it('validates DatabaseViewConfigSchema bounds, strips unknown keys, and blocks prototype pollution keys', () => {
    const allCalcs = [
      'none',
      'count',
      'count_values',
      'count_empty',
      'percent_empty',
      'percent_not_empty',
      'sum',
      'avg',
      'min',
      'max'
    ] as const;
    for (const calc of allCalcs) {
      expect(DatabaseColumnCalculationSchema.parse(calc)).toBe(calc);
    }
    expect(DatabaseViewCalendarModeSchema.parse('month')).toBe('month');
    expect(DatabaseViewCalendarModeSchema.parse('week')).toBe('week');
    expect(DatabaseViewGalleryCoverSchema.parse('content')).toBe('content');

    const parsed = DatabaseViewConfigSchema.parse({
      columnWidths: { title: 260, status: 140, story_points: 100 },
      columnCalculations: { story_points: 'sum', status: 'percent_not_empty' },
      collapsedGroups: ['done', 'archived'],
      hideEmptyGroups: true,
      calendarMode: 'week',
      galleryCover: 'cover',
      timelineShowTable: false,
      unknownJunk: { evil: true }
    }) as Record<string, unknown>;

    expect(parsed.columnWidths).toEqual({ title: 260, status: 140, story_points: 100 });
    expect(parsed.columnCalculations).toEqual({ story_points: 'sum', status: 'percent_not_empty' });
    expect(parsed.collapsedGroups).toEqual(['done', 'archived']);
    expect(parsed.hideEmptyGroups).toBe(true);
    expect(parsed.calendarMode).toBe('week');
    expect(parsed.galleryCover).toBe('cover');
    expect(parsed.timelineShowTable).toBe(false);
    expect('unknownJunk' in parsed).toBe(false);

    // Out-of-bounds widths & non-integers
    expect(DatabaseViewConfigSchema.safeParse({ columnWidths: { title: 59 } }).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ columnWidths: { title: 1201 } }).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ columnWidths: { title: 120.5 } }).success).toBe(false);

    // Map key limits (>60) & collapsedGroups limit (>100)
    const tooManyWidths: Record<string, number> = {};
    const tooManyCalcs: Record<string, string> = {};
    for (let i = 0; i < 61; i++) {
      tooManyWidths[`col_${i}`] = 120;
      tooManyCalcs[`col_${i}`] = 'count';
    }
    expect(DatabaseViewConfigSchema.safeParse({ columnWidths: tooManyWidths }).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ columnCalculations: tooManyCalcs }).success).toBe(false);
    expect(
      DatabaseViewConfigSchema.safeParse({
        collapsedGroups: Array.from({ length: 101 }, (_, i) => `g${i}`)
      }).success
    ).toBe(false);

    // Prototype pollution & invalid key formats
    const protoPayload = JSON.parse('{"columnWidths":{"__proto__":200}}');
    expect(DatabaseViewConfigSchema.safeParse(protoPayload).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ columnWidths: { constructor: 200 } }).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ columnCalculations: { prototype: 'sum' } }).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ columnWidths: { 'bad-key!': 200 } }).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ calendarMode: 'year' }).success).toBe(false);
    expect(DatabaseViewConfigSchema.safeParse({ galleryCover: 'video' }).success).toBe(false);
  });

  it('keeps CreateViewSchema.configJson optional, accepts configJson-only UpdateViewSchema, and defaults DatabaseViewSchema.configJson', () => {
    const createMinimal = CreateViewSchema.parse({ name: 'Calendar View', type: 'calendar' });
    expect(createMinimal.configJson).toBeUndefined();

    const createWithConfig = CreateViewSchema.parse({
      name: 'Gallery',
      type: 'gallery',
      configJson: { galleryCover: 'content', hideEmptyGroups: true }
    });
    expect(createWithConfig.configJson).toEqual({ galleryCover: 'content', hideEmptyGroups: true });

    expect(UpdateViewSchema.safeParse({}).success).toBe(false);
    const patchConfigOnly = UpdateViewSchema.parse({ configJson: { hideEmptyGroups: true } });
    expect(patchConfigOnly.configJson).toEqual({ hideEmptyGroups: true });

    const viewDto = DatabaseViewSchema.parse({
      id: uuid1,
      name: 'Table',
      type: 'table',
      position: 'V'
    });
    expect(viewDto.configJson).toEqual({});
  });

  it('validates BulkUpdateItemsSchema, BulkDeleteItemsSchema and response schemas', () => {
    expect(BulkUpdateItemsSchema.safeParse({ itemIds: [], statusKey: 'done' }).success).toBe(false);
    expect(BulkUpdateItemsSchema.safeParse({ itemIds: ['not-a-uuid'], statusKey: 'done' }).success).toBe(false);
    expect(
      BulkUpdateItemsSchema.safeParse({
        itemIds: Array.from({ length: BULK_ITEM_MAX_BATCH + 1 }, () => uuid1),
        statusKey: 'done'
      }).success
    ).toBe(false);
    expect(BulkUpdateItemsSchema.safeParse({ itemIds: [uuid1] }).success).toBe(false);
    expect(BulkUpdateItemsSchema.safeParse({ itemIds: [uuid1], customValues: {} }).success).toBe(false);
    expect(
      BulkUpdateItemsSchema.safeParse({
        itemIds: [uuid1],
        startDate: '2026-06-10T00:00:00.000Z',
        dueDate: '2026-06-01T00:00:00.000Z'
      }).success
    ).toBe(false);

    const validBulkUpdate = BulkUpdateItemsSchema.parse({
      itemIds: [uuid1, uuid2],
      statusKey: 'in_progress',
      priorityKey: 'high',
      assigneeId: null,
      startDate: '2026-06-01T00:00:00.000Z',
      dueDate: '2026-06-10T00:00:00.000Z',
      customValues: { story_points: 5 }
    });
    expect(validBulkUpdate.itemIds).toEqual([uuid1, uuid2]);

    expect(BulkUpdateItemsResponseSchema.parse({ updatedIds: [uuid1], skippedLockedIds: [uuid2] })).toEqual({
      updatedIds: [uuid1],
      skippedLockedIds: [uuid2]
    });

    expect(BulkDeleteItemsSchema.safeParse({ itemIds: [] }).success).toBe(false);
    expect(
      BulkDeleteItemsSchema.safeParse({
        itemIds: Array.from({ length: BULK_ITEM_MAX_BATCH + 1 }, () => uuid1)
      }).success
    ).toBe(false);
    expect(BulkDeleteItemsSchema.parse({ itemIds: [uuid1] }).itemIds).toEqual([uuid1]);
    expect(BulkDeleteItemsResponseSchema.parse({ deletedIds: [uuid1], skippedLockedIds: [] })).toEqual({
      deletedIds: [uuid1],
      skippedLockedIds: []
    });
  });

  it('validates SearchQuerySchema, SearchHitSchema, SearchResponseSchema, and database:changed RealtimeEventSchema', () => {
    expect(SearchKindSchema.parse('page')).toBe('page');
    expect(SearchKindSchema.parse('task')).toBe('task');
    expect(SearchKindSchema.parse('database')).toBe('database');
    expect(SearchKindSchema.safeParse('comment').success).toBe(false);

    expect(SearchQuerySchema.parse({ titleOnly: 'true' }).titleOnly).toBe(true);
    expect(SearchQuerySchema.parse({ titleOnly: '1' }).titleOnly).toBe(true);
    expect(SearchQuerySchema.parse({ titleOnly: 'false' }).titleOnly).toBe(false);
    expect(SearchQuerySchema.parse({ titleOnly: '0' }).titleOnly).toBe(false);
    expect(SearchQuerySchema.parse({ titleOnly: true, spaceId: uuid1, kind: 'task', limit: '25' })).toEqual({
      titleOnly: true,
      spaceId: uuid1,
      kind: 'task',
      limit: 25
    });
    expect(SearchQuerySchema.safeParse({ titleOnly: 'maybe' }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ spaceId: 'invalid-uuid' }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ kind: 'space' }).success).toBe(false);

    const hitDefaulted = SearchHitSchema.parse({
      kind: 'task',
      pageId: uuid1,
      spaceId: uuid2,
      itemId: uuid1,
      databaseId: uuid2,
      statusKey: 'todo',
      title: 'Fix bug',
      icon: null,
      snippet: 'Details',
      updatedAt: new Date().toISOString()
    });
    expect(hitDefaulted.spaceName).toBeNull();
    expect(hitDefaulted.databaseName).toBeNull();

    const resp = SearchResponseSchema.parse({
      query: 'Fix',
      items: [{ ...hitDefaulted, spaceName: 'Engineering', databaseName: 'Sprint Board' }]
    });
    expect(resp.items[0]?.spaceName).toBe('Engineering');
    expect(resp.items[0]?.databaseName).toBe('Sprint Board');

    const dbChanged = RealtimeEventSchema.parse({
      type: 'database:changed',
      workspaceId: uuid1,
      spaceId: uuid2,
      databaseId: uuid1,
      action: 'bulk_update',
      itemIds: [uuid1, uuid2],
      actorId: uuid1,
      source: 'user',
      clientId: 'tab-1'
    });
    expect(dbChanged.type).toBe('database:changed');
  });
});

describe('dateOnly UTC+7 & calendar helpers (M3b)', () => {
  it('computes today in UTC+7 accurately across midnight rollover', () => {
    // 2026-05-10T16:59:59Z is 2026-05-10 23:59:59 UTC+7
    expect(getTodayDateOnlyUtc7(new Date('2026-05-10T16:59:59.000Z'))).toBe('2026-05-10');
    // 2026-05-10T17:00:00Z is 2026-05-11 00:00:00 UTC+7
    expect(getTodayDateOnlyUtc7(new Date('2026-05-10T17:00:00.000Z'))).toBe('2026-05-11');
    // Year boundary in UTC+7: 2026-12-31T18:30:00Z is 2027-01-01 01:30:00 UTC+7
    expect(getTodayDateOnlyUtc7(new Date('2026-12-31T18:30:00.000Z'))).toBe('2027-01-01');
  });

  it('adds and subtracts days safely across leap years, month ends, and year boundaries', () => {
    expect(addDaysDateOnly('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDaysDateOnly('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDaysDateOnly('2025-02-28', 1)).toBe('2025-03-01');
    expect(addDaysDateOnly('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDaysDateOnly('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysDateOnly('invalid', 3)).toBe('invalid');
  });

  it('computes inclusive ISO week bounds (Monday..Sunday) for Monday, mid-week, and Sunday', () => {
    // 2026-05-11 is Monday, 2026-05-17 is Sunday
    expect(getIsoWeekBoundsDateOnly('2026-05-11')).toEqual({
      weekStart: '2026-05-11',
      weekEnd: '2026-05-17'
    });
    expect(getIsoWeekBoundsDateOnly('2026-05-14')).toEqual({
      weekStart: '2026-05-11',
      weekEnd: '2026-05-17'
    });
    expect(getIsoWeekBoundsDateOnly('2026-05-17')).toEqual({
      weekStart: '2026-05-11',
      weekEnd: '2026-05-17'
    });
    // Year-crossing ISO week: 2026-12-31 is Thursday -> Mon 2026-12-28 .. Sun 2027-01-03
    expect(getIsoWeekBoundsDateOnly('2026-12-31')).toEqual({
      weekStart: '2026-12-28',
      weekEnd: '2027-01-03'
    });
  });
});

describe('M4a Collaboration Contracts, commentAnchor Sanitizer & Mention Extraction', () => {
  const uuid1 = '550e8400-e29b-41d4-a716-446655440000';
  const uuid2 = '660e8400-e29b-41d4-a716-446655440001';
  const uuid3 = '770e8400-e29b-41d4-a716-446655440002';

  it('validates and sanitizes commentAnchor mark while stripping unsafe attrs and preserving overlapping anchors', () => {
    expect(isSafeCommentAnchorId(uuid1)).toBe(true);
    expect(isSafeCommentAnchorId('anc_123-abc')).toBe(true);
    expect(isSafeCommentAnchorId('')).toBe(false);
    expect(isSafeCommentAnchorId('-leading-dash')).toBe(false);
    expect(isSafeCommentAnchorId('_leading_under')).toBe(false);
    expect(isSafeCommentAnchorId('a'.repeat(65))).toBe(false);
    expect(isSafeCommentAnchorId('<script>alert(1)</script>')).toBe(false);
    expect(isSafeCommentAnchorId('anc;color:red')).toBe(false);
    expect(sanitizeCommentAnchorId('  anc_valid-1  ')).toBe('anc_valid-1');
    expect(sanitizeCommentAnchorId('javascript:alert(1)')).toBeNull();

    const dirtyDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Overlapping',
              marks: [
                { type: 'bold' },
                {
                  type: 'commentAnchor',
                  attrs: {
                    anchorId: uuid1,
                    onclick: 'alert(1)',
                    style: 'color:red',
                    href: 'javascript:alert(1)',
                    class: 'evil'
                  }
                },
                { type: 'commentAnchor', attrs: { anchorId: 'anc_2' } },
                { type: 'commentAnchor', attrs: { anchorId: 'bad<script>' } },
                { type: 'commentAnchor', attrs: { anchorId: uuid1 } } // duplicate collapsed
              ]
            },
            {
              type: 'text',
              text: ' still intact',
              marks: [{ type: 'commentAnchor', attrs: { anchorId: '../etc/passwd' } }, { type: 'italic' }]
            }
          ]
        },
        {
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [
            {
              type: 'text',
              text: 'const x = 1;',
              marks: [{ type: 'commentAnchor', attrs: { anchorId: 'anc_code' } }]
            }
          ]
        }
      ]
    };

    const sanitized = sanitizeTipTapDoc(dirtyDoc);
    const para = sanitized.content[0]!;
    const firstText = para.content?.[0]!;
    expect(firstText.text).toBe('Overlapping');
    expect(firstText.marks).toEqual([
      { type: 'bold' },
      { type: 'commentAnchor', attrs: { anchorId: uuid1 } },
      { type: 'commentAnchor', attrs: { anchorId: 'anc_2' } }
    ]);

    const secondText = para.content?.[1]!;
    expect(secondText.text).toBe(' still intact');
    expect(secondText.marks).toEqual([{ type: 'italic' }]);

    // codeBlock strips all marks including commentAnchor
    const codeText = sanitized.content[1]?.content?.[0]!;
    expect(codeText.marks).toBeUndefined();

    // Strict idempotence
    expect(sanitizeTipTapDoc(sanitized)).toEqual(sanitized);
  });

  it('caps distinct commentAnchor marks at 20 per text node without allowing duplicates to crowd out distinct anchors', () => {
    const duplicateFloodMarks = [
      ...Array.from({ length: 25 }, () => ({ type: 'commentAnchor', attrs: { anchorId: 'anc_dup' } })),
      { type: 'commentAnchor', attrs: { anchorId: 'anc_second' } }
    ];
    const doc1 = sanitizeTipTapDoc({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Flood', marks: duplicateFloodMarks }] }]
    });
    expect(doc1.content[0]?.content?.[0]?.marks).toEqual([
      { type: 'commentAnchor', attrs: { anchorId: 'anc_dup' } },
      { type: 'commentAnchor', attrs: { anchorId: 'anc_second' } }
    ]);

    const manyDistinct = Array.from({ length: 28 }, (_, i) => ({
      type: 'commentAnchor',
      attrs: { anchorId: `anc_${i}` }
    }));
    const doc2 = sanitizeTipTapDoc({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cap', marks: manyDistinct }] }]
    });
    const kept = doc2.content[0]?.content?.[0]?.marks ?? [];
    expect(kept).toHaveLength(MAX_COMMENT_ANCHORS_PER_TEXT_NODE);
    expect(kept[0]).toEqual({ type: 'commentAnchor', attrs: { anchorId: 'anc_0' } });
    expect(kept[19]).toEqual({ type: 'commentAnchor', attrs: { anchorId: 'anc_19' } });
  });

  it('keeps plain-text extraction and Markdown round-trip completely clean of commentAnchor metadata', () => {
    const doc = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hello ', marks: [{ type: 'bold' }] },
            {
              type: 'text',
              text: 'world',
              marks: [{ type: 'bold' }, { type: 'commentAnchor', attrs: { anchorId: 'anc_secret_42' } }]
            },
            { type: 'text', text: '!', marks: [{ type: 'bold' }] }
          ]
        }
      ]
    });

    const docWithoutAnchor = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hello ', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'world', marks: [{ type: 'bold' }] },
            { type: 'text', text: '!', marks: [{ type: 'bold' }] }
          ]
        }
      ]
    });

    const plain = extractPlainTextFromTipTap(doc);
    expect(plain).toBe(extractPlainTextFromTipTap(docWithoutAnchor));
    expect(plain).not.toContain('anc_secret_42');

    const md = tipTapDocToMarkdown(doc);
    expect(md).toBe('**Hello world!**');
    expect(md).not.toContain('anc_secret_42');

    const roundTripped = markdownToTipTapDoc(md);
    expect(tipTapDocToMarkdown(roundTripped)).toBe('**Hello world!**');
  });

  it('extractUserMentionIdsFromTipTap extracts only valid normalized user UUIDs across nested blocks', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'mention', attrs: { id: uuid1.toUpperCase(), label: 'Admin', mentionType: 'user' } },
            { type: 'mention', attrs: { id: 'user-non-uuid', label: 'Legacy', mentionType: 'user' } },
            { type: 'mention', attrs: { id: uuid2, label: 'Some Page', mentionType: 'page' } },
            { type: 'mention', attrs: { id: uuid3, label: 'Some Task', mentionType: 'task' } },
            { type: 'mention', attrs: { id: '2026-12-02', label: 'Today', mentionType: 'date' } }
          ]
        },
        {
          type: 'callout',
          attrs: { icon: '💡', color: 'blue' },
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'mention', attrs: { id: uuid2, label: 'Member', mentionType: 'user' } },
                { type: 'mention', attrs: { id: uuid1, label: 'Admin Dup', mentionType: 'user' } }
              ]
            }
          ]
        }
      ]
    };

    expect(extractUserMentionIdsFromTipTap(doc)).toEqual([uuid1, uuid2]);
    expect(extractUserMentionIdsFromTipTap(null)).toEqual([]);
  });

  it('enforces anchored comment schema coherence and validates CommentSchema', () => {
    expect(CommentAnchorIdSchema.safeParse('anc_valid-01').success).toBe(true);
    expect(CommentAnchorIdSchema.safeParse('bad anchor').success).toBe(false);

    // Valid payloads
    expect(CreateCommentSchema.safeParse({ body: 'Plain comment' }).success).toBe(true);
    expect(CreateCommentSchema.safeParse({ body: 'Anchored', anchorId: 'anc_1' }).success).toBe(true);
    expect(
      CreateCommentSchema.safeParse({
        body: 'Anchored with range',
        anchorId: uuid1,
        anchorText: 'quoted snippet',
        anchorFrom: 10,
        anchorTo: 24
      }).success
    ).toBe(true);
    expect(
      CreateCommentSchema.safeParse({
        body: 'Zero-length cursor anchor',
        anchorId: 'anc_0',
        anchorFrom: 0,
        anchorTo: 0
      }).success
    ).toBe(true);

    // Invalid payloads
    expect(CreateCommentSchema.safeParse({ body: 'Bad range', anchorId: 'anc_1', anchorFrom: 10, anchorTo: 5 }).success).toBe(
      false
    );
    expect(CreateCommentSchema.safeParse({ body: 'Missing to', anchorId: 'anc_1', anchorFrom: 10 }).success).toBe(false);
    expect(CreateCommentSchema.safeParse({ body: 'Missing from', anchorId: 'anc_1', anchorTo: 10 }).success).toBe(false);
    expect(CreateCommentSchema.safeParse({ body: 'Negative', anchorId: 'anc_1', anchorFrom: -1, anchorTo: 5 }).success).toBe(
      false
    );
    expect(CreateCommentSchema.safeParse({ body: 'Text without anchorId', anchorText: 'hello' }).success).toBe(false);
    expect(CreateCommentSchema.safeParse({ body: 'Range without anchorId', anchorFrom: 1, anchorTo: 4 }).success).toBe(
      false
    );

    const parsedComment = CommentSchema.parse({
      id: uuid1,
      pageId: uuid2,
      parentCommentId: null,
      author: { id: uuid3, displayName: 'Admin', email: 'admin@teamdesk.local' },
      body: 'Hello',
      isResolved: false,
      anchorId: 'anc_1',
      anchorText: 'snippet',
      anchorFrom: 2,
      anchorTo: 9,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    expect(parsedComment.anchorId).toBe('anc_1');
  });

  it('validates Notification, ActivityLog, PageVersion, and M4 Realtime/Yjs schemas', () => {
    const nowIso = new Date().toISOString();
    expect(NotificationTypeSchema.options).toEqual(['mention', 'task_assigned', 'comment_reply', 'due_soon']);

    const notifQuery = ListNotificationsQuerySchema.parse({ unreadOnly: 'true', type: 'mention', limit: '25', offset: '5' });
    expect(notifQuery).toEqual({ unreadOnly: true, type: 'mention', limit: 25, offset: 5 });
    expect(MarkNotificationReadSchema.parse({}).isRead).toBe(true);
    expect(MarkNotificationReadSchema.parse({ isRead: false }).isRead).toBe(false);

    const notif = NotificationSchema.parse({
      id: uuid1,
      workspaceId: uuid2,
      recipientUserId: uuid3,
      actorUserId: uuid1,
      actor: { id: uuid1, displayName: 'Admin', email: 'admin@teamdesk.local' },
      type: 'mention',
      title: 'Mentioned you',
      body: 'Check this',
      pageId: uuid2,
      databaseId: null,
      itemId: null,
      commentId: null,
      isRead: false,
      readAt: null,
      createdAt: nowIso
    });
    expect(
      NotificationsListResponseSchema.parse({
        notifications: [notif],
        unreadCount: 1,
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      }).unreadCount
    ).toBe(1);
    expect(UnreadCountResponseSchema.parse({ unreadCount: 3 }).unreadCount).toBe(3);
    expect(MarkAllNotificationsReadResponseSchema.parse({ updatedCount: 2 }).updatedCount).toBe(2);

    expect(ActivityEntityTypeSchema.options).toEqual(['page', 'database_item', 'comment']);
    expect(ListActivityQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    const act = ActivityLogSchema.parse({
      id: uuid1,
      workspaceId: uuid2,
      actorUserId: uuid3,
      entityType: 'database_item',
      pageId: uuid1,
      databaseId: uuid2,
      itemId: uuid3,
      action: 'task_updated',
      summary: 'Updated status',
      detailsJson: { fields: ['statusKey'] },
      createdAt: nowIso
    });
    expect(
      ActivityListResponseSchema.parse({
        activities: [act],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      }).activities
    ).toHaveLength(1);

    expect(PageVersionSnapshotReasonSchema.options).toEqual(['manual', 'auto', 'pre_restore']);
    expect(CreatePageVersionSchema.parse({}).snapshotReason).toBe('manual');
    expect(CreatePageVersionSchema.safeParse({ snapshotReason: 'pre_restore' }).success).toBe(false);
    expect(ListPageVersionsQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });

    const verSummary = PageVersionSummarySchema.parse({
      id: uuid1,
      workspaceId: uuid2,
      pageId: uuid3,
      versionNumber: 1,
      title: 'Spec v1',
      snapshotReason: 'manual',
      createdById: uuid1,
      createdAt: nowIso
    });
    const verDetail = PageVersionDetailSchema.parse({
      ...verSummary,
      contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
      contentMarkdown: ''
    });
    expect(verDetail.versionNumber).toBe(1);
    expect(
      PageVersionsListResponseSchema.parse({
        versions: [verSummary],
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false
      }).versions
    ).toHaveLength(1);
    expect(
      RestorePageVersionResponseSchema.parse({
        page: {
          id: uuid3,
          workspaceId: uuid2,
          spaceId: uuid1,
          parentPageId: null,
          title: 'Spec v1',
          icon: 'file-text',
          position: 'a0',
          contentJson: { type: 'doc', content: [{ type: 'paragraph' }] },
          plainText: '',
          isLocked: false,
          rowVersion: 2,
          deletedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso
        },
        preRestoreVersion: { ...verSummary, versionNumber: 2, snapshotReason: 'pre_restore' },
        restoredFromVersion: verSummary
      }).preRestoreVersion.snapshotReason
    ).toBe('pre_restore');

    // Realtime notification:created + M4b Yjs WS protocol schemas
    const notifEvt = RealtimeEventSchema.parse({
      type: 'notification:created',
      workspaceId: uuid1,
      recipientUserId: uuid2,
      notificationId: uuid3,
      notificationType: 'task_assigned',
      title: 'Assigned task',
      itemId: uuid1
    });
    expect(notifEvt.type).toBe('notification:created');

    expect(YjsBase64PayloadSchema.safeParse('AQ==').success).toBe(true);
    expect(YjsBase64PayloadSchema.safeParse('AAEC').success).toBe(true);
    expect(YjsBase64PayloadSchema.safeParse('').success).toBe(false);
    expect(YjsBase64PayloadSchema.safeParse('not base64!').success).toBe(false);
    expect(YjsBase64PayloadSchema.safeParse('A===').success).toBe(false);
    expect(YjsBase64PayloadSchema.safeParse('A'.repeat(YJS_BASE64_MAX_LENGTH + 4)).success).toBe(false);

    expect(
      WsClientYjsMessageSchema.parse({ type: 'yjs:sync_request', pageId: uuid1, stateVector: 'AQ==' }).type
    ).toBe('yjs:sync_request');
    expect(WsClientYjsMessageSchema.parse({ type: 'yjs:update', pageId: uuid1, update: 'AAEC' }).type).toBe('yjs:update');
    expect(WsClientYjsMessageSchema.parse({ type: 'yjs:awareness', pageId: uuid1, update: 'AQ==' }).type).toBe(
      'yjs:awareness'
    );

    const serverSyncState = WsServerYjsMessageSchema.parse({
      type: 'yjs:sync_state',
      pageId: uuid1,
      update: 'AAEC',
      rowVersion: 3
    });
    expect(serverSyncState.type).toBe('yjs:sync_state');
    expect(
      RealtimeEventSchema.parse({
        type: 'yjs:reset',
        workspaceId: uuid1,
        pageId: uuid2,
        rowVersion: 4,
        reason: 'version_restore'
      }).type
    ).toBe('yjs:reset');
  });

  it('rejects INT32 overflow on anchorFrom/anchorTo, prototype-pollution anchorIds, array mention attrs, and malformed query ints', () => {
    // 1. Signed INT32 upper bound (2_147_483_647) on CreateCommentSchema & CommentSchema
    expect(
      CreateCommentSchema.safeParse({
        body: 'At INT32 max',
        anchorId: 'anc_max32',
        anchorFrom: 2_147_483_647,
        anchorTo: 2_147_483_647
      }).success
    ).toBe(true);
    expect(
      CreateCommentSchema.safeParse({
        body: 'Overflow INT32',
        anchorId: 'anc_over32',
        anchorFrom: 2_147_483_648,
        anchorTo: 2_147_483_649
      }).success
    ).toBe(false);
    expect(
      CreateCommentSchema.safeParse({
        body: 'Max safe integer overflow',
        anchorId: 'anc_over_safe',
        anchorFrom: 0,
        anchorTo: Number.MAX_SAFE_INTEGER
      }).success
    ).toBe(false);
    expect(
      CommentSchema.safeParse({
        id: uuid1,
        pageId: uuid2,
        parentCommentId: null,
        author: { id: uuid3, displayName: 'Admin', email: 'admin@teamdesk.local' },
        body: 'Overflow',
        isResolved: false,
        anchorId: 'anc_over32',
        anchorText: 'x',
        anchorFrom: 2_147_483_648,
        anchorTo: 2_147_483_649,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }).success
    ).toBe(false);

    // 2. Reject 100% of Object.prototype property names + 'prototype' as anchorId (case-insensitively)
    const objectPrototypeKeys = Object.getOwnPropertyNames(Object.prototype);
    const forbiddenAnchors = [
      ...new Set([
        ...objectPrototypeKeys,
        ...objectPrototypeKeys.map((k) => k.toLowerCase()),
        ...objectPrototypeKeys.map((k) => k.toUpperCase()),
        'Constructor',
        'prototype',
        'PROTOTYPE',
        'isPrototypeOf',
        'ISPROTOTYPEOF',
        'propertyIsEnumerable',
        'PROPERTYISENUMERABLE',
        'toLocaleString',
        'TOLOCALESTRING'
      ])
    ];
    for (const badId of forbiddenAnchors) {
      expect(isSafeCommentAnchorId(badId), `isSafeCommentAnchorId(${badId})`).toBe(false);
      expect(sanitizeCommentAnchorId(badId), `sanitizeCommentAnchorId(${badId})`).toBeNull();
      expect(CommentAnchorIdSchema.safeParse(badId).success, `CommentAnchorIdSchema(${badId})`).toBe(false);
    }

    // Legitimate anchor IDs containing prototype key names as substrings remain allowed
    const allowedSubstringAnchors = [
      'anc_isPrototypeOf_1',
      'my-toLocaleString-2',
      'propertyIsEnumerable_0',
      'my-constructor-1',
      'anc_prototype_2',
      'toString_123',
      'valueOf-x',
      'hasOwnProperty2'
    ];
    for (const goodId of allowedSubstringAnchors) {
      expect(isSafeCommentAnchorId(goodId), `isSafeCommentAnchorId(${goodId})`).toBe(true);
      expect(sanitizeCommentAnchorId(goodId), `sanitizeCommentAnchorId(${goodId})`).toBe(goodId);
      expect(CommentAnchorIdSchema.safeParse(goodId).success, `CommentAnchorIdSchema(${goodId})`).toBe(true);
    }

    const protoAnchorDoc = sanitizeTipTapDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Hello',
              marks: [
                { type: 'commentAnchor', attrs: { anchorId: 'constructor' } },
                { type: 'commentAnchor', attrs: { anchorId: 'prototype' } },
                { type: 'commentAnchor', attrs: { anchorId: 'toString' } },
                { type: 'commentAnchor', attrs: { anchorId: 'toLocaleString' } },
                { type: 'commentAnchor', attrs: { anchorId: 'isPrototypeOf' } },
                { type: 'commentAnchor', attrs: { anchorId: 'propertyIsEnumerable' } },
                { type: 'commentAnchor', attrs: { anchorId: 'anc_safe_1' } }
              ]
            }
          ]
        }
      ]
    });
    expect(protoAnchorDoc.content[0]?.content?.[0]?.marks).toEqual([
      { type: 'commentAnchor', attrs: { anchorId: 'anc_safe_1' } }
    ]);

    // 3. extractUserMentionIdsFromTipTap ignores array attrs even with expando properties
    const expandoArray = [] as unknown as Record<string, unknown>;
    expandoArray.mentionType = 'user';
    expandoArray.id = uuid1;
    expect(
      extractUserMentionIdsFromTipTap({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: expandoArray }] }]
      })
    ).toEqual([]);

    // 4. StrictQueryIntSchema rejects empty/whitespace/hex/scientific/float strings while preserving defaults & ints
    const querySchemas = [ListNotificationsQuerySchema, ListActivityQuerySchema, ListPageVersionsQuerySchema];
    for (const schema of querySchemas) {
      expect(schema.parse({})).toMatchObject({ limit: 50, offset: 0 });
      expect(schema.parse({ limit: undefined, offset: undefined })).toMatchObject({ limit: 50, offset: 0 });
      expect(schema.parse({ limit: 25, offset: 0 })).toMatchObject({ limit: 25, offset: 0 });
      expect(schema.parse({ limit: '10', offset: '5' })).toMatchObject({ limit: 10, offset: 5 });

      for (const badVal of ['', '   ', '0x10', '1e2', '1.5', '-1', '-0', ' 10 ', Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(schema.safeParse({ limit: badVal }).success, `limit=${String(badVal)}`).toBe(false);
        expect(schema.safeParse({ offset: badVal }).success, `offset=${String(badVal)}`).toBe(false);
      }
      expect(schema.safeParse({ limit: '0' }).success).toBe(false);
      expect(schema.safeParse({ limit: '101' }).success).toBe(false);
      expect(schema.safeParse({ offset: '100001' }).success).toBe(false);
    }

    // 5. Optional input request types allow passing `{}` cleanly
    const emptyReadReq: MarkNotificationReadRequest = {};
    const emptyVersionReq: CreatePageVersionRequest = {};
    expect(MarkNotificationReadSchema.parse(emptyReadReq)).toEqual({ isRead: true });
    expect(CreatePageVersionSchema.parse(emptyVersionReq)).toEqual({ snapshotReason: 'manual' });
  });

  it('validates M4b Yjs WS constants, decodedBase64ByteLength, epoch/seeder/leave schemas, and UpdatePageSchema yjsSnapshot rules', () => {
    const uuid1 = '11111111-1111-4111-8111-111111111111';
    const uuid2 = '22222222-2222-4222-8222-222222222222';

    // 1. Frame budget alignment & decodedBase64ByteLength
    expect(WS_MAX_PAYLOAD_BYTES).toBe(512 * 1024);
    expect(YJS_UPDATE_MAX_BYTES).toBe(380 * 1024);
    expect(YJS_BASE64_MAX_LENGTH).toBe(Math.ceil(YJS_UPDATE_MAX_BYTES / 3) * 4);
    expect(YJS_BASE64_MAX_LENGTH).toBeLessThan(WS_MAX_PAYLOAD_BYTES);
    expect(YJS_STATE_VECTOR_MAX_BYTES).toBe(32 * 1024);
    expect(YJS_AWARENESS_MAX_BYTES).toBe(32 * 1024);

    expect(decodedBase64ByteLength('')).toBe(0);
    expect(decodedBase64ByteLength('AQ==')).toBe(1);
    expect(decodedBase64ByteLength('AQI=')).toBe(2);
    expect(decodedBase64ByteLength('AAEC')).toBe(3);
    expect(decodedBase64ByteLength('AAAA'.repeat(1000))).toBe(3000);

    // Tighter 32 KiB cap on stateVector & awareness vs 380 KiB on update
    const payload40KiB = 'AAAA'.repeat(14_000); // 42,000 decoded bytes (> 32 KiB, < 380 KiB)
    expect(YjsBase64PayloadSchema.safeParse(payload40KiB).success).toBe(true);
    expect(YjsStateVectorBase64Schema.safeParse(payload40KiB).success).toBe(false);
    expect(YjsAwarenessBase64Schema.safeParse(payload40KiB).success).toBe(false);

    // 2. Upgraded Yjs WS schemas (epoch, isSeeded, shouldSeed, canWrite, isLocked, awarenessUpdate, yjs:leave)
    expect(YjsEpochSchema.safeParse(1).success).toBe(true);
    expect(YjsEpochSchema.safeParse(0).success).toBe(false);
    expect(YjsEpochSchema.safeParse(-1).success).toBe(false);
    expect(YjsEpochSchema.safeParse(1.5).success).toBe(false);

    expect(
      WsClientYjsMessageSchema.parse({
        type: 'yjs:sync_request',
        pageId: uuid1,
        stateVector: 'AA==',
        clientId: 'tab-1'
      })
    ).toMatchObject({ type: 'yjs:sync_request', clientId: 'tab-1' });

    expect(
      WsClientYjsMessageSchema.parse({
        type: 'yjs:update',
        pageId: uuid1,
        update: 'AAEC',
        epoch: 2,
        isSeed: true,
        clientId: 'tab-1'
      })
    ).toMatchObject({ type: 'yjs:update', epoch: 2, isSeed: true });

    expect(WsClientYjsMessageSchema.parse({ type: 'yjs:leave', pageId: uuid1 })).toEqual({
      type: 'yjs:leave',
      pageId: uuid1
    });
    expect(YjsLeaveMessageSchema.safeParse({ type: 'yjs:leave', pageId: 'bad' }).success).toBe(false);

    const syncState = WsServerYjsMessageSchema.parse({
      type: 'yjs:sync_state',
      pageId: uuid1,
      update: 'AAA=',
      stateVector: 'AA==',
      awarenessUpdate: 'AQ==',
      rowVersion: 3,
      epoch: 2,
      isSeeded: false,
      shouldSeed: true,
      canWrite: true,
      isLocked: false
    });
    expect(syncState).toMatchObject({
      type: 'yjs:sync_state',
      epoch: 2,
      isSeeded: false,
      shouldSeed: true,
      canWrite: true,
      isLocked: false
    });

    for (const reason of [
      'rest_update',
      'agent_update',
      'mcp_update',
      'version_restore',
      'page_locked',
      'page_deleted',
      'page_moved',
      'access_revoked',
      'stale_epoch'
    ] as const) {
      expect(YjsResetReasonSchema.parse(reason)).toBe(reason);
      expect(
        RealtimeEventSchema.parse({
          type: 'yjs:reset',
          workspaceId: uuid1,
          pageId: uuid2,
          rowVersion: 5,
          epoch: 4,
          reason
        })
      ).toMatchObject({ type: 'yjs:reset', epoch: 4, reason });
    }

    // 3. UpdatePageSchema yjsSnapshot + yjsEpoch superRefine validation
    const validDoc = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Synced body' }] }]
    };

    expect(
      UpdatePageSchema.safeParse({
        contentJson: validDoc,
        rowVersion: 2,
        yjsSnapshot: true,
        yjsEpoch: 1
      }).success
    ).toBe(true);

    // Reject missing yjsEpoch when yjsSnapshot === true
    expect(
      UpdatePageSchema.safeParse({
        contentJson: validDoc,
        rowVersion: 2,
        yjsSnapshot: true
      }).success
    ).toBe(false);

    // Reject missing contentJson when yjsSnapshot === true
    expect(
      UpdatePageSchema.safeParse({
        rowVersion: 2,
        yjsSnapshot: true,
        yjsEpoch: 1
      }).success
    ).toBe(false);

    // Reject yjsEpoch without yjsSnapshot: true
    expect(
      UpdatePageSchema.safeParse({
        contentJson: validDoc,
        rowVersion: 2,
        yjsEpoch: 1
      }).success
    ).toBe(false);
    expect(
      UpdatePageSchema.safeParse({
        contentJson: validDoc,
        rowVersion: 2,
        yjsSnapshot: false,
        yjsEpoch: 1
      }).success
    ).toBe(false);

    // Reject combining yjsSnapshot: true with ANY metadata field
    const forbiddenMetaPayloads: Record<string, unknown>[] = [
      { title: 'Bypass Title' },
      { icon: '🔥' },
      { coverImage: 'gradient:sunset' },
      { coverPosition: 30 },
      { fullWidth: true },
      { smallText: true },
      { fontFamily: 'serif' }
    ];
    for (const meta of forbiddenMetaPayloads) {
      expect(
        UpdatePageSchema.safeParse({
          contentJson: validDoc,
          rowVersion: 2,
          yjsSnapshot: true,
          yjsEpoch: 1,
          ...meta
        }).success,
        `should reject yjsSnapshot with ${Object.keys(meta).join(',')}`
      ).toBe(false);
    }

    // Classic REST updates remain 100% valid
    expect(UpdatePageSchema.safeParse({ title: 'Only Title', rowVersion: 1 }).success).toBe(true);
    expect(UpdatePageSchema.safeParse({ contentJson: validDoc, rowVersion: 1 }).success).toBe(true);
    expect(UpdatePageSchema.safeParse({ fullWidth: true, rowVersion: 1 }).success).toBe(true);
  });
});





