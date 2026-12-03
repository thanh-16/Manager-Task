# TeamDesk Notion Parity E2E Test Infrastructure (`F40`)

> **Scope:** Opaque-box, requirement-driven 4-Tier Playwright E2E suite covering **100% of Notion Parity Phases 1–4 (`F02`–`F39`, 38 features)** with **132 end-to-end tests** across Tiers 1–4.
> **Parallel Track Boundary:** Reuses `e2e/e2e_config.py`, `e2e/e2e_runner.py`, and `e2e/e2e_helpers.py` **strictly read-only** while housing all new Notion Parity test infrastructure exclusively in `e2e/notion_parity_helpers.py`, `e2e/tier1_notion_parity.py`..`e2e/tier4_notion_parity.py`, and `e2e/verify_notion_parity.py`.

---

## 1. Suite Architecture & Harness Conventions

### 1.1 Module Layout
| File | Role | Test Count |
| :--- | :--- | :---: |
| `e2e/notion_parity_helpers.py` | `ParityTestCase(TestCase)`, `ParitySelectors`, stdlib RFC 7578 multipart upload & raw-byte `fetch_binary`, pure-Python valid/adversarial image generators (PNG/JPEG/GIF/WebP/SVG/spoof/>5 MiB), `iso_date_offset` / `iso_datetime_offset`, `make_paragraph_doc`, `select_option_matching`, ProseMirror DOM `TreeWalker` text selection, multi-step `@dnd-kit` pointer drag helpers, WS `ping`/`pong` leak-fence helpers, and `ctx.cleanup.register(...)` hooks | — |
| `e2e/tier1_notion_parity.py` | **Tier 1 (Happy Path)** — `TIER1_PARITY_TESTS` covering Phases 1–4 (`F02`–`F39`) | **49** (`P1=13`, `P2=11`, `P3=18`, `P4=7`) |
| `e2e/tier2_notion_parity.py` | **Tier 2 (Boundaries / Negative / RBAC / Security)** — `TIER2_PARITY_TESTS` covering Phases 1–4 (`F02`–`F39`) | **53** (`P1=13`, `P2=13`, `P3=16`, `P4=11`) |
| `e2e/tier3_notion_parity.py` | **Tier 3 (Cross-Feature Pairwise Integration)** — `TIER3_PARITY_TESTS` (`NP-T3-01`..`NP-T3-14`) | **14** |
| `e2e/tier4_notion_parity.py` | **Tier 4 (Real-World Workloads & Dual-Viewport Audits)** — `TIER4_PARITY_TESTS` (`NP-T4-S1`..`S6` + `NP-T4-R01`..`R10`) | **16** (`6` workflows + `10` dual-viewport audits) |
| `e2e/verify_notion_parity.py` | Canonical Notion Parity CLI runner supporting `--tier`, `--phase`, `--filter` (ID/title/feature tag), `--list-tests`, `--no-spawn`, `--report-json`, and live-DB guard | **132 total** |

### 1.2 M5 Seamless Unification (`ParityTestCase(TestCase)`)
- `ParityTestCase` subclasses `e2e_helpers.TestCase` as a frozen dataclass adding `phase: int` (`1..4`) and `features: tuple[str, ...]` (`("F02", ...)`).
- Every test satisfies `isinstance(tc, TestCase) == True`, uses unique IDs (`NP-T1-P*`, `NP-T2-P*`, `NP-T3-*`, `NP-T4-*`), and uses area codes `13..16` (`12 + phase`) so M5 can splice `TIER1_PARITY_TESTS`..`TIER4_PARITY_TESTS` directly into `e2e/verify_teamdesk.py`'s `ALL_TESTS: list[TestCase]` with zero wrapper code.

### 1.3 Strict Runtime Hygiene & Isolation
1. **`ScopedAuditor` Zero-Error Guarantee**: Every test runs between `snap = auditor.snapshot()` and `auditor.assert_clean_since(snap, tc.test_id)`. Any unexpected `console.error`, `pageerror`, HTTP `>= 500`, or unallowed HTTP `4xx` fails the test immediately. Expected negative UI 4xx requests in Tier 2 are narrowly scoped with `with ctx.auditor.allow_http_statuses(...)`.
2. **Hermetic Offline Media Hygiene**: Chromium UI tests never embed external `https://example.com/*.png` URLs in `<img src>`; they upload real valid 1×1 PNGs via `POST /api/v1/uploads` (`upload_tiny_png`) so images render with `complete === true && naturalWidth > 0` and zero network/console errors in air-gapped CI.
3. **Deterministic Realtime & Non-Leakage Fences**: Multi-user browser tests await the sidebar `"Realtime"` badge before triggering live assertions. Negative WebSocket isolation tests use `ws_assert_no_matching_event` (`ping` → `drain_until_event(type == "pong")`) rather than flaky sleeps.
4. **LIFO `CleanupRegistry` & Account Safety**: All synthetic resources use `ctx.tag(...)` and register LIFO teardown (`ctx.cleanup.track_*` + `track_favorite`, `track_database_view`, `track_database_property`, `track_comment`, `track_mark_all_notifications_read`, `track_temp_file`). Shared `admin`/`member`/`viewer` accounts are never logged out or deactivated; ephemeral accounts via `ctx.create_ephemeral_member(...)` are used for deactivation tests. Every `BrowserContext` and `WsClient` closes inside `try ... finally:` or `contextlib.ExitStack()` (zero multi-resource leak windows).

---

## 2. Complete Feature Inventory (`F02`–`F39`, 100% Tier 1 + Tier 2 Coverage)

| Feature | Phase | Description | Tier 1 (Happy Path) | Tier 2 (Boundaries / RBAC / Security) | Tier 3 (Cross-Feature) | Tier 4 (Workloads & Parity) |
| :---: | :---: | :--- | :--- | :--- | :--- | :--- |
| **F02** | 1 | Unified 44px Top Bar | `NP-T1-P1-01` | `NP-T2-P1-01` | — | `NP-T4-R01` |
| **F03** | 1 | Teamspaces Tree, Favorites & Recents | `NP-T1-P1-02`, `NP-T1-P1-03` | `NP-T2-P1-02` | `NP-T3-02`, `NP-T3-09` | `NP-T4-S1`, `NP-T4-S4`, `NP-T4-S6`, `NP-T4-R01` |
| **F04** | 1 | Resizable Sidebar & Inline Rename Popover | `NP-T1-P1-04`, `NP-T1-P1-05` | `NP-T2-P1-03`, `NP-T2-P1-04` | — | `NP-T4-S4`, `NP-T4-R01`, `NP-T4-R02` |
| **F05** | 1 | Dark Mode (`[data-theme="dark"]`) | `NP-T1-P1-06` | `NP-T2-P1-05` | `NP-T3-01` | `NP-T4-S1`, `NP-T4-R01` |
| **F06** | 1 | Global Toast + Undo System | `NP-T1-P1-07` | `NP-T2-P1-06` | `NP-T3-02`, `NP-T3-03`, `NP-T3-13` | `NP-T4-S4`, `NP-T4-R07` |
| **F07** | 1 | Page Header Emoji/Icon Picker & Cover Banner | `NP-T1-P1-08` | `NP-T2-P1-07`, `NP-T2-P1-08`, `NP-T2-P1-09` | `NP-T3-03` | `NP-T4-S1`, `NP-T4-R02` |
| **F08** | 1 | Page Title Flow & Page `•••` Menu | `NP-T1-P1-09` | `NP-T2-P1-01`, `NP-T2-P1-08`, `NP-T2-P1-09` | `NP-T3-03` | `NP-T4-S1`, `NP-T4-R02` |
| **F09** | 1 | Shared Notion-Style Properties List | `NP-T1-P1-10` | `NP-T2-P1-10` | `NP-T3-14` | `NP-T4-S2`, `NP-T4-R04` |
| **F10** | 1 | Flat Table View & Inline Creation | `NP-T1-P1-11` | `NP-T2-P1-11` | `NP-T3-01` | `NP-T4-S2`, `NP-T4-R06` |
| **F11** | 1 | Kanban Card Whole-Card Click/Drag & Quick Menu | `NP-T1-P1-12` | `NP-T2-P1-12` | — | `NP-T4-S2`, `NP-T4-R06` |
| **F12** | 1 | Non-Blocking Desktop Side-Peek & Split Create | `NP-T1-P1-13` | `NP-T2-P1-13` | `NP-T3-01`, `NP-T3-14` | `NP-T4-S2`, `NP-T4-R07` |
| **F13** | 2 | Shared TipTap Sanitizer & Markdown Round-Trip | `NP-T1-P2-01` | `NP-T2-P2-01` | `NP-T3-05` | — |
| **F14** | 2 | Image Upload API (`0007_uploads.sql`) | `NP-T1-P2-02` | `NP-T2-P2-02`, `NP-T2-P2-03` | `NP-T3-13` | `NP-T4-S6` |
| **F15** | 2 | Floating TipTap `BubbleMenu` & Mobile Toolbar | `NP-T1-P2-03` | `NP-T2-P2-04`, `NP-T2-P2-13` | `NP-T3-04` | `NP-T4-S3`, `NP-T4-R03` |
| **F16** | 2 | Left-Gutter Block Handle (`+` & `⋮⋮`) & Block DnD | `NP-T1-P2-04` | `NP-T2-P2-05`, `NP-T2-P2-13` | `NP-T3-06` | `NP-T4-R03` |
| **F17** | 2 | Toggle Block & Enhanced Callout Block | `NP-T1-P2-05` | `NP-T2-P2-06` | `NP-T3-05` | `NP-T4-S1`, `NP-T4-R03` |
| **F18** | 2 | Simple Table Block | `NP-T1-P2-06` | `NP-T2-P2-07`, `NP-T2-P2-13` | `NP-T3-05` | `NP-T4-S1`, `NP-T4-R03` |
| **F19** | 2 | Image Block | `NP-T1-P2-07` | `NP-T2-P2-08`, `NP-T2-P2-13` | `NP-T3-05`, `NP-T3-13` | `NP-T4-S1`, `NP-T4-R03` |
| **F20** | 2 | Enhanced Code Block | `NP-T1-P2-08` | `NP-T2-P2-09`, `NP-T2-P2-13` | — | `NP-T4-S1`, `NP-T4-R03` |
| **F21** | 2 | Inline `@mention` & `[[page link]]` | `NP-T1-P2-09` | `NP-T2-P2-10` | `NP-T3-06` | `NP-T4-S1`, `NP-T4-R03` |
| **F22** | 2 | Inline Linked Database & `/database` | `NP-T1-P2-10` | `NP-T2-P2-11`, `NP-T2-P2-13` | `NP-T3-06` | `NP-T4-S1`, `NP-T4-R04` |
| **F23** | 2 | Empty-Page Starter | `NP-T1-P2-11` | `NP-T2-P2-12` | `NP-T3-14` | `NP-T4-S1`, `NP-T4-R03` |
| **F24** | 3 | Backend View Engine, Bulk API & Migration `0008` | `NP-T1-P3-01`, `NP-T1-P3-02`, `NP-T1-P3-03` | `NP-T2-P3-01`, `NP-T2-P3-02`, `NP-T2-P3-03`, `NP-T2-P3-04` | `NP-T3-12` | `NP-T4-S2`, `NP-T4-S6` |
| **F25** | 3 | View Settings Popover & Clean Toolbar | `NP-T1-P3-04`, `NP-T1-P3-05` | `NP-T2-P3-05`, `NP-T2-P3-06` | `NP-T3-12` | `NP-T4-R05` |
| **F26** | 3 | Per-View Show/Hide & Reorder Properties | `NP-T1-P3-06` | `NP-T2-P3-07` | `NP-T3-08`, `NP-T3-12` | `NP-T4-R05` |
| **F27** | 3 | Custom Filter Builder & Multi-Sort UI | `NP-T1-P3-07`, `NP-T1-P3-08` | `NP-T2-P3-08` | `NP-T3-07`, `NP-T3-12` | `NP-T4-S2`, `NP-T4-R05` |
| **F28** | 3 | Dynamic Group By (Kanban & List) | `NP-T1-P3-09` | `NP-T2-P3-09` | `NP-T3-07` | `NP-T4-S2`, `NP-T4-R05` |
| **F29** | 3 | Table Pro Features (Resize, Header Menu, Bulk, Calculate) | `NP-T1-P3-10`, `NP-T1-P3-11` | `NP-T2-P3-10` | `NP-T3-07` | `NP-T4-S2`, `NP-T4-R06` |
| **F30** | 3 | Timeline Direct Manipulation | `NP-T1-P3-12`, `NP-T1-P3-13` | `NP-T2-P3-11` | `NP-T3-07` | `NP-T4-S2`, `NP-T4-R08` |
| **F31** | 3 | Calendar View & Gallery View | `NP-T1-P3-14`, `NP-T1-P3-15` | `NP-T2-P3-12` | `NP-T3-08` | `NP-T4-S2`, `NP-T4-R08` |
| **F32** | 3 | Sidebar Drag-and-Drop Reorder & Nesting | `NP-T1-P3-16` | `NP-T2-P3-13`, `NP-T2-P3-14` | `NP-T3-09` | `NP-T4-S4`, `NP-T4-R09` |
| **F33** | 3 | Upgraded Command Palette & Search API | `NP-T1-P3-17`, `NP-T1-P3-18` | `NP-T2-P3-15`, `NP-T2-P3-16` | `NP-T3-09` | `NP-T4-S4`, `NP-T4-S6`, `NP-T4-R09` |
| **F34** | 4 | Collaboration Migration `0009` & Schemas | `NP-T1-P4-01` | `NP-T2-P4-01` | — | — |
| **F35** | 4 | Inline Comments (Text Anchors) | `NP-T1-P4-02` | `NP-T2-P4-02`, `NP-T2-P4-03` | `NP-T3-04`, `NP-T3-10` | `NP-T4-S3`, `NP-T4-R10` |
| **F36** | 4 | Inbox / Notifications | `NP-T1-P4-03`, `NP-T1-P4-04` | `NP-T2-P4-04`, `NP-T2-P4-05` | `NP-T3-04`, `NP-T3-11` | `NP-T4-S3`, `NP-T4-S6`, `NP-T4-R10` |
| **F37** | 4 | Activity Log per Task & Page | `NP-T1-P4-05` | `NP-T2-P4-06` | `NP-T3-10`, `NP-T3-11` | `NP-T4-S3`, `NP-T4-S5`, `NP-T4-S6`, `NP-T4-R10` |
| **F38** | 4 | Realtime Co-editing (Yjs CRDT + Cursors) | `NP-T1-P4-06` | `NP-T2-P4-07`, `NP-T2-P4-08`, `NP-T2-P4-09` | `NP-T3-10`, `NP-T3-11` | `NP-T4-S3`, `NP-T4-S5`, `NP-T4-R10` |
| **F39** | 4 | Page Version History & Restore | `NP-T1-P4-07` | `NP-T2-P4-10`, `NP-T2-P4-11` | `NP-T3-05` | `NP-T4-S1`, `NP-T4-S5`, `NP-T4-S6`, `NP-T4-R10` |

---

## 3. CLI Usage Guide (`e2e/verify_notion_parity.py`)

```bash
# List all 132 tests (zero servers/browser launched)
python3 -X utf8 e2e/verify_notion_parity.py --list-tests

# Filter by Tier (1..4) or Phase (1..4) or Feature Tag / ID / Title
python3 -X utf8 e2e/verify_notion_parity.py --tier 1 --list-tests
python3 -X utf8 e2e/verify_notion_parity.py --phase 2 --list-tests
python3 -X utf8 e2e/verify_notion_parity.py --filter F14 --list-tests

# Run full suite (auto-spawning API & Web against teamdesk_test) with JSON report
npm run build && NODE_ENV=test npm run db:migrate && NODE_ENV=test npm run db:seed
python3 -X utf8 e2e/verify_notion_parity.py --report-json e2e_out/notion_parity_report.json

# Run against already-running servers on custom ports
python3 -X utf8 e2e/verify_notion_parity.py --no-spawn --api-port 4000 --web-port 5173 --tier 1 --phase 1
```

### Exit Codes
- `0`: All selected tests passed with zero `ScopedAuditor` errors.
- `1`: One or more tests failed (or emitted console/page/HTTP errors).
- `2`: Zero tests matched CLI filters (refuses hollow 0-test pass).

---

## 4. Tier 4 Real-World Workloads & Dual-Viewport Parity Matrix

### 4.1 Multi-Feature End-to-End Workflows (`NP-T4-S1`..`NP-T4-S6`)
- **`NP-T4-S1`**: End-to-End Product Spec & Rich Notion Wiki Authoring (Dark Mode → Teamspace → Starter PRD → Cover/Icon/FullWidth/Serif → Toggle/Callout/Table/Image/Code/`[[link]]`/`/database` → Version Snapshot + Restore + `pre_restore`).
- **`NP-T4-S2`**: Full-Cycle Sprint Planning & Direct-Manipulation Delivery Board (Kanban whole-card drag → Bulk Update skipping locked task → Timeline Gantt drag → Calendar & Gallery views).
- **`NP-T4-S3`**: Multi-User Live Editorial Review (`admin` + `member` + `viewer` concurrent Yjs CRDT → BubbleMenu Inline Comment `@mention` → `/inbox` → Resolve → Viewer read-only → Activity Log).
- **`NP-T4-S4`**: Knowledge Tree Reorganization, Discovery & Undo Safety Net (Inline Rename → Nesting → Favorites → `Ctrl+K` `<mark>` breadcrumbs → Soft-Delete + Toast `Hoàn tác`).
- **`NP-T4-S5`**: Human + Antigravity Agent Co-Authoring with Yjs Reset & Version Lock (Live Member Yjs → Agent `appendMarkdown` `yjs:reset` → Snapshot + Lock → Agent `403 PAGE_LOCKED` & Member Yjs blocked → Unlock + Restore).
- **`NP-T4-S6`**: Private Teamspace Zero-Leakage Audit across Teamspaces tree, Favorites, Search, Notifications, Activity, Versions, Databases, and WS `ping`/`pong` fence.

### 4.2 Dual-Viewport Parity Audits (`NP-T4-R01`..`NP-T4-R10`)
Every audit executes both Desktop (`1440×900`) and Mobile (`390×844`) checks via `run_dual_viewport_parity`, enforcing `scrollWidth <= innerWidth + 2px`, primary mobile touch targets `>= 36px` (`MOBILE_TOUCH_MIN_PX`), zero `ScopedAuditor` errors, and saving `<label>_desktop.png` & `<label>_mobile.png` screenshots into `--screenshot-dir`.

| Audit ID | Audited Surfaces |
| :--- | :--- |
| `NP-T4-R01` | Unified 44px Top Bar, Teamspaces Tree, Favorites, Recents, Sidebar Resize & Dark Mode (`F02`–`F05`) |
| `NP-T4-R02` | Page Header (Cover, Icon Picker, Page `•••` Menu, Full-Width/Serif) & Inline Rename (`F04`, `F07`, `F08`) |
| `NP-T4-R03` | Block Editor Rich Blocks (Toggle, Callout, Table, Image, Code), BubbleMenu & Mobile Toolbar (`F15`–`F21`, `F23`) |
| `NP-T4-R04` | Inline Linked Database (`F22`) & Shared Notion-Style `PropertiesList` (`F09`) |
| `NP-T4-R05` | Database View Settings Popover, Filter, Sort, Properties & Group Toolbar (`F25`–`F28`) |
| `NP-T4-R06` | Flat Table Pro (Bulk Bar, Calculate Footer) & Kanban Quick Menu (`F10`, `F11`, `F29`) |
| `NP-T4-R07` | Non-Blocking Side-Peek, `↑`/`↓` Nav, Split Create `Tạo mới ▾` & Toast Undo (`F06`, `F12`) |
| `NP-T4-R08` | Timeline Direct Manipulation, Calendar View & Gallery View (`F30`, `F31`) |
| `NP-T4-R09` | Upgraded Command Palette (Filter Chips, Breadcrumbs, `<mark>`) & Sidebar DnD Tree (`F32`, `F33`) |
| `NP-T4-R10` | Collaboration Surfaces: Inline Comments, `/inbox`, `ActivityLogPanel` & `PageVersionHistoryDrawer` (`F35`–`F39`) |

---

## 5. Coverage Thresholds & M5 Unification Plan

- **Coverage Gate (F40)**: 100% of Notion Parity features (`F02`–`F39`, all 38 features) covered in **both** Tier 1 (Happy Path) and Tier 2 (Boundaries/RBAC/Security), plus 14 Tier 3 cross-feature pairwise tests and 16 Tier 4 workloads/dual-viewport audits (**132 tests total**, zero stubs, zero duplicate IDs).
- **M5 Unification Status (COMPLETED)**: `e2e/verify_teamdesk.py` imports `TIER1_PARITY_TESTS`..`TIER4_PARITY_TESTS` directly into `ALL_TESTS` (**281 total tests**: `149` legacy + `132` Notion Parity, verified via `--list-tests` and `py_compile`), enforces `validate_test_database_url` live-DB protection and unique test-ID assertion, supports `--suite legacy|parity|all` and `--phase 1..4|all`, and achieved **281/281 PASS** (`console_errors=0`, `page_errors=0`, `unexpected_http=0`, `cleanup_warnings=0`) against `teamdesk_test`.
