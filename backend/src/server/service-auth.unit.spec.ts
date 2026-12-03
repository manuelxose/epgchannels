/**
 * Production hardening for the GuíaTV microservice (D-027): rotating service
 * keys, a private `/metrics`, and a config that refuses to start open.
 */
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../config/config.js';
import { matchServiceKey, requireMetricsToken, requireServiceKey } from './middleware.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const req = (authorization?: string) =>
  ({ get: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : undefined) }) as unknown as Request;
const res = () => ({ setHeader: () => undefined }) as unknown as Response;
const run = (handler: ReturnType<typeof requireServiceKey>, request: Request): unknown => {
  let passed: unknown = 'not-called';
  handler(request, res(), (error?: unknown) => { passed = error; });
  return passed;
};

describe('service key', () => {
  const hashes = [sha('old-key'), sha('new-key')];

  it('accepts every configured key, so a rotation has no gap', () => {
    expect(matchServiceKey(req('Bearer old-key'), hashes)).toBe(hashes[0]);
    expect(matchServiceKey(req('Bearer new-key'), hashes)).toBe(hashes[1]);
    expect(matchServiceKey(req('Bearer other'), hashes)).toBeNull();
    expect(matchServiceKey(req(), hashes)).toBeNull();
  });

  it('refuses a missing or wrong key, and is open only when none is configured', () => {
    expect(run(requireServiceKey(hashes), req())).toMatchObject({ status: 401 });
    expect(run(requireServiceKey(hashes), req('Bearer other'))).toMatchObject({ status: 401 });
    expect(run(requireServiceKey(hashes), req('Bearer new-key'))).toBeUndefined();
    expect(run(requireServiceKey([]), req())).toBeUndefined();
  });
});

describe('/metrics token', () => {
  it('requires the bearer token when configured', () => {
    const guard = requireMetricsToken('a-metrics-token-of-24-chars');
    expect(run(guard, req())).toMatchObject({ status: 401 });
    expect(run(guard, req('Bearer nope'))).toMatchObject({ status: 401 });
    expect(run(guard, req('Bearer a-metrics-token-of-24-chars'))).toBeUndefined();
  });
});

describe('production config', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://127.0.0.1:27117/?replicaSet=rs0', MONGODB_DB: 'x' };

  it('refuses to start with /integration open or /metrics public', () => {
    expect(() => loadConfig({ ...base, METRICS_TOKEN: 'a-metrics-token-of-24-chars' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SERVICE_API_KEY_SHA256: sha('k') })).toThrow(ConfigError);
  });

  it('parses a key list and a trust-proxy hop count', () => {
    const config = loadConfig({
      ...base, SERVICE_API_KEY_SHA256: `${sha('a')}, ${sha('b')}`, METRICS_TOKEN: 'a-metrics-token-of-24-chars', TRUST_PROXY: '2',
    });
    expect(config.SERVICE_API_KEY_SHA256).toEqual([sha('a'), sha('b')]);
    expect(config.TRUST_PROXY).toBe(2);
  });
});
