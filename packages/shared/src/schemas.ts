import { z } from 'zod';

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

export const CreatePageSchema = z.object({
  spaceId: z.string().uuid(),
  parentPageId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200).default('Untitled'),
  icon: z.string().trim().max(32).nullable().optional(),
  contentJson: TipTapDocSchema.optional(),
  markdown: z.string().max(200_000).optional()
});
export type CreatePageRequest = z.infer<typeof CreatePageSchema>;

export const UpdatePageSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  icon: z.string().trim().max(32).nullable().optional(),
  contentJson: TipTapDocSchema.optional(),
  rowVersion: z.number().int().min(1)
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

export const DatabaseViewTypeSchema = z.enum(['table', 'board', 'list', 'timeline']);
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
  z.array(z.string().max(100)).max(50),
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

export const CreateViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: DatabaseViewTypeSchema,
  groupByPropertyId: z.string().uuid().nullable().optional(),
  filtersJson: z.array(DatabaseViewFilterSchema).max(20).default([]),
  sortsJson: z.array(DatabaseViewSortSchema).max(10).default([]),
  visiblePropertyKeys: z.array(z.string().trim().min(1).max(64)).max(50).default([])
});
export type CreateViewRequest = z.infer<typeof CreateViewSchema>;

export const UpdateViewSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    type: DatabaseViewTypeSchema.optional(),
    groupByPropertyId: z.string().uuid().nullable().optional(),
    filtersJson: z.array(DatabaseViewFilterSchema).max(20).optional(),
    sortsJson: z.array(DatabaseViewSortSchema).max(10).optional(),
    visiblePropertyKeys: z.array(z.string().trim().min(1).max(64)).max(50).optional()
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.type !== undefined ||
      data.groupByPropertyId !== undefined ||
      data.filtersJson !== undefined ||
      data.sortsJson !== undefined ||
      data.visiblePropertyKeys !== undefined,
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

// ---- Comments ----
export const CreateCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  parentCommentId: z.string().uuid().nullable().optional()
});
export type CreateCommentRequest = z.infer<typeof CreateCommentSchema>;

export const UpdateCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000)
});
export type UpdateCommentRequest = z.infer<typeof UpdateCommentSchema>;

export const ResolveCommentSchema = z.object({
  isResolved: z.boolean()
});
export type ResolveCommentRequest = z.infer<typeof ResolveCommentSchema>;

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

// ---- Realtime WebSocket Events ----
export const RealtimeEventSourceSchema = z.enum(['user', 'agent']);
export type RealtimeEventSource = z.infer<typeof RealtimeEventSourceSchema>;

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
    type: z.literal('presence:update'),
    roomId: z.string(),
    users: z.array(
      z.object({
        userId: z.string().uuid(),
        displayName: z.string()
      })
    )
  })
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;
