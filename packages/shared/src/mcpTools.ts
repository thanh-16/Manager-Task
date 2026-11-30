import { z } from 'zod';
import type { AgentScope } from './schemas.js';

export type McpRequiredScope = AgentScope | 'any_read';

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: TeamDeskMcpToolName;
  description: string;
  requiredScope: McpRequiredScope;
  annotations: McpToolAnnotations;
  inputSchema: {
    type: 'object';
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export const TEAMDESK_MCP_TOOL_NAMES = [
  'teamdesk_list_spaces',
  'teamdesk_list_databases',
  'teamdesk_list_tasks',
  'teamdesk_create_task',
  'teamdesk_update_task',
  'teamdesk_list_pages',
  'teamdesk_get_page',
  'teamdesk_create_page',
  'teamdesk_update_page',
  'teamdesk_add_comment',
  'teamdesk_list_templates'
] as const;

export type TeamDeskMcpToolName = (typeof TEAMDESK_MCP_TOOL_NAMES)[number];

const OptionalIsoDateSchema = z.string().datetime().nullable().optional();

export const McpToolInputSchemas = {
  teamdesk_list_spaces: z.object({}).strict(),
  teamdesk_list_databases: z.object({}).strict(),
  teamdesk_list_tasks: z
    .object({
      databaseId: z.string().uuid().optional(),
      status: z.string().trim().min(1).max(40).optional(),
      priority: z.string().trim().min(1).max(40).optional(),
      q: z.string().trim().max(200).optional(),
      limit: z.number().int().min(1).max(100).optional()
    })
    .strict(),
  teamdesk_create_task: z
    .object({
      databaseId: z.string().uuid(),
      title: z.string().trim().min(1).max(200),
      statusKey: z.string().trim().min(1).max(40).optional(),
      priorityKey: z.string().trim().min(1).max(40).optional(),
      assigneeEmail: z.string().trim().email().nullable().optional(),
      startDate: OptionalIsoDateSchema,
      dueDate: OptionalIsoDateSchema,
      markdown: z.string().max(200_000).optional(),
      idempotencyKey: z.string().trim().min(1).max(128).optional()
    })
    .strict(),
  teamdesk_update_task: z
    .object({
      taskId: z.string().uuid(),
      title: z.string().trim().min(1).max(200).optional(),
      statusKey: z.string().trim().min(1).max(40).optional(),
      priorityKey: z.string().trim().min(1).max(40).optional(),
      assigneeEmail: z.string().trim().email().nullable().optional(),
      startDate: OptionalIsoDateSchema,
      dueDate: OptionalIsoDateSchema,
      appendMarkdown: z.string().max(100_000).optional(),
      replaceMarkdown: z.string().max(200_000).optional(),
      idempotencyKey: z.string().trim().min(1).max(128).optional()
    })
    .strict(),
  teamdesk_list_pages: z
    .object({
      spaceId: z.string().uuid().optional(),
      q: z.string().trim().max(200).optional(),
      limit: z.number().int().min(1).max(100).optional()
    })
    .strict(),
  teamdesk_get_page: z
    .object({
      pageId: z.string().uuid()
    })
    .strict(),
  teamdesk_create_page: z
    .object({
      spaceId: z.string().uuid(),
      parentPageId: z.string().uuid().nullable().optional(),
      title: z.string().trim().min(1).max(200),
      icon: z.string().trim().max(32).nullable().optional(),
      markdown: z.string().max(200_000).optional(),
      idempotencyKey: z.string().trim().min(1).max(128).optional()
    })
    .strict(),
  teamdesk_update_page: z
    .object({
      pageId: z.string().uuid(),
      title: z.string().trim().min(1).max(200).optional(),
      icon: z.string().trim().min(1).max(32).nullable().optional(),
      appendMarkdown: z.string().max(100_000).optional(),
      replaceMarkdown: z.string().max(200_000).optional(),
      idempotencyKey: z.string().trim().min(1).max(128).optional()
    })
    .strict(),
  teamdesk_add_comment: z
    .object({
      pageId: z.string().uuid(),
      body: z.string().trim().min(1).max(5000),
      parentCommentId: z.string().uuid().nullable().optional(),
      idempotencyKey: z.string().trim().min(1).max(128).optional()
    })
    .strict(),
  teamdesk_list_templates: z
    .object({
      kind: z.enum(['page', 'task']).optional()
    })
    .strict()
} as const;

export const TEAMDESK_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'teamdesk_list_spaces',
    description: 'List accessible TeamDesk spaces (teamspaces) in the current workspace.',
    requiredScope: 'pages:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_list_databases',
    description: 'List accessible TeamDesk task databases (Kanban/Table/List/Timeline boards) with their space IDs and schema.',
    requiredScope: 'tasks:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_list_tasks',
    description: 'Query tasks in TeamDesk by databaseId, status, priority, or keyword search.',
    requiredScope: 'tasks:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        databaseId: { type: 'string', description: 'Optional Task Database UUID to filter by.' },
        status: { type: 'string', description: 'Optional status key (e.g. backlog, todo, in_progress, review, done).' },
        priority: { type: 'string', description: 'Optional priority key (e.g. low, medium, high, urgent).' },
        q: { type: 'string', description: 'Optional keyword search on task title.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max tasks to return (default 50).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_create_task',
    description:
      'Create a new Task card (with optional Markdown specification, startDate, dueDate, and idempotencyKey) in a TeamDesk database and broadcast realtime updates.',
    requiredScope: 'tasks:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        databaseId: { type: 'string', description: 'Target Task Database UUID (discover via teamdesk_list_databases).' },
        title: { type: 'string', description: 'Task title (1-200 chars).' },
        statusKey: { type: 'string', description: 'Status column key (default: todo).' },
        priorityKey: { type: 'string', description: 'Priority key (default: medium).' },
        assigneeEmail: { type: ['string', 'null'], description: 'Active workspace member email or null.' },
        startDate: { type: ['string', 'null'], description: 'Optional ISO-8601 UTC start timestamp for Timeline view.' },
        dueDate: { type: ['string', 'null'], description: 'Optional ISO-8601 UTC due timestamp (must be >= startDate).' },
        markdown: { type: 'string', description: 'Optional Markdown specification body for the task page.' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key to prevent duplicate tasks on retry.' }
      },
      required: ['databaseId', 'title'],
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_update_task',
    description:
      'Update an existing TeamDesk task status, priority, assignee, Timeline dates (startDate/dueDate), or append/replace Markdown notes.',
    requiredScope: 'tasks:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task item UUID.' },
        title: { type: 'string', description: 'Updated task title.' },
        statusKey: { type: 'string', description: 'Updated status key.' },
        priorityKey: { type: 'string', description: 'Updated priority key.' },
        assigneeEmail: { type: ['string', 'null'], description: 'Updated assignee email or null to unassign.' },
        startDate: { type: ['string', 'null'], description: 'Updated ISO-8601 UTC start date or null.' },
        dueDate: { type: ['string', 'null'], description: 'Updated ISO-8601 UTC due date or null.' },
        appendMarkdown: { type: 'string', description: 'Markdown section to append to the task document.' },
        replaceMarkdown: { type: 'string', description: 'Full Markdown document replacing the task body.' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key for safe retries.' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_list_pages',
    description: 'List or search TeamDesk documentation pages by spaceId or keyword.',
    requiredScope: 'pages:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: 'Optional Space UUID to filter pages.' },
        q: { type: 'string', description: 'Optional keyword search (supports Vietnamese accent-insensitive matching).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max pages to return (default 50).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_get_page',
    description: 'Fetch a single TeamDesk page by pageId, returning its metadata and Markdown content.',
    requiredScope: 'pages:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string', description: 'Page UUID.' }
      },
      required: ['pageId'],
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_create_page',
    description: 'Create a new hierarchical TeamDesk documentation page from Markdown.',
    requiredScope: 'pages:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: 'Target Space UUID.' },
        parentPageId: { type: ['string', 'null'], description: 'Optional parent page UUID for nesting.' },
        title: { type: 'string', description: 'Page title.' },
        icon: { type: ['string', 'null'], description: 'Optional icon slug (e.g. file-text, code, book-open, rocket).' },
        markdown: { type: 'string', description: 'Markdown body content.' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key for safe retries.' }
      },
      required: ['spaceId', 'title'],
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_update_page',
    description: 'Update an unlocked TeamDesk page title, icon, or append/replace its Markdown body.',
    requiredScope: 'pages:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string', description: 'Target Page UUID.' },
        title: { type: 'string', description: 'Updated page title.' },
        icon: { type: ['string', 'null'], description: 'Updated icon slug or null.' },
        appendMarkdown: { type: 'string', description: 'Markdown content to append.' },
        replaceMarkdown: { type: 'string', description: 'Markdown content replacing the page body.' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key for safe retries.' }
      },
      required: ['pageId'],
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_add_comment',
    description: 'Add a review comment (or reply) to a TeamDesk page or task page.',
    requiredScope: 'comments:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string', description: 'Target Page or Task Page UUID.' },
        body: { type: 'string', description: 'Comment text (1-5000 chars).' },
        parentCommentId: { type: ['string', 'null'], description: 'Optional parent comment UUID for threaded replies.' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key for safe retries.' }
      },
      required: ['pageId', 'body'],
      additionalProperties: false
    }
  },
  {
    name: 'teamdesk_list_templates',
    description: 'List built-in and workspace custom page/task templates (Sprint Spec, Meeting Notes, Bug Report, RFC, etc.).',
    requiredScope: 'any_read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['page', 'task'], description: 'Optional filter: page or task templates.' }
      },
      additionalProperties: false
    }
  }
];
