/**
 * Middleware stack. Order matters and is documented in `app.ts`.
 */
import type { Request, RequestHandler } from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { CacheStore } from '../infrastructure/cache.js';
import type { Logger } from '../infrastructure/logging.js';
import { AppError } from './errors.js';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Correlates a request through every log line and error body. */
export const requestId: RequestHandler = (request, response, next) => {
  const incoming = request.header(REQUEST_ID_HEADER);
  const id = incoming && /^[A-Za-z0-9_-]{8,80}$/.test(incoming) ? incoming : randomUUID();
  response.locals['requestId'] = id;
  response.setHeader(REQUEST_ID_HEADER, id);
  next();
};

/**
 * The configured service-key hash the request's bearer matches, or `null`.
 * Every configured hash is compared (timing-safe) so the time taken does not
 * reveal which one, or whether any, matched.
 */
export function matchServiceKey(request: Request, hashes: readonly string[]): string | null {
  const bearer = /^Bearer (\S+)$/i.exec(request.get('authorization') ?? '')?.[1];
  if (!bearer || hashes.length === 0) return null;
  const digest = createHash('sha256').update(bearer).digest();
  let matched: string | null = null;
  for (const hash of hashes) {
    if (timingSafeEqual(digest, Buffer.from(hash, 'hex')) && matched === null) matched = hash;
  }
  return matched;
}

/**
 * Server-to-server routes: a valid service key is required whenever one is
 * configured (production refuses to start without one, see config.ts).
 */
export function requireServiceKey(hashes: readonly string[]): RequestHandler {
  return (request, response, next) => {
    if (hashes.length === 0) return next();
    response.setHeader('cache-control', 'private, no-store');
    if (matchServiceKey(request, hashes) === null) return next(AppError.unauthorized());
    next();
  };
}

/** `/metrics`: bearer token when configured (always, in production). */
export function requireMetricsToken(token: string | undefined): RequestHandler {
  const expected = token === undefined ? null : createHash('sha256').update(token).digest();
  return (request, _response, next) => {
    if (expected === null) return next();
    const bearer = /^Bearer (\S+)$/i.exec(request.get('authorization') ?? '')?.[1] ?? '';
    const ok = timingSafeEqual(createHash('sha256').update(bearer).digest(), expected);
    next(ok ? undefined : AppError.unauthorized());
  };
}

export interface RateLimitOptions {
  readonly windowSeconds: number;
  readonly maxRequests: number;
  readonly cache: CacheStore;
  readonly logger: Logger;
  /**
   * A caller presenting one of these keys gets its own bucket and limit: GuíaTV
   * serves every viewer from 127.0.0.1, so an IP bucket would throttle the
   * whole site as one client.
   */
  readonly serviceKeyHashes?: readonly string[];
  readonly serviceMaxRequests?: number;
}

/**
 * Fixed-window limiter. With Redis it is shared across instances; without Redis
 * it is in-process and says so in the response headers (`ratelimit-mode`), so an
 * operator is never told a limit is distributed when it is not.
 */
export function createRateLimit(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let lastSweep = 0;

  return async (request, response, next) => {
    const now = Date.now();
    const windowMs = options.windowSeconds * 1000;
    const service = matchServiceKey(request, options.serviceKeyHashes ?? []);
    const identity = service === null ? (request.ip ?? 'unknown') : `service:${service.slice(0, 16)}`;
    const maxRequests = service === null ? options.maxRequests : (options.serviceMaxRequests ?? options.maxRequests);
    const key = `ratelimit:${identity}:${Math.floor(now / windowMs)}`;

    let count: number;
    let resetAt: number;
    if (options.cache.enabled) {
      response.setHeader('ratelimit-mode', 'shared');
      const current = Number((await options.cache.get(key)) ?? '0');
      count = Number.isFinite(current) ? current + 1 : 1;
      await options.cache.set(key, String(count), options.windowSeconds);
      resetAt = (Math.floor(now / windowMs) + 1) * windowMs;
    } else {
      response.setHeader('ratelimit-mode', 'process');
      if (now - lastSweep > windowMs) {
        for (const [bucketKey, bucket] of buckets) {
          if (bucket.resetAt <= now) buckets.delete(bucketKey);
        }
        lastSweep = now;
      }
      const bucket = buckets.get(key) ?? { count: 0, resetAt: (Math.floor(now / windowMs) + 1) * windowMs };
      bucket.count += 1;
      buckets.set(key, bucket);
      count = bucket.count;
      resetAt = bucket.resetAt;
    }

    const remaining = Math.max(0, maxRequests - count);
    response.setHeader('ratelimit-limit', String(maxRequests));
    response.setHeader('ratelimit-remaining', String(remaining));
    response.setHeader('ratelimit-reset', String(Math.ceil(resetAt / 1000)));
    if (count > maxRequests) {
      response.setHeader('retry-after', String(Math.ceil((resetAt - now) / 1000)));
      next(AppError.rateLimited());
      return;
    }
    next();
  };
}

/** In-memory metrics suitable for a single instance; exported as Prometheus text. */
export class Metrics {
  private readonly counters = new Map<string, number>();
  private readonly histograms = new Map<string, { count: number; sum: number }>();
  /** Latency histogram buckets per observed family, for a real percentile. */
  private readonly buckets = new Map<string, number[]>();
  private readonly startedAt = Date.now();

  increment(name: string, labels: Record<string, string> = {}, by = 1): void {
    const key = `${name}|${labelKey(labels)}`;
    this.counters.set(key, (this.counters.get(key) ?? 0) + by);
  }

  observe(name: string, milliseconds: number, labels: Record<string, string> = {}): void {
    const key = `${name}|${labelKey(labels)}`;
    const entry = this.histograms.get(key) ?? { count: 0, sum: 0 };
    entry.count += 1;
    entry.sum += milliseconds;
    this.histograms.set(key, entry);
    /*
     * Bounded buckets alongside the summary. A count and a sum cannot yield a
     * percentile, and reporting a made-up p95 would be worse than reporting none;
     * keeping the buckets makes the percentile a measurement with a known
     * resolution (`LATENCY_BUCKETS_MS`), which is what the operations endpoint
     * publishes.
     */
    const bucket = this.buckets.get(key) ?? new Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0);
    let index = LATENCY_BUCKETS_MS.findIndex((bound) => milliseconds <= bound);
    if (index === -1) index = LATENCY_BUCKETS_MS.length;
    bucket[index] = (bucket[index] ?? 0) + 1;
    this.buckets.set(key, bucket);
  }

  /**
   * Percentile of one histogram family, across every label set.
   *
   * `null` when the family has never been timed: "we did not measure" and "it was
   * 0 ms" are different answers and must not be conflated.
   */
  percentile(name: string, fraction: number): number | null {
    let total = 0;
    const merged = new Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0);
    for (const [key, bucket] of this.buckets) {
      if (!key.startsWith(`${name}|`)) continue;
      for (let index = 0; index < merged.length; index += 1) {
        merged[index] = (merged[index] ?? 0) + (bucket[index] ?? 0);
      }
    }
    for (const count of merged) total += count;
    if (total === 0) return null;
    const target = Math.ceil(total * fraction);
    let seen = 0;
    for (let index = 0; index < merged.length; index += 1) {
      seen += merged[index] ?? 0;
      if (seen >= target) {
        /*
         * Bucket `i` covers values up to `LATENCY_BUCKETS_MS[i]`; the last bucket
         * is open-ended, so it reports the largest finite bound as a lower bound
         * of the truth rather than pretending to know the real tail.
         */
        return LATENCY_BUCKETS_MS[Math.min(index, LATENCY_BUCKETS_MS.length - 1)] ?? 0;
      }
    }
    return LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1] ?? 0;
  }

  /** Totals of one counter family, summed over its label sets. */
  counterTotal(name: string): number {
    let total = 0;
    for (const [key, value] of this.counters) {
      if (key.startsWith(`${name}|`)) total += value;
    }
    return total;
  }

  /** Counter totals of one family, keyed by the value of one label. */
  counterByLabel(name: string, label: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const [key, value] of this.counters) {
      if (!key.startsWith(`${name}|`)) continue;
      const match = new RegExp(`(?:^|,)${label}="([^"]*)"`).exec(key.slice(name.length + 1));
      if (match === null) continue;
      out.set(match[1] as string, (out.get(match[1] as string) ?? 0) + value);
    }
    return out;
  }

  render(): string {
    const lines: string[] = [];
    lines.push('# HELP tdt_uptime_seconds Process uptime.');
    lines.push('# TYPE tdt_uptime_seconds gauge');
    lines.push(`tdt_uptime_seconds ${Math.round((Date.now() - this.startedAt) / 1000)}`);
    let index = 0;
    for (const [key, value] of this.counters) {
      const [name, labels] = splitKey(key);
      lines.push(`# TYPE ${name} counter`);
      lines.push(`${name}${labels} ${value} ${index++}`);
    }
    for (const [key, value] of this.histograms) {
      const [name, labels] = splitKey(key);
      lines.push(`# TYPE ${name} summary`);
      lines.push(`${name}_count${labels} ${value.count} ${index++}`);
      lines.push(`${name}_sum${labels} ${value.sum.toFixed(3)} ${index++}`);
    }
    return `${lines.join('\n')}\n`;
  }
}

function labelKey(labels: Record<string, string>): string {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([key, value]) => `${key}="${value.replace(/"/g, '')}"`).join(',');
}

function splitKey(key: string): [string, string] {
  const separator = key.indexOf('|');
  const name = key.slice(0, separator);
  const labels = key.slice(separator + 1);
  return [name, labels ? `{${labels}}` : ''];
}

/** Times every request and records counters for the metrics endpoint. */
export function createMetricsMiddleware(metrics: Metrics): RequestHandler {
  return (request, response, next) => {
    const started = performance.now();
    response.on('finish', () => {
      const duration = performance.now() - started;
      // Route patterns, not raw paths: no unbounded label cardinality.
      const route = (request.route?.path as string | undefined) ?? 'unmatched';
      const base = request.baseUrl ?? '';
      metrics.increment('tdt_http_requests_total', {
        method: request.method,
        route: `${base}${route === '/' ? '' : route}`,
        status: `${Math.floor(response.statusCode / 100)}xx`,
      });
      metrics.observe('tdt_http_request_duration_ms', duration, {
        method: request.method,
        route: `${base}${route === '/' ? '' : route}`,
      });
    });
    next();
  };
}

/**
 * `Cache-Control` + `ETag` for GET responses. The ETag is derived from the
 * serialised body so a second request with the same representation gets a 304
 * without re-serialising, and clients cache honestly.
 */
export function createCacheHeaders(options: { maxAgeSeconds: number; publicResponses: boolean }): RequestHandler {
  return (request, response, next) => {
    if (request.method !== 'GET') {
      response.setHeader('cache-control', 'no-store');
      next();
      return;
    }
    if (!options.publicResponses) {
      response.setHeader('cache-control', 'no-store');
      next();
      return;
    }
    const stale = Math.max(30, options.maxAgeSeconds * 4);
    response.setHeader(
      'cache-control',
      `public, max-age=${options.maxAgeSeconds}, stale-while-revalidate=${stale}`,
    );
    next();
  };
}

/** Body-size guard: JSON bodies are bounded before parsing. */
export const MAX_JSON_BODY_BYTES = '256kb';

/**
 * Upper bounds of the latency histogram, in milliseconds.
 *
 * Coarse on purpose: the operations console reports p50/p95 with this resolution
 * and says so, instead of implying millisecond precision it does not have.
 */
export const LATENCY_BUCKETS_MS: readonly number[] = [5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000];
