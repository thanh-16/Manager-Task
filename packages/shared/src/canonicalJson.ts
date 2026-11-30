const MAX_CANONICAL_DEPTH = 64;

/**
 * Recursively normalizes any JSON-compatible value into deterministic key-sorted form:
 * - Object keys are sorted lexicographically (UTF-16 code unit order)
 * - Undefined/function/symbol object properties are omitted (matching JSON.stringify)
 * - Undefined/function/symbol array elements become null (matching JSON.stringify)
 * - Non-finite numbers (NaN, Infinity) become null
 * - Objects with .toJSON() (e.g. Date) are unwrapped before canonicalization
 */
export function canonicalizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new RangeError(`Canonical JSON exceeded maximum nesting depth of ${MAX_CANONICAL_DEPTH}`);
  }

  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'bigint') {
    throw new TypeError('Do not know how to serialize a BigInt in canonical JSON');
  }

  if (typeof value === 'object') {
    const maybeToJson = value as { toJSON?: unknown };
    if (typeof maybeToJson.toJSON === 'function') {
      return canonicalizeJsonValue((maybeToJson as { toJSON: () => unknown }).toJSON(), depth + 1);
    }

    if (Array.isArray(value)) {
      return value.map((item) => {
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
          return null;
        }
        return canonicalizeJsonValue(item, depth + 1);
      });
    }

    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const prop = record[key];
      if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') {
        continue;
      }
      Object.defineProperty(out, key, {
        value: canonicalizeJsonValue(prop, depth + 1),
        enumerable: true,
        configurable: true,
        writable: true
      });
    }
    return out;
  }

  // Top-level undefined, function, or symbol
  return null;
}

/**
 * Produces a deterministic JSON string independent of object key insertion order.
 * Zero Node-only dependencies; safe for both browser and Node.js runtimes.
 */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value));
}

/**
 * Cross-platform SHA-256 hex digest of canonicalized JSON using WebCrypto.
 */
export async function canonicalJsonSha256Hex(value: unknown): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto subtle API is not available in this runtime.');
  }
  const encoded = new TextEncoder().encode(canonicalJsonStringify(value));
  const digest = await subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0');
  }
  return hex;
}
