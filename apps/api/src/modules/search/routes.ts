import { Hono } from 'hono';
import { getAuth, requireAuth } from '../../middleware/auth.js';
import type { AppDeps, AppEnv } from '../../types.js';

interface SearchRow {
  kind: 'page' | 'task' | 'database';
  page_id: string | null;
  space_id: string;
  title: string;
  icon: string | null;
  snippet: string;
  updated_at: string;
  item_id: string | null;
  database_id: string | null;
  status_key: string | null;
  rank: number;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function createSearchRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // GET /api/v1/search?q=...&limit=20
  router.get('/search', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const q = (c.req.query('q') || '').trim();
    const rawLimit = Number(c.req.query('limit') || 20);
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 20;
    const isAdmin = auth.role === 'admin';

    if (!q) {
      // Return recently updated pages, tasks, and task databases within accessible spaces
      const recent = await deps.pool.query<SearchRow>(
        `
        SELECT *
        FROM (
          SELECT
            CASE WHEN di.id IS NOT NULL THEN 'task' ELSE 'page' END AS kind,
            p.id AS page_id,
            p.space_id,
            p.title,
            p.icon,
            LEFT(p.plain_text, 160) AS snippet,
            p.updated_at,
            di.id AS item_id,
            di.database_id,
            di.status_key,
            0.0::float AS rank
          FROM pages p
          INNER JOIN spaces s ON s.id = p.space_id
          LEFT JOIN database_items di ON di.page_id = p.id AND di.deleted_at IS NULL
          LEFT JOIN task_databases td_parent ON td_parent.id = di.database_id AND td_parent.deleted_at IS NULL
          WHERE p.workspace_id = $1
            AND p.deleted_at IS NULL
            AND (di.id IS NULL OR td_parent.id IS NOT NULL)
            AND (
              $2::boolean = true
              OR s.is_private = false
              OR EXISTS (
                SELECT 1 FROM space_members sm
                WHERE sm.space_id = s.id AND sm.user_id = $3
              )
            )

          UNION ALL

          SELECT
            'database' AS kind,
            td.host_page_id AS page_id,
            td.space_id,
            td.name AS title,
            td.icon,
            LEFT(td.description, 160) AS snippet,
            td.updated_at,
            NULL::uuid AS item_id,
            td.id AS database_id,
            NULL::text AS status_key,
            0.0::float AS rank
          FROM task_databases td
          INNER JOIN spaces s ON s.id = td.space_id
          WHERE td.workspace_id = $1
            AND td.deleted_at IS NULL
            AND (
              $2::boolean = true
              OR s.is_private = false
              OR EXISTS (
                SELECT 1 FROM space_members sm
                WHERE sm.space_id = s.id AND sm.user_id = $3
              )
            )
        ) combined
        ORDER BY combined.updated_at DESC
        LIMIT $4
        `,
        [auth.workspaceId, isAdmin, auth.userId, limit]
      );

      return c.json({
        query: '',
        items: recent.rows.map((r) => ({
          kind: r.kind,
          pageId: r.page_id,
          spaceId: r.space_id,
          itemId: r.item_id,
          databaseId: r.database_id,
          statusKey: r.status_key,
          title: r.title,
          icon: r.icon,
          snippet: r.snippet,
          updatedAt: r.updated_at
        }))
      });
    }

    const normRes = await deps.pool.query<{ unaccented: string }>('SELECT public.immutable_unaccent($1) AS unaccented', [
      q
    ]);
    const unaccentQ = (normRes.rows[0]?.unaccented ?? q).trim() || q;
    const escaped = escapeLikePattern(unaccentQ);
    const likePattern = `%${escaped}%`;
    const prefixPattern = `${escaped}%`;
    const tokens = unaccentQ.split(/\s+/).filter(Boolean).slice(0, 12);
    const significantTokens = tokens.filter((t) => t.length >= 2);
    const useMultiToken = tokens.length > 1 && significantTokens.length > 0;

    const queryParams: unknown[] = [
      auth.workspaceId,
      isAdmin,
      auth.userId,
      q,
      likePattern,
      prefixPattern,
      unaccentQ,
      limit
    ];

    let pagesMatchClause: string;
    if (useMultiToken) {
      const tokenClauses = tokens.map((token) => {
        queryParams.push(`%${escapeLikePattern(token)}%`);
        const idx = queryParams.length;
        return `(public.immutable_unaccent(p.title) ILIKE $${idx} ESCAPE '\\' OR public.immutable_unaccent(p.plain_text) ILIKE $${idx} ESCAPE '\\')`;
      });
      pagesMatchClause = `(
        p.search_tsv @@ websearch_to_tsquery('simple', $4)
        OR public.immutable_unaccent(p.title) ILIKE $5 ESCAPE '\\'
        OR public.immutable_unaccent(p.plain_text) ILIKE $5 ESCAPE '\\'
        OR (${tokenClauses.join(' AND ')})
      )`;
    } else {
      pagesMatchClause = `(
        p.search_tsv @@ websearch_to_tsquery('simple', $4)
        OR public.immutable_unaccent(p.title) ILIKE $5 ESCAPE '\\'
        OR public.immutable_unaccent(p.plain_text) ILIKE $5 ESCAPE '\\'
      )`;
    }

    let dbMatchClause: string;
    if (useMultiToken) {
      const dbClauses = tokens.map((token) => {
        queryParams.push(`%${escapeLikePattern(token)}%`);
        const idx = queryParams.length;
        return `(public.immutable_unaccent(td.name) ILIKE $${idx} ESCAPE '\\' OR public.immutable_unaccent(td.description) ILIKE $${idx} ESCAPE '\\')`;
      });
      dbMatchClause = `(${dbClauses.join(' AND ')})`;
    } else {
      dbMatchClause = `(public.immutable_unaccent(td.name) ILIKE $5 ESCAPE '\\' OR public.immutable_unaccent(td.description) ILIKE $5 ESCAPE '\\')`;
    }

    const result = await deps.pool.query<SearchRow>(
      `
      SELECT *
      FROM (
        SELECT
          CASE WHEN di.id IS NOT NULL THEN 'task' ELSE 'page' END AS kind,
          p.id AS page_id,
          p.space_id,
          p.title,
          p.icon,
          LEFT(p.plain_text, 180) AS snippet,
          p.updated_at,
          di.id AS item_id,
          di.database_id,
          di.status_key,
          (
            ts_rank(p.search_tsv, websearch_to_tsquery('simple', $4)) +
            CASE WHEN public.immutable_unaccent(p.title) ILIKE $6 ESCAPE '\\' THEN 1.0 ELSE 0.0 END +
            CASE WHEN public.immutable_unaccent(p.title) ILIKE $5 ESCAPE '\\' THEN 0.5 ELSE 0.0 END +
            COALESCE(similarity(public.immutable_unaccent(p.title), $7), 0.0) * 0.4
          ) AS rank
        FROM pages p
        INNER JOIN spaces s ON s.id = p.space_id
        LEFT JOIN database_items di ON di.page_id = p.id AND di.deleted_at IS NULL
        LEFT JOIN task_databases td_parent ON td_parent.id = di.database_id AND td_parent.deleted_at IS NULL
        WHERE p.workspace_id = $1
          AND p.deleted_at IS NULL
          AND (di.id IS NULL OR td_parent.id IS NOT NULL)
          AND (
            $2::boolean = true
            OR s.is_private = false
            OR EXISTS (
              SELECT 1 FROM space_members sm
              WHERE sm.space_id = s.id AND sm.user_id = $3
            )
          )
          AND ${pagesMatchClause}

        UNION ALL

        SELECT
          'database' AS kind,
          td.host_page_id AS page_id,
          td.space_id,
          td.name AS title,
          td.icon,
          LEFT(td.description, 180) AS snippet,
          td.updated_at,
          NULL::uuid AS item_id,
          td.id AS database_id,
          NULL::text AS status_key,
          (
            CASE WHEN public.immutable_unaccent(td.name) ILIKE $6 ESCAPE '\\' THEN 1.0 ELSE 0.0 END +
            CASE WHEN public.immutable_unaccent(td.name) ILIKE $5 ESCAPE '\\' THEN 0.5 ELSE 0.0 END +
            CASE WHEN public.immutable_unaccent(td.description) ILIKE $5 ESCAPE '\\' THEN 0.25 ELSE 0.0 END +
            COALESCE(similarity(public.immutable_unaccent(td.name), $7), 0.0) * 0.4
          ) AS rank
        FROM task_databases td
        INNER JOIN spaces s ON s.id = td.space_id
        WHERE td.workspace_id = $1
          AND td.deleted_at IS NULL
          AND (
            $2::boolean = true
            OR s.is_private = false
            OR EXISTS (
              SELECT 1 FROM space_members sm
              WHERE sm.space_id = s.id AND sm.user_id = $3
            )
          )
          AND ${dbMatchClause}
      ) combined
      ORDER BY combined.rank DESC, combined.updated_at DESC
      LIMIT $8
      `,
      queryParams
    );

    return c.json({
      query: q,
      items: result.rows.map((r) => ({
        kind: r.kind,
        pageId: r.page_id,
        spaceId: r.space_id,
        itemId: r.item_id,
        databaseId: r.database_id,
        statusKey: r.status_key,
        title: r.title,
        icon: r.icon,
        snippet: r.snippet,
        updatedAt: r.updated_at
      }))
    });
  });

  return router;
}
