import { describe, expect, it } from 'vitest';
import {
  AdminResetPasswordSchema,
  AgentCreateCommentSchema,
  AgentPushTaskSchema,
  AgentUpdatePageSchema,
  AgentUpdateTaskSchema,
  ChangePasswordSchema,
  CreateApiKeySchema,
  CreateDatabaseItemSchema,
  CreatePageSchema,
  CreatePropertySchema,
  CreateSpaceSchema,
  CreateViewSchema,
  DatabasePropertyConfigSchema,
  LoginRequestSchema,
  MoveDatabaseItemSchema,
  PageDetailSchema,
  ProblemDetailsSchema,
  REBALANCE_KEY_LENGTH_THRESHOLD,
  RealtimeEventSchema,
  RealtimeEventSourceSchema,
  RegisterUserRequestSchema,
  SwitchWorkspaceSchema,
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
  canonicalJsonSha256Hex,
  canonicalJsonStringify,
  canonicalizeJsonValue,
  compareFractionalKeys,
  extractDateOnlyInput,
  extractPlainTextFromTipTap,
  formatDateOnlyVi,
  generateKeyBetween,
  generateNKeysBetween,
  generateRebalancedKeys,
  isKeyNearLimit,
  isSafeLinkUrl,
  markdownToTipTapDoc,
  normalizeDateOnlyToIso,
  sanitizeTipTapDoc,
  tipTapDocToMarkdown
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
