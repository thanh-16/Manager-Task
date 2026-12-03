# Project: TeamDesk — 4-Phase Notion Parity

## Architecture
TeamDesk is a 4-workspace npm monorepo (`packages/shared`, `packages/mcp`, `apps/api`, `apps/web`) backed by PostgreSQL 16 (Drizzle ORM + ordered raw SQL migrations in `apps/api/drizzle/`), a Hono REST + WebSocket (`RealtimeHub`) backend, and a React 19 + Tailwind CSS v4 + TanStack Query v5 + Zustand v5 + TipTap v3.35 + `@dnd-kit` frontend.

### Data & Control Flow
1. **Shared Contract Layer (`packages/shared`)**: Single source of truth for Zod validation schemas (`schemas.ts`), TipTap JSON sanitization & Markdown round-trip (`markdownToBlocks.ts`), fractional indexing (`fractionalIndex.ts`), UTC+7 date utilities (`dateOnly.ts`), templates, and MCP tools. Must build first (`npm run build -w packages/shared`).
2. **Backend API & Realtime Layer (`apps/api`)**:
   - REST routes under `/api/v1/*` with HttpOnly JWT cookie / Bearer auth, CSRF origin guard, global 2 MiB body limit (5 MiB exception for `/api/v1/uploads`), and strict deadlock-prevention DAG lock ordering (`spaces:{ws}` → `page-tree:{ws}` → `space-dbs:{space}` → `kanban-col:{db}:{status}` → `db-props:{db}` → `db-views:{db}`; row locks `ORDER BY id ASC`: `spaces` → `task_databases` → `database_properties` → `database_views` → `database_items` → `pages` → `comments`).
   - Ordered transactional SQL migrations (`apps/api/drizzle/0000_init.sql`..`0009_collaboration_depth.sql`) executed via `apps/api/src/db/migrate.ts` under `pg_advisory_xact_lock`.
   - `RealtimeHub` (`/ws`) handles workspace/page room pub-sub, live presence, RBAC/private-space enforcement, and (in Phase 4) JSON-framed base64 Yjs CRDT sync/awareness backed by `pages.ydoc` + `notification:created` events.
3. **Frontend Application (`apps/web`)**:
   - Single unified 44px Top Bar via `TopBarContext` portal in `AppShell.tsx` shared by `PageEditorPage.tsx`, `DatabasePage.tsx`, and other routes.
   - CSS-first Tailwind v4 `@theme` tokens with `:root[data-theme="dark"]` overrides in `apps/web/src/styles/index.css`.
   - TipTap v3.35 Block Editor with Floating `BubbleMenu`, left-gutter Block Handle (`+` / `⋮⋮`), rich Notion blocks (Toggle, Callout, Table, Image, Lowlight Code, `@mention` / `[[page link]]`, Inline Linked Database), Inline Comment anchors, and Yjs CRDT collaboration.
   - Database View Engine supporting 6 layouts (`table`, `board`, `list`, `timeline`, `calendar`, `gallery`), per-view `visiblePropertyKeys`, `groupByPropertyId`, 8-operator custom filters, multi-sort, table bulk actions & calculations, and direct-manipulation Timeline/Calendar/Kanban.
4. **Dual-Track Verification**:
   - Vitest unit/integration suites (`packages/shared`, `packages/mcp`, `apps/api` against real PG16 `teamdesk_test`, `apps/web` jsdom) — currently 233 tests, expanded at every milestone.
   - Python Playwright E2E suite (`e2e/verify_teamdesk.py` — currently 149 tests across Tiers 1–4, plus parallel E2E Testing Track adding comprehensive opaque-box Notion Parity Tiers 1–4 coverage).

---

## Feature Inventory
Every Survey feature from `ORIGINAL_REQUEST.md`, `notion_parity_audit_and_plan.md`, and Survey Explorers 1–3 is assigned a milestone below (none unassigned).

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F01 | Environment Bootstrap & Baseline | `.env`, `npm ci`, Postgres 16 container (`docker compose up -d --wait`), dev/test migrate + seed, clean baseline build/test | M1 | survey_3 |
| F02 | Unified 44px Top Bar | Single 44px header in `AppShell.tsx` via `TopBarContext` portal (Breadcrumb w/ icon left; Presence, Save status, Favorite `★`, `•••` menu right); remove double header | M1 | ORIGINAL_REQUEST P1.1, survey_1 |
| F03 | Teamspaces Tree, Favorites & Recents | Replace Space pill chips with collapsible Teamspaces tree (`useQueries` for expanded spaces); add DB-backed `user_favorites` (`GET/POST/DELETE /api/v1/favorites`) & localStorage Recents | M1 | ORIGINAL_REQUEST P1.1, survey_1, survey_2 |
| F04 | Resizable Sidebar & Inline Rename Popover | Desktop sidebar width drag resize (`200–420px`, persisted); replace full-screen Rename modal with anchored Inline Popover (Icon + Title, preserving `role="dialog"` / Escape stacking) | M1 | ORIGINAL_REQUEST P1.1, survey_1, survey_3 |
| F05 | Dark Mode (`[data-theme="dark"]`) | Add `:root[data-theme="dark"]` variables in `index.css`, tokenize hardcoded light hex colors across 11 components (`Badge`, `KanbanBoard`, `TimelineView`, `PageEditorPage`, `AppShell`, `TemplateGalleryModal`, `TrashPage`, `CommandPalette`, etc.), add toggle in Workspace menu & `Ctrl+K` | M1 | ORIGINAL_REQUEST P1.1, survey_1 |
| F06 | Global Toast + Undo System | `ToastViewport` (`role="status" aria-live="polite"`) + store wired to soft-delete (Undo via `api.restorePage`/`api.restoreDatabase`), Copy link, Duplicate | M1 | ORIGINAL_REQUEST P1.1, survey_1 |
| F07 | Page Header Emoji/Icon Picker & Cover Banner | Interactive Emoji/Icon picker (serialized with autosave queue to prevent 409); Cover Banner (preset gradients/URL + reposition, migration `0006`); hover action strip (`Thêm biểu tượng`, `Thêm ảnh bìa`, `Bình luận`, mobile accessible) | M1 | ORIGINAL_REQUEST P1.2, survey_1, survey_2 |
| F08 | Page Title Flow & Page `•••` Menu | `Enter`/`ArrowDown` in title focuses `BlockEditor` (`focusStart()`); tuck `Phiên bản v{rowVersion}` + `Lưu mẫu`/`Nhân bản`/`Khóa`/`Xóa` into Page `•••` menu with `Full width`, `Small text`, `Font (Sans/Serif/Mono)` (migration `0006`), `Word count`, `Copy link`, `Copy Markdown`, `Export/Print` | M1 | ORIGINAL_REQUEST P1.2, survey_1, survey_2 |
| F09 | Shared Notion-Style Properties List | Reusable 2-column flat vertical `PropertiesList` (hover highlight, custom Popover Pickers for Status/Priority/Select/MultiSelect/Person/Date/etc., Hide empty properties) shared by `SidePeekDrawer` & `PageEditorPage` | M1 | ORIGINAL_REQUEST P1.3, survey_2 |
| F10 | Flat Table View & Inline Creation | Borderless Badge/Avatar/Date cells in `DatabasePage` Table with click-to-edit popovers; `+ Tạo mới` bottom row; `+` add-column button at right header edge | M1 | ORIGINAL_REQUEST P1.3, survey_2 |
| F11 | Kanban Card Whole-Card Click/Drag & Quick Menu | Click anywhere on Kanban card to open Side-Peek; drag anywhere on card to move (retaining accessible `button[aria-label^="Kéo thẻ "]` handle); hover `•••` quick action menu | M1 | ORIGINAL_REQUEST P1.3, survey_2, survey_3 |
| F12 | Non-Blocking Desktop Side-Peek & Split Create | Remove blocking backdrop on desktop so clicking another task switches Side-Peek directly; add Side/Center/Full peek switcher + width resize + `↑ ↓` adjacent task nav; split `Tạo mới ▾` button (instant create in Side-Peek + Task Templates) | M1 | ORIGINAL_REQUEST P1.3, survey_2, survey_3 |
| F13 | Shared TipTap Sanitizer & Markdown Round-Trip | Update `packages/shared/src/markdownToBlocks.ts` allow-lists, sanitizers, `extractPlainTextFromTipTap`, and Markdown conversion for `underline`, `textStyle`, `highlight`, `details`/`detailsSummary`/`detailsContent`, enhanced `callout` (keeping `blockquote[calloutVariant]` compat), `table` nodes, `image`, `mention`, `linkedDatabase` | M2 | ORIGINAL_REQUEST P2.3, survey_1, survey_2 |
| F14 | Image Upload API (`0007_uploads.sql`) | PostgreSQL `uploads` BYTEA table + `POST /api/v1/uploads` (multipart, magic-byte validation PNG/JPEG/GIF/WebP only, block SVG, 5 MiB route bodyLimit) & `GET /api/v1/uploads/:uploadId` (auth + workspace scoped, `nosniff`) | M2 | ORIGINAL_REQUEST P2.3, survey_2 |
| F15 | Floating TipTap `BubbleMenu` & Mobile Toolbar | Replace static desktop toolbar in `BlockEditor.tsx` with TipTap v3 `BubbleMenu` (`Turn into`, `B/I/U/S/Code`, Text Color/Highlight, Link popover, Comment action); keep toggleable compact toolbar for mobile/touch | M2 | ORIGINAL_REQUEST P2.1, survey_1, survey_3 |
| F16 | Left-Gutter Block Handle (`+` & `⋮⋮`) & Block DnD | Hover gutter on top-level blocks (focused block on mobile): `+` opens Slash Menu below block; `⋮⋮` drags to reorder ProseMirror blocks and clicks to open Block Action Menu (Delete, Duplicate, Turn into, Background color) | M2 | ORIGINAL_REQUEST P2.2, survey_1 |
| F17 | Toggle Block & Enhanced Callout Block | Collapsible Toggle block (`/toggle`, `> `); Callout block with direct emoji/icon picker and background color picker (preserving `blockquote[data-callout-variant]` compatibility) | M2 | ORIGINAL_REQUEST P2.3, survey_1, survey_2 |
| F18 | Simple Table Block | `@tiptap/extension-table` via `/table` with contextual add/delete row/column and header row toggle controls | M2 | ORIGINAL_REQUEST P2.3, survey_1 |
| F19 | Image Block | `/image` block supporting file upload (`/api/v1/uploads`), URL insert, clipboard paste/drop, drag resize handle, and editable caption | M2 | ORIGINAL_REQUEST P2.3, survey_1, survey_2 |
| F20 | Enhanced Code Block | `@tiptap/extension-code-block-lowlight` + `lowlight` React NodeView with language selector dropdown, syntax highlighting, and Copy code button (preserving `<pre><code>`) | M2 | ORIGINAL_REQUEST P2.3, survey_1, survey_3 |
| F21 | Inline `@mention` & `[[page link]]` | Floating suggestion popovers for workspace members, pages, tasks, and dates (`@Hôm nay`, `@Ngày mai`), rendering interactive inline mention/link pills | M2 | ORIGINAL_REQUEST P2.3, survey_1 |
| F22 | Inline Linked Database & `/database` | Render embedded interactive Database View (Table/Board/List switcher + full-view link) inside `PageEditorPage` for `hostedDatabases` (`hostPageId`); `/database` slash command creates & embeds hosted database | M2 | ORIGINAL_REQUEST P2.3, survey_1, survey_2 |
| F23 | Empty-Page Starter | Muted inline starter chips on empty non-task pages (template gallery, quick page templates, embed database, create subpage) that disappear immediately on input | M2 | ORIGINAL_REQUEST P2.3, survey_1 |
| F24 | Backend View Engine, Bulk API & Migration `0008` | Expand `chk_database_views_type` (`calendar`, `gallery`), add `config_json` to `database_views`, allow `'person'` in `groupByPropertyId`, implement server-side 8-operator `filters` + multi-level `sorts` across core & custom properties in `GET /databases/:id`, add DAG-safe `POST /items/bulk-update` & `POST /items/bulk-delete` | M3 | ORIGINAL_REQUEST P3.1, survey_2 |
| F25 | View Settings Popover & Clean Toolbar | Click active view tab for popover (Rename, Duplicate, Layout, Delete); compact right toolbar (`Filter`, `Sort`, `Properties`, `Group`, expandable Search); unsaved-view banner (`Lưu cho mọi người` / `Hoàn tác`) | M3 | ORIGINAL_REQUEST P3.1, survey_2, survey_3 |
| F26 | Per-View Show/Hide & Reorder Properties | Wire `visiblePropertyKeys` UI & persistence across Table columns, Kanban cards, List rows, Timeline rows, and Gallery cards | M3 | ORIGINAL_REQUEST P3.1, survey_2 |
| F27 | Custom Filter Builder & Multi-Sort UI | Multi-rule Filter Builder supporting core + custom properties with all 8 operators (`eq`, `neq`, `contains`, `in`, `is_empty`, `is_not_empty`, `gt`, `lt`) + quick date presets (Hôm nay, Quá hạn, Tuần này) + Multi-Sort builder | M3 | ORIGINAL_REQUEST P3.1, survey_2 |
| F28 | Dynamic Group By (Kanban & List) | Group Kanban & List by Status, Priority, Assignee (`person`), or any custom Select property; support collapsing groups & hiding empty groups | M3 | ORIGINAL_REQUEST P3.1, survey_2 |
| F29 | Table Pro Features | Column width drag-resize, column header click menu (rename/sort/hide/delete), Bulk Selection checkboxes + batch actions bar (status/priority/assignee/delete), Calculate footer row (`Count`, `Sum`, `Avg`, `%`) | M3 | ORIGINAL_REQUEST P3.1, survey_2 |
| F30 | Timeline Direct Manipulation | Upgrade `TimelineView.tsx`: drag Gantt bar to shift dates, drag left/right edges to resize `startDate`/`dueDate`, click empty day cell to schedule on that date, toggle left column table | M3 | ORIGINAL_REQUEST P3.2, survey_2 |
| F31 | Calendar View & Gallery View | New `CalendarView.tsx` (month/week grid + drag-and-drop task rescheduling + click day to create/schedule) & `GalleryView.tsx` (responsive card grid with content preview/cover & visible properties) | M3 | ORIGINAL_REQUEST P3.2, survey_2 |
| F32 | Sidebar Drag-and-Drop Reorder & Nesting | `@dnd-kit` page tree reordering/nesting in `AppShell.tsx` wired to existing `POST /api/v1/pages/:pageId/move` (`beforePageId`, `afterPageId`, `parentPageId`, `spaceId`) with cycle guard | M3 | ORIGINAL_REQUEST P3.3, survey_1, survey_2 |
| F33 | Upgraded Command Palette & Search API | `GET /api/v1/search` adds `spaceId`, `kind`, `titleOnly` + `spaceName`/`databaseName`; `CommandPalette.tsx` adds button filter chips (preserving single `<input>`), breadcrumbs, safe `<mark>` highlight, Quick Actions | M3 | ORIGINAL_REQUEST P3.3, survey_1, survey_2, survey_3 |
| F34 | Collaboration Migration `0009` & Schemas | `comments` anchor columns (`anchor_id`, `anchor_text`, `anchor_from`, `anchor_to`), `notifications`, `activity_logs`, `page_versions` tables; `commentAnchor` mark in `markdownToBlocks.ts`; `notification:created` & `yjs:*` WS schemas | M4 | ORIGINAL_REQUEST P4.1-3, survey_2 |
| F35 | Inline Comments (Text Anchors) | Highlight text → BubbleMenu `Bình luận` → `commentAnchor` yellow highlight + floating right-margin thread card synced with `CommentThread` resolve/reopen via shared query cache | M4 | ORIGINAL_REQUEST P4.1, survey_1, survey_2 |
| F36 | Inbox / Notifications | `notifications` API (`GET`, `unread-count`, `read`, `read-all` + idempotent `due_soon`) triggered by `@mention`, task assignment, comment reply; Sidebar Inbox link w/ badge + `/inbox` `InboxPage.tsx` + live WS `notification:created` | M4 | ORIGINAL_REQUEST P4.2, survey_1, survey_2 |
| F37 | Activity Log per Task & Page | `activity_logs` API (`GET /pages/:id/activity`, `GET /databases/:dbId/items/:itemId/activity`) + event recording across pages/databases/comments + `ActivityLogPanel.tsx` in `PageEditorPage` & `SidePeekDrawer` | M4 | ORIGINAL_REQUEST P4.2, survey_1, survey_2 |
| F38 | Realtime Co-editing (Yjs CRDT + Cursors) | `yjsManager.ts` persisting `pages.ydoc` over `/ws` (512 KiB max payload, dedicated Yjs rate bucket, RBAC/lock enforcement, REST/Agent `yjs:reset` coexistence) + `TeamDeskYjsProvider` + `@tiptap/extension-collaboration` + Caret | M4 | ORIGINAL_REQUEST P4.3, survey_1, survey_2 |
| F39 | Page Version History & Restore | `page_versions` auto/manual snapshots + `GET/POST /pages/:id/versions` + `POST .../restore` (`pre_restore` snapshot + Yjs reset) + split-pane `PageVersionHistoryDrawer.tsx` with diff viewer & restore | M4 | ORIGINAL_REQUEST P4.3, survey_1, survey_2 |
| F40 | E2E Testing Track (Notion Parity Tiers 1–4) | Opaque-box requirement-driven E2E suite (`TEST_INFRA.md`, `e2e/tier1_notion_parity.py`..`e2e/tier4_notion_parity.py`, `e2e/verify_notion_parity.py`, `TEST_READY.md`) covering F02–F39 across Tiers 1–4 | E2E | Project Pattern Dual Track |
| F41 | Final Milestone (Full E2E Pass + Tier 5 Hardening) | Phase 1: unify & pass 100% E2E Tiers 1→2→3→4 (149 legacy + all Notion Parity tests) + all Vitest suites; Phase 2: Tier 5 white-box adversarial coverage hardening until zero gaps remain | M5 | Project Pattern Final Milestone |

---

## Milestones

| # | Name | Scope | Dependencies | Status | Sub-Orch Conv ID |
|---|------|-------|-------------|--------|------------------|
| M1 | Phase 1: Notion Polish & Quick Wins | F01–F12: Env bootstrap, migration `0006`, Unified 44px Top Bar, Teamspaces/Favorites/Recents, Resizable Sidebar, Inline Rename, Dark Mode, Toast+Undo, Page Header Icon/Cover/Menu `•••`, Shared PropertiesList, Flat Table, Kanban UX, Non-blocking Side-Peek + Split Create, Vitest + legacy E2E sync | none | DONE (M1a+M1b 5/5 Gate PASS, Auditor CLEAN; 274/274 Vitest, 149/149 E2E) | `2cbe8b07854c88d3b72a77e0e26babfb` |
| M2 | Phase 2: Block Editor Chuẩn Notion | F13–F23: `markdownToBlocks.ts` extensions, migration `0007` + Image Upload API, Floating `BubbleMenu` + mobile toolbar toggle, Left-gutter Block Handle (`+`/`⋮⋮`) + Block DnD, Toggle, Callout, Simple Table, Image, Lowlight Code Block, `@mention` / `[[page link]]`, Inline Linked Database + `/database`, Empty-Page Starter, Vitest + legacy E2E sync | M1 | DONE (M2a+M2b 5/5 Gate PASS, Auditor CLEAN; 355/355 Vitest, 149/149 E2E) | `bf6e33a18572bd93840c404664b377b9` (`sub_orch_m2b`) |
| M3 | Phase 3: Database Power, Direct Manipulation & Sidebar DnD | F24–F33: Migration `0008`, 8-operator custom Filters + Multi-Sort backend & UI, `calendar`/`gallery` views, View Settings Popover, `visiblePropertyKeys` & `groupByPropertyId` (`person` included), Table Pro (resize, header menu, bulk actions, Calculate footer), Timeline drag/resize/day-click, Calendar & Gallery Views, Sidebar DnD (`beforePageId`/`afterPageId`), CommandPalette upgrades, Vitest + legacy E2E sync | M2 | DONE (M3a+M3b+M3c 5/5 Gate PASS, Auditor CLEAN; 435/435 Vitest, 149/149 E2E) | `63b686efc3b0719ee78a0f7c0f62e2a0` (`sub_orch_m3c_gen2`) |
| M4 | Phase 4: Collaboration & Realtime Depth | F34–F39: Migration `0009`, Inline Comments (`commentAnchor` + floating margin threads), Inbox/Notifications (`/inbox` + WS `notification:created` + `due_soon`), Activity Log (Page/Task), Yjs CRDT (`pages.ydoc` + `RealtimeHub` + Collaboration Caret + REST coexistence), Page Version History (snapshots, diff, restore), Vitest + legacy E2E sync | M3 | IMPLEMENTED_PENDING_M4C_REVIEW (M4a+M4b DONE 5/5; M4c implemented & passed 496/496 Vitest + 149/149 legacy E2E, pending final M4c review wave) | `18cb4d84fb9074c64ed58a2ffa411c91` (`sub_orch_m4`) |
| E2E | E2E Testing Track (Parallel) | F40: `TEST_INFRA.md`, opaque-box Notion Parity Playwright E2E suite (`e2e/tier1_notion_parity.py`..`e2e/tier4_notion_parity.py`, `e2e/verify_notion_parity.py`, 132 tests covering 38/38 features F02–F39), `TEST_READY.md` published | none (parallel with M1–M4) | DONE (5/5 Gate PASS, Auditor CLEAN) | `f17d36c025a27e9dbc4d895cafd471a0` |
| M5 | Final Milestone: Full E2E Pass & Tier 5 Hardening | F41: Phase 1 — run 132 Notion Parity E2E (`verify_notion_parity.py`), align selectors/login helpers & mobile touch targets, merge `tier*_notion_parity` into `e2e/verify_teamdesk.py` (281 E2E total); Phase 2 — final security/Docker/visual verification gate | M4, E2E (`TEST_READY.md`) | DONE (281/281 unified E2E PASS: 149/149 legacy + 132/132 Notion Parity, 0 console/page/HTTP/cleanup errors; awaiting final verifier sign-off) | `e2e-runner` (M5) |

---

## Interface Contracts

### 1. Migration Sequence (`apps/api/drizzle/`)
- `0006_page_appearance_and_favorites.sql` (M1):
  - `ALTER TABLE pages ADD COLUMN cover_image VARCHAR(500), ADD COLUMN cover_position SMALLINT NOT NULL DEFAULT 50 CHECK (cover_position BETWEEN 0 AND 100), ADD COLUMN full_width BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN small_text BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN font_family VARCHAR(16) NOT NULL DEFAULT 'sans' CHECK (font_family IN ('sans', 'serif', 'mono'));`
  - `CREATE TABLE user_favorites (user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, target_type VARCHAR(16) NOT NULL CHECK (target_type IN ('page', 'database')), target_id UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (user_id, workspace_id, target_type, target_id));`
- `0007_uploads.sql` (M2):
  - `CREATE TABLE uploads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, uploaded_by_id UUID REFERENCES users(id) ON DELETE SET NULL, filename VARCHAR(255) NOT NULL, mime_type VARCHAR(64) NOT NULL, size_bytes INTEGER NOT NULL CHECK (size_bytes > 0), data BYTEA NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`
- `0008_views_calendar_gallery_and_config.sql` (M3):
  - Replace `chk_database_views_type` with `type IN ('table', 'board', 'list', 'timeline', 'calendar', 'gallery')`.
  - `ALTER TABLE database_views ADD COLUMN config_json JSONB NOT NULL DEFAULT '{}'::jsonb;`
- `0009_collaboration_depth.sql` (M4):
  - `ALTER TABLE comments ADD COLUMN anchor_id VARCHAR(64), ADD COLUMN anchor_text TEXT, ADD COLUMN anchor_from INTEGER, ADD COLUMN anchor_to INTEGER;` + partial index `ix_comments_page_anchor`.
  - `CREATE TABLE notifications (...)` with `uix_notifications_dedupe` & `ix_notifications_recipient_unread`.
  - `CREATE TABLE activity_logs (...)` with `ix_activity_logs_page_created` & `ix_activity_logs_item_created`.
  - `CREATE TABLE page_versions (...)` with `uix_page_versions_page_num`.

### 2. REST & WebSocket API Contracts (`apps/api` ↔ `apps/web` ↔ `packages/shared`)
- **M1 Favorites & Page Appearance**:
  - `GET /api/v1/favorites` → `{ favorites: FavoriteItemDto[] }` (filtered by `canAccessSpaceFilter` & `deleted_at IS NULL`)
  - `POST /api/v1/favorites` (`{ targetType: 'page' | 'database', targetId: uuid }`) → `200 { favorite }`
  - `DELETE /api/v1/favorites/:targetType/:targetId` → `200 { removed: true }`
  - `POST/PATCH /api/v1/pages` accept optional `coverImage`, `coverPosition`, `fullWidth`, `smallText`, `fontFamily` (`coverImage`: preset `gradient:*` or `isSafeLinkUrl`).
- **M2 Uploads & TipTap Schema**:
  - `POST /api/v1/uploads` (`multipart/form-data`, field `file`, max 5 MiB, magic-byte PNG/JPEG/GIF/WebP only, reject SVG) → `201 { upload: { id, url: '/api/v1/uploads/<id>', mimeType, sizeBytes, filename } }`
  - `GET /api/v1/uploads/:uploadId` (auth + workspace isolation) → raw bytes + `X-Content-Type-Options: nosniff`
  - `packages/shared/src/markdownToBlocks.ts`: MUST allow-list and round-trip `underline`, `textStyle`, `highlight`, `details`/`detailsSummary`/`detailsContent`, `callout` (+ legacy `blockquote.calloutVariant`), `table`/`tableRow`/`tableHeader`/`tableCell`, `image`, `mention`, `linkedDatabase` (and in M4: `commentAnchor` mark).
- **M3 View Engine, Bulk Mutations & Search**:
  - `GET /api/v1/databases/:databaseId`: preserves `?status=&priority=&assigneeId=&q=&sortBy=&sortDir=&limit=&offset=&cursor=`; adds optional `?filters=<JSON DatabaseViewFilter[]>&sorts=<JSON DatabaseViewSort[]>&viewId=<uuid>` supporting all 8 operators (`eq`, `neq`, `contains`, `in`, `is_empty`, `is_not_empty`, `gt`, `lt`) across core & custom properties.
  - `validateViewConfiguration`: allows `groupByPropertyId` on `'status' | 'select' | 'person'`.
  - `POST /api/v1/databases/:databaseId/items/bulk-update` (`{ itemIds, statusKey?, priorityKey?, assigneeId?, startDate?, dueDate?, customValues? }`) → `{ updatedIds, skippedLockedIds }`
  - `POST /api/v1/databases/:databaseId/items/bulk-delete` (`{ itemIds }`) → `{ deletedIds, skippedLockedIds }`
  - `GET /api/v1/search`: adds `?spaceId=&kind=&titleOnly=`, enriches `SearchHitDto` with `spaceName` & `databaseName`.
  - Sidebar DnD uses existing `POST /api/v1/pages/:pageId/move` (`spaceId`, `parentPageId`, `beforePageId`, `afterPageId`).
- **M4 Collaboration & Realtime**:
  - `POST /api/v1/pages/:pageId/comments` accepts optional `anchorId`, `anchorText`, `anchorFrom`, `anchorTo`.
  - `GET /api/v1/notifications`, `GET /api/v1/notifications/unread-count`, `PATCH /api/v1/notifications/:id/read`, `POST /api/v1/notifications/read-all`.
  - `GET /api/v1/pages/:pageId/activity`, `GET /api/v1/databases/:databaseId/items/:itemId/activity`.
  - `GET /api/v1/pages/:pageId/versions`, `GET /api/v1/pages/:pageId/versions/:versionId`, `POST /api/v1/pages/:pageId/versions`, `POST /api/v1/pages/:pageId/versions/:versionId/restore`.
  - `/ws` `RealtimeHub`: adds JSON-framed base64 Yjs messages (`yjs:sync_request`, `yjs:sync_state`, `yjs:update`, `yjs:awareness`, `yjs:reset`) + `notification:created` (scoped to `allowedUserIds: [recipientUserId]`), `WS_MAX_PAYLOAD_BYTES = 512 * 1024`, separate Yjs rate bucket preserving existing control-frame flood protection.

### 3. Frontend Internal Component Contracts
- `TopBarContext` (`apps/web/src/components/TopBarContext.tsx`): Provides a portal slot inside `AppShell.tsx`'s unified 44px `<header>` so `PageEditorPage` and `DatabasePage` render breadcrumbs, presence, save status, favorite star, and `•••` menu with zero double headers.
- `BlockEditor` (`apps/web/src/components/BlockEditor.tsx`): Exposes `BlockEditorHandle` (`focusStart()`, `getEditor()`) via `forwardRef`; accepts optional `spaceId`, `pageId`, `hostedDatabases`, `onCreateInlineDatabase`, `onCreateInlineComment`, `activeCommentId`, `onSelectComment`, `yjsConfig` while remaining 100% usable in `SidePeekDrawer` when optional props are omitted.
- `PropertiesList` (`apps/web/src/components/PropertiesList.tsx`): Shared Notion-style vertical 2-column property editor used by both `SidePeekDrawer.tsx` and `PageEditorPage.tsx`.
- **Write Ownership Boundary (Implementation Track vs E2E Testing Track)**:
  - **Implementation Track (M1–M4)**: exclusively owns `packages/*`, `apps/*`, `package.json`, `package-lock.json`, and selector-sync updates to legacy `e2e/e2e_config.py`, `e2e/e2e_helpers.py`, `e2e/tier1_features.py`..`e2e/tier4_scenarios_mobile.py`.
  - **E2E Testing Track (`E2E`)**: exclusively owns `TEST_INFRA.md`, `TEST_READY.md`, `e2e/tier1_notion_parity.py`, `e2e/tier2_notion_parity.py`, `e2e/tier3_notion_parity.py`, `e2e/tier4_notion_parity.py`, `e2e/verify_notion_parity.py`.
  - **Final Milestone (`M5`)**: integrates `tier*_notion_parity` into `e2e/verify_teamdesk.py` after M4 & E2E complete.

---

## Code Layout
```
/home/antigravity/thanh-16/Manager-Task/
├── packages/
│   ├── shared/src/         # schemas.ts, markdownToBlocks.ts, fractionalIndex.ts, dateOnly.ts, templates.ts, mcpTools.ts
│   ├── shared/tests/       # shared.test.ts
│   └── mcp/                # Stdio MCP server + tests
├── apps/
│   ├── api/
│   │   ├── drizzle/        # 0000_init.sql .. 0009_collaboration_depth.sql
│   │   ├── src/db/         # schema.ts, migrate.ts, seed.ts
│   │   ├── src/modules/    # auth, spaces, pages, databases, comments, search, templates, agent, mcp, realtime (+ uploads, notifications, activity)
│   │   └── tests/          # 9+ Vitest integration suites against PG16 teamdesk_test
│   └── web/
│       ├── src/styles/     # index.css (@theme + :root[data-theme="dark"] + editor styles)
│       ├── src/store/      # useWorkspaceStore.ts (theme, sidebarWidth, recents, toasts)
│       ├── src/lib/        # api.ts, yjsProvider.ts (M4)
│       ├── src/hooks/      # useRealtime.ts, useFocusTrap.ts
│       ├── src/components/ # AppShell, BlockEditor (+ editor/*), KanbanBoard, TimelineView, CalendarView, GalleryView, SidePeekDrawer, PropertiesList, TopBarContext, ToastViewport, EmojiIconPicker, CommandPalette, CommentThread, ActivityLogPanel, PageVersionHistoryDrawer
│       ├── src/pages/      # SpaceHomePage, PageEditorPage, DatabasePage, InboxPage, TrashPage, SettingsIntegrationsPage, LoginPage
│       └── tests/          # 6+ jsdom Vitest suites
└── e2e/
    ├── verify_teamdesk.py          # Canonical runner (legacy 149 tests; unified in M5)
    ├── tier1_features.py .. tier4_scenarios_mobile.py
    ├── verify_notion_parity.py     # E2E Track runner for F02–F39
    └── tier1_notion_parity.py .. tier4_notion_parity.py
```

---

## Canonical Build & Verification Commands
- **Bootstrap**: `cp .env.example .env && npm ci && docker compose up -d --wait && npm run build && npm run db:migrate && npm run db:seed && NODE_ENV=test npm run db:migrate && NODE_ENV=test npm run db:seed`
- **Typecheck**: `npm run typecheck`
- **Build**: `npm run build` (`shared → mcp → api → web`)
- **Vitest (all)**: `npm run test` (`test:shared`, `test:mcp`, `test:api`, `test:web`)
- **Unified E2E (281 tests = 149 legacy + 132 Notion Parity)**: `npm run build && NODE_ENV=test npm run db:migrate && NODE_ENV=test npm run db:seed && python3 -X utf8 e2e/verify_teamdesk.py` (supports `--suite legacy|parity|all`, `--tier 1..4|all`, `--phase 1..4|all`, `--filter`)
- **Notion Parity Standalone E2E (132 tests)**: `python3 -X utf8 e2e/verify_notion_parity.py` (also spliced directly into `e2e/verify_teamdesk.py`)
- **Strict Runtime Hygiene**: All E2E runs enforce `ScopedAuditor` (zero `console.error`, zero `pageerror`, zero unexpected 4xx/5xx) and dual-viewport 1440×900 / 390×844 no-overflow checks (`scrollWidth <= innerWidth + 2px`).
