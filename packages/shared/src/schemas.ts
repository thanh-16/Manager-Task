import { z } from 'zod';
import { isSafeCommentAnchorId, isSafeLinkUrl } from './markdownToBlocks.js';

// ---- RFC 7807 Problem Details ----
export const ProblemDetailsSchema = z.object({
  type: z.string().default('about:blank'),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  errorCode: z.string(),
  traceId: z.string(),
  errors: z.record(z.string(), z.array(z.string())).optional()
});
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;

// ---- Roles, Auth, Profile & Workspace ----
export const WorkspaceRoleSchema = z.enum(['admin', 'member', 'viewer']);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(6).max(128),
  workspaceSlug: z.string().trim().min(1).max(80).optional()
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const RegisterUserRequestSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128).optional(),
  displayName: z.string().trim().min(2).max(100).optional(),
  role: WorkspaceRoleSchema.default('member')
});
export type RegisterUserRequest = z.infer<typeof RegisterUserRequestSchema>;

export const UpdateProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(100)
});
export type UpdateProfileRequest = z.infer<typeof UpdateProfileSchema>;

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128)
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordSchema>;

export const AdminResetPasswordSchema = z.object({
  newPassword: z.string().min(8).max(128)
});
export type AdminResetPasswordRequest = z.infer<typeof AdminResetPasswordSchema>;

export const SwitchWorkspaceSchema = z
  .object({
    workspaceId: z.string().uuid().optional(),
    workspaceSlug: z.string().trim().min(1).max(80).optional()
  })
  .refine((data) => Boolean(data.workspaceId || data.workspaceSlug), {
    message: 'Either workspaceId or workspaceSlug is required.'
  });
export type SwitchWorkspaceRequest = z.infer<typeof SwitchWorkspaceSchema>;

export const UpdateMemberRoleSchema = z.object({
  role: WorkspaceRoleSchema
});
export type UpdateMemberRole = z.infer<typeof UpdateMemberRoleSchema>;

export const UpdateMemberSchema = z
  .object({
    role: WorkspaceRoleSchema.optional(),
    isActive: z.boolean().optional()
  })
  .refine((data) => data.role !== undefined || data.isActive !== undefined, {
    message: 'Provide role and/or isActive.'
  });
export type UpdateMemberRequest = z.infer<typeof UpdateMemberSchema>;

export const UpdateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120)
});
export type UpdateWorkspaceRequest = z.infer<typeof UpdateWorkspaceSchema>;

// ---- Spaces ----
export const CreateSpaceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  icon: z.string().trim().min(1).max(32).default('folder'),
  isPrivate: z.boolean().default(false),
  memberUserIds: z.array(z.string().uuid()).max(100).optional()
});
export type CreateSpaceRequest = z.infer<typeof CreateSpaceSchema>;

export const UpdateSpaceSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    icon: z.string().trim().min(1).max(32).optional(),
    isPrivate: z.boolean().optional(),
    memberUserIds: z.array(z.string().uuid()).max(100).optional()
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.icon !== undefined ||
      data.isPrivate !== undefined ||
      data.memberUserIds !== undefined,
    { message: 'At least one space field must be provided.' }
  );
export type UpdateSpaceRequest = z.infer<typeof UpdateSpaceSchema>;

export const SpaceSummarySchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  icon: z.string(),
  isPrivate: z.boolean(),
  position: z.string()
});
export type SpaceSummaryDto = z.infer<typeof SpaceSummarySchema>;

// ---- Pages & Block Editor ----
export const TipTapDocSchema = z.object({
  type: z.literal('doc'),
  content: z.array(z.record(z.string(), z.unknown())).default([])
});

export const PageFontFamilySchema = z.enum(['sans', 'serif', 'mono']);
export type PageFontFamily = z.infer<typeof PageFontFamilySchema>;

const PAGE_COVER_PRESET_REGEX = /^gradient:[a-z0-9][a-z0-9_-]{0,63}$/;

export function isValidCoverImage(value: string): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (PAGE_COVER_PRESET_REGEX.test(trimmed)) return true;
  return isSafeLinkUrl(trimmed) && /^(?:https?:\/\/|\/)/i.test(trimmed);
}

export const CoverImageSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(isValidCoverImage, {
    message: 'coverImage must be a gradient preset (gradient:*) or a safe http(s)/relative URL.'
  })
  .nullable();

export const CoverPositionSchema = z.number().int().min(0).max(100);

export const CreatePageSchema = z.object({
  spaceId: z.string().uuid(),
  parentPageId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200).default('Untitled'),
  icon: z.string().trim().max(32).nullable().optional(),
  coverImage: CoverImageSchema.optional(),
  coverPosition: CoverPositionSchema.optional(),
  fullWidth: z.boolean().optional(),
  smallText: z.boolean().optional(),
  fontFamily: PageFontFamilySchema.optional(),
  contentJson: TipTapDocSchema.optional(),
  markdown: z.string().max(200_000).optional()
});
export type CreatePageRequest = z.infer<typeof CreatePageSchema>;

export const YjsEpochSchema = z.number().int().min(1);
export type YjsEpoch = z.infer<typeof YjsEpochSchema>;

export const UpdatePageSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    icon: z.string().trim().max(32).nullable().optional(),
    contentJson: TipTapDocSchema.optional(),
    coverImage: CoverImageSchema.optional(),
    coverPosition: CoverPositionSchema.optional(),
    fullWidth: z.boolean().optional(),
    smallText: z.boolean().optional(),
    fontFamily: PageFontFamilySchema.optional(),
    rowVersion: z.number().int().min(1),
    yjsSnapshot: z.boolean().optional(),
    yjsEpoch: YjsEpochSchema.optional()
  })
  .superRefine((data, ctx) => {
    if (data.yjsSnapshot === true) {
      if (data.yjsEpoch === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['yjsEpoch'],
          message: 'yjsEpoch is required when yjsSnapshot is true.'
        });
      }
      if (data.contentJson === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['contentJson'],
          message: 'contentJson is required when yjsSnapshot is true.'
        });
      }
      const forbiddenMetaKeys = [
        'title',
        'icon',
        'coverImage',
        'coverPosition',
        'fullWidth',
        'smallText',
        'fontFamily'
      ] as const;
      for (const metaKey of forbiddenMetaKeys) {
        if (data[metaKey] !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [metaKey],
            message: `Metadata field "${metaKey}" cannot be combined with yjsSnapshot.`
          });
        }
      }
    } else if (data.yjsEpoch !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['yjsSnapshot'],
        message: 'yjsSnapshot must be true when yjsEpoch is provided.'
      });
    }
  });
export type UpdatePageRequest = z.infer<typeof UpdatePageSchema>;

export const MovePageSchema = z.object({
  spaceId: z.string().uuid().optional(),
  parentPageId: z.string().uuid().nullable(),
  beforePageId: z.string().uuid().nullable().optional(),
  afterPageId: z.string().uuid().nullable().optional()
});
export type MovePageRequest = z.infer<typeof MovePageSchema>;

export const LockPageSchema = z.object({
  isLocked: z.boolean()
});
export type LockPageRequest = z.infer<typeof LockPageSchema>;

// ---- Favorites ----
export const FavoriteTargetTypeSchema = z.enum(['page', 'database']);
export type FavoriteTargetType = z.infer<typeof FavoriteTargetTypeSchema>;

export const AddFavoriteSchema = z.object({
  targetType: FavoriteTargetTypeSchema,
  targetId: z.string().uuid()
});
export type AddFavoriteRequest = z.infer<typeof AddFavoriteSchema>;

export const FavoriteItemSchema = z.object({
  targetType: FavoriteTargetTypeSchema,
  targetId: z.string().uuid(),
  title: z.string(),
  icon: z.string().nullable(),
  spaceId: z.string().uuid(),
  databaseId: z.string().uuid().nullable().optional(),
  createdAt: z.string()
});
export type FavoriteItemDto = z.infer<typeof FavoriteItemSchema>;

// ---- Task Databases, Properties, Views & Items ----
export const DatabasePropertyTypeSchema = z.enum([
  'status',
  'select',
  'multi_select',
  'person',
  'date',
  'number',
  'checkbox',
  'url',
  'text'
]);
export type DatabasePropertyType = z.infer<typeof DatabasePropertyTypeSchema>;

export const DatabaseViewTypeSchema = z.enum([
  'table',
  'board',
  'list',
  'timeline',
  'calendar',
  'gallery'
]);
export type DatabaseViewType = z.infer<typeof DatabaseViewTypeSchema>;

export const SelectOptionSchema = z.object({
  key: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  color: z.enum(['slate', 'blue', 'amber', 'purple', 'emerald', 'rose'])
});
export type SelectOption = z.infer<typeof SelectOptionSchema>;

export const DatabasePropertyConfigSchema = z.object({
  options: z.array(SelectOptionSchema).max(100).optional()
});
export type DatabasePropertyConfig = z.infer<typeof DatabasePropertyConfigSchema>;

export const CreatePropertySchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/)
    .optional(),
  name: z.string().trim().min(1).max(80),
  type: DatabasePropertyTypeSchema,
  configJson: DatabasePropertyConfigSchema.default({})
});
export type CreatePropertyRequest = z.infer<typeof CreatePropertySchema>;

export const UpdatePropertySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    configJson: DatabasePropertyConfigSchema.optional()
  })
  .refine((data) => data.name !== undefined || data.configJson !== undefined, {
    message: 'Provide name and/or configJson.'
  });
export type UpdatePropertyRequest = z.infer<typeof UpdatePropertySchema>;

export const DatabaseViewFilterValueSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.boolean(),
  z.array(z.union([z.string().max(100), z.number().finite(), z.boolean()])).max(50),
  z.null()
]);
export type DatabaseViewFilterValue = z.infer<typeof DatabaseViewFilterValueSchema>;

export const DatabaseViewFilterSchema = z.object({
  propertyKey: z.string().trim().min(1).max(64),
  operator: z.enum(['eq', 'neq', 'contains', 'in', 'is_empty', 'is_not_empty', 'gt', 'lt']),
  value: DatabaseViewFilterValueSchema.optional()
});
export type DatabaseViewFilter = z.infer<typeof DatabaseViewFilterSchema>;

export const DatabaseViewSortSchema = z.object({
  propertyKey: z.string().trim().min(1).max(64),
  direction: z.enum(['asc', 'desc']).default('asc')
});
export type DatabaseViewSort = z.infer<typeof DatabaseViewSortSchema>;

export const DatabaseViewFiltersQuerySchema = z.array(DatabaseViewFilterSchema).max(20);
export const DatabaseViewSortsQuerySchema = z.array(DatabaseViewSortSchema).max(10);

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SafePropertyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'Invalid property key format.')
  .refine((k) => !FORBIDDEN_RECORD_KEYS.has(k), 'Forbidden property key.');

export const DatabaseColumnCalculationSchema = z.enum([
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
]);
export type DatabaseColumnCalculation = z.infer<typeof DatabaseColumnCalculationSchema>;

export const DatabaseViewCalendarModeSchema = z.enum(['month', 'week']);
export type DatabaseViewCalendarMode = z.infer<typeof DatabaseViewCalendarModeSchema>;

export const DatabaseViewGalleryCoverSchema = z.enum(['none', 'content', 'cover']);
export type DatabaseViewGalleryCover = z.infer<typeof DatabaseViewGalleryCoverSchema>;

function safeBoundedRecord<V extends z.ZodTypeAny>(
  valueSchema: V,
  maxEntries: number,
  fieldName: string
) {
  return z
    .custom<Record<string, unknown>>(
      (val) =>
        val !== null &&
        typeof val === 'object' &&
        !Array.isArray(val) &&
        !Object.getOwnPropertyNames(val).some((k) => FORBIDDEN_RECORD_KEYS.has(k)),
      { message: `${fieldName} must be an object without forbidden property keys.` }
    )
    .pipe(
      z
        .record(SafePropertyKeySchema, valueSchema)
        .refine((rec) => Object.keys(rec).length <= maxEntries, {
          message: `${fieldName} cannot exceed ${maxEntries} entries.`
        })
    );
}

export const DatabaseViewConfigSchema = z.object({
  columnWidths: safeBoundedRecord(z.number().int().min(60).max(1200), 60, 'columnWidths').optional(),
  columnCalculations: safeBoundedRecord(DatabaseColumnCalculationSchema, 60, 'columnCalculations').optional(),
  collapsedGroups: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
  hideEmptyGroups: z.boolean().optional(),
  calendarMode: DatabaseViewCalendarModeSchema.optional(),
  galleryCover: DatabaseViewGalleryCoverSchema.optional(),
  timelineShowTable: z.boolean().optional()
});
export type DatabaseViewConfig = z.infer<typeof DatabaseViewConfigSchema>;

export const CreateViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: DatabaseViewTypeSchema,
  groupByPropertyId: z.string().uuid().nullable().optional(),
  filtersJson: z.array(DatabaseViewFilterSchema).max(20).default([]),
  sortsJson: z.array(DatabaseViewSortSchema).max(10).default([]),
  visiblePropertyKeys: z.array(z.string().trim().min(1).max(64)).max(50).default([]),
  configJson: DatabaseViewConfigSchema.optional()
});
export type CreateViewRequest = z.infer<typeof CreateViewSchema>;

export const UpdateViewSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    type: DatabaseViewTypeSchema.optional(),
    groupByPropertyId: z.string().uuid().nullable().optional(),
    filtersJson: z.array(DatabaseViewFilterSchema).max(20).optional(),
    sortsJson: z.array(DatabaseViewSortSchema).max(10).optional(),
    visiblePropertyKeys: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    configJson: DatabaseViewConfigSchema.optional()
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.type !== undefined ||
      data.groupByPropertyId !== undefined ||
      data.filtersJson !== undefined ||
      data.sortsJson !== undefined ||
      data.visiblePropertyKeys !== undefined ||
      data.configJson !== undefined,
    { message: 'At least one view field must be provided.' }
  );
export type UpdateViewRequest = z.infer<typeof UpdateViewSchema>;

export const CustomPropertyValueSchema = z.union([
  z.string().max(5000),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(100)).max(50),
  z.null()
]);
export type CustomPropertyValue = z.infer<typeof CustomPropertyValueSchema>;

export const CustomValuesMapSchema = z.record(z.string().trim().min(1).max(64), CustomPropertyValueSchema);
export type CustomValuesMap = z.infer<typeof CustomValuesMapSchema>;

export const CreateDatabaseSchema = z.object({
  spaceId: z.string().uuid(),
  hostPageId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(120),
  icon: z.string().trim().max(32).default('kanban'),
  description: z.string().trim().max(500).default('')
});
export type CreateDatabaseRequest = z.infer<typeof CreateDatabaseSchema>;

export const UpdateDatabaseSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    icon: z.string().trim().min(1).max(32).optional(),
    description: z.string().trim().max(500).optional(),
    hostPageId: z.string().uuid().nullable().optional()
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.icon !== undefined ||
      data.description !== undefined ||
      data.hostPageId !== undefined,
    { message: 'At least one database field must be provided.' }
  );
export type UpdateDatabaseRequest = z.infer<typeof UpdateDatabaseSchema>;

export const TaskDatabaseSummarySchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  spaceId: z.string().uuid(),
  hostPageId: z.string().uuid().nullable().optional(),
  name: z.string(),
  icon: z.string(),
  description: z.string().optional(),
  position: z.string()
});
export type TaskDatabaseSummaryDto = z.infer<typeof TaskDatabaseSummarySchema>;

export const DatabasePropertySchema = z.object({
  id: z.string().uuid(),
  databaseId: z.string().uuid().optional(),
  key: z.string(),
  name: z.string(),
  type: DatabasePropertyTypeSchema,
  configJson: DatabasePropertyConfigSchema.default({}),
  position: z.string(),
  isSystem: z.boolean()
});
export type DatabasePropertyDto = z.infer<typeof DatabasePropertySchema>;

export const DatabaseViewSchema = z.object({
  id: z.string().uuid(),
  databaseId: z.string().uuid().optional(),
  name: z.string(),
  type: DatabaseViewTypeSchema,
  groupByPropertyId: z.string().uuid().nullable().optional(),
  filtersJson: z.array(DatabaseViewFilterSchema).default([]),
  sortsJson: z.array(DatabaseViewSortSchema).default([]),
  visiblePropertyKeys: z.array(z.string()).default([]),
  configJson: DatabaseViewConfigSchema.default({}),
  position: z.string()
});
export type DatabaseViewDto = z.infer<typeof DatabaseViewSchema>;

export const PageDetailSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  spaceId: z.string().uuid(),
  parentPageId: z.string().uuid().nullable(),
  title: z.string(),
  icon: z.string().nullable(),
  coverImage: z.string().nullable().default(null),
  coverPosition: z.number().int().min(0).max(100).default(50),
  fullWidth: z.boolean().default(false),
  smallText: z.boolean().default(false),
  fontFamily: PageFontFamilySchema.default('sans'),
  position: z.string(),
  contentJson: TipTapDocSchema,
  plainText: z.string(),
  isLocked: z.boolean(),
  rowVersion: z.number().int(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  hostedDatabases: z.array(TaskDatabaseSummarySchema).default([])
});
export type PageDetailDto = z.infer<typeof PageDetailSchema>;

export const CreateDatabaseItemSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    statusKey: z.string().trim().min(1).max(40).default('todo'),
    priorityKey: z.string().trim().min(1).max(40).default('medium'),
    assigneeId: z.string().uuid().nullable().optional(),
    startDate: z.string().datetime().nullable().optional(),
    dueDate: z.string().datetime().nullable().optional(),
    markdown: z.string().max(200_000).optional(),
    customValues: CustomValuesMapSchema.optional()
  })
  .refine(
    (data) => !data.startDate || !data.dueDate || Date.parse(data.startDate) <= Date.parse(data.dueDate),
    { path: ['dueDate'], message: 'dueDate must be on or after startDate.' }
  );
export type CreateDatabaseItemRequest = z.infer<typeof CreateDatabaseItemSchema>;

export const UpdateDatabaseItemSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    statusKey: z.string().trim().min(1).max(40).optional(),
    priorityKey: z.string().trim().min(1).max(40).optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    startDate: z.string().datetime().nullable().optional(),
    dueDate: z.string().datetime().nullable().optional(),
    customValues: CustomValuesMapSchema.optional(),
    rowVersion: z.number().int().min(1)
  })
  .refine(
    (data) => !data.startDate || !data.dueDate || Date.parse(data.startDate) <= Date.parse(data.dueDate),
    { path: ['dueDate'], message: 'dueDate must be on or after startDate.' }
  );
export type UpdateDatabaseItemRequest = z.infer<typeof UpdateDatabaseItemSchema>;

export const MoveDatabaseItemSchema = z.object({
  statusKey: z.string().trim().min(1).max(40),
  beforeItemId: z.string().uuid().nullable().optional(),
  afterItemId: z.string().uuid().nullable().optional(),
  rowVersion: z.number().int().min(1).optional()
});
export type MoveDatabaseItemRequest = z.infer<typeof MoveDatabaseItemSchema>;

export const BULK_ITEM_MAX_BATCH = 200;

export const BulkUpdateItemsSchema = z
  .object({
    itemIds: z.array(z.string().uuid()).min(1).max(BULK_ITEM_MAX_BATCH),
    statusKey: z.string().trim().min(1).max(40).optional(),
    priorityKey: z.string().trim().min(1).max(40).optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    startDate: z.string().datetime().nullable().optional(),
    dueDate: z.string().datetime().nullable().optional(),
    customValues: CustomValuesMapSchema.optional()
  })
  .refine(
    (data) =>
      data.statusKey !== undefined ||
      data.priorityKey !== undefined ||
      data.assigneeId !== undefined ||
      data.startDate !== undefined ||
      data.dueDate !== undefined ||
      (data.customValues !== undefined && Object.keys(data.customValues).length > 0),
    { message: 'At least one updatable field must be provided.' }
  )
  .refine(
    (data) => !data.startDate || !data.dueDate || Date.parse(data.startDate) <= Date.parse(data.dueDate),
    { path: ['dueDate'], message: 'dueDate must be on or after startDate.' }
  );
export type BulkUpdateItemsRequest = z.infer<typeof BulkUpdateItemsSchema>;

export const BulkUpdateItemsResponseSchema = z.object({
  updatedIds: z.array(z.string().uuid()),
  skippedLockedIds: z.array(z.string().uuid())
});
export type BulkUpdateItemsResponse = z.infer<typeof BulkUpdateItemsResponseSchema>;

export const BulkDeleteItemsSchema = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(BULK_ITEM_MAX_BATCH)
});
export type BulkDeleteItemsRequest = z.infer<typeof BulkDeleteItemsSchema>;

export const BulkDeleteItemsResponseSchema = z.object({
  deletedIds: z.array(z.string().uuid()),
  skippedLockedIds: z.array(z.string().uuid())
});
export type BulkDeleteItemsResponse = z.infer<typeof BulkDeleteItemsResponseSchema>;

export const DatabaseItemSummarySchema = z.object({
  id: z.string().uuid(),
  databaseId: z.string().uuid(),
  pageId: z.string().uuid(),
  title: z.string(),
  icon: z.string().nullable(),
  isLocked: z.boolean(),
  pageRowVersion: z.number().int(),
  statusKey: z.string(),
  priorityKey: z.string(),
  assigneeId: z.string().uuid().nullable(),
  assignee: z
    .object({
      id: z.string().uuid(),
      displayName: z.string(),
      email: z.string()
    })
    .nullable(),
  startDate: z.string().nullable().optional(),
  dueDate: z.string().nullable(),
  position: z.string(),
  rowVersion: z.number().int(),
  openCommentCount: z.number().int(),
  customValues: CustomValuesMapSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type DatabaseItemSummaryContract = z.infer<typeof DatabaseItemSummarySchema>;

// ---- Workspace Templates (Notion-style Page & Task Templates) ----
export const TemplateKindSchema = z.enum(['page', 'task']);
export const TemplateCategorySchema = z.enum(['engineering', 'product', 'meetings', 'operations', 'general']);

export const CreateTemplateSchema = z.object({
  kind: TemplateKindSchema,
  category: TemplateCategorySchema.default('general'),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(300).default(''),
  icon: z.string().trim().min(1).max(32).default('file-text'),
  defaultTitle: z.string().trim().min(1).max(200).default('Untitled'),
  markdown: z.string().max(200_000).default(''),
  defaultStatusKey: z.string().trim().min(1).max(40).nullable().optional(),
  defaultPriorityKey: z.string().trim().min(1).max(40).nullable().optional()
});
export type CreateTemplateRequest = z.infer<typeof CreateTemplateSchema>;

export const ApplyTemplateSchema = z
  .object({
    spaceId: z.string().uuid().optional(),
    parentPageId: z.string().uuid().nullable().optional(),
    databaseId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200).optional(),
    statusKey: z.string().trim().min(1).max(40).optional(),
    priorityKey: z.string().trim().min(1).max(40).optional(),
    startDate: z.string().datetime().nullable().optional(),
    dueDate: z.string().datetime().nullable().optional()
  })
  .refine(
    (data) => !data.startDate || !data.dueDate || Date.parse(data.startDate) <= Date.parse(data.dueDate),
    { path: ['dueDate'], message: 'dueDate must be on or after startDate.' }
  );
export type ApplyTemplateRequest = z.infer<typeof ApplyTemplateSchema>;

// ---- Comments (M4a F34/F35 Anchored Inline Comments) ----
export const CommentAnchorIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isSafeCommentAnchorId, {
    message: 'anchorId must be 1-64 safe characters (alphanumeric start, then alphanumeric, _, -).'
  });

export const CreateCommentSchema = z
  .object({
    body: z.string().trim().min(1).max(5000),
    parentCommentId: z.string().uuid().nullable().optional(),
    anchorId: CommentAnchorIdSchema.nullable().optional(),
    anchorText: z.string().trim().min(1).max(2000).nullable().optional(),
    anchorFrom: z.number().int().min(0).max(2_147_483_647).nullable().optional(),
    anchorTo: z.number().int().min(0).max(2_147_483_647).nullable().optional()
  })
  .refine(
    (data) =>
      (data.anchorFrom == null && data.anchorTo == null) ||
      (data.anchorFrom != null && data.anchorTo != null && data.anchorTo >= data.anchorFrom),
    {
      path: ['anchorTo'],
      message: 'anchorFrom and anchorTo must both be provided with anchorTo >= anchorFrom.'
    }
  )
  .refine(
    (data) =>
      (data.anchorText == null && data.anchorFrom == null && data.anchorTo == null) || data.anchorId != null,
    {
      path: ['anchorId'],
      message: 'anchorId is required when anchorText, anchorFrom, or anchorTo is provided.'
    }
  );
export type CreateCommentRequest = z.infer<typeof CreateCommentSchema>;

export const UpdateCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000)
});
export type UpdateCommentRequest = z.infer<typeof UpdateCommentSchema>;

export const ResolveCommentSchema = z.object({
  isResolved: z.boolean()
});
export type ResolveCommentRequest = z.infer<typeof ResolveCommentSchema>;

export const CommentAuthorSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string(),
  email: z.string()
});
export type CommentAuthorDto = z.infer<typeof CommentAuthorSchema>;

export const CommentSchema = z.object({
  id: z.string().uuid(),
  pageId: z.string().uuid(),
  parentCommentId: z.string().uuid().nullable(),
  authorId: z.string().uuid().optional(),
  author: CommentAuthorSchema,
  body: z.string(),
  isResolved: z.boolean(),
  anchorId: z.string().nullable().default(null),
  anchorText: z.string().nullable().default(null),
  anchorFrom: z.number().int().min(0).max(2_147_483_647).nullable().default(null),
  anchorTo: z.number().int().min(0).max(2_147_483_647).nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type CommentDto = z.infer<typeof CommentSchema>;

// ---- Notifications (M4a F34/F36) ----
export const NotificationTypeSchema = z.enum(['mention', 'task_assigned', 'comment_reply', 'due_soon']);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const NotificationActorSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string(),
  email: z.string()
});
export type NotificationActorDto = z.infer<typeof NotificationActorSchema>;

export const NotificationSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  recipientUserId: z.string().uuid(),
  actorUserId: z.string().uuid().nullable(),
  actor: NotificationActorSchema.nullable().optional(),
  type: NotificationTypeSchema,
  title: z.string(),
  body: z.string(),
  pageId: z.string().uuid().nullable(),
  databaseId: z.string().uuid().nullable(),
  itemId: z.string().uuid().nullable(),
  commentId: z.string().uuid().nullable(),
  isRead: z.boolean(),
  readAt: z.string().nullable(),
  createdAt: z.string()
});
export type NotificationDto = z.infer<typeof NotificationSchema>;

const QueryBooleanSchema = z.union([
  z.boolean(),
  z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')
]);

function StrictQueryIntSchema(min: number, max: number, defaultValue: number) {
  const intPattern = min >= 0 ? /^\d+$/ : /^-?\d+$/;
  return z
    .union([
      z.number().int().min(min).max(max),
      z
        .string()
        .regex(intPattern, 'Must be a valid base-10 integer.')
        .transform((v) => Number(v))
        .pipe(z.number().int().min(min).max(max))
    ])
    .default(defaultValue);
}

export const ListNotificationsQuerySchema = z.object({
  unreadOnly: QueryBooleanSchema.optional(),
  type: NotificationTypeSchema.optional(),
  limit: StrictQueryIntSchema(1, 100, 50),
  offset: StrictQueryIntSchema(0, 100_000, 0)
});
export type ListNotificationsQuery = z.infer<typeof ListNotificationsQuerySchema>;

export const MarkNotificationReadSchema = z.object({
  isRead: z.boolean().default(true)
});
export type MarkNotificationReadRequest = z.input<typeof MarkNotificationReadSchema>;

export const NotificationsListResponseSchema = z.object({
  notifications: z.array(NotificationSchema),
  unreadCount: z.number().int().min(0),
  total: z.number().int().min(0),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
  hasMore: z.boolean()
});
export type NotificationsListResponse = z.infer<typeof NotificationsListResponseSchema>;

export const UnreadCountResponseSchema = z.object({
  unreadCount: z.number().int().min(0)
});
export type UnreadCountResponse = z.infer<typeof UnreadCountResponseSchema>;

export const MarkAllNotificationsReadResponseSchema = z.object({
  updatedCount: z.number().int().min(0)
});
export type MarkAllNotificationsReadResponse = z.infer<typeof MarkAllNotificationsReadResponseSchema>;

// ---- Activity Logs (M4a F34/F37) ----
export const ActivityEntityTypeSchema = z.enum(['page', 'database_item', 'comment']);
export type ActivityEntityType = z.infer<typeof ActivityEntityTypeSchema>;

export const ActivityLogSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  actorUserId: z.string().uuid().nullable(),
  actor: NotificationActorSchema.nullable().optional(),
  entityType: ActivityEntityTypeSchema,
  pageId: z.string().uuid().nullable(),
  databaseId: z.string().uuid().nullable(),
  itemId: z.string().uuid().nullable(),
  action: z.string().min(1).max(48),
  summary: z.string(),
  detailsJson: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.string()
});
export type ActivityLogDto = z.infer<typeof ActivityLogSchema>;

export const ListActivityQuerySchema = z.object({
  limit: StrictQueryIntSchema(1, 100, 50),
  offset: StrictQueryIntSchema(0, 100_000, 0)
});
export type ListActivityQuery = z.infer<typeof ListActivityQuerySchema>;

export const ActivityListResponseSchema = z.object({
  activities: z.array(ActivityLogSchema),
  total: z.number().int().min(0),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
  hasMore: z.boolean()
});
export type ActivityListResponse = z.infer<typeof ActivityListResponseSchema>;

// ---- Page Version History (M4a F34/F39) ----
export const PageVersionSnapshotReasonSchema = z.enum(['manual', 'auto', 'pre_restore']);
export type PageVersionSnapshotReason = z.infer<typeof PageVersionSnapshotReasonSchema>;

export const CreatePageVersionSchema = z.object({
  snapshotReason: z.enum(['manual', 'auto']).default('manual')
});
export type CreatePageVersionRequest = z.input<typeof CreatePageVersionSchema>;

export const ListPageVersionsQuerySchema = z.object({
  limit: StrictQueryIntSchema(1, 100, 50),
  offset: StrictQueryIntSchema(0, 100_000, 0)
});
export type ListPageVersionsQuery = z.infer<typeof ListPageVersionsQuerySchema>;

export const PageVersionSummarySchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  pageId: z.string().uuid(),
  versionNumber: z.number().int().min(1),
  title: z.string(),
  snapshotReason: PageVersionSnapshotReasonSchema,
  createdById: z.string().uuid().nullable(),
  createdBy: NotificationActorSchema.nullable().optional(),
  createdAt: z.string()
});
export type PageVersionSummaryDto = z.infer<typeof PageVersionSummarySchema>;

export const PageVersionDetailSchema = PageVersionSummarySchema.extend({
  contentJson: TipTapDocSchema,
  contentMarkdown: z.string()
});
export type PageVersionDetailDto = z.infer<typeof PageVersionDetailSchema>;

export const PageVersionsListResponseSchema = z.object({
  versions: z.array(PageVersionSummarySchema),
  total: z.number().int().min(0),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
  hasMore: z.boolean()
});
export type PageVersionsListResponse = z.infer<typeof PageVersionsListResponseSchema>;

export const RestorePageVersionResponseSchema = z.object({
  page: PageDetailSchema.omit({ hostedDatabases: true }).extend({
    createdById: z.string().uuid().nullable().optional(),
    updatedById: z.string().uuid().nullable().optional()
  }),
  preRestoreVersion: PageVersionSummarySchema,
  restoredFromVersion: PageVersionSummarySchema
});
export type RestorePageVersionResponse = z.infer<typeof RestorePageVersionResponseSchema>;

// ---- Agent Integrations (For Antigravity Task & Doc Pushing) ----
export const AgentScopeSchema = z.enum([
  'pages:read',
  'pages:write',
  'tasks:read',
  'tasks:write',
  'comments:write'
]);
export type AgentScope = z.infer<typeof AgentScopeSchema>;

export const CreateApiKeySchema = z.object({
  name: z.string().trim().min(2).max(100),
  scopes: z.array(AgentScopeSchema).min(1),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional()
});
export type CreateApiKeyRequest = z.infer<typeof CreateApiKeySchema>;

export const AgentPushTaskSchema = z
  .object({
    databaseId: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    statusKey: z.string().trim().min(1).max(40).default('todo'),
    priorityKey: z.string().trim().min(1).max(40).default('medium'),
    assigneeEmail: z.string().trim().email().nullable().optional(),
    startDate: z.string().datetime().nullable().optional(),
    dueDate: z.string().datetime().nullable().optional(),
    markdown: z.string().max(200_000).default('')
  })
  .refine(
    (data) => !data.startDate || !data.dueDate || Date.parse(data.startDate) <= Date.parse(data.dueDate),
    { path: ['dueDate'], message: 'dueDate must be on or after startDate.' }
  );
export type AgentPushTaskRequest = z.infer<typeof AgentPushTaskSchema>;

export const AgentUpdateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    statusKey: z.string().trim().min(1).max(40).optional(),
    priorityKey: z.string().trim().min(1).max(40).optional(),
    assigneeEmail: z.string().trim().email().nullable().optional(),
    startDate: z.string().datetime().nullable().optional(),
    dueDate: z.string().datetime().nullable().optional(),
    appendMarkdown: z.string().max(100_000).optional(),
    replaceMarkdown: z.string().max(200_000).optional()
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.statusKey !== undefined ||
      data.priorityKey !== undefined ||
      data.assigneeEmail !== undefined ||
      data.startDate !== undefined ||
      data.dueDate !== undefined ||
      data.appendMarkdown !== undefined ||
      data.replaceMarkdown !== undefined,
    { message: 'At least one task update field must be provided.' }
  )
  .refine(
    (data) => !data.startDate || !data.dueDate || Date.parse(data.startDate) <= Date.parse(data.dueDate),
    { path: ['dueDate'], message: 'dueDate must be on or after startDate.' }
  );
export type AgentUpdateTaskRequest = z.infer<typeof AgentUpdateTaskSchema>;

export const AgentPushPageSchema = z.object({
  spaceId: z.string().uuid(),
  parentPageId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  icon: z.string().trim().max(32).nullable().optional(),
  markdown: z.string().max(200_000).default('')
});
export type AgentPushPageRequest = z.infer<typeof AgentPushPageSchema>;

export const AgentUpdatePageSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    icon: z.string().trim().min(1).max(32).nullable().optional(),
    appendMarkdown: z.string().max(100_000).optional(),
    replaceMarkdown: z.string().max(200_000).optional()
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.icon !== undefined ||
      data.appendMarkdown !== undefined ||
      data.replaceMarkdown !== undefined,
    { message: 'At least one page update field must be provided.' }
  );
export type AgentUpdatePageRequest = z.infer<typeof AgentUpdatePageSchema>;

export const AgentCreateCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  parentCommentId: z.string().uuid().nullable().optional()
});
export type AgentCreateCommentRequest = z.infer<typeof AgentCreateCommentSchema>;

// ---- Realtime WebSocket Events & M4b Yjs Protocol ----
export const RealtimeEventSourceSchema = z.enum(['user', 'agent']);
export type RealtimeEventSource = z.infer<typeof RealtimeEventSourceSchema>;

export const WS_MAX_PAYLOAD_BYTES = 512 * 1024; // 524,288 bytes (matches RealtimeHub maxPayload)
export const YJS_UPDATE_MAX_BYTES = 380 * 1024; // 389,120 decoded bytes -> 518,828 base64 chars (< 512 KiB WS frame incl. JSON envelope)
export const YJS_BASE64_MAX_LENGTH = Math.ceil(YJS_UPDATE_MAX_BYTES / 3) * 4;
export const YJS_STATE_VECTOR_MAX_BYTES = 32 * 1024; // 32,768 decoded bytes -> 43,692 base64 chars
export const YJS_AWARENESS_MAX_BYTES = 32 * 1024; // 32,768 decoded bytes -> 43,692 base64 chars

const BASE64_REGEX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function decodedBase64ByteLength(b64: string): number {
  if (b64.length === 0) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return (b64.length * 3) / 4 - padding;
}

function createYjsBase64Schema(maxDecodedBytes: number) {
  const maxChars = Math.ceil(maxDecodedBytes / 3) * 4;
  return z
    .string()
    .min(4, 'Payload must be valid non-empty base64.')
    .max(maxChars)
    .regex(BASE64_REGEX, 'Payload must be valid non-empty base64.')
    .refine((val) => {
      const bytes = decodedBase64ByteLength(val);
      return bytes > 0 && bytes <= maxDecodedBytes;
    }, `Decoded base64 payload must be between 1 and ${maxDecodedBytes} bytes.`);
}

export const YjsBase64PayloadSchema = createYjsBase64Schema(YJS_UPDATE_MAX_BYTES);
export const YjsStateVectorBase64Schema = createYjsBase64Schema(YJS_STATE_VECTOR_MAX_BYTES);
export const YjsAwarenessBase64Schema = createYjsBase64Schema(YJS_AWARENESS_MAX_BYTES);

export const YjsSyncRequestMessageSchema = z.object({
  type: z.literal('yjs:sync_request'),
  pageId: z.string().uuid(),
  stateVector: YjsStateVectorBase64Schema.optional(),
  clientId: z.string().max(128).nullable().optional()
});
export type YjsSyncRequestMessage = z.infer<typeof YjsSyncRequestMessageSchema>;

export const YjsSyncStateMessageSchema = z.object({
  type: z.literal('yjs:sync_state'),
  pageId: z.string().uuid(),
  update: YjsBase64PayloadSchema,
  stateVector: YjsStateVectorBase64Schema.optional(),
  awarenessUpdate: YjsAwarenessBase64Schema.optional(),
  rowVersion: z.number().int().min(1),
  epoch: YjsEpochSchema.optional(),
  isSeeded: z.boolean().optional(),
  shouldSeed: z.boolean().optional(),
  canWrite: z.boolean().optional(),
  isLocked: z.boolean().optional()
});
export type YjsSyncStateMessage = z.infer<typeof YjsSyncStateMessageSchema>;

export const YjsUpdateMessageSchema = z.object({
  type: z.literal('yjs:update'),
  pageId: z.string().uuid(),
  update: YjsBase64PayloadSchema,
  epoch: YjsEpochSchema.optional(),
  isSeed: z.boolean().optional(),
  actorId: z.string().uuid().nullable().optional(),
  clientId: z.string().max(128).nullable().optional(),
  rowVersion: z.number().int().min(1).optional()
});
export type YjsUpdateMessage = z.infer<typeof YjsUpdateMessageSchema>;

export const YjsAwarenessMessageSchema = z.object({
  type: z.literal('yjs:awareness'),
  pageId: z.string().uuid(),
  update: YjsAwarenessBase64Schema,
  epoch: YjsEpochSchema.optional(),
  actorId: z.string().uuid().nullable().optional(),
  clientId: z.string().max(128).nullable().optional()
});
export type YjsAwarenessMessage = z.infer<typeof YjsAwarenessMessageSchema>;

export const YjsLeaveMessageSchema = z.object({
  type: z.literal('yjs:leave'),
  pageId: z.string().uuid()
});
export type YjsLeaveMessage = z.infer<typeof YjsLeaveMessageSchema>;

export const YjsResetReasonSchema = z.enum([
  'rest_update',
  'agent_update',
  'mcp_update',
  'version_restore',
  'page_locked',
  'page_deleted',
  'page_moved',
  'access_revoked',
  'stale_epoch'
]);
export type YjsResetReason = z.infer<typeof YjsResetReasonSchema>;

export const YjsResetMessageSchema = z.object({
  type: z.literal('yjs:reset'),
  workspaceId: z.string().uuid().optional(),
  pageId: z.string().uuid(),
  rowVersion: z.number().int().min(1),
  epoch: YjsEpochSchema.optional(),
  reason: YjsResetReasonSchema.optional(),
  actorId: z.string().uuid().nullable().optional()
});
export type YjsResetMessage = z.infer<typeof YjsResetMessageSchema>;

export const WsClientYjsMessageSchema = z.discriminatedUnion('type', [
  YjsSyncRequestMessageSchema,
  YjsUpdateMessageSchema,
  YjsAwarenessMessageSchema,
  YjsLeaveMessageSchema
]);
export type WsClientYjsMessage = z.infer<typeof WsClientYjsMessageSchema>;

export const WsServerYjsMessageSchema = z.discriminatedUnion('type', [
  YjsSyncStateMessageSchema,
  YjsUpdateMessageSchema,
  YjsAwarenessMessageSchema,
  YjsResetMessageSchema
]);
export type WsServerYjsMessage = z.infer<typeof WsServerYjsMessageSchema>;

export const RealtimeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('kanban:item_moved'),
    workspaceId: z.string().uuid(),
    databaseId: z.string().uuid(),
    itemId: z.string().uuid(),
    statusKey: z.string(),
    position: z.string(),
    actorId: z.string().uuid().nullable().optional(),
    source: RealtimeEventSourceSchema.optional(),
    clientId: z.string().max(128).nullable().optional()
  }),
  z.object({
    type: z.literal('item:upserted'),
    workspaceId: z.string().uuid(),
    databaseId: z.string().uuid(),
    itemId: z.string().uuid(),
    actorId: z.string().uuid().nullable().optional(),
    source: RealtimeEventSourceSchema.optional(),
    clientId: z.string().max(128).nullable().optional()
  }),
  z.object({
    type: z.literal('item:deleted'),
    workspaceId: z.string().uuid(),
    databaseId: z.string().uuid(),
    itemId: z.string().uuid(),
    actorId: z.string().uuid().nullable().optional(),
    source: RealtimeEventSourceSchema.optional(),
    clientId: z.string().max(128).nullable().optional()
  }),
  z.object({
    type: z.literal('page:updated'),
    workspaceId: z.string().uuid(),
    pageId: z.string().uuid(),
    rowVersion: z.number().int(),
    actorId: z.string().uuid().nullable().optional(),
    source: RealtimeEventSourceSchema.optional(),
    clientId: z.string().max(128).nullable().optional()
  }),
  z.object({
    type: z.literal('tree:changed'),
    workspaceId: z.string().uuid(),
    spaceId: z.string().uuid()
  }),
  z.object({
    type: z.literal('comment:created'),
    workspaceId: z.string().uuid(),
    pageId: z.string().uuid(),
    commentId: z.string().uuid(),
    actorId: z.string().uuid().nullable().optional(),
    source: RealtimeEventSourceSchema.optional(),
    clientId: z.string().max(128).nullable().optional()
  }),
  z.object({
    type: z.literal('comment:updated'),
    workspaceId: z.string().uuid(),
    pageId: z.string().uuid(),
    commentId: z.string().uuid(),
    actorId: z.string().uuid().nullable().optional(),
    source: RealtimeEventSourceSchema.optional(),
    clientId: z.string().max(128).nullable().optional()
  }),
  z.object({
    type: z.literal('database:changed'),
    workspaceId: z.string().uuid(),
    spaceId: z.string().uuid(),
    databaseId: z.string().uuid(),
    action: z.enum(['bulk_update', 'bulk_delete', 'view_updated', 'property_updated']).optional(),
    itemIds: z.array(z.string().uuid()).max(BULK_ITEM_MAX_BATCH).optional(),
    actorId: z.string().uuid().nullable().optional(),
    source: RealtimeEventSourceSchema.optional(),
    clientId: z.string().max(128).nullable().optional()
  }),
  z.object({
    type: z.literal('presence:update'),
    roomId: z.string(),
    users: z.array(
      z.object({
        userId: z.string().uuid(),
        displayName: z.string()
      })
    )
  }),
  z.object({
    type: z.literal('notification:created'),
    workspaceId: z.string().uuid(),
    recipientUserId: z.string().uuid(),
    notificationId: z.string().uuid(),
    notificationType: NotificationTypeSchema,
    title: z.string().optional(),
    pageId: z.string().uuid().nullable().optional(),
    databaseId: z.string().uuid().nullable().optional(),
    itemId: z.string().uuid().nullable().optional(),
    commentId: z.string().uuid().nullable().optional(),
    actorId: z.string().uuid().nullable().optional()
  }),
  YjsSyncStateMessageSchema,
  YjsUpdateMessageSchema,
  YjsAwarenessMessageSchema,
  YjsResetMessageSchema
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;

// ---- Search (M3a F33) ----
export const SearchKindSchema = z.enum(['page', 'task', 'database']);
export type SearchKind = z.infer<typeof SearchKindSchema>;

export const SearchQuerySchema = z.object({
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  spaceId: z.string().uuid().optional(),
  kind: SearchKindSchema.optional(),
  titleOnly: z
    .union([
      z.boolean(),
      z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')
    ])
    .optional()
});
export type SearchQueryParams = z.infer<typeof SearchQuerySchema>;

export const SearchHitSchema = z.object({
  kind: SearchKindSchema,
  pageId: z.string().uuid().nullable(),
  spaceId: z.string().uuid(),
  spaceName: z.string().nullable().default(null),
  itemId: z.string().uuid().nullable(),
  databaseId: z.string().uuid().nullable(),
  databaseName: z.string().nullable().default(null),
  statusKey: z.string().nullable(),
  title: z.string(),
  icon: z.string().nullable(),
  snippet: z.string(),
  updatedAt: z.string()
});
export type SearchHitContract = z.infer<typeof SearchHitSchema>;

export const SearchResponseSchema = z.object({
  query: z.string(),
  items: z.array(SearchHitSchema)
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

// ---- Image Uploads (M2a F14) ----
export const UploadSchema = z.object({
  id: z.string().uuid(),
  url: z.string(),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  sizeBytes: z.number().int().positive(),
  filename: z.string()
});
export type UploadDto = z.infer<typeof UploadSchema>;
