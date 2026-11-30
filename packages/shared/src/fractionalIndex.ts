/**
 * Lexicographic Fractional Indexing (Base-62 ASCII-ordered)
 * Guarantees strict string ordering compatible with PostgreSQL `COLLATE "C"` / standard ASCII sort
 * so reordering pages, blocks, or Kanban cards updates only 1 DB row in O(1).
 *
 * Mathematical Invariant:
 * - No valid key may end with MIN_CHAR ('0'), which guarantees that for ANY two valid keys a < b,
 *   a strictly intermediate key m (a < m < b) ALWAYS exists without infinite loops.
 * - Key length is strictly bounded to <= 128 characters (matching VARCHAR(128)).
 */

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = ALPHABET.length; // 62
const MID_CHAR = ALPHABET[Math.floor(BASE / 2)]!; // 'V'
const MIN_CHAR = ALPHABET[0]!; // '0'
const MAX_CHAR = ALPHABET[BASE - 1]!; // 'z'
const MAX_KEY_LENGTH = 128;

function isValidKey(key: string): boolean {
  if (!key || key.length > MAX_KEY_LENGTH) return false;
  if (key.endsWith(MIN_CHAR)) return false;
  for (let i = 0; i < key.length; i++) {
    if (ALPHABET.indexOf(key[i]!) === -1) return false;
  }
  return true;
}

function charIndex(str: string, index: number, defaultIndex: number): number {
  if (index >= str.length) return defaultIndex;
  const idx = ALPHABET.indexOf(str[index]!);
  if (idx === -1) {
    throw new RangeError(`Invalid fractional index character '${str[index]}' at position ${index}`);
  }
  return idx;
}

function midpointBetween(a: string, b: string): string {
  if (a >= b) {
    throw new RangeError(`Fractional index lower bound '${a}' must be strictly less than upper bound '${b}'`);
  }

  let prefix = '';
  let i = 0;
  while (i < MAX_KEY_LENGTH) {
    const lo = charIndex(a, i, 0);
    const hi = i < b.length ? charIndex(b, i, BASE) : BASE;

    if (lo === hi) {
      prefix += ALPHABET[lo]!;
      i++;
      continue;
    }

    if (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const candidate = prefix + ALPHABET[mid]!;
      if (candidate.length <= MAX_KEY_LENGTH && !candidate.endsWith(MIN_CHAR) && candidate > a && candidate < b) {
        return candidate;
      }
    }

    // Adjacent digits: keep `lo` and find a suffix strictly > remainder of `a`
    prefix += ALPHABET[lo]!;
    i++;
    while (i < MAX_KEY_LENGTH) {
      const nextLo = charIndex(a, i, 0);
      if (nextLo < BASE - 1) {
        const mid = Math.floor((nextLo + BASE) / 2);
        const candidate = prefix + ALPHABET[mid]!;
        if (candidate.length <= MAX_KEY_LENGTH && !candidate.endsWith(MIN_CHAR) && candidate > a && candidate < b) {
          return candidate;
        }
      }
      prefix += ALPHABET[nextLo]!;
      i++;
    }
    break;
  }

  throw new RangeError(`Cannot generate fractional key between '${a}' and '${b}' within ${MAX_KEY_LENGTH} chars`);
}

function decrementKey(key: string): string {
  const chars = key.split('');
  for (let i = chars.length - 1; i >= 0; i--) {
    const idx = ALPHABET.indexOf(chars[i]!);
    if (idx > 1) {
      chars[i] = ALPHABET[Math.floor(idx / 2)]!;
      return chars.slice(0, i + 1).join('');
    }
    if (idx === 1) {
      chars[i] = MIN_CHAR;
      const candidate = chars.slice(0, i + 1).join('') + MID_CHAR;
      if (candidate.length > MAX_KEY_LENGTH) {
        throw new RangeError(`Fractional key exceeds maximum length ${MAX_KEY_LENGTH}`);
      }
      return candidate;
    }
  }
  throw new RangeError(`Cannot generate fractional key before minimum boundary '${key}'`);
}

function incrementKey(key: string): string {
  const chars = key.split('');
  for (let i = chars.length - 1; i >= 0; i--) {
    const idx = ALPHABET.indexOf(chars[i]!);
    if (idx < BASE - 1) {
      const step = idx + 1 < BASE - 1 ? Math.min(BASE - 1, idx + 4) : BASE - 1;
      chars[i] = ALPHABET[step]!;
      return chars.slice(0, i + 1).join('');
    }
  }
  const candidate = key + MID_CHAR;
  if (candidate.length > MAX_KEY_LENGTH) {
    throw new RangeError(`Fractional key exceeds maximum length ${MAX_KEY_LENGTH}`);
  }
  return candidate;
}

export function generateKeyBetween(lower: string | null | undefined, upper: string | null | undefined): string {
  const a = lower && lower.length > 0 ? lower : null;
  const b = upper && upper.length > 0 ? upper : null;

  if (a !== null && !isValidKey(a)) {
    throw new RangeError(`Invalid lower fractional key: '${a}'`);
  }
  if (b !== null && !isValidKey(b)) {
    throw new RangeError(`Invalid upper fractional key: '${b}'`);
  }
  if (a !== null && b !== null && a >= b) {
    throw new RangeError(`Lower key '${a}' must be strictly less than upper key '${b}'`);
  }

  if (a === null && b === null) {
    return MID_CHAR;
  }
  if (a === null && b !== null) {
    return decrementKey(b);
  }
  if (a !== null && b === null) {
    return incrementKey(a);
  }
  return midpointBetween(a!, b!);
}

export function generateNKeysBetween(
  lower: string | null | undefined,
  upper: string | null | undefined,
  count: number
): string[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`count must be a non-negative integer, received ${count}`);
  }
  if (count === 0) return [];
  if (count === 1) return [generateKeyBetween(lower, upper)];

  // Recursive midpoint split keeps key lengths short O(log N) instead of linear chains
  const mid = Math.floor(count / 2);
  const midKey = generateKeyBetween(lower, upper);
  const leftKeys = generateNKeysBetween(lower, midKey, mid);
  const rightKeys = generateNKeysBetween(midKey, upper, count - mid - 1);
  return [...leftKeys, midKey, ...rightKeys];
}

export function compareFractionalKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export const REBALANCE_KEY_LENGTH_THRESHOLD = 96;

export function isKeyNearLimit(key: string | null | undefined, threshold = REBALANCE_KEY_LENGTH_THRESHOLD): boolean {
  return typeof key === 'string' && key.length >= threshold;
}

export function generateRebalancedKeys(count: number): string[] {
  return generateNKeysBetween(null, null, count);
}

export { ALPHABET as FRACTIONAL_ALPHABET, MIN_CHAR, MAX_CHAR, MAX_KEY_LENGTH };
