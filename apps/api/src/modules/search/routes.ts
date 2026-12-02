import { Hono } from 'hono';
import type { SearchKind } from '@teamdesk/shared';
import { AppError, assertUuid } from '../../lib/errors.js';
import { getAuth, requireAuth } from '../../middleware/auth.js';
import type { AppDeps, AppEnv } from '../../types.js';

interface SearchRow {
  kind: 'page' | 'task' | 'database';
  page_id: string | null;
  space_id: string;
  space_name: string | null;
  title: string;
  icon: string | null;
  snippet: string;
  updated_at: string;
  item_id: string | null;
  database_id: string | null;
  database_name: string | null;
  status_key: string | null;
  rank: number;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function formatSearchHit(r: SearchRow) {
  return {
    kind: r.kind,
    pageId: r.page_id,
    spaceId: r.space_id,
    spaceName: r.space_name ?? null,
    itemId: r.item_id,
    databaseId: r.database_id,
    databaseName: r.database_name ?? null,
    statusKey: r.status_key,
    title: r.title,
    icon: r.icon,
    snippet: r.snippet,
    updatedAt: r.updated_at
  };
}

export function createSearchRouter(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // GET /api/v1/search?q=...&limit=20&spaceId=...&kind=...&titleOnly=...
  router.get('/search', requireAuth(deps), async (c) => {
    const auth = getAuth(c);
    const rawQ = c.req.query('q') ?? '';
    if (rawQ.includes('\u0000')) {
      throw new AppError({
        status: 400,
        title: 'Invalid Query Parameter',
        detail: "Parameter 'q' must not contain NUL bytes.",
        errorCode: 'INVALID_QUERY_PARAM'
      });
    }
    const q = rawQ.trim();
    const rawLimit = Number(c.req.query('limit') || 20);
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 20;
    const isAdmin = auth.role === 'admin';

    const rawSpaceId = c.req.query('spaceId');
    const spaceId =
      rawSpaceId !== undefined && rawSpaceId.trim() !== ''
        ? assertUuid(rawSpaceId.trim(), 'spaceId')
        : undefined;

    const rawKind = c.req.query('kind');
    let kind: SearchKind | undefined;
    if (rawKind !== undefined && rawKind.trim() !== '') {
      const normalizedKind = rawKind.trim();
      if (normalizedKind !== 'page' && normalizedKind !== 'task' && normalizedKind !== 'database') {
        throw new AppError({
          status: 400,
          title: 'Invalid Search Kind',
          detail: "Parameter 'kind' must be one of: page, task, database.",
          errorCode: 'INVALID_QUERY_PARAM'
        });
      }
      kind = normalizedKind;
    }

    const rawTitleOnly = c.req.query('titleOnly');
    let titleOnly = false;
    if (rawTitleOnly !== undefined && rawTitleOnly.trim() !== '') {
      const normalized = rawTitleOnly.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1') {
        titleOnly = true;
      } else if (normalized === 'false' || normalized === '0') {
        titleOnly = false;
      } else {
        throw new AppError({
          status: 400,
          title: 'Invalid Query Parameter',
          detail: "Parameter 'titleOnly' must be true, false, 1, or 0.",
          errorCode: 'INVALID_QUERY_PARAM'
        });
      }
    }

    const includePagesBranch = kind === undefined || kind === 'page' || kind === 'task';
    const includeDatabasesBranch = kind === undefined || kind === 'database';

    const pageKindClause =
      kind === 'page' ? 'AND di.id IS NULL' : kind === 'task' ? 'AND di.id IS NOT NULL' : '';

    if (!q) {
      const params: unknown[] = [];
      const addParam = (val: unknown): string => {
        params.push(val);
        return `$${params.length}`;
      };

      const pWs = addParam(auth.workspaceId);
      const pAdmin = addParam(isAdmin);
      const pUser = addParam(auth.userId);
      const pSpace = spaceId ? addParam(spaceId) : null;

      const branches: string[] = [];

      if (includePagesBranch) {
        branches.push(`
          SELECT
            CASE WHEN di.id IS NOT NULL THEN 'task' ELSE 'page' END AS kind,
            p.id AS page_id,
            p.space_id,
            s.name AS space_name,
            p.title,
            p.icon,
            LEFT(p.plain_text, 160) AS snippet,
            p.updated_at,
            di.id AS item_id,
            di.database_id,
            td_parent.name AS database_name,
            di.status_key,
            0.0::float AS rank
          FROM pages p
          INNER JOIN spaces s ON s.id = p.space_id
          LEFT JOIN database_items di ON di.page_id = p.id AND di.deleted_at IS NULL
          LEFT JOIN task_databases td_parent ON td_parent.id = di.database_id AND td_parent.deleted_at IS NULL
          WHERE p.workspace_id = ${pWs}
            AND p.deleted_at IS NULL
            AND (di.id IS NULL OR td_parent.id IS NOT NULL)
            ${pageKindClause}
            ${pSpace ? `AND p.space_id = ${pSpace}::uuid` : ''}
            AND (
              ${pAdmin}::boolean = true
              OR s.is_private = false
              OR EXISTS (
                SELECT 1 FROM space_members sm
                WHERE sm.space_id = s.id AND sm.user_id = ${pUser}
              )
            )
        `);
      }

      if (includeDatabasesBranch) {
        branches.push(`
          SELECT
            'database' AS kind,
            td.host_page_id AS page_id,
            td.space_id,
            s.name AS space_name,
            td.name AS title,
            td.icon,
            LEFT(td.description, 160) AS snippet,
            td.updated_at,
            NULL::uuid AS item_id,
            td.id AS database_id,
            NULL::text AS database_name,
            NULL::text AS status_key,
            0.0::float AS rank
          FROM task_databases td
          INNER JOIN spaces s ON s.id = td.space_id
          WHERE td.workspace_id = ${pWs}
            AND td.deleted_at IS NULL
            ${pSpace ? `AND td.space_id = ${pSpace}::uuid` : ''}
            AND (
              ${pAdmin}::boolean = true
              OR s.is_private = false
              OR EXISTS (
                SELECT 1 FROM space_members sm
                WHERE sm.space_id = s.id AND sm.user_id = ${pUser}
              )
            )
        `);
      }

      const pLimit = addParam(limit);
      const recent = await deps.pool.query<SearchRow>(
        `
        SELECT *
        FROM (
          ${branches.join('\nUNION ALL\n')}
        ) combined
        ORDER BY combined.updated_at DESC
        LIMIT ${pLimit}
        `,
        params
      );

      return c.json({
        query: '',
        items: recent.rows.map(formatSearchHit)
      });
    }

    const normRes = await deps.pool.query<{ unaccented: string }>(
      'SELECT public.immutable_unaccent($1) AS unaccented',
      [q]
    );
    const unaccentQ = (normRes.rows[0]?.unaccented ?? q).trim() || q;
    const escaped = escapeLikePattern(unaccentQ);
    const likePattern = `%${escaped}%`;
    const prefixPattern = `${escaped}%`;
    const tokens = unaccentQ.split(/\s+/).filter(Boolean).slice(0, 12);
    const significantTokens = tokens.filter((t) => t.length >= 2);
    const useMultiToken = tokens.length > 1 && significantTokens.length > 0;

    const params: unknown[] = [];
    const addParam = (val: unknown): string => {
      params.push(val);
      return `$${params.length}`;
    };

    const pWs = addParam(auth.workspaceId);
    const pAdmin = addParam(isAdmin);
    const pUser = addParam(auth.userId);
    const pLike = addParam(likePattern);
    const pPrefix = addParam(prefixPattern);
    const pUnaccentQ = addParam(unaccentQ);
    const pSpace = spaceId ? addParam(spaceId) : null;

    const branches: string[] = [];

    if (includePagesBranch) {
      const pRawQ = addParam(q);
      const tsExpr = titleOnly ? "to_tsvector('simple', coalesce(p.title, ''))" : 'p.search_tsv';

      let pagesMatchClause: string;
      if (titleOnly) {
        if (useMultiToken) {
          const tokenClauses = tokens.map((token) => {
            const pTok = addParam(`%${escapeLikePattern(token)}%`);
            return `public.immutable_unaccent(p.title) ILIKE ${pTok} ESCAPE '\\'`;
          });
          pagesMatchClause = `(
            ${tsExpr} @@ websearch_to_tsquery('simple', ${pRawQ})
            OR public.immutable_unaccent(p.title) ILIKE ${pLike} ESCAPE '\\'
            OR (${tokenClauses.join(' AND ')})
          )`;
        } else {
          pagesMatchClause = `(
            ${tsExpr} @@ websearch_to_tsquery('simple', ${pRawQ})
            OR public.immutable_unaccent(p.title) ILIKE ${pLike} ESCAPE '\\'
          )`;
        }
      } else if (useMultiToken) {
        const tokenClauses = tokens.map((token) => {
          const pTok = addParam(`%${escapeLikePattern(token)}%`);
          return `(public.immutable_unaccent(p.title) ILIKE ${pTok} ESCAPE '\\' OR public.immutable_unaccent(p.plain_text) ILIKE ${pTok} ESCAPE '\\')`;
        });
        pagesMatchClause = `(
          ${tsExpr} @@ websearch_to_tsquery('simple', ${pRawQ})
          OR public.immutable_unaccent(p.title) ILIKE ${pLike} ESCAPE '\\'
          OR public.immutable_unaccent(p.plain_text) ILIKE ${pLike} ESCAPE '\\'
          OR (${tokenClauses.join(' AND ')})
        )`;
      } else {
        pagesMatchClause = `(
          ${tsExpr} @@ websearch_to_tsquery('simple', ${pRawQ})
          OR public.immutable_unaccent(p.title) ILIKE ${pLike} ESCAPE '\\'
          OR public.immutable_unaccent(p.plain_text) ILIKE ${pLike} ESCAPE '\\'
        )`;
      }

      branches.push(`
        SELECT
          CASE WHEN di.id IS NOT NULL THEN 'task' ELSE 'page' END AS kind,
          p.id AS page_id,
          p.space_id,
          s.name AS space_name,
          p.title,
          p.icon,
          LEFT(p.plain_text, 180) AS snippet,
          p.updated_at,
          di.id AS item_id,
          di.database_id,
          td_parent.name AS database_name,
          di.status_key,
          (
            ts_rank(${tsExpr}, websearch_to_tsquery('simple', ${pRawQ})) +
            CASE WHEN public.immutable_unaccent(p.title) ILIKE ${pPrefix} ESCAPE '\\' THEN 1.0 ELSE 0.0 END +
            CASE WHEN public.immutable_unaccent(p.title) ILIKE ${pLike} ESCAPE '\\' THEN 0.5 ELSE 0.0 END +
            COALESCE(similarity(public.immutable_unaccent(p.title), ${pUnaccentQ}), 0.0) * 0.4
          ) AS rank
        FROM pages p
        INNER JOIN spaces s ON s.id = p.space_id
        LEFT JOIN database_items di ON di.page_id = p.id AND di.deleted_at IS NULL
        LEFT JOIN task_databases td_parent ON td_parent.id = di.database_id AND td_parent.deleted_at IS NULL
        WHERE p.workspace_id = ${pWs}
          AND p.deleted_at IS NULL
          AND (di.id IS NULL OR td_parent.id IS NOT NULL)
          ${pageKindClause}
          ${pSpace ? `AND p.space_id = ${pSpace}::uuid` : ''}
          AND (
            ${pAdmin}::boolean = true
            OR s.is_private = false
            OR EXISTS (
              SELECT 1 FROM space_members sm
              WHERE sm.space_id = s.id AND sm.user_id = ${pUser}
            )
          )
          AND ${pagesMatchClause}
      `);
    }

    if (includeDatabasesBranch) {
      let dbMatchClause: string;
      if (titleOnly) {
        if (useMultiToken) {
          const dbClauses = tokens.map((token) => {
            const pTok = addParam(`%${escapeLikePattern(token)}%`);
            return `public.immutable_unaccent(td.name) ILIKE ${pTok} ESCAPE '\\'`;
          });
          dbMatchClause = `(${dbClauses.join(' AND ')})`;
        } else {
          dbMatchClause = `public.immutable_unaccent(td.name) ILIKE ${pLike} ESCAPE '\\'`;
        }
      } else if (useMultiToken) {
        const dbClauses = tokens.map((token) => {
          const pTok = addParam(`%${escapeLikePattern(token)}%`);
          return `(public.immutable_unaccent(td.name) ILIKE ${pTok} ESCAPE '\\' OR public.immutable_unaccent(td.description) ILIKE ${pTok} ESCAPE '\\')`;
        });
        dbMatchClause = `(${dbClauses.join(' AND ')})`;
      } else {
        dbMatchClause = `(public.immutable_unaccent(td.name) ILIKE ${pLike} ESCAPE '\\' OR public.immutable_unaccent(td.description) ILIKE ${pLike} ESCAPE '\\')`;
      }

      const dbDescRankBonus = titleOnly
        ? ''
        : `CASE WHEN public.immutable_unaccent(td.description) ILIKE ${pLike} ESCAPE '\\' THEN 0.25 ELSE 0.0 END +`;

      branches.push(`
        SELECT
          'database' AS kind,
          td.host_page_id AS page_id,
          td.space_id,
          s.name AS space_name,
          td.name AS title,
          td.icon,
          LEFT(td.description, 180) AS snippet,
          td.updated_at,
          NULL::uuid AS item_id,
          td.id AS database_id,
          NULL::text AS database_name,
          NULL::text AS status_key,
          (
            CASE WHEN public.immutable_unaccent(td.name) ILIKE ${pPrefix} ESCAPE '\\' THEN 1.0 ELSE 0.0 END +
            CASE WHEN public.immutable_unaccent(td.name) ILIKE ${pLike} ESCAPE '\\' THEN 0.5 ELSE 0.0 END +
            ${dbDescRankBonus}
            COALESCE(similarity(public.immutable_unaccent(td.name), ${pUnaccentQ}), 0.0) * 0.4
          ) AS rank
        FROM task_databases td
        INNER JOIN spaces s ON s.id = td.space_id
        WHERE td.workspace_id = ${pWs}
          AND td.deleted_at IS NULL
          ${pSpace ? `AND td.space_id = ${pSpace}::uuid` : ''}
          AND (
            ${pAdmin}::boolean = true
            OR s.is_private = false
            OR EXISTS (
              SELECT 1 FROM space_members sm
              WHERE sm.space_id = s.id AND sm.user_id = ${pUser}
            )
          )
          AND ${dbMatchClause}
      `);
    }

    const pLimit = addParam(limit);
    const result = await deps.pool.query<SearchRow>(
      `
      SELECT *
      FROM (
        ${branches.join('\nUNION ALL\n')}
      ) combined
      ORDER BY combined.rank DESC, combined.updated_at DESC
      LIMIT ${pLimit}
      `,
      params
    );

    return c.json({
      query: q,
      items: result.rows.map(formatSearchHit)
    });
  });

  return router;
}
