import type { Context } from 'hono';
import { AppError } from './errors.js';
import type { AgentKeyContext, AppEnv } from '../types.js';

const AGENT_RATE_WINDOW_MS = 60_000;
const MAX_AGENT_RATE_BUCKETS = 10_000;

interface AgentRateBucket {
  count: number;
  resetAt: number;
}

export interface TrustedMcpDispatchContext {
  key: AgentKeyContext;
  traceId: string;
}

export type TrustedMcpDispatchMap = WeakMap<Request, TrustedMcpDispatchContext>;

export class AgentRateLimiter {
  private readonly buckets = new Map<string, AgentRateBucket>();

  constructor(private readonly maxPerMinute: number) {}

  public consume(c: Context<AppEnv>, apiKeyId: string, cost = 1): void {
    const units = Math.max(1, Math.trunc(cost));
    const now = Date.now();
    if (this.buckets.size > 500) {
      for (const [k, b] of this.buckets.entries()) {
        if (now > b.resetAt) this.buckets.delete(k);
      }
      while (this.buckets.size >= MAX_AGENT_RATE_BUCKETS) {
        const oldestKey = this.buckets.keys().next().value;
        if (!oldestKey) break;
        this.buckets.delete(oldestKey);
      }
    }

    const bucket = this.buckets.get(apiKeyId);
    if (!bucket || now > bucket.resetAt) {
      if (units > this.maxPerMinute) {
        c.header('Retry-After', String(Math.ceil(AGENT_RATE_WINDOW_MS / 1000)));
        throw new AppError({
          status: 429,
          title: 'Agent Rate Limit Exceeded',
          detail: `API key exceeded ${this.maxPerMinute} requests per minute. Please retry after the Retry-After interval.`,
          errorCode: 'RATE_LIMITED'
        });
      }
      this.buckets.set(apiKeyId, { count: units, resetAt: now + AGENT_RATE_WINDOW_MS });
      return;
    }

    if (bucket.count + units > this.maxPerMinute) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      throw new AppError({
        status: 429,
        title: 'Agent Rate Limit Exceeded',
        detail: `API key exceeded ${this.maxPerMinute} requests per minute. Please retry after the Retry-After interval.`,
        errorCode: 'RATE_LIMITED'
      });
    }

    bucket.count += units;
  }
}
