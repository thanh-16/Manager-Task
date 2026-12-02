import { describe, expect, it } from 'vitest';
import { DatabaseViewConfigSchema } from '@teamdesk/shared';
import type { DatabaseItemSummaryDto, DatabasePropertyDto, DatabaseViewDto, MemberDto, SelectOptionDto } from '../src/lib/api';
import {
  EMPTY_GROUP_KEY,
  buildDatePresetRules,
  buildGroupPatchForDrop,
  buildQuickCreatePayloadForBucket,
  clampColumnWidth,
  computeColumnCalculation,
  getAvailableCalculationsForColumn,
  getCalculationLabel,
  getOperatorsForPropertyType,
  groupItemsByDescriptor,
  isDatePresetActive,
  isViewStateDirty,
  resolveActiveGroupBy,
  resolveVisiblePropertyKeys,
  sanitizeCompleteFilters,
  sanitizeViewConfig,
  serializeVisiblePropertyKeys,
  toggleDatePresetFilter
} from '../src/components/database/viewUtils';

const STATUS_OPTIONS: SelectOptionDto[] = [
  { key: 'todo', label: 'Todo', color: 'blue' },
  { key: 'in_progress', label: 'In Progress', color: 'amber' },
  { key: 'done', label: 'Done', color: 'emerald' }
];

const PRIORITY_OPTIONS: SelectOptionDto[] = [
  { key: 'low', label: 'Low', color: 'slate' },
  { key: 'medium', label: 'Medium', color: 'blue' },
  { key: 'high', label: 'High', color: 'amber' },
  { key: 'urgent', label: 'Urgent', color: 'rose' }
];

const MEMBERS: MemberDto[] = [
  {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'admin@teamdesk.local',
    displayName: 'Nguyễn Minh',
    role: 'admin',
    joinedAt: '2026-01-01T00:00:00.000Z'
  },
  {
    userId: '22222222-2222-4222-8222-222222222222',
    email: 'member@teamdesk.local',
    displayName: 'Trần Lan',
    role: 'member',
    joinedAt: '2026-01-02T00:00:00.000Z'
  }
];

const PROPERTIES: DatabasePropertyDto[] = [
  {
    id: 'prop-status',
    databaseId: 'db-1',
    key: 'status',
    name: 'Trạng thái',
    type: 'status',
    configJson: { options: STATUS_OPTIONS },
    position: 'a0',
    isSystem: true
  },
  {
    id: 'prop-priority',
    databaseId: 'db-1',
    key: 'priority',
    name: 'Độ ưu tiên',
    type: 'select',
    configJson: { options: PRIORITY_OPTIONS },
    position: 'a1',
    isSystem: true
  },
  {
    id: 'prop-assignee',
    databaseId: 'db-1',
    key: 'assignee',
    name: 'Người phụ trách',
    type: 'person',
    configJson: {},
    position: 'a2',
    isSystem: true
  },
  {
    id: 'prop-due',
    databaseId: 'db-1',
    key: 'due_date',
    name: 'Hạn hoàn thành',
    type: 'date',
    configJson: {},
    position: 'a3',
    isSystem: true
  },
  {
    id: 'prop-points',
    databaseId: 'db-1',
    key: 'points',
    name: 'Story Points',
    type: 'number',
    configJson: {},
    position: 'a4',
    isSystem: false
  },
  {
    id: 'prop-done-check',
    databaseId: 'db-1',
    key: 'qa_passed',
    name: 'QA Passed',
    type: 'checkbox',
    configJson: {},
    position: 'a5',
    isSystem: false
  },
  {
    id: 'prop-squad',
    databaseId: 'db-1',
    key: 'squad',
    name: 'Squad',
    type: 'select',
    configJson: {
      options: [
        { key: 'core', label: 'Core', color: 'blue' },
        { key: 'growth', label: 'Growth', color: 'emerald' }
      ]
    },
    position: 'a6',
    isSystem: false
  },
  {
    id: 'prop-reviewer',
    databaseId: 'db-1',
    key: 'reviewer',
    name: 'Reviewer',
    type: 'person',
    configJson: {},
    position: 'a7',
    isSystem: false
  },
  {
    id: 'prop-tags',
    databaseId: 'db-1',
    key: 'tags',
    name: 'Tags',
    type: 'multi_select',
    configJson: {
      options: [
        { key: 'api', label: 'API', color: 'purple' },
        { key: 'ui', label: 'UI', color: 'amber' }
      ]
    },
    position: 'a8',
    isSystem: false
  }
];

function makeItem(overrides: Partial<DatabaseItemSummaryDto> & { id: string; title: string }): DatabaseItemSummaryDto {
  return {
    databaseId: 'db-1',
    pageId: `pg-${overrides.id}`,
    statusKey: 'todo',
    priorityKey: 'medium',
    assigneeId: null,
    assignee: null,
    startDate: null,
    dueDate: null,
    position: 'a0',
    customValues: {},
    isLocked: false,
    rowVersion: 1,
    openCommentCount: 0,
    updatedAt: '2026-05-10T00:00:00.000Z',
    ...overrides
  };
}

describe('M3b View Engine Pure Helpers', () => {
  describe('1. Table Calculate Footer Engine (exact 10 M3a enum modes)', () => {
    const items: DatabaseItemSummaryDto[] = [
      makeItem({
        id: 'i1',
        title: 'Task 1',
        assigneeId: MEMBERS[0]!.userId,
        customValues: { points: 0, qa_passed: true, tags: ['api'], squad: 'core' }
      }),
      makeItem({
        id: 'i2',
        title: 'Task 2',
        assigneeId: null,
        customValues: { points: 5.5, qa_passed: false, tags: [], squad: '' }
      }),
      makeItem({
        id: 'i3',
        title: 'Task 3',
        assigneeId: MEMBERS[1]!.userId,
        customValues: { points: -2.5, qa_passed: true }
      })
    ];

    it('exposes exact allowed modes per column type and tailored checkbox labels', () => {
      expect(getAvailableCalculationsForColumn('number')).toEqual([
        'none',
        'count',
        'count_values',
        'count_empty',
        'percent_not_empty',
        'percent_empty',
        'sum',
        'avg',
        'min',
        'max'
      ]);
      expect(getAvailableCalculationsForColumn('text')).not.toContain('sum');
      expect(getCalculationLabel('percent_not_empty', 'checkbox')).toBe('% đã đánh dấu');
      expect(getCalculationLabel('count_values', 'checkbox')).toBe('Đã đánh dấu');
      expect(getCalculationLabel('count_empty', 'checkbox')).toBe('Chưa đánh dấu');
    });

    it('computes count, count_values, count_empty, percent_not_empty, percent_empty accurately across types', () => {
      expect(computeColumnCalculation(items, 'title', 'title', 'none')).toBeNull();
      expect(computeColumnCalculation(items, 'title', 'title', 'count')?.formattedValue).toBe('3');
      // Number: 0 is filled! All 3 have finite numbers
      expect(computeColumnCalculation(items, 'points', 'number', 'count_values')?.formattedValue).toBe('3');
      // Checkbox: true only counts as filled (2/3 = 66.7%)
      expect(computeColumnCalculation(items, 'qa_passed', 'checkbox', 'count_values')?.formattedValue).toBe('2');
      expect(computeColumnCalculation(items, 'qa_passed', 'checkbox', 'count_empty')?.formattedValue).toBe('1');
      expect(computeColumnCalculation(items, 'qa_passed', 'checkbox', 'percent_not_empty')?.formattedValue).toBe('66.7%');
      expect(computeColumnCalculation(items, 'qa_passed', 'checkbox', 'percent_empty')?.formattedValue).toBe('33.3%');
      // Multi-select: [] is empty, ['api'] is filled (1/3)
      expect(computeColumnCalculation(items, 'tags', 'multi_select', 'count_values')?.formattedValue).toBe('1');
      expect(computeColumnCalculation(items, 'tags', 'multi_select', 'count_empty')?.formattedValue).toBe('2');
    });

    it('computes sum, avg, min, max safely and avoids NaN/Infinity on 0-row or empty numeric sets', () => {
      expect(computeColumnCalculation(items, 'points', 'number', 'sum')?.formattedValue).toBe('3');
      expect(computeColumnCalculation(items, 'points', 'number', 'avg')?.formattedValue).toBe('1');
      expect(computeColumnCalculation(items, 'points', 'number', 'min')?.formattedValue).toBe('-2.5');
      expect(computeColumnCalculation(items, 'points', 'number', 'max')?.formattedValue).toBe('5.5');

      // 0-row safety
      expect(computeColumnCalculation([], 'title', 'title', 'count')?.formattedValue).toBe('0');
      expect(computeColumnCalculation([], 'title', 'title', 'percent_not_empty')?.formattedValue).toBe('0%');
      expect(computeColumnCalculation([], 'points', 'number', 'sum')?.formattedValue).toBe('0');
      expect(computeColumnCalculation([], 'points', 'number', 'avg')?.formattedValue).toBe('—');
      expect(computeColumnCalculation([], 'points', 'number', 'min')?.formattedValue).toBe('—');
      expect(computeColumnCalculation([], 'points', 'number', 'max')?.formattedValue).toBe('—');
    });
  });

  describe('2. UTC+7 Quick Date Presets & Strict Filter Sanitization', () => {
    it('builds exact UTC+7 rules for Hôm nay, Quá hạn, and inclusive Tuần này across UTC midnight', () => {
      // 2026-05-13T18:00:00Z == 2026-05-14 01:00:00 UTC+7 (Thursday) -> ISO week Mon 2026-05-11 .. Sun 2026-05-17
      const lateUtcNow = new Date('2026-05-13T18:00:00.000Z');
      expect(buildDatePresetRules('today', lateUtcNow)).toEqual([
        { propertyKey: 'due_date', operator: 'eq', value: '2026-05-14' }
      ]);
      expect(buildDatePresetRules('overdue', lateUtcNow)).toEqual([
        { propertyKey: 'due_date', operator: 'lt', value: '2026-05-14' }
      ]);
      expect(buildDatePresetRules('this_week', lateUtcNow)).toEqual([
        { propertyKey: 'due_date', operator: 'gt', value: '2026-05-10' },
        { propertyKey: 'due_date', operator: 'lt', value: '2026-05-18' }
      ]);

      // Toggling preserves unrelated filters and toggles off cleanly
      const base = [{ propertyKey: 'status', operator: 'eq' as const, value: 'todo' }];
      const withWeek = toggleDatePresetFilter(base, 'this_week', lateUtcNow);
      expect(isDatePresetActive(withWeek, 'this_week', lateUtcNow)).toBe(true);
      expect(withWeek).toHaveLength(3);

      const switchedToToday = toggleDatePresetFilter(withWeek, 'today', lateUtcNow);
      expect(isDatePresetActive(switchedToToday, 'today', lateUtcNow)).toBe(true);
      expect(isDatePresetActive(switchedToToday, 'this_week', lateUtcNow)).toBe(false);
      expect(switchedToToday).toHaveLength(2);

      const toggledOff = toggleDatePresetFilter(switchedToToday, 'today', lateUtcNow);
      expect(toggledOff).toEqual(base);
    });

    it('restricts unsupported operator×type combos and strips incomplete draft rules', () => {
      expect(getOperatorsForPropertyType('date')).not.toContain('contains');
      expect(getOperatorsForPropertyType('number')).not.toContain('contains');
      expect(getOperatorsForPropertyType('checkbox')).not.toContain('contains');
      expect(getOperatorsForPropertyType('checkbox')).not.toContain('gt');
      expect(getOperatorsForPropertyType('person')).not.toContain('gt');
      expect(getOperatorsForPropertyType('multi_select')).not.toContain('lt');

      const sanitized = sanitizeCompleteFilters(
        [
          { propertyKey: 'status', operator: 'eq', value: '' }, // incomplete
          { propertyKey: 'assignee', operator: 'eq', value: 'not-a-uuid' }, // invalid UUID
          { propertyKey: 'assignee', operator: 'eq', value: MEMBERS[0]!.userId }, // valid
          { propertyKey: 'due_date', operator: 'is_empty', value: 'should-strip' }, // strip value
          { propertyKey: 'points', operator: 'gt', value: 5 }, // valid
          { propertyKey: 'points', operator: 'contains', value: '5' }, // disallowed op
          { propertyKey: 'qa_passed', operator: 'eq', value: true } // valid
        ],
        PROPERTIES,
        STATUS_OPTIONS,
        PRIORITY_OPTIONS
      );

      expect(sanitized).toEqual([
        { propertyKey: 'assignee', operator: 'eq', value: MEMBERS[0]!.userId },
        { propertyKey: 'due_date', operator: 'is_empty' },
        { propertyKey: 'points', operator: 'gt', value: 5 },
        { propertyKey: 'qa_passed', operator: 'eq', value: true }
      ]);
    });

    it('enforces backend ISO_DATE_PREFIX_REGEX parity in date filters (rejects non-ISO & invalid calendar dates, accepts ISO dates/timestamps)', () => {
      const sanitized = sanitizeCompleteFilters(
        [
          { propertyKey: 'due_date', operator: 'eq', value: 'May 1, 2026' },
          { propertyKey: 'due_date', operator: 'gt', value: '2026/05/01' },
          { propertyKey: 'due_date', operator: 'lt', value: '0000-01-01' },
          { propertyKey: 'due_date', operator: 'eq', value: '2026-02-30' },
          { propertyKey: 'created_at', operator: 'gt', value: '2026-02-30T10:00:00Z' },
          { propertyKey: 'due_date', operator: 'eq', value: '2026-05-01' },
          { propertyKey: 'created_at', operator: 'gt', value: '2026-05-01T10:00:00Z' },
          {
            propertyKey: 'due_date',
            operator: 'in',
            value: ['May 1, 2026', '2026-02-30', '2026-05-01', '2026-05-02T08:30:00+07:00']
          }
        ],
        PROPERTIES,
        STATUS_OPTIONS,
        PRIORITY_OPTIONS
      );

      expect(sanitized).toEqual([
        { propertyKey: 'due_date', operator: 'eq', value: '2026-05-01' },
        { propertyKey: 'created_at', operator: 'gt', value: '2026-05-01T10:00:00Z' },
        {
          propertyKey: 'due_date',
          operator: 'in',
          value: ['2026-05-01', '2026-05-02T08:30:00+07:00']
        }
      ]);
    });
  });

  describe('3. visiblePropertyKeys Resolution, configJson Sanitization & Dirty Detection', () => {
    it('handles empty fallback, explicit all-hidden ["title"] sentinel, order preservation, and pruning', () => {
      const def = resolveVisiblePropertyKeys([], PROPERTIES);
      expect(def).toEqual(['status', 'priority', 'assignee', 'start_date', 'due_date', 'points', 'qa_passed', 'squad', 'reviewer', 'tags']);

      const allHidden = resolveVisiblePropertyKeys(['title'], PROPERTIES);
      expect(allHidden).toEqual([]);
      expect(serializeVisiblePropertyKeys([], PROPERTIES)).toEqual(['title']);

      const ordered = resolveVisiblePropertyKeys(['points', 'status', 'deleted_col', 'points'], PROPERTIES);
      expect(ordered).toEqual(['points', 'status']);
    });

    it('clamps columnWidths to [60, 1200] integers and preserves M3c configJson fields', () => {
      expect(clampColumnWidth(20)).toBe(60);
      expect(clampColumnWidth(240.6)).toBe(241);
      expect(clampColumnWidth(5000)).toBe(1200);

      const clean = sanitizeViewConfig({
        columnWidths: { title: 45, points: 2500 },
        columnCalculations: { title: 'none', points: 'sum' },
        collapsedGroups: ['', 'todo', 'todo', 'done'],
        hideEmptyGroups: true,
        calendarMode: 'week',
        galleryCover: 'content',
        timelineShowTable: false
      });

      expect(clean).toEqual({
        columnWidths: { title: 60, points: 1200 },
        columnCalculations: { points: 'sum' },
        collapsedGroups: ['done', 'todo'],
        hideEmptyGroups: true,
        calendarMode: 'week',
        galleryCover: 'content',
        timelineShowTable: false
      });
    });

    it('drops invalid/legacy calculation enums, strips prototype keys, caps columnWidths & columnCalculations at 60, and caps serializeVisiblePropertyKeys at 50', () => {
      // Malformed/legacy calculation modes like 'count_all' or 'percent_checked' must be dropped
      const badCalcsInput = JSON.parse(
        '{"__proto__":{"polluted":true},"columnWidths":{"__proto__":200,"constructor":300,"title":220},"columnCalculations":{"points":"count_all","qa_passed":"percent_checked","title":"count","status":"none"}}'
      );
      const sanitizedBad = sanitizeViewConfig(badCalcsInput);
      expect(DatabaseViewConfigSchema.safeParse(sanitizedBad).success).toBe(true);
      expect(sanitizedBad.columnCalculations).toEqual({ title: 'count' });
      expect(sanitizedBad.columnWidths).toEqual({ title: 220 });
      expect(Object.getOwnPropertyNames(sanitizedBad.columnWidths ?? {})).toEqual(['title']);

      // >60 entries in columnWidths and columnCalculations must be capped at 60 and pass schema validation
      const manyWidths: Record<string, number> = {};
      const manyCalcs: Record<string, 'count'> = {};
      for (let i = 1; i <= 75; i++) {
        manyWidths[`col${i}`] = 150 + i;
        manyCalcs[`col${i}`] = 'count';
      }
      const sanitizedMany = sanitizeViewConfig({
        columnWidths: manyWidths,
        columnCalculations: manyCalcs
      });
      expect(Object.keys(sanitizedMany.columnWidths ?? {})).toHaveLength(60);
      expect(Object.keys(sanitizedMany.columnCalculations ?? {})).toHaveLength(60);
      expect(DatabaseViewConfigSchema.safeParse(sanitizedMany).success).toBe(true);

      // serializeVisiblePropertyKeys caps at 50 entries matching CreateViewSchema / UpdateViewSchema
      const manyProps: DatabasePropertyDto[] = [...PROPERTIES];
      const requestedKeys: string[] = [];
      for (let i = 1; i <= 65; i++) {
        const key = `extra_${i}`;
        manyProps.push({
          id: `prop-extra-${i}`,
          databaseId: 'db-1',
          key,
          name: `Extra ${i}`,
          type: 'text',
          configJson: {},
          position: `z${i}`,
          isSystem: false
        });
        requestedKeys.push(key);
      }
      const serialized = serializeVisiblePropertyKeys(requestedKeys, manyProps);
      expect(serialized).toHaveLength(50);
      expect(serialized[0]).toBe('extra_1');
      expect(serialized[49]).toBe('extra_50');
    });

    it('detects dirty state accurately and treats equivalent default states as clean', () => {
      const savedView: DatabaseViewDto = {
        id: 'v1',
        databaseId: 'db-1',
        name: 'Kanban Board',
        type: 'board',
        groupByPropertyId: null,
        filtersJson: [],
        sortsJson: [],
        visiblePropertyKeys: [],
        configJson: {},
        position: 'a0'
      };

      // Board with groupByPropertyId=null vs status prop UUID is clean
      expect(
        isViewStateDirty(
          {
            type: 'board',
            groupByPropertyId: 'prop-status',
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: [],
            configJson: {}
          },
          savedView,
          PROPERTIES,
          STATUS_OPTIONS,
          PRIORITY_OPTIONS
        )
      ).toBe(false);

      // Changing columnWidths or filters marks dirty
      expect(
        isViewStateDirty(
          {
            type: 'board',
            groupByPropertyId: 'prop-priority',
            filtersJson: [],
            sortsJson: [],
            visiblePropertyKeys: [],
            configJson: {}
          },
          savedView,
          PROPERTIES,
          STATUS_OPTIONS,
          PRIORITY_OPTIONS
        )
      ).toBe(true);
    });
  });

  describe('4. Dynamic Group By Resolution & Patch Generation (F28)', () => {
    const items: DatabaseItemSummaryDto[] = [
      makeItem({
        id: 'i1',
        title: 'A',
        statusKey: 'todo',
        priorityKey: 'high',
        assigneeId: MEMBERS[0]!.userId,
        customValues: { squad: 'core', reviewer: MEMBERS[1]!.userId }
      }),
      makeItem({
        id: 'i2',
        title: 'B',
        statusKey: 'done',
        priorityKey: 'low',
        assigneeId: null,
        customValues: {}
      })
    ];

    it('resolves Status, Priority, Assignee, custom select, custom person, and List ungrouped', () => {
      // List ungrouped
      expect(
        resolveActiveGroupBy({
          viewType: 'list',
          groupByPropertyId: null,
          properties: PROPERTIES,
          statusOptions: STATUS_OPTIONS,
          priorityOptions: PRIORITY_OPTIONS,
          members: MEMBERS,
          items
        })
      ).toBeNull();

      // Board falls back to system status when null
      const boardStatus = resolveActiveGroupBy({
        viewType: 'board',
        groupByPropertyId: null,
        properties: PROPERTIES,
        statusOptions: STATUS_OPTIONS,
        priorityOptions: PRIORITY_OPTIONS,
        members: MEMBERS,
        items
      })!;
      expect(boardStatus.isSystemStatus).toBe(true);
      expect(groupItemsByDescriptor(items, boardStatus).get('todo')).toHaveLength(1);

      // Assignee grouping with EMPTY_GROUP_KEY ('__empty__')
      const byAssignee = resolveActiveGroupBy({
        viewType: 'board',
        groupByPropertyId: 'prop-assignee',
        properties: PROPERTIES,
        statusOptions: STATUS_OPTIONS,
        priorityOptions: PRIORITY_OPTIONS,
        members: MEMBERS,
        items
      })!;
      expect(byAssignee.kind).toBe('assignee');
      const assigneeBuckets = groupItemsByDescriptor(items, byAssignee);
      expect(assigneeBuckets.get(MEMBERS[0]!.userId)).toHaveLength(1);
      expect(assigneeBuckets.get(EMPTY_GROUP_KEY)).toHaveLength(1);

      // Drop into Unassigned clears assigneeId to null
      const unassignedBucket = byAssignee.buckets.find((b) => b.key === EMPTY_GROUP_KEY)!;
      expect(buildGroupPatchForDrop(items[0]!, byAssignee, unassignedBucket)).toEqual({
        rowVersion: 1,
        assigneeId: null
      });

      // Custom select grouping & quick create payload
      const bySquad = resolveActiveGroupBy({
        viewType: 'board',
        groupByPropertyId: 'prop-squad',
        properties: PROPERTIES,
        statusOptions: STATUS_OPTIONS,
        priorityOptions: PRIORITY_OPTIONS,
        members: MEMBERS,
        items
      })!;
      const growthBucket = bySquad.buckets.find((b) => b.key === 'growth')!;
      expect(buildGroupPatchForDrop(items[0]!, bySquad, growthBucket)).toEqual({
        rowVersion: 1,
        customValues: { squad: 'growth' }
      });
      expect(buildQuickCreatePayloadForBucket('New Growth Task', bySquad, growthBucket, 'todo', 'medium')).toEqual({
        title: 'New Growth Task',
        statusKey: 'todo',
        priorityKey: 'medium',
        customValues: { squad: 'growth' }
      });
    });
  });
});
