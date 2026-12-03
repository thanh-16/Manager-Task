# TeamDesk Notion Parity E2E Test Suite — `TEST_READY` (`F40`)

**Status:** **M5 UNIFIED & VERIFIED — 281/281 PASS (149/149 Legacy + 132/132 Notion Parity)**  
**M5 Verification Timestamp:** `2026-12-03T06:31Z` (Run `663921aa`, `console_errors=0`, `page_errors=0`, `unexpected_http=0`, `cleanup_warnings=0`)  
**Track Orchestrator:** `sub_orch_e2e` (`f17d36c025a27e9dbc4d895cafd471a0`)  
**Verification Gate (Iteration 2):** **PASS (5/5 Unanimous)**
- **Forensic Auditor (`teamwork_preview_auditor_e2e_r2`):** `CLEAN`
- **Reviewer 1 (`teamwork_preview_reviewer_e2e_r2_1`):** `APPROVE`
- **Reviewer 2 (`teamwork_preview_reviewer_e2e_r2_2`):** `APPROVE`
- **Challenger 1 (`teamwork_preview_challenger_e2e_r2_1`):** `APPROVE`
- **Challenger 2 (`teamwork_preview_challenger_e2e_r2_2`):** `APPROVE`

---

## 1. Deliverables Published (Zero File Collisions with Implementation Track)

| File | Purpose | Count / Scope |
| :--- | :--- | :--- |
| `TEST_INFRA.md` | Full test architecture, `F02`–`F39` feature matrix, CLI usage, Tier 4 parity matrix, M5 unification plan | 38/38 features mapped 1:1 |
| `e2e/notion_parity_helpers.py` | `ParityTestCase(TestCase)`, `ParitySelectors`, RFC 7578 multipart upload & binary `fetch_binary`, pure-Python image factories (PNG/JPEG/GIF/WebP/SVG/spoof/>5 MiB), `iso_date_offset` / `iso_datetime_offset`, `make_paragraph_doc`, `select_option_matching`, ProseMirror DOM `TreeWalker` selection, `@dnd-kit` pointer drag helpers, WS `ping`/`pong` fence, LIFO cleanup hooks | Reuses `e2e_config`/`e2e_helpers` read-only |
| `e2e/tier1_notion_parity.py` | Tier 1: Isolated Happy-Path Feature Coverage (`TIER1_PARITY_TESTS`) | **49 tests** (`P1=13`, `P2=11`, `P3=18`, `P4=7`) |
| `e2e/tier2_notion_parity.py` | Tier 2: Boundaries, Corner Cases, RBAC & Negative/Security (`TIER2_PARITY_TESTS`) | **53 tests** (`P1=13`, `P2=13`, `P3=16`, `P4=11`) |
| `e2e/tier3_notion_parity.py` | Tier 3: Cross-Feature Pairwise Combinations (`TIER3_PARITY_TESTS`) | **14 tests** (`NP-T3-01`..`NP-T3-14`) |
| `e2e/tier4_notion_parity.py` | Tier 4: Real-World Multi-Feature Workloads & Desktop `1440×900` / Mobile `390×844` Parity Audits (`TIER4_PARITY_TESTS`) | **16 tests** (`6` workflows `NP-T4-S1`..`S6` + `10` dual-viewport audits `NP-T4-R01`..`R10`) |
| `e2e/verify_notion_parity.py` | Canonical Notion Parity CLI runner (`--tier`, `--phase`, `--filter`, `--no-spawn`, `--headed`, `--report-json`, `--list-tests`, live-DB guard) | **132 total tests** (`P1=32`, `P2=30`, `P3=44`, `P4=26`) |
| `TEST_READY.md` | This completion & gate sign-off manifest | Published post-Gate 2 PASS |

---

## 2. Complete Feature Checklist (`F02`–`F39` — 38/38 Features Covered in Both Tier 1 & Tier 2)

| # | Feature | Phase | Tier 1 | Tier 2 | Tier 3 | Tier 4 | Ready |
| :---: | :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **F02** | Unified 44px Top Bar | 1 | `NP-T1-P1-01` | `NP-T2-P1-01` | — | `NP-T4-R01` | [x] |
| **F03** | Teamspaces Tree, Favorites & Recents | 1 | `NP-T1-P1-02`, `NP-T1-P1-03` | `NP-T2-P1-02` | `NP-T3-02`, `NP-T3-09` | `NP-T4-S1`, `NP-T4-S4`, `NP-T4-S6`, `NP-T4-R01` | [x] |
| **F04** | Resizable Sidebar & Inline Rename Popover | 1 | `NP-T1-P1-04`, `NP-T1-P1-05` | `NP-T2-P1-03`, `NP-T2-P1-04` | — | `NP-T4-S4`, `NP-T4-R01`, `NP-T4-R02` | [x] |
| **F05** | Dark Mode (`[data-theme="dark"]`) | 1 | `NP-T1-P1-06` | `NP-T2-P1-05` | `NP-T3-01` | `NP-T4-S1`, `NP-T4-R01` | [x] |
| **F06** | Global Toast + Undo System | 1 | `NP-T1-P1-07` | `NP-T2-P1-06` | `NP-T3-02`, `NP-T3-03`, `NP-T3-13` | `NP-T4-S4`, `NP-T4-R07` | [x] |
| **F07** | Page Header Emoji/Icon Picker & Cover Banner | 1 | `NP-T1-P1-08` | `NP-T2-P1-07`, `NP-T2-P1-08`, `NP-T2-P1-09` | `NP-T3-03` | `NP-T4-S1`, `NP-T4-R02` | [x] |
| **F08** | Page Title Flow & Page `•••` Menu | 1 | `NP-T1-P1-09` | `NP-T2-P1-01`, `NP-T2-P1-08`, `NP-T2-P1-09` | `NP-T3-03` | `NP-T4-S1`, `NP-T4-R02` | [x] |
| **F09** | Shared Notion-Style Properties List | 1 | `NP-T1-P1-10` | `NP-T2-P1-10` | `NP-T3-14` | `NP-T4-S2`, `NP-T4-R04` | [x] |
| **F10** | Flat Table View & Inline Creation | 1 | `NP-T1-P1-11` | `NP-T2-P1-11` | `NP-T3-01` | `NP-T4-S2`, `NP-T4-R06` | [x] |
| **F11** | Kanban Card Whole-Card Click/Drag & Quick Menu | 1 | `NP-T1-P1-12` | `NP-T2-P1-12` | — | `NP-T4-S2`, `NP-T4-R06` | [x] |
| **F12** | Non-Blocking Desktop Side-Peek & Split Create | 1 | `NP-T1-P1-13` | `NP-T2-P1-13` | `NP-T3-01`, `NP-T3-14` | `NP-T4-S2`, `NP-T4-R07` | [x] |
| **F13** | Shared TipTap Sanitizer & Markdown Round-Trip | 2 | `NP-T1-P2-01` | `NP-T2-P2-01` | `NP-T3-05` | — | [x] |
| **F14** | Image Upload API (`0007_uploads.sql`) | 2 | `NP-T1-P2-02` | `NP-T2-P2-02`, `NP-T2-P2-03` | `NP-T3-13` | `NP-T4-S6` | [x] |
| **F15** | Floating TipTap `BubbleMenu` & Mobile Toolbar | 2 | `NP-T1-P2-03` | `NP-T2-P2-04`, `NP-T2-P2-13` | `NP-T3-04` | `NP-T4-S3`, `NP-T4-R03` | [x] |
| **F16** | Left-Gutter Block Handle (`+` & `⋮⋮`) & Block DnD | 2 | `NP-T1-P2-04` | `NP-T2-P2-05`, `NP-T2-P2-13` | `NP-T3-06` | `NP-T4-R03` | [x] |
| **F17** | Toggle Block & Enhanced Callout Block | 2 | `NP-T1-P2-05` | `NP-T2-P2-06` | `NP-T3-05` | `NP-T4-S1`, `NP-T4-R03` | [x] |
| **F18** | Simple Table Block | 2 | `NP-T1-P2-06` | `NP-T2-P2-07`, `NP-T2-P2-13` | `NP-T3-05` | `NP-T4-S1`, `NP-T4-R03` | [x] |
| **F19** | Image Block | 2 | `NP-T1-P2-07` | `NP-T2-P2-08`, `NP-T2-P2-13` | `NP-T3-05`, `NP-T3-13` | `NP-T4-S1`, `NP-T4-R03` | [x] |
| **F20** | Enhanced Code Block | 2 | `NP-T1-P2-08` | `NP-T2-P2-09`, `NP-T2-P2-13` | — | `NP-T4-S1`, `NP-T4-R03` | [x] |
| **F21** | Inline `@mention` & `[[page link]]` | 2 | `NP-T1-P2-09` | `NP-T2-P2-10` | `NP-T3-06` | `NP-T4-S1`, `NP-T4-R03` | [x] |
| **F22** | Inline Linked Database & `/database` | 2 | `NP-T1-P2-10` | `NP-T2-P2-11`, `NP-T2-P2-13` | `NP-T3-06` | `NP-T4-S1`, `NP-T4-R04` | [x] |
| **F23** | Empty-Page Starter | 2 | `NP-T1-P2-11` | `NP-T2-P2-12` | `NP-T3-14` | `NP-T4-S1`, `NP-T4-R03` | [x] |
| **F24** | Backend View Engine, Bulk API & Migration `0008` | 3 | `NP-T1-P3-01`, `NP-T1-P3-02`, `NP-T1-P3-03` | `NP-T2-P3-01`, `NP-T2-P3-02`, `NP-T2-P3-03`, `NP-T2-P3-04` | `NP-T3-12` | `NP-T4-S2`, `NP-T4-S6` | [x] |
| **F25** | View Settings Popover & Clean Toolbar | 3 | `NP-T1-P3-04`, `NP-T1-P3-05` | `NP-T2-P3-05`, `NP-T2-P3-06` | `NP-T3-12` | `NP-T4-R05` | [x] |
| **F26** | Per-View Show/Hide & Reorder Properties | 3 | `NP-T1-P3-06` | `NP-T2-P3-07` | `NP-T3-08`, `NP-T3-12` | `NP-T4-R05` | [x] |
| **F27** | Custom Filter Builder & Multi-Sort UI | 3 | `NP-T1-P3-07`, `NP-T1-P3-08` | `NP-T2-P3-08` | `NP-T3-07`, `NP-T3-12` | `NP-T4-S2`, `NP-T4-R05` | [x] |
| **F28** | Dynamic Group By (Kanban & List) | 3 | `NP-T1-P3-09` | `NP-T2-P3-09` | `NP-T3-07` | `NP-T4-S2`, `NP-T4-R05` | [x] |
| **F29** | Table Pro Features | 3 | `NP-T1-P3-10`, `NP-T1-P3-11` | `NP-T2-P3-10` | `NP-T3-07` | `NP-T4-S2`, `NP-T4-R06` | [x] |
| **F30** | Timeline Direct Manipulation | 3 | `NP-T1-P3-12`, `NP-T1-P3-13` | `NP-T2-P3-11` | `NP-T3-07` | `NP-T4-S2`, `NP-T4-R08` | [x] |
| **F31** | Calendar View & Gallery View | 3 | `NP-T1-P3-14`, `NP-T1-P3-15` | `NP-T2-P3-12` | `NP-T3-08` | `NP-T4-S2`, `NP-T4-R08` | [x] |
| **F32** | Sidebar Drag-and-Drop Reorder & Nesting | 3 | `NP-T1-P3-16` | `NP-T2-P3-13`, `NP-T2-P3-14` | `NP-T3-09` | `NP-T4-S4`, `NP-T4-R09` | [x] |
| **F33** | Upgraded Command Palette & Search API | 3 | `NP-T1-P3-17`, `NP-T1-P3-18` | `NP-T2-P3-15`, `NP-T2-P3-16` | `NP-T3-09` | `NP-T4-S4`, `NP-T4-S6`, `NP-T4-R09` | [x] |
| **F34** | Collaboration Migration `0009` & Schemas | 4 | `NP-T1-P4-01` | `NP-T2-P4-01` | — | — | [x] |
| **F35** | Inline Comments (Text Anchors) | 4 | `NP-T1-P4-02` | `NP-T2-P4-02`, `NP-T2-P4-03` | `NP-T3-04`, `NP-T3-10` | `NP-T4-S3`, `NP-T4-R10` | [x] |
| **F36** | Inbox / Notifications | 4 | `NP-T1-P4-03`, `NP-T1-P4-04` | `NP-T2-P4-04`, `NP-T2-P4-05` | `NP-T3-04`, `NP-T3-11` | `NP-T4-S3`, `NP-T4-S6`, `NP-T4-R10` | [x] |
| **F37** | Activity Log per Task & Page | 4 | `NP-T1-P4-05` | `NP-T2-P4-06` | `NP-T3-10`, `NP-T3-11` | `NP-T4-S3`, `NP-T4-S5`, `NP-T4-S6`, `NP-T4-R10` | [x] |
| **F38** | Realtime Co-editing (Yjs CRDT + Cursors) | 4 | `NP-T1-P4-06` | `NP-T2-P4-07`, `NP-T2-P4-08`, `NP-T2-P4-09` | `NP-T3-10`, `NP-T3-11` | `NP-T4-S3`, `NP-T4-S5`, `NP-T4-R10` | [x] |
| **F39** | Page Version History & Restore | 4 | `NP-T1-P4-07` | `NP-T2-P4-10`, `NP-T2-P4-11` | `NP-T3-05` | `NP-T4-S1`, `NP-T4-S5`, `NP-T4-S6`, `NP-T4-R10` | [x] |

---

## 3. Verified Commands & M5 Unification Guide

### Standalone Execution (Before/During M5)
```bash
# Static compilation & test discovery
python3 -X utf8 -m py_compile e2e/*notion_parity*.py
python3 -X utf8 e2e/verify_notion_parity.py --list-tests

# Incremental per-tier / per-phase execution against teamdesk_test
npm run build && NODE_ENV=test npm run db:migrate && NODE_ENV=test npm run db:seed
python3 -X utf8 e2e/verify_notion_parity.py --tier 1 --report-json e2e_out/np_t1.json
python3 -X utf8 e2e/verify_notion_parity.py --tier 2 --report-json e2e_out/np_t2.json
python3 -X utf8 e2e/verify_notion_parity.py --tier 3 --report-json e2e_out/np_t3.json
python3 -X utf8 e2e/verify_notion_parity.py --tier 4 --report-json e2e_out/np_t4.json
```

### M5 Zero-Adapter Merge into `e2e/verify_teamdesk.py` (COMPLETED)
Every test in `TIER1_PARITY_TESTS`..`TIER4_PARITY_TESTS` is a frozen `ParityTestCase(TestCase)` (`isinstance(tc, TestCase) == True`) with disjoint unique IDs (`NP-T1..T4-*`) and disjoint areas (`13..16` vs legacy `01..12`). In M5 (F41), `e2e/verify_teamdesk.py` spliced them directly into `ALL_TESTS` (**281 total E2E tests** = `149` legacy + `132` Notion Parity), added `--suite legacy|parity|all` / `--phase 1..4|all` / live-DB guard (`validate_test_database_url`), aligned UI login helpers to the Notion 2-step Login flow (`#login-email` -> `Tiếp tục` -> `#login-password` -> `Đăng nhập vào Workspace`), and passed **281/281 (0 failed, 0 console/page/HTTP/cleanup errors)** against `teamdesk_test`.
