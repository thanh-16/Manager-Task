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
