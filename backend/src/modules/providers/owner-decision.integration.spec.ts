/**
 * D-026: the owner's decision publishes draft reference sources, overrides an
 * operator-level verdict, and leaves a geo-limited stream playable.
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { geoPriority } from '../../jobs/catalogue-import.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../../test/harness.js';
import { createChannel } from '../../test/fixtures.js';
import { COLLECTIONS } from '../../infrastructure/mongo.js';
import type { PlaybackSourceDoc } from '../../infrastructure/schema.js';
import { AUTHORIZATION_COLLECTION, AuthorizationRepository } from './authorization.repository.js';
import { openCatalogueToOwner } from './owner-decision.js';
import { decideSourceEligibility } from './source-eligibility.js';

let harness: TestHarness;
beforeAll(async () => { harness = await createHarness(); });
afterAll(async () => { await harness?.close(); });

it('publishes a draft CCMA geo stream and makes it playable', async () => {
  const database = harness.context.database;
  const channel = await createChannel(harness, { name: '33' });
  const now = new Date();
  const source = {
    _id: randomUUID(), channelId: channel._id, provider: 'emitter:directes-tv-cat.3catdirectes.cat', type: 'hls',
    url: 'https://directes-tv-cat.3catdirectes.cat/live-content/c33-super3-hls/master.m3u8', officialPageUrl: null,
    permission: 'unlicensed', authorisationEvidence: null,
    conditions: { embedAllowed: false, proxyAllowed: false, worldwide: false, restrictedRegions: ['ES'], browserCompatibility: 'all', requiresForgedHeader: false, emitterAppOnly: false, notes: null },
    priority: 100, editorialStatus: 'draft', technicalStatus: 'unknown', lastVerifiedAt: null, lastVerification: null,
    provenance: [{ source: 'reference-snapshot', label: 'TDTChannels', url: null, licence: null, attribution: null, digestSha256: null, capturedAt: now, editorial: false }],
    createdAt: now, updatedAt: now, revision: 1,
  } as unknown as PlaybackSourceDoc;
  await database.collection<PlaybackSourceDoc>(COLLECTIONS.sources).insertOne(source);
  const repository = new AuthorizationRepository(database);
  await repository.seedOperators(now);

  const result = await openCatalogueToOwner(database, {
    provider: 'tdtchannels', owner: 'test', citation: '«Sí, ábrelas» (D-026)', upstreamLicenceUrl: 'https://github.com/LaQuay/TDTChannels',
    selector: { 'provenance.source': 'reference-snapshot' }, promoteDrafts: true,
  });
  expect(result).toMatchObject({ written: 1, promoted: 1 });

  const stored = await database.collection<PlaybackSourceDoc>(COLLECTIONS.sources).findOne({ _id: source._id });
  expect(stored).toMatchObject({ editorialStatus: 'published', permission: 'explicit-permission', conditions: { worldwide: false } });
  const decision = (await repository.decisionsForSources([stored!])).get(source._id) ?? null;
  expect(decision?._id).toBe(`owner:tdtchannels:${source._id}`);
  const eligibility = decideSourceEligibility({
    publication: { channelStatus: 'published', sourceStatus: stored!.editorialStatus, permission: stored!.permission as never, technicalStatus: stored!.technicalStatus, conditions: stored!.conditions },
    authorization: decision, type: 'hls', now: new Date(), requestedTerritory: null,
  });
  expect(eligibility.playable).toBe(true);

  // Re-running refreshes its own row and keeps the original wording.
  const again = await openCatalogueToOwner(database, {
    provider: 'tdtchannels', owner: 'test', citation: 'otra redacción', upstreamLicenceUrl: 'https://github.com/LaQuay/TDTChannels',
    selector: { 'provenance.source': 'reference-snapshot' }, promoteDrafts: true,
  });
  expect(again).toMatchObject({ written: 1, promoted: 0 });
  expect((await repository.decisionsForSources([stored!])).get(source._id)?.quotedClause).toBe('«Sí, ábrelas» (D-026)');
});

it('never writes an owner row over a YouTube source', async () => {
  const database = harness.context.database;
  const channel = await createChannel(harness, { name: 'ABC' });
  const now = new Date();
  const source = {
    _id: randomUUID(), channelId: channel._id, provider: 'platform:www.youtube.com', type: 'youtube',
    url: 'https://www.youtube.com/channel/UC0000000000000000000000/live', officialPageUrl: null,
    permission: 'emitter-embeddable', authorisationEvidence: null,
    conditions: { embedAllowed: true, proxyAllowed: false, worldwide: true, restrictedRegions: [], browserCompatibility: 'all', requiresForgedHeader: false, emitterAppOnly: false, notes: null },
    priority: 100, editorialStatus: 'published', technicalStatus: 'unknown', lastVerifiedAt: null, lastVerification: null,
    provenance: [{ source: 'reference-snapshot', label: 'TDTChannels', url: null, licence: null, attribution: null, digestSha256: null, capturedAt: now, editorial: false }],
    createdAt: now, updatedAt: now, revision: 1,
  } as unknown as PlaybackSourceDoc;
  await database.collection<PlaybackSourceDoc>(COLLECTIONS.sources).insertOne(source);
  // A row left by an earlier run would shadow YouTube's own platform grant.
  const repository = new AuthorizationRepository(database);
  await database.db.collection(AUTHORIZATION_COLLECTION).insertOne({ _id: `owner:tdtchannels:${source._id}`, sourceUrl: source.url } as never);
  const result = await openCatalogueToOwner(database, {
    provider: 'tdtchannels', owner: 'test', citation: 'D-026', upstreamLicenceUrl: 'https://github.com/LaQuay/TDTChannels',
    selector: { _id: source._id }, promoteDrafts: true,
  });
  expect(result).toMatchObject({ written: 0 });
  expect(await database.db.collection(AUTHORIZATION_COLLECTION).countDocuments({ _id: `owner:tdtchannels:${source._id}` as never })).toBe(0);
  expect((await repository.decisionsForSources([source])).get(source._id)?._id ?? '').not.toMatch(/^owner:/);
});

/*
 * Regression guard for El 33 (D-026): TDTChannels lists it only as geo-limited
 * 3Cat copies. With the owner's decision recorded it must be `available`, and the
 * all-Spain copy (`directes-tv-es`) must play before the Catalonia-only ones.
 */
it('El 33 plays, all-Spain copy first', async () => {
  const database = harness.context.database;
  const channel = await createChannel(harness, { name: 'El 33', slug: 'el-33-regression', status: 'published' });
  const now = new Date();
  const copy = (host: string, path: string, geoRegion: string) => ({
    _id: randomUUID(), channelId: channel._id, provider: `emitter:${host}`, type: 'hls',
    url: `https://${host}/${path}/c33-super3-hls/master.m3u8`, officialPageUrl: null,
    permission: 'unlicensed', authorisationEvidence: null,
    conditions: { embedAllowed: false, proxyAllowed: false, worldwide: false, restrictedRegions: ['ES'], browserCompatibility: 'all', requiresForgedHeader: false, emitterAppOnly: false, notes: null },
    priority: geoPriority(geoRegion), editorialStatus: 'draft', technicalStatus: 'unknown', lastVerifiedAt: null, lastVerification: null,
    provenance: [{ source: 'reference-snapshot', label: 'TDTChannels', url: null, licence: null, attribution: null, digestSha256: null, capturedAt: now, editorial: false }],
    createdAt: now, updatedAt: now, revision: 1,
  }) as unknown as PlaybackSourceDoc;
  // Snapshot order: Catalonia first, as TDTChannels lists them.
  await database.collection<PlaybackSourceDoc>(COLLECTIONS.sources).insertMany([
    copy('directes-tv-cat.3catdirectes.cat', 'live-content', 'CAT'),
    copy('directes-tv-cat.3catdirectes.cat', 'live-origin', 'CAT'),
    copy('directes-tv-es.3catdirectes.cat', 'live-content', 'SP'),
  ]);
  await new AuthorizationRepository(database).seedOperators(now);
  await openCatalogueToOwner(database, {
    provider: 'tdtchannels', owner: 'test', citation: '«Sí, ábrelas» (D-026)', upstreamLicenceUrl: 'https://github.com/LaQuay/TDTChannels',
    selector: { channelId: channel._id, 'provenance.source': 'reference-snapshot' }, promoteDrafts: true,
  });

  const response = await request(harness.app).get('/api/v1/channels/el-33-regression/playback').expect(200);
  expect(response.body.data.playback.status).toBe('available');
  expect(response.body.data.playback.options[0].url).toContain('directes-tv-es.');
});
