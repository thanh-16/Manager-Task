const UTC7_OFFSET_MS = 7 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatUtc7Manual(date: Date): string {
  const shifted = new Date(date.getTime() + UTC7_OFFSET_MS);
  const dd = pad2(shifted.getUTCDate());
  const mm = pad2(shifted.getUTCMonth() + 1);
  const yyyy = shifted.getUTCFullYear();
  const hh = pad2(shifted.getUTCHours());
  const min = pad2(shifted.getUTCMinutes());
  return `${hh}:${min} ${dd}/${mm}/${yyyy}`;
}

export function formatDateTimeUtc7(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(date);
  } catch {
    return formatUtc7Manual(date);
  }
}

export function formatDateOnlyUtc7Safe(value: string | null | undefined): string {
  if (!value) return '';
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (ymdMatch) {
    return `${ymdMatch[3]}/${ymdMatch[2]}/${ymdMatch[1]}`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(date);
  } catch {
    const shifted = new Date(date.getTime() + UTC7_OFFSET_MS);
    return `${pad2(shifted.getUTCDate())}/${pad2(shifted.getUTCMonth() + 1)}/${shifted.getUTCFullYear()}`;
  }
}

export function formatRelativeTimeVi(
  iso: string | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!iso) return '';
  const date = new Date(iso);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return '';

  const diffMs = nowMs - ts;
  if (diffMs < -60_000) {
    return formatDateTimeUtc7(iso);
  }
  if (diffMs < 60_000) {
    return 'Vừa xong';
  }
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) {
    return `${minutes} phút trước`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} giờ trước`;
  }
  const days = Math.floor(hours / 24);
  if (days === 1) {
    return 'Hôm qua';
  }
  if (days < 7) {
    return `${days} ngày trước`;
  }
  return formatDateTimeUtc7(iso);
}
