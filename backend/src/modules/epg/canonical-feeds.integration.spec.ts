import { createServer } from 'node:http';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  canonicalFeedsResponseSchema, feedScheduleResponseSchema, programmesResponseSchema,
} from '@tdt/contracts';
import { COLLECTIONS } from '../../infrastructure/mongo.js';
import { safeFetch } from '../../infrastructure/safe-egress.js';
import type { ChannelFeedDoc, EpgSourceDoc } from '../../infrastructure/schema.js';
import { EPG_REFRESH_JOB, runEpgRefreshRound } from '../../jobs/epg-refresh.js';
import { registerScheduledJobs } from '../../jobs/job-control.js';
import { migrate } from '../../migrations/runner.js';
import { createSource, publishedPlayableChannel } from '../../test/fixtures.js';
import { createHarness, type TestHarness } from '../../test/harness.js';
import { EpgIngestionService, fetchCanonicalGuide } from './epg.ingestion.js';

const bootstrapToken = 'canonical-feed-bootstrap-test-only';
let harness: TestHarness;
let token: string;

beforeAll(async () => {
  harness = await createHarness({ ADMIN_BOOTSTRAP_TOKEN: bootstrapToken });
  const credentials = { email: 'feeds@tdt.invalid', password: 'Test-Only-Feed-Password-24' };
  await request(harness.app).post('/api/v1/auth/bootstrap')
    .send({ ...credentials, bootstrapToken, roles: ['admin'] }).expect(201);
  const response = await request(harness.app).post('/api/v1/auth/login').send(credentials).expect(200);
  token = response.body.data.token;
});

afterAll(async () => { await harness?.close(); });

describe('canonical XMLTV feeds over HTTP and MongoDB', () => {
  it('separates regional schedules, pages filtered data and preserves airings on an outage', async () => {
    const channel = await publishedPlayableChannel(harness, 'Canal Nacional');
    const database = harness.context.database;
    const get = (path: string) => request(harness.app).get(`/api/v1${path}`);
    const admin = (path: string) => request(harness.app).post(`/api/v1/admin${path}`).set('Authorization', `Bearer ${token}`);
    const migrated = await migrate(database);
    expect(migrated.applied).toContain('010-canonical-feeds');
    expect(await database.collection<ChannelFeedDoc>(COLLECTIONS.channelFeeds).findOne({ _id: channel._id }))
      .toMatchObject({ key: 'default', channelId: channel._id });

    const sourceBody = {
      name: 'Guía propia de prueba', url: 'https://provider.example.test/schedule.xml.gz',
      evidenceUrl: 'https://provider.example.test/published-rights', licence: 'CC-BY-4.0',
      attribution: 'Parrilla propia para pruebas', timezone: 'UTC', fetchIntervalMinutes: 30,
    };
    await request(harness.app).post('/api/v1/admin/epg/sources').send(sourceBody).expect(401);
    await admin('/epg/sources').send({ ...sourceBody, evidenceUrl: 'no-es-url' }).expect(400);
    const approved = await admin('/epg/sources').send(sourceBody).expect(201);
    const sourceId: string = approved.body.data.id;
    const base = { channelId: channel._id, name: channel.name, country: 'ES', languages: ['es'], timezone: 'UTC', active: true };
    await admin('/epg/feeds').send({ ...base, key: 'default', guide: { sourceId, externalId: 'es' } }).expect(200);
    const regionalInput = { ...base, key: 'mexico', name: 'Canal México', country: 'MX', languages: ['es-MX'],
      timezone: 'America/Mexico_City', guide: { sourceId, externalId: 'mx' } };
    const region = await admin('/epg/feeds').send(regionalInput).expect(200);
    const regionId: string = region.body.data._id;
    const repeat = await admin('/epg/feeds').send(regionalInput).expect(200);
    expect(repeat.body.data._id).toBe(regionId);
    await admin('/epg/feeds').send({ ...regionalInput, key: 'duplicate' }).expect(409);
    const stream = await createSource(harness, channel._id, {
      technicalStatus: 'ok', url: 'https://example.org/mx/master.m3u8',
    });
    await admin(`/epg/feeds/${regionId}/playback`).send({ sourceId: stream._id }).expect(200);
    const playback = await get(`/feeds/${regionId}/playback`).expect(200);
    expect(playback.body.data.playback.options.map(({ sourceId }: { sourceId: string }) => sourceId)).toEqual([stream._id]);

    const stamp = (time: number) => new Date(time).toISOString().slice(0, 19).replace(/[-T:]/g, '') + ' +0000';
    const instant = Date.now();
    const event = (id: string, title: string, category: string, from: number, to: number) =>
      `<programme channel="${id}" start="${stamp(instant + from * 60_000)}" stop="${stamp(instant + to * 60_000)}">` +
      `<title>${title}</title><category>${category}</category></programme>`;
    const payload = gzipSync(`<tv>${event('es', 'Informativo nacional', 'Noticias', -5, 20)}` +
      event('mx', 'Película mexicana', 'Cine', -5, 20) + event('mx', 'Documental mexicano', 'Documental', 20, 40) + '</tv>');
    let unavailable = false;
    let empty = false;
    const validators: (string | undefined)[] = [];
    const upstream = createServer((req, res) => {
      validators.push(req.headers['if-none-match']);
      if (unavailable) { res.writeHead(503); res.end(); return; }
      if (empty) { res.end('<tv></tv>'); return; }
      if (req.headers['if-none-match'] === '"feed-v1"') { res.writeHead(304); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/gzip', etag: '"feed-v1"' });
      res.end(payload);
    }).listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('HTTP fixture did not listen');
    const url = `http://127.0.0.1:${address.port}/epg.xml.gz`;
    const ingestion = new EpgIngestionService(database, harness.context.epg, undefined, (_url, egress, conditional) =>
      fetchCanonicalGuide(url, egress, conditional, (input) => safeFetch({ ...input, allowLoopbackForTests: true })));
    const egress = { timeoutMs: 3_000, blockedHosts: [] };
    const stored = database.collection(COLLECTIONS.feedAirings);
    try {
      registerScheduledJobs([{ name: EPG_REFRESH_JOB, intervalMinutes: 30, enabled: true }]);
      const round = await runEpgRefreshRound({
        database, ingestion, control: harness.context.jobControl, egress,
      });
      expect(round, JSON.stringify(await ingestion.syncRuns.failures())).toMatchObject({ ran: 1, succeeded: 1, failed: 0 });
      expect(await stored.countDocuments()).toBe(3);
      const ids = await stored.distinct('_id');
      const schedule = feedScheduleResponseSchema.parse((await get(`/feeds/${regionId}/schedule`).expect(200)).body);
      expect(schedule.data.feed).toMatchObject({ id: regionId, country: 'MX', epgStatus: 'fresh' });
      expect(schedule.data.onNow?.title).toBe('Película mexicana');
      expect(schedule.data.upNext?.title).toBe('Documental mexicano');
      expect(schedule.data.source).toMatchObject({ id: sourceId, licence: 'CC-BY-4.0' });
      const primary = feedScheduleResponseSchema.parse((await get(`/feeds/${channel._id}/schedule`).expect(200)).body);
      expect(primary.data.onNow?.title).toBe('Informativo nacional');

      const catalogue = await get('/feeds?language=es&marketScope=primary&country=MX&originCountry=ES&epgStatus=fresh&playbackStatus=available&category=generalista')
        .expect(200);
      expect(canonicalFeedsResponseSchema.parse(catalogue.body)).toMatchObject({
        data: [{ id: regionId }], pagination: { total: 1 }, facets: { countries: [{ code: 'MX', count: 1 }] },
      });
      await get('/feeds?language=en&marketScope=primary&country=MX').expect(400);
      expect((await get('/feeds?country=MX&originCountry=MX').expect(200)).body.pagination.total).toBe(0);
      const programmes = await get('/programmes?window=now&type=movie&language=es&country=MX&originCountry=ES&genre=Cine&q=pelicula&playbackStatus=available')
        .expect(200);
      expect(programmesResponseSchema.parse(programmes.body)).toMatchObject({
        data: [{ feedId: regionId, title: 'Película mexicana', type: 'movie' }], pagination: { total: 1 },
      });
      await database.collection<ChannelFeedDoc>(COLLECTIONS.channelFeeds).updateOne({ _id: regionId }, {
        $set: { 'guide.syncedAt': new Date(instant - 25 * 3_600_000) },
      });
      const stale = feedScheduleResponseSchema.parse((await get(`/feeds/${regionId}/schedule`).expect(200)).body);
      expect(stale.data).toMatchObject({ feed: { epgStatus: 'stale' }, onNow: null });
      expect(stale.data.programmes.length).toBeGreaterThan(0);
      expect((await get('/programmes?window=now&country=MX').expect(200)).body.data).toEqual([]);
      const repeated = await ingestion.runSource(sourceId, egress, 'manual:fixture');
      expect(repeated).toMatchObject({ status: 'ok', programmes: 0 });
      expect(validators).toEqual([undefined, '"feed-v1"']);
      expect(await stored.distinct('_id')).toEqual(ids);
      expect((await get(`/feeds/${regionId}/schedule`).expect(200)).body.data.feed.epgStatus).toBe('fresh');

      unavailable = true;
      expect(await ingestion.runSource(sourceId, egress, 'manual:fixture')).toMatchObject({ status: 'failed' });
      unavailable = false;
      empty = true;
      expect(await ingestion.runSource(sourceId, egress, 'manual:fixture')).toMatchObject({ status: 'failed' });
      expect(await stored.distinct('_id')).toEqual(ids);
      const provider = await database.collection<EpgSourceDoc>(COLLECTIONS.epgSources).findOne({ _id: sourceId });
      expect(provider?.consecutiveFailures).toBe(2);
      await admin(`/epg/sources/${sourceId}/retire`).send({ reason: 'Fin del permiso de prueba' }).expect(200);
      const retired = feedScheduleResponseSchema.parse((await get(`/feeds/${regionId}/schedule`).expect(200)).body);
      expect(retired.data).toMatchObject({ programmes: [], onNow: null, source: null, feed: { epgStatus: 'blocked' } });
      expect((await get('/programmes?country=MX').expect(200)).body.data).toEqual([]);
      expect(await stored.countDocuments()).toBe(3);
    } finally {
      await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
    }
  }, 30_000);
});
