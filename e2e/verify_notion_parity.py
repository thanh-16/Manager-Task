"""Main CLI entrypoint for TeamDesk Notion Parity 4-Tier Opaque-Box Playwright E2E Suite (Phases 1–4, F02–F39)."""

from __future__ import annotations

import argparse
import json
import sys
import time
import traceback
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
from e2e_helpers import ApiClient, CleanupRegistry, E2EContext, ScopedAuditor
from e2e_runner import ManagedServers
from notion_parity_helpers import ParityTestCase
from tier1_notion_parity import TIER1_PARITY_TESTS
from tier2_notion_parity import TIER2_PARITY_TESTS
from tier3_notion_parity import TIER3_PARITY_TESTS
from tier4_notion_parity import TIER4_PARITY_TESTS


ALL_PARITY_TESTS: list[ParityTestCase] = [
    *TIER1_PARITY_TESTS,
    *TIER2_PARITY_TESTS,
    *TIER3_PARITY_TESTS,
    *TIER4_PARITY_TESTS,
]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="TeamDesk Notion Parity 4-Tier Opaque-Box Playwright E2E Suite (Phases 1–4, F02–F39)"
    )
    parser.add_argument(
        "--tier",
        choices=["1", "2", "3", "4", "all"],
        default="all",
        help="Select which test tier to execute (default: all).",
    )
    parser.add_argument(
        "--phase",
        choices=["1", "2", "3", "4", "all"],
        default="all",
        help="Select which Notion Parity phase (1..4) to execute (default: all).",
    )
    parser.add_argument(
        "--filter",
        default=None,
        help="Run only tests whose test_id, title, or feature tag (e.g. F14) matches this case-insensitive substring.",
    )
    parser.add_argument(
        "--no-spawn",
        action="store_true",
        help="Do not spawn local API/Web servers; attach to already-running --api-url and --base-url.",
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help=f"Target TeamDesk Web SPA URL (default: {DEFAULT_WEB_URL}).",
    )
    parser.add_argument(
        "--api-url",
        default=None,
        help=f"Target TeamDesk API URL (default: {DEFAULT_API_URL}).",
    )
    parser.add_argument(
        "--web-port",
        type=int,
        default=None,
        help="Optional local Web port override (http://127.0.0.1:<port>) when --base-url is omitted.",
    )
    parser.add_argument(
        "--api-port",
        type=int,
        default=None,
        help="Optional local API port override (http://127.0.0.1:<port>) when --api-url is omitted.",
    )
    parser.add_argument(
        "--database-url",
        default=DEFAULT_DATABASE_URL,
        help="Optional PostgreSQL connection string override when spawning API (validated against live DB guard).",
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


def select_tests(
    tier: str,
    phase: str = "all",
    filter_substr: str | None = None,
) -> list[ParityTestCase]:
    selected = ALL_PARITY_TESTS
    if tier != "all":
        selected = [t for t in selected if str(t.tier) == tier]
    if phase != "all":
        selected = [t for t in selected if str(t.phase) == phase]
    if filter_substr:
        needle = filter_substr.lower()
        selected = [
            t
            for t in selected
            if needle in t.test_id.lower()
            or needle in t.title.lower()
            or any(needle in feat.lower() for feat in t.features)
        ]
    return selected


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    selected = select_tests(args.tier, args.phase, args.filter)
    if not selected:
        print(
            f"[E2E-Parity] ERROR: Zero tests matched (--tier={args.tier}, --phase={args.phase}, --filter={args.filter!r}). "
            "Refusing hollow 0-test pass.",
            file=sys.stderr,
        )
        return 2

    if args.list_tests:
        for tc in selected:
            feats = ",".join(tc.features)
            print(f"{tc.test_id}\tTier {tc.tier}\tPhase {tc.phase}\t[{feats}]\t{tc.title}")
        p_counts = {p: sum(1 for t in selected if t.phase == p) for p in (1, 2, 3, 4)}
        print(
            f"Total: {len(selected)} tests "
            f"(Phases: P1={p_counts[1]}, P2={p_counts[2]}, P3={p_counts[3]}, P4={p_counts[4]})"
        )
        return 0

    api_url = (
        args.api_url
        or (f"http://127.0.0.1:{args.api_port}" if args.api_port else DEFAULT_API_URL)
    ).rstrip("/")
    web_url = (
        args.base_url
        or (f"http://127.0.0.1:{args.web_port}" if args.web_port else DEFAULT_WEB_URL)
    ).rstrip("/")

    database_url = args.database_url
    if not args.no_spawn:
        database_url = validate_test_database_url(database_url)

    screenshot_dir = Path(args.screenshot_dir).resolve()
    screenshot_dir.mkdir(parents=True, exist_ok=True)
    run_id = uuid4().hex[:8]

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
            f"[E2E-Parity] Run {run_id}: API={api_url} WEB={web_url} "
            f"| Executing {len(selected)} tests (tier={args.tier}, phase={args.phase})..."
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
                    results.append(
                        {
                            "test_id": tc.test_id,
                            "tier": tc.tier,
                            "area": tc.area,
                            "phase": tc.phase,
                            "features": list(tc.features),
                            "title": tc.title,
                            "status": status,
                            "duration_ms": dur_ms,
                            "error": err_msg or None,
                        }
                    )
                    tag = "PASS" if status == "PASS" else "FAIL"
                    print(f"[{idx:03d}/{len(selected):03d}] {tag} {tc.test_id} ({dur_ms}ms) - {tc.title}")
                    if err_msg:
                        print(f"    -> {err_msg.splitlines()[0]}")
            finally:
                failed_count = sum(1 for r in results if r["status"] == "FAIL")
                should_cleanup = args.cleanup == "always" or (args.cleanup == "on-pass" and failed_count == 0)
                if should_cleanup:
                    try:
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

    report_payload = {
        "run_id": run_id,
        "api_url": api_url,
        "web_url": web_url,
        "tier_filter": args.tier,
        "phase_filter": args.phase,
        "total": len(results),
        "passed": passed,
        "failed": failed,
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
        f"[E2E-Parity] Summary: {passed}/{len(results)} PASSED, {failed} FAILED in {total_ms}ms "
        f"(console_errors={len(auditor.console_errors)}, page_errors={len(auditor.page_errors)}, "
        f"unexpected_http={len(auditor.unexpected_http)}, cleanup_warnings={len(cleanup_warnings)})"
    )
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
