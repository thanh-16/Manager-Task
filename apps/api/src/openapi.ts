const PROBLEM_REF = {
  content: {
    'application/problem+json': {
      schema: { $ref: '#/components/schemas/ProblemDetails' }
    }
  }
};

function errResp(description: string) {
  return { description, ...PROBLEM_REF };
}

function uuidPathParam(name: string, description: string) {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: { type: 'string', format: 'uuid' }
  };
}

function jsonReqBody(schema: Record<string, unknown>, required = true) {
  return {
    required,
    content: {
      'application/json': { schema }
    }
  };
}

export function buildOpenApiSpec(serverUrl?: string) {
  const userAuth = [{ bearerAuth: [] }, { cookieAuth: [] }];
  const agentAuth = [{ agentApiKey: [] }];
  const idempotencyHeaderParam = {
    name: 'Idempotency-Key',
    in: 'header',
    required: false,
    description: 'Optional idempotency key (max 128 chars) for safe retries',
    schema: { type: 'string', maxLength: 128 }
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'TeamDesk Internal Workspace API',
      version: '1.0.0',
      description:
        'Clean-room internal Notion-style workspace REST API with hierarchical pages, task databases (Table/Kanban/List), PostgreSQL Full-Text Search, WebSocket realtime, and scoped Antigravity Agent Push API.'
    },
    servers: serverUrl
      ? [{ url: serverUrl, description: 'Current API Server' }]
      : [
          { url: 'http://127.0.0.1:4000', description: 'Local Development Server (IPv4)' },
          { url: 'http://localhost:4000', description: 'Local Development Server' }
        ],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        cookieAuth: { type: 'apiKey', in: 'cookie', name: 'teamdesk_token' },
        agentApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' }
      },
      schemas: {
        ProblemDetails: {
          type: 'object',
          required: ['type', 'title', 'status', 'detail', 'errorCode', 'traceId'],
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            errorCode: { type: 'string' },
            traceId: { type: 'string' },
            errors: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }
          }
        },
        TipTapDoc: {
          type: 'object',
          required: ['type'],
          properties: {
            type: { type: 'string', enum: ['doc'] },
            content: {
              type: 'array',
              items: { type: 'object', additionalProperties: true },
              default: []
            }
          }
        },
        CustomValuesMap: {
          type: 'object',
          additionalProperties: {
            oneOf: [
              { type: 'string', maxLength: 5000 },
              { type: 'number' },
              { type: 'boolean' },
              { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 100 } },
              { type: 'null' }
            ]
          }
        },
        DatabaseViewFilter: {
          type: 'object',
          required: ['propertyKey', 'operator'],
          properties: {
            propertyKey: { type: 'string', minLength: 1, maxLength: 64 },
            operator: {
              type: 'string',
              enum: ['eq', 'neq', 'contains', 'in', 'is_empty', 'is_not_empty', 'gt', 'lt']
            },
            value: {
              oneOf: [
                { type: 'string', maxLength: 500 },
                { type: 'number' },
                { type: 'boolean' },
                {
                  type: 'array',
                  maxItems: 50,
                  items: {
                    oneOf: [{ type: 'string', maxLength: 100 }, { type: 'number' }, { type: 'boolean' }]
                  }
                },
                { type: 'null' }
              ]
            }
          }
        },
        DatabaseViewSort: {
          type: 'object',
          required: ['propertyKey'],
          properties: {
            propertyKey: { type: 'string', minLength: 1, maxLength: 64 },
            direction: { type: 'string', enum: ['asc', 'desc'], default: 'asc' }
          }
        },
        DatabaseViewConfig: {
          type: 'object',
          properties: {
            columnWidths: {
              type: 'object',
              maxProperties: 60,
              additionalProperties: { type: 'integer', minimum: 60, maximum: 1200 }
            },
            columnCalculations: {
              type: 'object',
              maxProperties: 60,
              additionalProperties: {
                type: 'string',
                enum: [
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
                ]
              }
            },
            collapsedGroups: {
              type: 'array',
              maxItems: 100,
              items: { type: 'string', minLength: 1, maxLength: 64 }
            },
            hideEmptyGroups: { type: 'boolean' },
            calendarMode: { type: 'string', enum: ['month', 'week'] },
            galleryCover: { type: 'string', enum: ['none', 'content', 'cover'] },
            timelineShowTable: { type: 'boolean' }
          }
        }
      }
    },
    paths: {
      '/health': {
        get: {
          summary: 'Healthcheck (verifies PostgreSQL connectivity)',
          responses: {
            '200': { description: 'Healthy' },
            '503': errResp('Database unavailable')
          }
        }
      },
      '/api/v1/auth/login': {
        post: {
          summary: 'Authenticate internal team member with optional workspaceSlug',
          requestBody: jsonReqBody({
            type: 'object',
            required: ['email', 'password'],
            properties: {
              email: { type: 'string', format: 'email', maxLength: 255 },
              password: { type: 'string', minLength: 6, maxLength: 128 },
              workspaceSlug: { type: 'string', minLength: 1, maxLength: 80 }
            }
          }),
          responses: {
            '200': { description: 'Authenticated session + HttpOnly cookie' },
            '400': errResp('Invalid JSON'),
            '401': errResp('Invalid credentials'),
            '403': errResp('Account deactivated in workspace'),
            '404': errResp('Workspace not found'),
            '413': errResp('Payload too large'),
            '422': errResp('Validation failed'),
            '429': errResp('Rate limited')
          }
        }
      },
      '/api/v1/auth/logout': {
        post: {
          summary: 'Revoke active JWT tokens (increments token_version) and clear session cookie',
          responses: {
            '200': { description: 'Logged out' },
            '403': errResp('CSRF forbidden')
          }
        }
      },
      '/api/v1/auth/session': {
        get: {
          summary: 'Silent session bootstrap check',
          responses: { '200': { description: 'Authenticated boolean + session or null' } }
        }
      },
      '/api/v1/auth/me': {
        get: {
          summary: 'Get current user & workspace membership',
          security: userAuth,
          responses: { '200': { description: 'Current identity' }, '401': errResp('Unauthorized') }
        },
        patch: {
          summary: 'Update current user profile (displayName)',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['displayName'],
            properties: { displayName: { type: 'string', minLength: 2, maxLength: 100 } }
          }),
          responses: {
            '200': { description: 'Updated profile' },
            '401': errResp('Unauthorized'),
            '403': errResp('CSRF forbidden'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/auth/password': {
        patch: {
          summary: 'Change current user password and rotate token_version',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['currentPassword', 'newPassword'],
            properties: {
              currentPassword: { type: 'string', minLength: 1, maxLength: 128 },
              newPassword: { type: 'string', minLength: 8, maxLength: 128 }
            }
          }),
          responses: {
            '200': { description: 'Password updated & fresh token issued' },
            '401': errResp('Invalid current password or unauthorized'),
            '403': errResp('CSRF forbidden'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/auth/workspaces': {
        get: {
          summary: 'List all workspaces the authenticated user belongs to',
          security: userAuth,
          responses: { '200': { description: 'Workspaces list' }, '401': errResp('Unauthorized') }
        }
      },
      '/api/v1/auth/switch-workspace': {
        post: {
          summary: 'Switch active workspace context and issue fresh session token',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              workspaceId: { type: 'string', format: 'uuid' },
              workspaceSlug: { type: 'string', minLength: 1, maxLength: 80 }
            }
          }),
          responses: {
            '200': { description: 'Switched workspace session' },
            '401': errResp('Unauthorized'),
            '403': errResp('CSRF forbidden or membership deactivated'),
            '404': errResp('Workspace not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/members': {
        get: {
          summary: 'List workspace members',
          security: userAuth,
          responses: { '200': { description: 'Members list' }, '401': errResp('Unauthorized') }
        },
        post: {
          summary: 'Add existing user or create new internal team member (Admin only)',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['email'],
            properties: {
              email: { type: 'string', format: 'email', maxLength: 255 },
              password: { type: 'string', minLength: 8, maxLength: 128 },
              displayName: { type: 'string', minLength: 2, maxLength: 100 },
              role: { type: 'string', enum: ['admin', 'member', 'viewer'], default: 'member' }
            }
          }),
          responses: {
            '201': { description: 'Member added or created' },
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '409': errResp('Member already exists'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/members/{userId}': {
        patch: {
          summary: 'Update workspace member role and/or isActive status (Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('userId', 'Target member user ID')],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              role: { type: 'string', enum: ['admin', 'member', 'viewer'] },
              isActive: { type: 'boolean' }
            }
          }),
          responses: {
            '200': { description: 'Member updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Member not found'),
            '409': errResp('Self-deactivation or last-admin conflict'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/members/{userId}/role': {
        patch: {
          summary: 'Update workspace member role (Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('userId', 'Target member user ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['role'],
            properties: { role: { type: 'string', enum: ['admin', 'member', 'viewer'] } }
          }),
          responses: {
            '200': { description: 'Role updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Member not found'),
            '409': errResp('Last admin protected'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/members/{userId}/reset-password': {
        post: {
          summary: 'Reset workspace member password and revoke active tokens (Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('userId', 'Target member user ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['newPassword'],
            properties: { newPassword: { type: 'string', minLength: 8, maxLength: 128 } }
          }),
          responses: {
            '200': { description: 'Password reset and sessions revoked' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Member not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/workspace': {
        patch: {
          summary: 'Update workspace metadata (Admin only)',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string', minLength: 1, maxLength: 120 } }
          }),
          responses: {
            '200': { description: 'Workspace updated' },
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/spaces': {
        get: {
          summary: 'List accessible workspace spaces (respects private space membership)',
          security: userAuth,
          responses: { '200': { description: 'Spaces list' }, '401': errResp('Unauthorized') }
        },
        post: {
          summary: 'Create a new public or private space',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              icon: { type: 'string', minLength: 1, maxLength: 32, default: 'folder' },
              isPrivate: { type: 'boolean', default: false },
              memberUserIds: { type: 'array', maxItems: 100, items: { type: 'string', format: 'uuid' } }
            }
          }),
          responses: {
            '201': { description: 'Space created' },
            '400': errResp('Invalid JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/spaces/{spaceId}': {
        patch: {
          summary: 'Update space name, icon, privacy, or private member list',
          security: userAuth,
          parameters: [uuidPathParam('spaceId', 'Space ID')],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              icon: { type: 'string', minLength: 1, maxLength: 32 },
              isPrivate: { type: 'boolean' },
              memberUserIds: { type: 'array', maxItems: 100, items: { type: 'string', format: 'uuid' } }
            }
          }),
          responses: {
            '200': { description: 'Space updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space denied'),
            '404': errResp('Space not found'),
            '422': errResp('Validation failed')
          }
        },
        delete: {
          summary: 'Delete space and cascade contents (Admin only, blocked if any active page is locked)',
          security: userAuth,
          parameters: [uuidPathParam('spaceId', 'Space ID')],
          responses: {
            '200': { description: 'Space deleted' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or locked page inside space'),
            '404': errResp('Space not found')
          }
        }
      },
      '/api/v1/spaces/{spaceId}/tree': {
        get: {
          summary: 'Get ordered sidebar hierarchy (pages, databases, and private space member IDs)',
          security: userAuth,
          parameters: [uuidPathParam('spaceId', 'Space ID')],
          responses: {
            '200': { description: 'Space tree' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Space not found')
          }
        }
      },
      '/api/v1/pages': {
        post: {
          summary: 'Create a document page (TipTap JSON or Markdown)',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['spaceId'],
            properties: {
              spaceId: { type: 'string', format: 'uuid' },
              parentPageId: { type: ['string', 'null'], format: 'uuid' },
              title: { type: 'string', minLength: 1, maxLength: 200, default: 'Untitled' },
              icon: { type: ['string', 'null'], maxLength: 32 },
              coverImage: { type: ['string', 'null'], maxLength: 500 },
              coverPosition: { type: 'integer', minimum: 0, maximum: 100 },
              fullWidth: { type: 'boolean' },
              smallText: { type: 'boolean' },
              fontFamily: { type: 'string', enum: ['sans', 'serif', 'mono'] },
              contentJson: { $ref: '#/components/schemas/TipTapDoc' },
              markdown: { type: 'string', maxLength: 200000 }
            }
          }),
          responses: {
            '201': { description: 'Page created' },
            '400': errResp('Invalid JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space denied'),
            '404': errResp('Space or parent page not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/pages/{pageId}': {
        get: {
          summary: 'Read page with breadcrumbs, child pages, linked task item, and hostedDatabases',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          responses: {
            '200': { description: 'Page detail' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Page not found')
          }
        },
        patch: {
          summary: 'Update page content/title with Optimistic Concurrency (rowVersion) and Lock guard',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['rowVersion'],
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              icon: { type: ['string', 'null'], maxLength: 32 },
              coverImage: { type: ['string', 'null'], maxLength: 500 },
              coverPosition: { type: 'integer', minimum: 0, maximum: 100 },
              fullWidth: { type: 'boolean' },
              smallText: { type: 'boolean' },
              fontFamily: { type: 'string', enum: ['sans', 'serif', 'mono'] },
              contentJson: { $ref: '#/components/schemas/TipTapDoc' },
              rowVersion: { type: 'integer', minimum: 1 },
              yjsSnapshot: { type: 'boolean' },
              yjsEpoch: { type: 'integer', minimum: 1 }
            }
          }),
          responses: {
            '200': { description: 'Updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Page locked or forbidden'),
            '404': errResp('Page not found'),
            '409': errResp('Version conflict'),
            '422': errResp('Validation failed')
          }
        },
        delete: {
          summary: 'Cascade soft-delete page subtree (and linked tasks) to trash; aborts if any descendant is locked',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          responses: {
            '200': { description: 'Moved to trash' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Page/descendant locked or forbidden'),
            '404': errResp('Page not found')
          }
        }
      },
      '/api/v1/pages/{pageId}/duplicate': {
        post: {
          summary: 'Duplicate an active page with its content under the same parent/space',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Source Page ID')],
          responses: {
            '201': { description: 'Page duplicated' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space denied'),
            '404': errResp('Page not found')
          }
        }
      },
      '/api/v1/pages/{pageId}/move': {
        post: {
          summary: 'Move page in tree (Fractional Indexing + Anti-Cycle validation)',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['parentPageId'],
            properties: {
              spaceId: { type: 'string', format: 'uuid' },
              parentPageId: { type: ['string', 'null'], format: 'uuid' },
              beforePageId: { type: ['string', 'null'], format: 'uuid' },
              afterPageId: { type: ['string', 'null'], format: 'uuid' }
            }
          }),
          responses: {
            '200': { description: 'Moved' },
            '400': errResp('Cycle detected or invalid bounds'),
            '401': errResp('Unauthorized'),
            '403': errResp('Locked or forbidden'),
            '404': errResp('Page or sibling not found'),
            '409': errResp('Move conflict, retry exhausted'),
            '422': errResp('Task backing page cannot be moved in page tree')
          }
        }
      },
      '/api/v1/pages/{pageId}/lock': {
        post: {
          summary: 'Toggle page immutability lock',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['isLocked'],
            properties: {
              isLocked: { type: 'boolean' }
            }
          }),
          responses: {
            '200': { description: 'Lock updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Page not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/trash': {
        get: {
          summary: 'List soft-deleted pages and tasks in accessible spaces',
          security: userAuth,
          responses: { '200': { description: 'Trash list' }, '401': errResp('Unauthorized') }
        },
        delete: {
          summary: 'Empty trash (permanently delete unlocked trashed pages/databases, Admin only)',
          security: userAuth,
          parameters: [{ name: 'spaceId', in: 'query', schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '200': { description: 'Trash emptied' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Space not found')
          }
        }
      },
      '/api/v1/pages/{pageId}/restore': {
        post: {
          summary: 'Restore page/task from trash',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          responses: {
            '200': { description: 'Restored' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Page not found'),
            '409': errResp('Parent database is in trash')
          }
        }
      },
      '/api/v1/pages/{pageId}/permanent': {
        delete: {
          summary: 'Permanently delete a trashed page (Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          responses: {
            '200': { description: 'Deleted permanently' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or locked'),
            '404': errResp('Trash item not found')
          }
        }
      },
      '/api/v1/favorites': {
        get: {
          summary: 'List active starred pages and databases accessible to the authenticated user',
          security: userAuth,
          responses: {
            '200': { description: 'User favorites list' },
            '401': errResp('Unauthorized')
          }
        },
        post: {
          summary: 'Star a page or task database for the authenticated user (idempotent)',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['targetType', 'targetId'],
            properties: {
              targetType: { type: 'string', enum: ['page', 'database'] },
              targetId: { type: 'string', format: 'uuid' }
            }
          }),
          responses: {
            '200': { description: 'Favorite saved' },
            '400': errResp('Invalid JSON body'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Target page or database not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/favorites/{targetType}/{targetId}': {
        delete: {
          summary: 'Remove a starred page or task database (idempotent)',
          security: userAuth,
          parameters: [
            {
              name: 'targetType',
              in: 'path',
              required: true,
              description: 'Target kind (page or database)',
              schema: { type: 'string', enum: ['page', 'database'] }
            },
            uuidPathParam('targetId', 'Page or database ID')
          ],
          responses: {
            '200': { description: 'Favorite removed' },
            '400': errResp('Invalid targetType or UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('CSRF origin denied')
          }
        }
      },
      '/api/v1/uploads': {
        post: {
          summary: 'Upload an image (PNG, JPEG, GIF, WebP, max 5 MiB) scoped to the active workspace',
          security: userAuth,
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: { type: 'string', format: 'binary' }
                  }
                }
              }
            }
          },
          responses: {
            '201': { description: 'Image uploaded' },
            '400': errResp('Invalid multipart payload, empty file, or unsupported file type'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden (viewer role or CSRF origin denied)'),
            '413': errResp('Image exceeds 5 MiB maximum size limit')
          }
        }
      },
      '/api/v1/uploads/{uploadId}': {
        get: {
          summary: 'Fetch uploaded image binary (workspace-scoped, nosniff)',
          security: userAuth,
          parameters: [uuidPathParam('uploadId', 'Upload ID')],
          responses: {
            '200': {
              description: 'Raw image bytes',
              content: {
                'image/png': { schema: { type: 'string', format: 'binary' } },
                'image/jpeg': { schema: { type: 'string', format: 'binary' } },
                'image/gif': { schema: { type: 'string', format: 'binary' } },
                'image/webp': { schema: { type: 'string', format: 'binary' } }
              }
            },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '404': errResp('Upload not found in active workspace')
          }
        }
      },
      '/api/v1/databases': {
        get: {
          summary: 'List task databases in accessible spaces',
          security: userAuth,
          responses: { '200': { description: 'Databases list' }, '401': errResp('Unauthorized') }
        },
        post: {
          summary: 'Create task database with default Status/Priority/Assignee/DueDate properties and Board/Table/List views',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['spaceId', 'name'],
            properties: {
              spaceId: { type: 'string', format: 'uuid' },
              hostPageId: { type: ['string', 'null'], format: 'uuid' },
              name: { type: 'string', minLength: 1, maxLength: 120 },
              icon: { type: 'string', maxLength: 32, default: 'kanban' },
              description: { type: 'string', maxLength: 500, default: '' }
            }
          }),
          responses: {
            '201': { description: 'Database created' },
            '400': errResp('Invalid JSON body'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Space or hostPage not found'),
            '422': errResp('Validation failed or hostPage is a task item page')
          }
        }
      },
      '/api/v1/databases/{databaseId}': {
        get: {
          summary: 'Query database properties, views, and paginated/filtered/sorted items',
          security: userAuth,
          parameters: [
            uuidPathParam('databaseId', 'Database ID'),
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'statusKey', in: 'query', schema: { type: 'string' } },
            { name: 'priority', in: 'query', schema: { type: 'string' } },
            { name: 'priorityKey', in: 'query', schema: { type: 'string' } },
            { name: 'assigneeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            {
              name: 'sortBy',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['position', 'title', 'startDate', 'dueDate', 'updatedAt', 'priority'],
                default: 'position'
              }
            },
            { name: 'sortDir', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'], default: 'asc' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
            { name: 'cursor', in: 'query', schema: { type: 'string' } },
            {
              name: 'filters',
              in: 'query',
              description: 'JSON-encoded DatabaseViewFilter[] (max 20 rules)',
              schema: { type: 'string' }
            },
            {
              name: 'sorts',
              in: 'query',
              description: 'JSON-encoded DatabaseViewSort[] (max 10 rules)',
              schema: { type: 'string' }
            },
            {
              name: 'viewId',
              in: 'query',
              description: 'Optional saved view ID; applies saved view filters/sorts when filters/sorts params are omitted',
              schema: { type: 'string', format: 'uuid' }
            }
          ],
          responses: {
            '200': { description: 'Database payload with pagination and customValues' },
            '400': errResp('Invalid UUID, filters, sorts, sort parameter, pagination, or cursor'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Database or view not found')
          }
        },
        patch: {
          summary: 'Update task database metadata or host page link',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 120 },
              icon: { type: 'string', minLength: 1, maxLength: 32 },
              description: { type: 'string', maxLength: 500 },
              hostPageId: { type: ['string', 'null'], format: 'uuid' }
            }
          }),
          responses: {
            '200': { description: 'Database updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database or host page not found'),
            '422': errResp('Validation failed or hostPage is a task item page')
          }
        },
        delete: {
          summary: 'Soft-delete task database and active items/backing pages (blocked if any active task is locked)',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          responses: {
            '200': { description: 'Database moved to trash' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or locked task present'),
            '404': errResp('Database not found')
          }
        }
      },
      '/api/v1/databases/{databaseId}/restore': {
        post: {
          summary: 'Restore soft-deleted task database and its trashed items/pages from trash',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          responses: {
            '200': { description: 'Database and items restored' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space denied'),
            '404': errResp('Trashed database not found')
          }
        }
      },
      '/api/v1/databases/{databaseId}/permanent': {
        delete: {
          summary: 'Permanently delete a trashed task database and its linked task pages (Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          responses: {
            '200': { description: 'Database permanently deleted' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or locked task inside database'),
            '404': errResp('Trashed database not found')
          }
        }
      },
      '/api/v1/databases/{databaseId}/properties': {
        post: {
          summary: 'Create a custom database property column',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['name', 'type'],
            properties: {
              key: { type: 'string', pattern: '^[a-z][a-z0-9_]*$', minLength: 1, maxLength: 64 },
              name: { type: 'string', minLength: 1, maxLength: 80 },
              type: {
                type: 'string',
                enum: ['status', 'select', 'multi_select', 'person', 'date', 'number', 'checkbox', 'url', 'text']
              },
              configJson: { type: 'object' }
            }
          }),
          responses: {
            '201': { description: 'Property created' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database not found'),
            '409': errResp('Property key already exists'),
            '422': errResp('Validation failed or duplicate option key')
          }
        }
      },
      '/api/v1/databases/{databaseId}/properties/{propertyId}': {
        patch: {
          summary: 'Update database property name or select/status options',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID'), uuidPathParam('propertyId', 'Property ID')],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              configJson: { type: 'object' }
            }
          }),
          responses: {
            '200': { description: 'Property updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or system property rename blocked'),
            '404': errResp('Database or property not found'),
            '409': errResp('Option still in use by active tasks'),
            '422': errResp('Validation failed or immutable key/type change')
          }
        },
        delete: {
          summary: 'Delete custom database property and prune from views (system properties protected)',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID'), uuidPathParam('propertyId', 'Property ID')],
          responses: {
            '200': { description: 'Property deleted' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or system property protected'),
            '404': errResp('Database or property not found')
          }
        }
      },
      '/api/v1/databases/{databaseId}/views': {
        post: {
          summary: 'Create a database view (board, table, list, timeline, calendar, or gallery)',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['name', 'type'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              type: { type: 'string', enum: ['table', 'board', 'list', 'timeline', 'calendar', 'gallery'] },
              groupByPropertyId: { type: ['string', 'null'], format: 'uuid' },
              filtersJson: { type: 'array', maxItems: 20, items: { $ref: '#/components/schemas/DatabaseViewFilter' } },
              sortsJson: { type: 'array', maxItems: 10, items: { $ref: '#/components/schemas/DatabaseViewSort' } },
              visiblePropertyKeys: {
                type: 'array',
                maxItems: 50,
                items: { type: 'string', minLength: 1, maxLength: 64 }
              },
              configJson: { $ref: '#/components/schemas/DatabaseViewConfig' }
            }
          }),
          responses: {
            '201': { description: 'View created' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database not found'),
            '422': errResp('Validation failed or invalid groupByPropertyId')
          }
        }
      },
      '/api/v1/databases/{databaseId}/views/{viewId}': {
        patch: {
          summary: 'Update a database view configuration',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID'), uuidPathParam('viewId', 'View ID')],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              type: { type: 'string', enum: ['table', 'board', 'list', 'timeline', 'calendar', 'gallery'] },
              groupByPropertyId: { type: ['string', 'null'], format: 'uuid' },
              filtersJson: { type: 'array', maxItems: 20, items: { $ref: '#/components/schemas/DatabaseViewFilter' } },
              sortsJson: { type: 'array', maxItems: 10, items: { $ref: '#/components/schemas/DatabaseViewSort' } },
              visiblePropertyKeys: {
                type: 'array',
                maxItems: 50,
                items: { type: 'string', minLength: 1, maxLength: 64 }
              },
              configJson: { $ref: '#/components/schemas/DatabaseViewConfig' }
            }
          }),
          responses: {
            '200': { description: 'View updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database or view not found'),
            '422': errResp('Validation failed or invalid groupByPropertyId')
          }
        },
        delete: {
          summary: 'Delete a database view (cannot delete the last remaining view)',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID'), uuidPathParam('viewId', 'View ID')],
          responses: {
            '200': { description: 'View deleted' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database or view not found'),
            '422': errResp('Last remaining view cannot be deleted')
          }
        }
      },
      '/api/v1/databases/{databaseId}/items': {
        post: {
          summary: 'Create 1-to-1 Task Item and backing specification Page',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['title'],
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              statusKey: { type: 'string', minLength: 1, maxLength: 40, default: 'todo' },
              priorityKey: { type: 'string', minLength: 1, maxLength: 40, default: 'medium' },
              assigneeId: { type: ['string', 'null'], format: 'uuid' },
              startDate: { type: ['string', 'null'], format: 'date-time' },
              dueDate: { type: ['string', 'null'], format: 'date-time' },
              markdown: { type: 'string', maxLength: 200000 },
              customValues: { $ref: '#/components/schemas/CustomValuesMap' }
            }
          }),
          responses: {
            '201': { description: 'Task created' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database not found'),
            '422': errResp('Validation failed, markdown too deep, invalid date order, or invalid customValues')
          }
        }
      },
      '/api/v1/databases/{databaseId}/items/bulk-update': {
        post: {
          summary: 'Atomically bulk-update unlocked Task Items in a database (skips locked task pages)',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['itemIds'],
            properties: {
              itemIds: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'string', format: 'uuid' } },
              statusKey: { type: 'string', minLength: 1, maxLength: 40 },
              priorityKey: { type: 'string', minLength: 1, maxLength: 40 },
              assigneeId: { type: ['string', 'null'], format: 'uuid' },
              startDate: { type: ['string', 'null'], format: 'date-time' },
              dueDate: { type: ['string', 'null'], format: 'date-time' },
              customValues: { $ref: '#/components/schemas/CustomValuesMap' }
            }
          }),
          responses: {
            '200': { description: 'Bulk update result with updatedIds and skippedLockedIds' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database not found'),
            '422': errResp('Validation failed, invalid date order, or invalid customValues')
          }
        }
      },
      '/api/v1/databases/{databaseId}/items/bulk-delete': {
        post: {
          summary: 'Atomically bulk soft-delete unlocked Task Items and their backing pages (skips locked pages)',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['itemIds'],
            properties: {
              itemIds: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'string', format: 'uuid' } }
            }
          }),
          responses: {
            '200': { description: 'Bulk delete result with deletedIds and skippedLockedIds' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Database not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/databases/{databaseId}/items/{itemId}': {
        get: {
          summary: 'Get full Task Item for Side-Peek Drawer',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID'), uuidPathParam('itemId', 'Item ID')],
          responses: {
            '200': { description: 'Task detail' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Not found')
          }
        },
        patch: {
          summary: 'Update Task properties and customValues with rowVersion check',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID'), uuidPathParam('itemId', 'Item ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['rowVersion'],
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              statusKey: { type: 'string', minLength: 1, maxLength: 40 },
              priorityKey: { type: 'string', minLength: 1, maxLength: 40 },
              assigneeId: { type: ['string', 'null'], format: 'uuid' },
              startDate: { type: ['string', 'null'], format: 'date-time' },
              dueDate: { type: ['string', 'null'], format: 'date-time' },
              customValues: { $ref: '#/components/schemas/CustomValuesMap' },
              rowVersion: { type: 'integer', minimum: 1 }
            }
          }),
          responses: {
            '200': { description: 'Task updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or locked'),
            '404': errResp('Database or item not found'),
            '409': errResp('Version conflict'),
            '422': errResp('Validation failed, invalid date order, or invalid customValues')
          }
        },
        delete: {
          summary: 'Soft-delete Task Item and backing Page',
          security: userAuth,
          parameters: [uuidPathParam('databaseId', 'Database ID'), uuidPathParam('itemId', 'Item ID')],
          responses: {
            '200': { description: 'Task deleted' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or locked'),
            '404': errResp('Database or item not found')
          }
        }
      },
      '/api/v1/items/{itemId}/move': {
        post: {
          summary: 'Move Kanban card across columns/order using O(1) Fractional Indexing',
          security: userAuth,
          parameters: [uuidPathParam('itemId', 'Task Item ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['statusKey'],
            properties: {
              statusKey: { type: 'string', minLength: 1, maxLength: 40 },
              beforeItemId: { type: ['string', 'null'], format: 'uuid' },
              afterItemId: { type: ['string', 'null'], format: 'uuid' },
              rowVersion: { type: 'integer', minimum: 1 }
            }
          }),
          responses: {
            '200': { description: 'Card moved' },
            '400': errResp('Invalid UUID or move bounds'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or locked'),
            '404': errResp('Item or neighbor not found'),
            '409': errResp('Version conflict'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/search': {
        get: {
          summary: 'PostgreSQL unaccent + pg_trgm GIN & tsvector Search across Pages, Tasks, and Task Databases',
          security: userAuth,
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
            { name: 'spaceId', in: 'query', schema: { type: 'string', format: 'uuid' } },
            { name: 'kind', in: 'query', schema: { type: 'string', enum: ['page', 'task', 'database'] } },
            { name: 'titleOnly', in: 'query', schema: { type: 'boolean', default: false } }
          ],
          responses: {
            '200': { description: 'Search results enriched with spaceName and databaseName' },
            '400': errResp('Invalid spaceId, kind, or titleOnly query parameter'),
            '401': errResp('Unauthorized')
          }
        }
      },
      '/api/v1/pages/{pageId}/comments': {
        get: {
          summary: 'List paginated page/task comments',
          security: userAuth,
          parameters: [
            uuidPathParam('pageId', 'Page ID'),
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } }
          ],
          responses: {
            '200': { description: 'Paginated comments list' },
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Page not found')
          }
        },
        post: {
          summary: 'Post a comment, inline anchored comment, or threaded reply',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['body'],
            properties: {
              body: { type: 'string', minLength: 1, maxLength: 5000 },
              parentCommentId: { type: ['string', 'null'], format: 'uuid' },
              anchorId: { type: ['string', 'null'], minLength: 1, maxLength: 64 },
              anchorText: { type: ['string', 'null'], minLength: 1, maxLength: 2000 },
              anchorFrom: { type: ['integer', 'null'], minimum: 0, maximum: 2147483647 },
              anchorTo: { type: ['integer', 'null'], minimum: 0, maximum: 2147483647 }
            }
          }),
          responses: {
            '201': { description: 'Comment created' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space denied'),
            '404': errResp('Page or parent comment not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/comments/{commentId}': {
        patch: {
          summary: 'Edit a comment body (Author or Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('commentId', 'Comment ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['body'],
            properties: { body: { type: 'string', minLength: 1, maxLength: 5000 } }
          }),
          responses: {
            '200': { description: 'Comment updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Comment or backing page not found'),
            '422': errResp('Validation failed')
          }
        },
        delete: {
          summary: 'Delete a comment and cascade replies (Author or Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('commentId', 'Comment ID')],
          responses: {
            '200': { description: 'Comment deleted' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Comment or backing page not found')
          }
        }
      },
      '/api/v1/notifications': {
        get: {
          summary: 'List personal inbox notifications (generates idempotent UTC+7 due_soon alerts)',
          security: userAuth,
          parameters: [
            { name: 'unreadOnly', in: 'query', schema: { type: 'boolean' } },
            {
              name: 'type',
              in: 'query',
              schema: { type: 'string', enum: ['mention', 'task_assigned', 'comment_reply', 'due_soon'] }
            },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } }
          ],
          responses: {
            '200': { description: 'Paginated notifications list and unread count' },
            '400': errResp('Invalid query parameters'),
            '401': errResp('Unauthorized')
          }
        }
      },
      '/api/v1/notifications/unread-count': {
        get: {
          summary: 'Get unread notification count (generates idempotent UTC+7 due_soon alerts)',
          security: userAuth,
          responses: {
            '200': { description: 'Unread notification count' },
            '401': errResp('Unauthorized')
          }
        }
      },
      '/api/v1/notifications/{id}/read': {
        patch: {
          summary: 'Mark a notification read or unread',
          security: userAuth,
          parameters: [uuidPathParam('id', 'Notification ID')],
          requestBody: jsonReqBody(
            {
              type: 'object',
              properties: {
                isRead: { type: 'boolean', default: true }
              }
            },
            false
          ),
          responses: {
            '200': { description: 'Notification updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '404': errResp('Notification not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/notifications/read-all': {
        post: {
          summary: 'Mark all visible unread notifications as read for the current user',
          security: userAuth,
          responses: {
            '200': { description: 'Count of notifications marked as read' },
            '401': errResp('Unauthorized')
          }
        }
      },
      '/api/v1/pages/{pageId}/activity': {
        get: {
          summary: 'List paginated activity timeline for a page (includes linked task item activity)',
          security: userAuth,
          parameters: [
            uuidPathParam('pageId', 'Page ID'),
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } }
          ],
          responses: {
            '200': { description: 'Paginated activity entries' },
            '400': errResp('Invalid UUID or query parameters'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Page not found')
          }
        }
      },
      '/api/v1/databases/{databaseId}/items/{itemId}/activity': {
        get: {
          summary: 'List paginated activity timeline for a task item and its backing page',
          security: userAuth,
          parameters: [
            uuidPathParam('databaseId', 'Database ID'),
            uuidPathParam('itemId', 'Task Item ID'),
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } }
          ],
          responses: {
            '200': { description: 'Paginated activity entries' },
            '400': errResp('Invalid UUID or query parameters'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Database or task item not found')
          }
        }
      },
      '/api/v1/pages/{pageId}/versions': {
        get: {
          summary: 'List paginated version history snapshots for a page (newest first)',
          security: userAuth,
          parameters: [
            uuidPathParam('pageId', 'Page ID'),
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } }
          ],
          responses: {
            '200': { description: 'Paginated page version summaries' },
            '400': errResp('Invalid UUID or query parameters'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Page not found')
          }
        },
        post: {
          summary: 'Create a manual page version snapshot',
          security: userAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          requestBody: jsonReqBody(
            {
              type: 'object',
              properties: {
                snapshotReason: { type: 'string', enum: ['manual', 'auto'], default: 'manual' }
              }
            },
            false
          ),
          responses: {
            '201': { description: 'Version snapshot created' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or page locked'),
            '404': errResp('Page not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/pages/{pageId}/versions/{versionId}': {
        get: {
          summary: 'Fetch full snapshot details (including contentJson and contentMarkdown) for a page version',
          security: userAuth,
          parameters: [
            uuidPathParam('pageId', 'Page ID'),
            uuidPathParam('versionId', 'Version ID')
          ],
          responses: {
            '200': { description: 'Page version detail' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Private space access denied'),
            '404': errResp('Page or version not found')
          }
        }
      },
      '/api/v1/pages/{pageId}/versions/{versionId}/restore': {
        post: {
          summary: 'Restore a page to a historical version (creates pre_restore snapshot and clears ydoc)',
          security: userAuth,
          parameters: [
            uuidPathParam('pageId', 'Page ID'),
            uuidPathParam('versionId', 'Version ID')
          ],
          responses: {
            '200': { description: 'Page restored along with preRestoreVersion and restoredFromVersion metadata' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden, private space denied, or page locked'),
            '404': errResp('Page or version not found')
          }
        }
      },
      '/api/v1/comments/{commentId}/resolve': {
        patch: {
          summary: 'Resolve or reopen a comment thread',
          security: userAuth,
          parameters: [uuidPathParam('commentId', 'Comment ID')],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['isResolved'],
            properties: {
              isResolved: { type: 'boolean' }
            }
          }),
          responses: {
            '200': { description: 'Comment updated' },
            '400': errResp('Invalid UUID or JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('Comment or backing page not found'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/integrations/api-keys': {
        get: {
          summary: 'List Agent API keys (Admin only)',
          security: userAuth,
          responses: { '200': { description: 'Keys list' }, '401': errResp('Unauthorized'), '403': errResp('Forbidden') }
        },
        post: {
          summary: 'Create scoped Agent API key with optional expiresInDays (returns plaintext once)',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['name', 'scopes'],
            properties: {
              name: { type: 'string', minLength: 2, maxLength: 100 },
              scopes: {
                type: 'array',
                minItems: 1,
                items: { type: 'string', enum: ['pages:read', 'pages:write', 'tasks:read', 'tasks:write', 'comments:write'] }
              },
              expiresInDays: { type: ['integer', 'null'], minimum: 1, maximum: 365 }
            }
          }),
          responses: {
            '201': { description: 'Key created' },
            '400': errResp('Invalid JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/integrations/api-keys/{keyId}': {
        delete: {
          summary: 'Revoke an Agent API key (Admin only)',
          security: userAuth,
          parameters: [uuidPathParam('keyId', 'API Key ID')],
          responses: {
            '200': { description: 'Key revoked' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '404': errResp('API key not found')
          }
        }
      },
      '/api/v1/templates': {
        get: {
          summary: 'List built-in and workspace custom page/task templates',
          security: userAuth,
          parameters: [
            { name: 'kind', in: 'query', schema: { type: 'string', enum: ['page', 'task'] } }
          ],
          responses: {
            '200': { description: 'Templates list' },
            '400': errResp('Invalid kind query parameter'),
            '401': errResp('Unauthorized')
          }
        },
        post: {
          summary: 'Create a workspace custom page or task template',
          security: userAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['kind', 'name'],
            properties: {
              kind: { type: 'string', enum: ['page', 'task'] },
              category: {
                type: 'string',
                enum: ['engineering', 'product', 'meetings', 'operations', 'general'],
                default: 'general'
              },
              name: { type: 'string', minLength: 2, maxLength: 120 },
              description: { type: 'string', maxLength: 300, default: '' },
              icon: { type: 'string', minLength: 1, maxLength: 32, default: 'file-text' },
              defaultTitle: { type: 'string', minLength: 1, maxLength: 200, default: 'Untitled' },
              markdown: { type: 'string', maxLength: 200000, default: '' },
              defaultStatusKey: { type: ['string', 'null'], minLength: 1, maxLength: 40 },
              defaultPriorityKey: { type: ['string', 'null'], minLength: 1, maxLength: 40 }
            }
          }),
          responses: {
            '201': { description: 'Template created' },
            '400': errResp('Invalid JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/templates/{templateId}': {
        delete: {
          summary: 'Delete a workspace custom template (Creator or Admin only; system templates are immutable)',
          security: userAuth,
          parameters: [{ name: 'templateId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Template deleted' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Unauthorized'),
            '403': errResp('System template immutable or forbidden'),
            '404': errResp('Template not found')
          }
        }
      },
      '/api/v1/templates/{templateId}/apply': {
        post: {
          summary: 'Apply a built-in or custom template to create a new Page or Task',
          security: userAuth,
          parameters: [{ name: 'templateId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              spaceId: { type: 'string', format: 'uuid' },
              parentPageId: { type: ['string', 'null'], format: 'uuid' },
              databaseId: { type: 'string', format: 'uuid' },
              title: { type: 'string', minLength: 1, maxLength: 200 },
              statusKey: { type: 'string', minLength: 1, maxLength: 40 },
              priorityKey: { type: 'string', minLength: 1, maxLength: 40 },
              startDate: { type: ['string', 'null'], format: 'date-time' },
              dueDate: { type: ['string', 'null'], format: 'date-time' }
            }
          }),
          responses: {
            '201': { description: 'Page or Task created from template' },
            '400': errResp('Invalid JSON'),
            '401': errResp('Unauthorized'),
            '403': errResp('Forbidden or private space access denied'),
            '404': errResp('Template, space, parent page, or database not found'),
            '422': errResp('Validation failed, invalid status/priority, or invalid date order')
          }
        }
      },
      '/api/v1/agent/databases': {
        get: {
          summary: 'List accessible workspace databases for Antigravity Agent',
          security: agentAuth,
          responses: {
            '200': { description: 'Databases' },
            '401': errResp('Invalid/expired/revoked API key'),
            '403': errResp('Insufficient scope')
          }
        }
      },
      '/api/v1/agent/spaces': {
        get: {
          summary: 'List accessible workspace spaces for Antigravity Agent',
          security: agentAuth,
          responses: {
            '200': { description: 'Spaces' },
            '401': errResp('Invalid/expired/revoked API key'),
            '403': errResp('Insufficient scope')
          }
        }
      },
      '/api/v1/agent/templates': {
        get: {
          summary: 'List built-in and workspace custom templates for Antigravity Agent (requires pages:read or tasks:read)',
          security: agentAuth,
          parameters: [
            { name: 'kind', in: 'query', schema: { type: 'string', enum: ['page', 'task'] } }
          ],
          responses: {
            '200': { description: 'Templates list' },
            '400': errResp('Invalid kind query parameter'),
            '401': errResp('Invalid/expired/revoked API key'),
            '403': errResp('Insufficient scope')
          }
        }
      },
      '/api/v1/agent/tasks': {
        get: {
          summary: 'Query sprint tasks for Antigravity Agent',
          security: agentAuth,
          parameters: [
            { name: 'databaseId', in: 'query', schema: { type: 'string', format: 'uuid' } },
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'statusKey', in: 'query', schema: { type: 'string' } },
            { name: 'priority', in: 'query', schema: { type: 'string' } },
            { name: 'priorityKey', in: 'query', schema: { type: 'string' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }
          ],
          responses: {
            '200': { description: 'Tasks' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope')
          }
        },
        post: {
          summary: 'Push a Markdown Task into a Task Database (supports Idempotency-Key and Timeline startDate/dueDate)',
          security: agentAuth,
          parameters: [idempotencyHeaderParam],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['databaseId', 'title'],
            properties: {
              databaseId: { type: 'string', format: 'uuid' },
              title: { type: 'string', minLength: 1, maxLength: 200 },
              statusKey: { type: 'string', minLength: 1, maxLength: 40, default: 'todo' },
              priorityKey: { type: 'string', minLength: 1, maxLength: 40, default: 'medium' },
              assigneeEmail: { type: ['string', 'null'], format: 'email' },
              startDate: { type: ['string', 'null'], format: 'date-time' },
              dueDate: { type: ['string', 'null'], format: 'date-time' },
              markdown: { type: 'string', maxLength: 200000, default: '' }
            }
          }),
          responses: {
            '201': { description: 'Task created' },
            '400': errResp('Invalid JSON or Idempotency-Key'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope'),
            '404': errResp('Database not found'),
            '409': errResp('Idempotency payload conflict'),
            '422': errResp('Validation failed or invalid date order')
          }
        }
      },
      '/api/v1/agent/tasks/{taskId}': {
        patch: {
          summary: 'Update task status/properties/dates or append/replace Markdown spec (supports Idempotency-Key)',
          security: agentAuth,
          parameters: [uuidPathParam('taskId', 'Task Item ID'), idempotencyHeaderParam],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              statusKey: { type: 'string', minLength: 1, maxLength: 40 },
              priorityKey: { type: 'string', minLength: 1, maxLength: 40 },
              assigneeEmail: { type: ['string', 'null'], format: 'email' },
              startDate: { type: ['string', 'null'], format: 'date-time' },
              dueDate: { type: ['string', 'null'], format: 'date-time' },
              appendMarkdown: { type: 'string', maxLength: 100000 },
              replaceMarkdown: { type: 'string', maxLength: 200000 }
            }
          }),
          responses: {
            '200': { description: 'Task updated' },
            '400': errResp('Invalid UUID, JSON, or Idempotency-Key'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope or locked'),
            '404': errResp('Task not found'),
            '409': errResp('Idempotency payload conflict'),
            '422': errResp('Validation failed or invalid date order')
          }
        }
      },
      '/api/v1/agent/pages': {
        get: {
          summary: 'List accessible standalone pages for Antigravity Agent',
          security: agentAuth,
          parameters: [
            { name: 'spaceId', in: 'query', schema: { type: 'string', format: 'uuid' } },
            { name: 'parentPageId', in: 'query', schema: { type: 'string', format: 'uuid' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }
          ],
          responses: {
            '200': { description: 'Pages' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope')
          }
        },
        post: {
          summary: 'Push a Markdown specification/ADR page into a Space (supports Idempotency-Key)',
          security: agentAuth,
          parameters: [idempotencyHeaderParam],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['spaceId', 'title'],
            properties: {
              spaceId: { type: 'string', format: 'uuid' },
              parentPageId: { type: ['string', 'null'], format: 'uuid' },
              title: { type: 'string', minLength: 1, maxLength: 200 },
              icon: { type: ['string', 'null'], maxLength: 32 },
              markdown: { type: 'string', maxLength: 200000, default: '' }
            }
          }),
          responses: {
            '201': { description: 'Page created' },
            '400': errResp('Invalid JSON or Idempotency-Key'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope'),
            '404': errResp('Space or parent page not found'),
            '409': errResp('Idempotency payload conflict'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/agent/pages/{pageId}': {
        get: {
          summary: 'Read an accessible page (including Markdown export) for Antigravity Agent',
          security: agentAuth,
          parameters: [uuidPathParam('pageId', 'Page ID')],
          responses: {
            '200': { description: 'Page detail + markdown' },
            '400': errResp('Invalid UUID'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope'),
            '404': errResp('Page not found')
          }
        },
        patch: {
          summary: 'Update page title/icon or append/replace Markdown spec (supports Idempotency-Key)',
          security: agentAuth,
          parameters: [uuidPathParam('pageId', 'Page ID'), idempotencyHeaderParam],
          requestBody: jsonReqBody({
            type: 'object',
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              icon: { type: ['string', 'null'], minLength: 1, maxLength: 32 },
              appendMarkdown: { type: 'string', maxLength: 100000 },
              replaceMarkdown: { type: 'string', maxLength: 200000 }
            }
          }),
          responses: {
            '200': { description: 'Page updated' },
            '400': errResp('Invalid UUID, JSON, or Idempotency-Key'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope or locked'),
            '404': errResp('Page not found'),
            '409': errResp('Idempotency payload conflict'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/api/v1/agent/pages/{pageId}/comments': {
        post: {
          summary: 'Post a comment or reply on an accessible page/task as Antigravity Agent (supports Idempotency-Key)',
          security: agentAuth,
          parameters: [uuidPathParam('pageId', 'Page ID'), idempotencyHeaderParam],
          requestBody: jsonReqBody({
            type: 'object',
            required: ['body'],
            properties: {
              body: { type: 'string', minLength: 1, maxLength: 5000 },
              parentCommentId: { type: ['string', 'null'], format: 'uuid' }
            }
          }),
          responses: {
            '201': { description: 'Comment created' },
            '400': errResp('Invalid UUID, JSON, or Idempotency-Key'),
            '401': errResp('Invalid API key'),
            '403': errResp('Insufficient scope'),
            '404': errResp('Page or parent comment not found'),
            '409': errResp('Idempotency payload conflict'),
            '422': errResp('Validation failed')
          }
        }
      },
      '/mcp': {
        post: {
          summary: 'Remote Stateless Streamable HTTP MCP JSON-RPC 2.0 endpoint (Agent API Key only)',
          security: agentAuth,
          requestBody: jsonReqBody({
            type: 'object',
            required: ['jsonrpc', 'method'],
            properties: {
              jsonrpc: { type: 'string', enum: ['2.0'] },
              id: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] },
              method: { type: 'string' },
              params: { type: 'object', additionalProperties: true }
            }
          }),
          responses: {
            '200': { description: 'JSON-RPC 2.0 response' },
            '202': { description: 'JSON-RPC 2.0 notification accepted' },
            '400': { description: 'JSON-RPC parse error (-32700) or invalid request (-32600)' },
            '401': errResp('Invalid, revoked, expired, or missing Agent API key')
          }
        },
        get: {
          summary: 'SSE stream endpoint (returns 405 Method Not Allowed in stateless Streamable HTTP mode)',
          responses: {
            '405': errResp('Method Not Allowed (Allow: POST)')
          }
        },
        delete: {
          summary: 'Stateless MCP session termination acknowledgement (Agent API Key only)',
          security: agentAuth,
          responses: {
            '204': { description: 'Session terminated' },
            '401': errResp('Invalid, revoked, expired, or missing Agent API key')
          }
        }
      }
    }
  };
}
