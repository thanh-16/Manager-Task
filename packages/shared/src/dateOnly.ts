/**
 * Timezone-safe date-only utilities for due dates & date custom properties.
 * Avoids off-by-one-day shifts in non-UTC timezones (e.g., Asia/Ho_Chi_Minh UTC+7)
 * when converting between `<input type="date">` (`YYYY-MM-DD`), ISO UTC timestamps,
 * and Vietnamese display strings (`dd/mm/yyyy`).
 */

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})/;

function parseValidDateParts(value: string | null | undefined): [string, string, string] | null {
  if (!value) return null;
  const match = DATE_ONLY_REGEX.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return [match[1]!, match[2]!, match[3]!];
}

/**
 * Normalizes a `YYYY-MM-DD` string from `<input type="date">` into UTC midnight ISO-8601.
 * Returns `null` when empty or invalid.
 */
export function normalizeDateOnlyToIso(dateStr: string | null | undefined): string | null {
  const parts = parseValidDateParts(dateStr);
  return parts ? `${parts[0]}-${parts[1]}-${parts[2]}T00:00:00.000Z` : null;
}

/**
 * Extracts `YYYY-MM-DD` for `<input type="date">` directly from an ISO or date-only string
 * without local timezone shifting. Returns `''` for empty or invalid calendar dates.
 */
export function extractDateOnlyInput(value: string | null | undefined): string {
  const parts = parseValidDateParts(value);
  return parts ? `${parts[0]}-${parts[1]}-${parts[2]}` : '';
}

/**
 * Formats an ISO timestamp or `YYYY-MM-DD` string as `dd/mm/yyyy` without local timezone shifting.
 */
export function formatDateOnlyVi(value: string | null | undefined): string {
  const parts = parseValidDateParts(value);
  return parts ? `${parts[2]}/${parts[1]}/${parts[0]}` : '';
}

const UTC_PLUS_7_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Returns today's calendar date (`YYYY-MM-DD`) in Asia/Ho_Chi_Minh (UTC+7),
 * independent of the host/browser local timezone.
 */
export function getTodayDateOnlyUtc7(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + UTC_PLUS_7_OFFSET_MS);
  const y = String(shifted.getUTCFullYear()).padStart(4, '0');
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Adds a signed integer number of calendar days to a `YYYY-MM-DD` (or ISO) string
 * using pure UTC calendar math (leap-year and month/year-boundary safe).
 * Returns the original string if invalid.
 */
export function addDaysDateOnly(ymd: string, deltaDays: number): string {
  const parts = parseValidDateParts(ymd);
  if (!parts || !Number.isFinite(deltaDays)) return ymd;
  const dt = new Date(
    Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]) + Math.trunc(deltaDays))
  );
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Computes the inclusive ISO-8601 week bounds (Monday..Sunday) containing `ymd`.
 */
export function getIsoWeekBoundsDateOnly(ymd: string): { weekStart: string; weekEnd: string } {
  const parts = parseValidDateParts(ymd);
  if (!parts) return { weekStart: ymd, weekEnd: ymd };
  const normalized = `${parts[0]}-${parts[1]}-${parts[2]}`;
  const dt = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  const daysSinceMonday = (dt.getUTCDay() + 6) % 7; // Mon=0..Sun=6
  const weekStart = addDaysDateOnly(normalized, -daysSinceMonday);
  const weekEnd = addDaysDateOnly(weekStart, 6);
  return { weekStart, weekEnd };
}

