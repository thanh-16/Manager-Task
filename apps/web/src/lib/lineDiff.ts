export type DiffLineType = 'same' | 'added' | 'removed';

export interface DiffLine {
  type: DiffLineType;
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface LineDiffResult {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
  truncatedFallback: boolean;
}

const MAX_LCS_CELLS = 200_000;

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return normalized.split('\n');
}

/**
 * Pure-TS, zero-dependency, XSS-safe line-level diff engine.
 * - Strips common prefix & suffix in O(N)
 * - Runs exact LCS DP when midA.length * midB.length <= 200_000
 * - Falls back to deterministic linear-time diff on huge documents (never hangs or OOMs)
 */
export function computeLineDiff(oldText: string, newText: string): LineDiffResult {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  if (a.length === 0 && b.length === 0) {
    return { lines: [], addedCount: 0, removedCount: 0, truncatedFallback: false };
  }

  // Strip common prefix
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  // Strip common suffix without overlapping prefix
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const lines: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;

  for (let i = 0; i < prefix; i += 1) {
    lines.push({ type: 'same', text: a[i]!, oldLine: i + 1, newLine: i + 1 });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  let truncatedFallback = false;

  if (midA.length === 0) {
    for (let j = 0; j < midB.length; j += 1) {
      lines.push({ type: 'added', text: midB[j]!, oldLine: null, newLine: prefix + j + 1 });
      addedCount += 1;
    }
  } else if (midB.length === 0) {
    for (let i = 0; i < midA.length; i += 1) {
      lines.push({ type: 'removed', text: midA[i]!, oldLine: prefix + i + 1, newLine: null });
      removedCount += 1;
    }
  } else if (midA.length * midB.length <= MAX_LCS_CELLS) {
    const m = midA.length;
    const n = midB.length;
    const stride = n + 1;
    const dp = new Uint32Array((m + 1) * stride);

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      const lineA = midA[i]!;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (lineA === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
        } else {
          const down = dp[nextRowOffset + j]!;
          const right = dp[rowOffset + j + 1]!;
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({
          type: 'same',
          text: midA[i]!,
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
        lines.push({
          type: 'removed',
          text: midA[i]!,
          oldLine: prefix + i + 1,
          newLine: null
        });
        removedCount += 1;
        i += 1;
      } else {
        lines.push({
          type: 'added',
          text: midB[j]!,
          oldLine: null,
          newLine: prefix + j + 1
        });
        addedCount += 1;
        j += 1;
      }
    }
    while (i < m) {
      lines.push({
        type: 'removed',
        text: midA[i]!,
        oldLine: prefix + i + 1,
        newLine: null
      });
      removedCount += 1;
      i += 1;
    }
    while (j < n) {
      lines.push({
        type: 'added',
        text: midB[j]!,
        oldLine: null,
        newLine: prefix + j + 1
      });
      addedCount += 1;
      j += 1;
    }
  } else {
    // Deterministic O(N + M) bounded lookahead fallback for huge documents
    truncatedFallback = true;
    const LOOKAHEAD = 32;
    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        lines.push({
          type: 'same',
          text: midA[i]!,
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1
        });
        i += 1;
        j += 1;
        continue;
      }

      let foundA = -1;
      for (let k = 1; k <= LOOKAHEAD && i + k < midA.length; k += 1) {
        if (midA[i + k] === midB[j]) {
          foundA = k;
          break;
        }
      }
      let foundB = -1;
      for (let k = 1; k <= LOOKAHEAD && j + k < midB.length; k += 1) {
        if (midB[j + k] === midA[i]) {
          foundB = k;
          break;
        }
      }

      if (foundA !== -1 && (foundB === -1 || foundA <= foundB)) {
        for (let step = 0; step < foundA; step += 1) {
          lines.push({
            type: 'removed',
            text: midA[i]!,
            oldLine: prefix + i + 1,
            newLine: null
          });
          removedCount += 1;
          i += 1;
        }
      } else if (foundB !== -1) {
        for (let step = 0; step < foundB; step += 1) {
          lines.push({
            type: 'added',
            text: midB[j]!,
            oldLine: null,
            newLine: prefix + j + 1
          });
          addedCount += 1;
          j += 1;
        }
      } else {
        lines.push({
          type: 'removed',
          text: midA[i]!,
          oldLine: prefix + i + 1,
          newLine: null
        });
        removedCount += 1;
        i += 1;
        lines.push({
          type: 'added',
          text: midB[j]!,
          oldLine: null,
          newLine: prefix + j + 1
        });
        addedCount += 1;
        j += 1;
      }
    }
    while (i < midA.length) {
      lines.push({
        type: 'removed',
        text: midA[i]!,
        oldLine: prefix + i + 1,
        newLine: null
      });
      removedCount += 1;
      i += 1;
    }
    while (j < midB.length) {
      lines.push({
        type: 'added',
        text: midB[j]!,
        oldLine: null,
        newLine: prefix + j + 1
      });
      addedCount += 1;
      j += 1;
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    lines.push({
      type: 'same',
      text: a[oldIdx]!,
      oldLine: oldIdx + 1,
      newLine: newIdx + 1
    });
  }

  return {
    lines,
    addedCount,
    removedCount,
    truncatedFallback
  };
}
