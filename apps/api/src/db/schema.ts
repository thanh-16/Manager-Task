import { isNotNull, isNull, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  }
});

// 1. Users
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    avatarUrl: text('avatar_url'),
    isActive: boolean('is_active').notNull().default(true),
    tokenVersion: integer('token_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [check('chk_users_token_version_positive', sql`${table.tokenVersion} >= 1`)]
);

// 2. Workspaces
export const workspaces = pgTable('workspaces', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  slug: varchar('slug', { length: 80 }).notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

// 3. Workspace Members (RBAC)
export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: varchar('role', { length: 16 }).notNull().default('member'),
    isActive: boolean('is_active').notNull().default(true),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index('ix_workspace_members_user_id').on(table.userId),
    index('ix_workspace_members_ws_active').on(table.workspaceId, table.isActive)
  ]
);

// 4. Spaces (Teamspaces)
export const spaces = pgTable(
  'spaces',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    slug: varchar('slug', { length: 80 }).notNull(),
    icon: varchar('icon', { length: 32 }).notNull().default('folder'),
    isPrivate: boolean('is_private').notNull().default(false),
    position: varchar('position', { length: 128 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('uix_spaces_workspace_slug').on(table.workspaceId, table.slug),
    index('ix_spaces_workspace_pos').on(table.workspaceId, sql`${table.position} COLLATE "C"`)
  ]
);

// 4b. Space Members (3NF Private Teamspace Membership)
export const spaceMembers = pgTable(
  'space_members',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    addedByUserId: uuid('added_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({ columns: [table.spaceId, table.userId] }),
    index('ix_space_members_user_id').on(table.userId),
    index('ix_space_members_added_by_user_id').on(table.addedByUserId)
  ]
);

// 5. Pages (Hierarchical Documents & Task Backed Pages; generated search_tsv intentionally omitted from column map)
export const pages = pgTable(
  'pages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    parentPageId: uuid('parent_page_id').references((): AnyPgColumn => pages.id, { onDelete: 'set null' }),
    title: varchar('title', { length: 200 }).notNull().default('Untitled'),
    icon: varchar('icon', { length: 32 }),
    coverImage: varchar('cover_image', { length: 500 }),
    coverPosition: smallint('cover_position').notNull().default(50),
    fullWidth: boolean('full_width').notNull().default(false),
    smallText: boolean('small_text').notNull().default(false),
    fontFamily: varchar('font_family', { length: 16 }).notNull().default('sans'),
    position: varchar('position', { length: 128 }).notNull(),
    contentJson: jsonb('content_json').notNull().default({ type: 'doc', content: [{ type: 'paragraph' }] }),
    ydoc: bytea('ydoc'),
    plainText: text('plain_text').notNull().default(''),
    isLocked: boolean('is_locked').notNull().default(false),
    rowVersion: integer('row_version').notNull().default(1),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    updatedById: uuid('updated_by_id').references(() => users.id, { onDelete: 'set null' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_pages_space_parent_pos')
      .on(table.spaceId, table.parentPageId, sql`${table.position} COLLATE "C"`)
      .where(isNull(table.deletedAt)),
    index('ix_pages_workspace_deleted').on(table.workspaceId, table.deletedAt),
    index('ix_pages_parent_page_id').on(table.parentPageId),
    index('ix_pages_search_tsv').using('gin', sql`search_tsv`),
    index('ix_pages_space_id').on(table.spaceId),
    index('ix_pages_created_by_id').on(table.createdById),
    index('ix_pages_updated_by_id').on(table.updatedById),
    index('ix_pages_title_unaccent_trgm').using('gin', sql`public.immutable_unaccent(${table.title}) gin_trgm_ops`),
    index('ix_pages_plain_text_unaccent_trgm')
      .using('gin', sql`public.immutable_unaccent(${table.plainText}) gin_trgm_ops`)
      .where(isNull(table.deletedAt)),
    check('chk_pages_row_version_positive', sql`${table.rowVersion} >= 1`),
    check('chk_pages_cover_position_range', sql`${table.coverPosition} >= 0 AND ${table.coverPosition} <= 100`),
    check('chk_pages_font_family', sql`${table.fontFamily} IN ('sans', 'serif', 'mono')`)
  ]
);

// 6. Task Databases
export const taskDatabases = pgTable(
  'task_databases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    hostPageId: uuid('host_page_id').references(() => pages.id, { onDelete: 'set null' }),
    name: varchar('name', { length: 120 }).notNull(),
    icon: varchar('icon', { length: 32 }).notNull().default('kanban'),
    description: text('description').notNull().default(''),
    position: varchar('position', { length: 128 }).notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_task_databases_space_pos')
      .on(table.spaceId, sql`${table.position} COLLATE "C"`)
      .where(isNull(table.deletedAt)),
    index('ix_task_databases_workspace_id').on(table.workspaceId),
    index('ix_task_databases_host_page_id').on(table.hostPageId),
    index('ix_task_databases_space_id').on(table.spaceId),
    index('ix_task_databases_created_by_id').on(table.createdById),
    index('ix_task_databases_name_unaccent_trgm').using('gin', sql`public.immutable_unaccent(${table.name}) gin_trgm_ops`)
  ]
);

// 7. Database Properties
export const databaseProperties = pgTable(
  'database_properties',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    databaseId: uuid('database_id')
      .notNull()
      .references(() => taskDatabases.id, { onDelete: 'cascade' }),
    key: varchar('key', { length: 64 }).notNull(),
    name: varchar('name', { length: 80 }).notNull(),
    type: varchar('type', { length: 24 }).notNull(),
    configJson: jsonb('config_json').notNull().default({}),
    position: varchar('position', { length: 128 }).notNull(),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('uix_database_properties_db_key').on(table.databaseId, table.key),
    index('ix_database_properties_db_pos').on(table.databaseId, sql`${table.position} COLLATE "C"`)
  ]
);

// 8. Database Views
export const databaseViews = pgTable(
  'database_views',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    databaseId: uuid('database_id')
      .notNull()
      .references(() => taskDatabases.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    type: varchar('type', { length: 16 }).notNull(),
    groupByPropertyId: uuid('group_by_property_id').references(() => databaseProperties.id, { onDelete: 'set null' }),
    filtersJson: jsonb('filters_json').notNull().default([]),
    sortsJson: jsonb('sorts_json').notNull().default([]),
    visiblePropertyKeys: jsonb('visible_property_keys').notNull().default([]),
    configJson: jsonb('config_json').notNull().default({}),
    position: varchar('position', { length: 128 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_database_views_db_pos').on(table.databaseId, sql`${table.position} COLLATE "C"`),
    index('ix_database_views_group_prop').on(table.groupByPropertyId),
    check('chk_database_views_type', sql`${table.type} IN ('table', 'board', 'list', 'timeline', 'calendar', 'gallery')`)
  ]
);

// 9. Database Items (1-to-1 backed by a full Page for Side-Peek specs)
export const databaseItems = pgTable(
  'database_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    databaseId: uuid('database_id')
      .notNull()
      .references(() => taskDatabases.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id')
      .notNull()
      .unique()
      .references(() => pages.id, { onDelete: 'cascade' }),
    statusKey: varchar('status_key', { length: 40 }).notNull().default('todo'),
    priorityKey: varchar('priority_key', { length: 40 }).notNull().default('medium'),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    startDate: timestamp('start_date', { withTimezone: true }),
    dueDate: timestamp('due_date', { withTimezone: true }),
    position: varchar('position', { length: 128 }).notNull(),
    rowVersion: integer('row_version').notNull().default(1),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_database_items_db_status_pos')
      .on(table.databaseId, table.statusKey, sql`${table.position} COLLATE "C"`)
      .where(isNull(table.deletedAt)),
    index('ix_database_items_assignee_due')
      .on(table.assigneeId, table.dueDate)
      .where(isNull(table.deletedAt)),
    index('ix_database_items_db_dates')
      .on(table.databaseId, table.startDate, table.dueDate)
      .where(isNull(table.deletedAt)),
    index('ix_database_items_database_id').on(table.databaseId),
    index('ix_database_items_assignee_id').on(table.assigneeId),
    check('chk_database_items_row_version_positive', sql`${table.rowVersion} >= 1`),
    check(
      'chk_database_items_date_order',
      sql`${table.startDate} IS NULL OR ${table.dueDate} IS NULL OR ${table.startDate} <= ${table.dueDate}`
    )
  ]
);

// 10. Database Item Custom Property Values (3NF Normalized — zero column stuffing)
export const databaseItemValues = pgTable(
  'database_item_values',
  {
    itemId: uuid('item_id')
      .notNull()
      .references(() => databaseItems.id, { onDelete: 'cascade' }),
    propertyId: uuid('property_id')
      .notNull()
      .references(() => databaseProperties.id, { onDelete: 'cascade' }),
    valueText: text('value_text'),
    valueNumber: doublePrecision('value_number'),
    valueBool: boolean('value_bool'),
    valueDate: timestamp('value_date', { withTimezone: true }),
    valueJson: jsonb('value_json'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.propertyId] }),
    index('ix_database_item_values_prop_id').on(table.propertyId)
  ]
);

// 11. Comments
export const comments = pgTable(
  'comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    parentCommentId: uuid('parent_comment_id').references((): AnyPgColumn => comments.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    body: text('body').notNull(),
    isResolved: boolean('is_resolved').notNull().default(false),
    anchorId: varchar('anchor_id', { length: 64 }),
    anchorText: text('anchor_text'),
    anchorFrom: integer('anchor_from'),
    anchorTo: integer('anchor_to'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_comments_page_created').on(table.pageId, table.createdAt),
    index('ix_comments_parent_id').on(table.parentCommentId),
    index('ix_comments_author_id').on(table.authorId),
    index('ix_comments_page_anchor').on(table.pageId, table.anchorId).where(isNotNull(table.anchorId)),
    check('chk_comments_anchor_from_nonneg', sql`${table.anchorFrom} IS NULL OR ${table.anchorFrom} >= 0`),
    check(
      'chk_comments_anchor_to_gte_from',
      sql`(${table.anchorFrom} IS NULL AND ${table.anchorTo} IS NULL) OR (${table.anchorFrom} IS NOT NULL AND ${table.anchorTo} IS NOT NULL AND ${table.anchorTo} >= ${table.anchorFrom})`
    )
  ]
);

// 12. Agent API Keys (For Antigravity Task & Doc Pushing)
export const agentApiKeys = pgTable(
  'agent_api_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    keyPrefix: varchar('key_prefix', { length: 16 }).notNull(),
    keyHash: varchar('key_hash', { length: 64 }).notNull().unique(),
    scopes: jsonb('scopes').notNull().$type<string[]>(),
    createdById: uuid('created_by_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_agent_api_keys_workspace_id').on(table.workspaceId),
    index('ix_agent_api_keys_created_by_id').on(table.createdById),
    index('ix_agent_api_keys_key_prefix').on(table.keyPrefix)
  ]
);

// 13. Agent Idempotency Records (Prevents duplicate tasks on retry)
export const agentIdempotencyRecords = pgTable(
  'agent_idempotency_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    apiKeyId: uuid('api_key_id')
      .notNull()
      .references(() => agentApiKeys.id, { onDelete: 'cascade' }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    statusCode: integer('status_code').notNull(),
    responseJson: jsonb('response_json').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true })
      .notNull()
      .default(sql`NOW() + INTERVAL '7 days'`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('uix_agent_idem_key').on(table.apiKeyId, table.idempotencyKey),
    index('ix_agent_idempotency_records_expires_at').on(table.expiresAt)
  ]
);

// 14. Workspace Templates (3NF Custom Reusable Page & Task Templates)
export const templates = pgTable(
  'templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 16 }).notNull(),
    category: varchar('category', { length: 40 }).notNull().default('general'),
    name: varchar('name', { length: 120 }).notNull(),
    description: varchar('description', { length: 300 }).notNull().default(''),
    icon: varchar('icon', { length: 32 }).notNull().default('file-text'),
    defaultTitle: varchar('default_title', { length: 200 }).notNull().default('Untitled'),
    markdown: text('markdown').notNull().default(''),
    defaultStatusKey: varchar('default_status_key', { length: 40 }),
    defaultPriorityKey: varchar('default_priority_key', { length: 40 }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_templates_workspace_kind').on(table.workspaceId, table.kind, table.category),
    index('ix_templates_created_by_id').on(table.createdById),
    check('chk_templates_kind', sql`${table.kind} IN ('page', 'task')`),
    check(
      'chk_templates_category',
      sql`${table.category} IN ('engineering', 'product', 'meetings', 'operations', 'general')`
    )
  ]
);

// 15. User Favorites (3NF Starred Pages & Databases per User/Workspace)
export const userFavorites = pgTable(
  'user_favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    targetType: varchar('target_type', { length: 16 }).notNull(),
    targetId: uuid('target_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.workspaceId, table.targetType, table.targetId] }),
    index('ix_user_favorites_ws_user').on(table.workspaceId, table.userId, sql`${table.createdAt} DESC`),
    check('chk_user_favorites_target_type', sql`${table.targetType} IN ('page', 'database')`)
  ]
);

// 16. Uploads (Workspace-scoped binary image uploads, max 5 MiB)
export const uploads = pgTable(
  'uploads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    uploadedById: uuid('uploaded_by_id').references(() => users.id, { onDelete: 'set null' }),
    filename: varchar('filename', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 64 }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    data: bytea('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_uploads_workspace_id').on(table.workspaceId, sql`${table.createdAt} DESC`),
    index('ix_uploads_uploaded_by_id').on(table.uploadedById),
    check('chk_uploads_mime_type', sql`${table.mimeType} IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')`),
    check('chk_uploads_size_bytes', sql`${table.sizeBytes} > 0 AND ${table.sizeBytes} <= 5242880`)
  ]
);

// 17. Notifications (Inbox)
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    recipientUserId: uuid('recipient_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    type: varchar('type', { length: 32 }).notNull(),
    title: varchar('title', { length: 300 }).notNull(),
    body: text('body').notNull().default(''),
    pageId: uuid('page_id').references(() => pages.id, { onDelete: 'cascade' }),
    databaseId: uuid('database_id').references(() => taskDatabases.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id').references(() => databaseItems.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id').references(() => comments.id, { onDelete: 'cascade' }),
    dedupeKey: varchar('dedupe_key', { length: 200 }),
    isRead: boolean('is_read').notNull().default(false),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('uix_notifications_dedupe')
      .on(table.recipientUserId, table.dedupeKey)
      .where(isNotNull(table.dedupeKey)),
    index('ix_notifications_recipient_unread').on(
      table.workspaceId,
      table.recipientUserId,
      table.isRead,
      sql`${table.createdAt} DESC`
    ),
    index('ix_notifications_recipient_user_id').on(table.recipientUserId),
    index('ix_notifications_actor_user_id').on(table.actorUserId),
    index('ix_notifications_page_id').on(table.pageId),
    index('ix_notifications_database_id').on(table.databaseId),
    index('ix_notifications_item_id').on(table.itemId),
    index('ix_notifications_comment_id').on(table.commentId),
    check('chk_notifications_type', sql`${table.type} IN ('mention', 'task_assigned', 'comment_reply', 'due_soon')`)
  ]
);

// 18. Activity Logs (Page, Database Item, Comment timeline)
export const activityLogs = pgTable(
  'activity_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    entityType: varchar('entity_type', { length: 24 }).notNull(),
    pageId: uuid('page_id').references(() => pages.id, { onDelete: 'cascade' }),
    databaseId: uuid('database_id').references(() => taskDatabases.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id').references(() => databaseItems.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 48 }).notNull(),
    summary: text('summary').notNull(),
    detailsJson: jsonb('details_json').notNull().default({}).$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ix_activity_logs_page_created')
      .on(table.pageId, sql`${table.createdAt} DESC`)
      .where(isNotNull(table.pageId)),
    index('ix_activity_logs_item_created')
      .on(table.itemId, sql`${table.createdAt} DESC`)
      .where(isNotNull(table.itemId)),
    index('ix_activity_logs_workspace_created').on(table.workspaceId, sql`${table.createdAt} DESC`),
    index('ix_activity_logs_actor_user_id').on(table.actorUserId),
    index('ix_activity_logs_database_id').on(table.databaseId),
    check('chk_activity_logs_entity_type', sql`${table.entityType} IN ('page', 'database_item', 'comment')`)
  ]
);

// 19. Page Versions (Snapshot History & Restore)
export const pageVersions = pgTable(
  'page_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    contentJson: jsonb('content_json').notNull(),
    contentMarkdown: text('content_markdown').notNull().default(''),
    snapshotReason: varchar('snapshot_reason', { length: 24 }).notNull().default('auto'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('uix_page_versions_page_num').on(table.pageId, table.versionNumber),
    index('ix_page_versions_page_created').on(table.pageId, sql`${table.createdAt} DESC`),
    index('ix_page_versions_workspace_id').on(table.workspaceId),
    index('ix_page_versions_created_by_id').on(table.createdById),
    check('chk_page_versions_num_positive', sql`${table.versionNumber} > 0`),
    check('chk_page_versions_reason', sql`${table.snapshotReason} IN ('manual', 'auto', 'pre_restore')`)
  ]
);


