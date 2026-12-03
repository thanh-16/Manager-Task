"""Main CLI entrypoint for the unified TeamDesk 4-Tier Opaque-Box Playwright E2E Suite.

M5 (F41) unification: 149 legacy tests (areas 01..12) + 132 Notion Parity tests
(``ParityTestCase(TestCase)``, areas 13..16, Phases 1-4, F02-F39) = 281 tests under one runner.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import traceback
from collections import Counter
from pathlib import Path
from uuid import uuid4

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

from playwright.sync_api import sync_playwright

from e2e_config import (
    DEFAULT_API_URL,
    DEFAULT_DATABASE_URL,
    DEFAULT_SCREENSHOT_DIR,
    DEFAULT_WEB_URL,
    validate_test_database_url,
)
from e2e_helpers import ApiClient, CleanupRegistry, E2EContext, ScopedAuditor, TestCase
from e2e_runner import ManagedServers
from notion_parity_helpers import ParityTestCase
from tier1_features import TIER1_TESTS
from tier1_notion_parity import TIER1_PARITY_TESTS
from tier2_boundaries import TIER2_TESTS
from tier2_notion_parity import TIER2_PARITY_TESTS
from tier3_cross_feature import TIER3_TESTS
from tier3_notion_parity import TIER3_PARITY_TESTS
from tier4_notion_parity import TIER4_PARITY_TESTS
from tier4_scenarios_mobile import TIER4_TESTS


LEGACY_TESTS: list[TestCase] = [*TIER1_TESTS, *TIER2_TESTS, *TIER3_TESTS, *TIER4_TESTS]
PARITY_TESTS: list[TestCase] = [
    *TIER1_PARITY_TESTS,
    *TIER2_PARITY_TESTS,
    *TIER3_PARITY_TESTS,
    *TIER4_PARITY_TESTS,
]
# Zero-adapter splice (TEST_READY.md §3): legacy Tiers 1-4 run first, then Notion Parity Tiers 1-4,
# preserving the exact intra-suite ordering each suite was validated under.
ALL_TESTS: list[TestCase] = [*LEGACY_TESTS, *PARITY_TESTS]


def assert_unique_test_ids(tests: list[TestCase]) -> None:
    id_counts = Counter(tc.test_id for tc in tests)
    duplicates = sorted(test_id for test_id, count in id_counts.items() if count > 1)
    if duplicates:
        raise RuntimeError(f"Duplicate E2E test IDs in unified suite: {duplicates}")


assert_unique_test_ids(ALL_TESTS)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="TeamDesk unified 4-Tier Opaque-Box Playwright E2E Verification Suite (legacy + Notion Parity)"
    )
    parser.add_argument(
        "--tier",
        choices=["1", "2", "3", "4", "all"],
        default="all",
        help="Select which test tier to execute (default: all).",
    )
    parser.add_argument(
        "--suite",
        choices=["legacy", "parity", "all"],
        default="all",
        help="Select legacy (149), Notion Parity (132), or all (281) tests (default: all).",
    )
    parser.add_argument(
        "--phase",
        choices=["1", "2", "3", "4", "all"],
        default="all",
        help="Restrict to Notion Parity tests of this phase (only parity tests carry a phase).",
    )
    parser.add_argument(
        "--no-spawn",
        action="store_true",
        help="Do not spawn local API/Web servers; attach to already-running --api-url and --base-url.",
    )
    parser.add_argument(
        "--base-url",
        default=DEFAULT_WEB_URL,
        help=f"Target TeamDesk Web SPA URL (default: {DEFAULT_WEB_URL}).",
    )
    parser.add_argument(
        "--api-url",
        default=DEFAULT_API_URL,
        help=f"Target TeamDesk API URL (default: {DEFAULT_API_URL}).",
    )
    parser.add_argument(
        "--database-url",
        default=DEFAULT_DATABASE_URL,
        help="PostgreSQL connection string when spawning API (must target a '*test*' database).",
    )
    parser.add_argument(
        "--headed",
        action="store_true",
        help="Launch Chromium with headless=False for visual inspection.",
    )
    parser.add_argument(
        "--screenshot-dir",
        default=str(DEFAULT_SCREENSHOT_DIR),
        help=f"Directory for screenshots, logs, and artifacts (default: {DEFAULT_SCREENSHOT_DIR}).",
    )
    parser.add_argument(
        "--report-json",
        default=None,
        help="Optional path to write structured JSON test results.",
    )
    parser.add_argument(
        "--filter",
        default=None,
        help="Run only tests whose ID, title, or Notion Parity feature tag (e.g. F14) matches this substring.",
    )
    parser.add_argument(
        "--cleanup",
        choices=["always", "on-pass", "never"],
        default="always",
        help="Control CleanupRegistry teardown behavior (default: always).",
    )
    parser.add_argument(
        "--list-tests",
        action="store_true",
        help="List all matching tests and exit without running servers or browser.",
    )
    return parser


def is_parity_test(tc: TestCase) -> bool:
    return isinstance(tc, ParityTestCase)


def select_tests(
    tier: str,
    filter_substr: str | None,
    suite: str = "all",
    phase: str = "all",
) -> list[TestCase]:
    selected = ALL_TESTS
    if suite == "legacy":
        selected = [t for t in selected if not is_parity_test(t)]
    elif suite == "parity":
        selected = [t for t in selected if is_parity_test(t)]
    if phase != "all":
        selected = [t for t in selected if isinstance(t, ParityTestCase) and str(t.phase) == phase]
    if tier != "all":
        selected = [t for t in selected if str(t.tier) == tier]
    if filter_substr:
        needle = filter_substr.lower()
        selected = [
            t
            for t in selected
            if needle in t.test_id.lower()
            or needle in t.title.lower()
            or (isinstance(t, ParityTestCase) and any(needle in feat.lower() for feat in t.features))
        ]
    return selected


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    selected = select_tests(args.tier, args.filter, args.suite, args.phase)
    if not selected:
        print(
            f"[E2E] ERROR: Zero tests matched (--suite={args.suite}, --tier={args.tier}, --phase={args.phase}, "
            f"--filter={args.filter!r}). Refusing hollow 0-test pass.",
            file=sys.stderr,
        )
        return 2

    legacy_count = sum(1 for t in selected if not is_parity_test(t))
    parity_count = len(selected) - legacy_count

    if args.list_tests:
        for tc in selected:
            if isinstance(tc, ParityTestCase):
                extra = f"\tPhase {tc.phase}\t[{','.join(tc.features)}]"
            else:
                extra = "\tLegacy"
            print(f"{tc.test_id}\tTier {tc.tier}\tArea {tc.area:02d}{extra}\t{tc.title}")
        print(f"Total: {len(selected)} tests (legacy={legacy_count}, notion_parity={parity_count})")
        return 0

    database_url = args.database_url
    if not args.no_spawn:
        database_url = validate_test_database_url(database_url)

    screenshot_dir = Path(args.screenshot_dir).resolve()
    screenshot_dir.mkdir(parents=True, exist_ok=True)
    run_id = uuid4().hex[:8]
    api_url = args.api_url.rstrip("/")
    web_url = args.base_url.rstrip("/")

    results: list[dict[str, object]] = []
    cleanup_warnings: list[str] = []
    suite_start = time.monotonic()

    with ManagedServers(
        api_url=api_url,
        web_url=web_url,
        log_dir=screenshot_dir,
        no_spawn=args.no_spawn,
        database_url=database_url,
    ):
        print(
            f"[E2E] Run {run_id}: API={api_url} WEB={web_url} | Executing {len(selected)} tests "
            f"(legacy={legacy_count}, notion_parity={parity_count})..."
        )
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=not args.headed)
            auditor = ScopedAuditor()
            admin_client = ApiClient(api_url)
            cleanup = CleanupRegistry(admin_client)
            ctx = E2EContext(
                run_id=run_id,
                api_url=api_url,
                web_url=web_url,
                screenshot_dir=screenshot_dir,
                browser=browser,
                auditor=auditor,
                cleanup=cleanup,
            )

            try:
                for idx, tc in enumerate(selected, start=1):
                    snap = auditor.snapshot()
                    t0 = time.monotonic()
                    status = "PASS"
                    err_msg = ""
                    try:
                        tc.fn(ctx)
                        auditor.assert_clean_since(snap, tc.test_id)
                    except Exception as exc:
                        status = "FAIL"
                        err_msg = f"{exc}\n{traceback.format_exc(limit=4)}"
                    dur_ms = int((time.monotonic() - t0) * 1000)
                    row: dict[str, object] = {
                        "test_id": tc.test_id,
                        "suite": "parity" if is_parity_test(tc) else "legacy",
                        "tier": tc.tier,
                        "area": tc.area,
                        "title": tc.title,
                        "status": status,
                        "duration_ms": dur_ms,
                        "error": err_msg or None,
                    }
                    if isinstance(tc, ParityTestCase):
                        row["phase"] = tc.phase
                        row["features"] = list(tc.features)
                    results.append(row)
                    tag = "PASS" if status == "PASS" else "FAIL"
                    print(f"[{idx:03d}/{len(selected):03d}] {tag} {tc.test_id} ({dur_ms}ms) - {tc.title}")
                    if err_msg:
                        print(f"    -> {err_msg.splitlines()[0]}")
            finally:
                failed_count = sum(1 for r in results if r["status"] == "FAIL")
                should_cleanup = args.cleanup == "always" or (args.cleanup == "on-pass" and failed_count == 0)
                if should_cleanup:
                    try:
                        # Ensure admin_client is authenticated for cleanup if tests never logged it in
                        if not admin_client.bearer_token:
                            ctx.api_client("admin")
                            cleanup.admin = ctx.api_client("admin")
                        cleanup_warnings = cleanup.cleanup_all()
                    except Exception as exc:
                        cleanup_warnings.append(f"cleanup_bootstrap: {exc}")
                browser.close()

    total_ms = int((time.monotonic() - suite_start) * 1000)
    passed = sum(1 for r in results if r["status"] == "PASS")
    failed = sum(1 for r in results if r["status"] == "FAIL")
    legacy_passed = sum(1 for r in results if r["status"] == "PASS" and r["suite"] == "legacy")
    parity_passed = sum(1 for r in results if r["status"] == "PASS" and r["suite"] == "parity")

    report_payload = {
        "run_id": run_id,
        "api_url": api_url,
        "web_url": web_url,
        "suite_filter": args.suite,
        "tier_filter": args.tier,
        "phase_filter": args.phase,
        "total": len(results),
        "passed": passed,
        "failed": failed,
        "legacy": {"total": legacy_count, "passed": legacy_passed},
        "notion_parity": {"total": parity_count, "passed": parity_passed},
        "duration_ms": total_ms,
        "console_errors": auditor.console_errors,
        "page_errors": auditor.page_errors,
        "unexpected_http": auditor.unexpected_http,
        "cleanup_warnings": cleanup_warnings,
        "results": results,
    }

    if args.report_json:
        report_path = Path(args.report_json)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report_payload, indent=2, ensure_ascii=False), encoding="utf-8")

    print(
        f"[E2E] Summary: {passed}/{len(results)} PASSED, {failed} FAILED in {total_ms}ms "
        f"(legacy={legacy_passed}/{legacy_count}, notion_parity={parity_passed}/{parity_count}, "
        f"console_errors={len(auditor.console_errors)}, page_errors={len(auditor.page_errors)}, "
        f"unexpected_http={len(auditor.unexpected_http)}, cleanup_warnings={len(cleanup_warnings)})"
    )
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
