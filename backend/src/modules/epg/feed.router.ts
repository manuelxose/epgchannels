import { Router } from 'express';
import type { Document } from 'mongodb';
import { z } from 'zod';
import {
  canonicalFeedsResponseSchema, channelCategorySchema, feedEpgStatusSchema, feedScheduleResponseSchema,
  playbackStatusSchema, programmeTypeSchema, programmeTypes, programmesResponseSchema,
  type CanonicalFeed, type PlaybackStatus,
} from '@tdt/contracts';
import { COLLECTIONS } from '../../infrastructure/mongo.js';
import type { ChannelDoc, ChannelFeedDoc, EpgSourceDoc, FeedAiringDoc } from '../../infrastructure/schema.js';
import { AppError } from '../../server/errors.js';
import type { AppContext } from '../../server/context.js';
import { normalizeForSearch } from '../../shared/search.js';
import { PUBLIC_CHANNEL_MATCH, escapeRegex, languageTagPattern } from '../channels/catalogue.aggregates.js';
import { ChannelsService } from '../channels/channels.service.js';
import { calendarDate, isCalendarDate, isKnownTimeZone, localDayHours, startOfLocalDay } from '../channels/local-day.js';
import { catalogueCountryFilterSchema, catalogueLanguageFilterSchema, primaryMarkets } from '../channels/public-filters.js';
import { CanonicalFeeds, canRedistribute } from './canonical-feeds.js';
import { pickNowNext, toProgramme } from './epg.service.js';

const DAY = 86_400_000;
const dateSchema = z.string().refine((value) => value === 'today' || value === 'tomorrow' ||
  (/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && isCalendarDate(value)), 'Fecha no válida.');
export const windowSchema = z.object({
  date: dateSchema.default('today'),
  timezone: z.string().max(64).refine(isKnownTimeZone, 'Zona IANA desconocida.').optional(),
});
const filtersSchema = z.object({
  country: catalogueCountryFilterSchema.optional(),
  originCountry: catalogueCountryFilterSchema.optional(),
  language: catalogueLanguageFilterSchema.optional(),
  marketScope: z.enum(['primary', 'all']).default('all'),
  category: channelCategorySchema.optional(),
  region: z.string().trim().min(1).max(16).optional(),
  channelId: z.string().uuid().optional(),
  playbackStatus: playbackStatusSchema.optional(),
});
const pageSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(24),
});
export const feedsQuerySchema = filtersSchema.merge(pageSchema).merge(windowSchema).extend({
  q: z.string().trim().min(1).max(100).optional(),
  epgStatus: feedEpgStatusSchema.optional(),
  sort: z.enum(['name', 'name-desc']).default('name'),
}).strict();
export const programmesQuerySchema = filtersSchema.merge(pageSchema).merge(windowSchema).extend({
  window: z.enum(['now', 'day']).default('now'),
  date: dateSchema.optional(),
  type: programmeTypeSchema.optional(),
  genre: z.string().trim().min(1).max(80).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  feedId: z.string().uuid().optional(),
}).strict();

type FeedFilters = z.infer<typeof filtersSchema>;
type LocalDay = { date: string; timezone: string; from: Date; to: Date };
type FeedEntry = { channel: ChannelDoc; feed: ChannelFeedDoc; playbackStatus?: PlaybackStatus };

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw AppError.validation('Filtros no válidos.', result.error.issues.map((issue) => ({
    path: issue.path.join('.'), message: issue.message,
  })));
}

function dayWindow(dateInput: string, timezone: string, now: Date): LocalDay {
  const today = calendarDate(now, timezone);
  const date = dateInput === 'today' ? today : dateInput === 'tomorrow'
    ? new Date(Date.parse(today + 'T00:00:00Z') + DAY).toISOString().slice(0, 10)
    : dateInput;
  const from = startOfLocalDay(date, timezone);
  if (calendarDate(from, timezone) !== date) {
    throw AppError.validation('La fecha no existe en la zona indicada.', [{ path: 'date', message: 'Fecha local omitida.' }]);
  }
  return { date, timezone, from, to: new Date(from.getTime() + localDayHours(from, timezone) * 3_600_000) };
}

function marketCountries(query: FeedFilters): readonly string[] | undefined {
  if (query.marketScope === 'all') return undefined;
  if (!query.language) throw AppError.badRequest('marketScope=primary requiere language.');
  const primary = query.language.split('-')[0] ?? '';
  const countries = primaryMarkets[primary] ?? [];
  if (query.country && !countries.includes(query.country)) throw AppError.badRequest('País fuera del mercado primario.');
  return countries;
}

function attribution(source: EpgSourceDoc) {
  return { id: source._id, name: source.name, licence: source.licence, attribution: source.attribution };
}

export function createFeedRouter(context: AppContext): Router {
  const router = Router();
  const feeds = new CanonicalFeeds(context.database);
  const channels = context.database.collection<ChannelDoc>(COLLECTIONS.channels);
  const feedRows = context.database.collection<ChannelFeedDoc>(COLLECTIONS.channelFeeds);
  const sources = context.database.collection<EpgSourceDoc>(COLLECTIONS.epgSources);
  const airings = context.database.collection<FeedAiringDoc>(COLLECTIONS.feedAirings);
  const channelService = new ChannelsService(context.database);

  async function* candidates(query: FeedFilters, search?: string, direction: 1 | -1 = 1) {
    const markets = marketCountries(query);
    const language = query.language ? languageTagPattern(query.language) : null;
    const searchText = search ? normalizeForSearch(search) : '';
    const filter = channelService.buildFilter({
      country: query.originCountry, category: query.category, region: query.region, sort: 'name',
    });
    const country = query.country ?? (markets ? { $in: [...markets] } : undefined);
    const regionalChannels = country || language ? await feedRows.distinct('channelId', {
      key: { $ne: 'default' }, active: true,
      ...(country ? { country } : {}), ...(language ? { languages: language } : {}),
    }) : null;
    const cursor = channels.find({
      ...filter, ...(query.channelId ? { _id: query.channelId } : {}),
      ...(regionalChannels ? { $or: [
        { ...(country ? { country } : {}), ...(language ? { languageTag: language } : {}) },
        { _id: { $in: regionalChannels } },
      ] } : {}),
    })
      .sort({ name: direction, _id: 1 }).batchSize(200);
    const filterBatch = async (batch: ChannelDoc[]): Promise<FeedEntry[]> => {
      const byId = new Map(batch.map((channel) => [channel._id, channel]));
      const eligible = (await feeds.forChannels(batch)).filter((feed) =>
        (!query.country || feed.country === query.country) && (!markets || markets.includes(feed.country)) &&
        (!language || feed.languages.some((tag) => language.test(tag))) &&
        (!searchText || normalizeForSearch(feed.name).includes(searchText) ||
          byId.get(feed.channelId)?.searchText.includes(searchText)));
      if (eligible.length === 0) return [];
      const channelIds = new Set(eligible.map((feed) => feed.channelId));
      const states = query.playbackStatus
        ? await context.playback.statusesFor(batch.filter(({ _id }) => channelIds.has(_id)), { feeds: eligible })
        : new Map<string, PlaybackStatus>();
      return eligible.filter((feed) => !query.playbackStatus || states.get(feed._id) === query.playbackStatus)
        .flatMap((feed) => {
          const channel = byId.get(feed.channelId);
          const playbackStatus = states.get(feed._id);
          return channel ? [{ channel, feed, ...(playbackStatus ? { playbackStatus } : {}) }] : [];
        });
    };
    let batch: ChannelDoc[] = [];
    for await (const channel of cursor) {
      batch.push(channel);
      if (batch.length === 200) {
        yield await filterBatch(batch);
        batch = [];
      }
    }
    if (batch.length > 0) yield await filterBatch(batch);
  }

  async function guideStates(entries: readonly FeedEntry[], windows: (feed: ChannelFeedDoc) => LocalDay, now: Date) {
    const providerIds = [...new Set(entries.flatMap(({ feed }) => feed.guide ? [feed.guide.sourceId] : []))];
    const providers = providerIds.length > 0 ? await sources.find({ _id: { $in: providerIds } }).toArray() : [];
    const allowed = new Map(providers.filter((source) => canRedistribute(source, now)).map((source) => [source._id, source]));
    const filters = entries.flatMap(({ feed }) => {
      if (!feed.guide || !allowed.has(feed.guide.sourceId)) return [];
      const { from, to } = windows(feed);
      return [{ feedId: feed._id, sourceId: feed.guide.sourceId, upstreamChannel: feed.guide.externalId,
        start: { $lt: to }, end: { $gt: from } }];
    });
    const covered = new Set(filters.length > 0 ? await airings.distinct('feedId', { $or: filters }) : []);
    const states = new Map<string, CanonicalFeed['epgStatus']>();
    for (const { feed } of entries) {
      if (!feed.guide) states.set(feed._id, 'not-mapped');
      else if (!allowed.has(feed.guide.sourceId)) states.set(feed._id, 'blocked');
      else if (!covered.has(feed._id)) states.set(feed._id, 'empty');
      else states.set(feed._id, (feed.guide.syncedAt?.getTime() ?? 0) >= now.getTime() - DAY ? 'fresh' : 'stale');
    }
    return { states, allowed };
  }

  function describe(entry: FeedEntry, playbackStatus: PlaybackStatus, epgStatus: CanonicalFeed['epgStatus']) {
    const { feed, channel } = entry;
    return { id: feed._id, key: feed.key, name: feed.name, country: feed.country, languages: feed.languages,
      timezone: feed.timezone, channel: { id: channel._id, slug: channel.slug, name: channel.name, category: channel.category,
        originCountry: channel.country },
      playbackStatus, epgStatus, guideUpdatedAt: epgStatus === 'blocked' ? null : feed.guide?.syncedAt?.toISOString() ?? null };
  }

  async function findFeed(id: string): Promise<FeedEntry> {
    const record = await feedRows.findOne({ _id: id, active: true });
    const channel = await channels.findOne({ ...PUBLIC_CHANNEL_MATCH, _id: record?.channelId ?? id });
    if (!channel) throw AppError.notFound('Feed no encontrado.');
    if (record && record.key !== 'default') return { channel, feed: record };
    return { channel, feed: { ...feeds.defaultFeed(channel), guide: record?.guide ?? null } };
  }

  router.get('/feeds', async (request, response) => {
    const query = parse(feedsQuerySchema, request.query);
    const now = new Date();
    const byZone = new Map<string, LocalDay>();
    const windowOf = (feed: ChannelFeedDoc) => {
      const zone = query.timezone ?? feed.timezone;
      const window = byZone.get(zone) ?? dayWindow(query.date, zone, now);
      byZone.set(zone, window);
      return window;
    };
    const countries = new Map<string, number>();
    const languages = new Map<string, number>();
    const page: FeedEntry[] = [];
    const offset = (query.page - 1) * query.pageSize;
    let total = 0;
    for await (const batch of candidates(query, query.q, query.sort === 'name' ? 1 : -1)) {
      const states = query.epgStatus ? (await guideStates(batch, windowOf, now)).states : null;
      for (const entry of batch) {
        if (query.epgStatus && states?.get(entry.feed._id) !== query.epgStatus) continue;
        countries.set(entry.feed.country, (countries.get(entry.feed.country) ?? 0) + 1);
        for (const tag of new Set(entry.feed.languages)) languages.set(tag, (languages.get(tag) ?? 0) + 1);
        if (total >= offset && page.length < query.pageSize) page.push(entry);
        total += 1;
      }
    }
    const [statuses, { states }] = await Promise.all([
      context.playback.statusesFor([...new Map(page.map(({ channel }) => [channel._id, channel])).values()], {
        feeds: page.map(({ feed }) => feed),
      }),
      guideStates(page, windowOf, now),
    ]);
    const facets = (counts: ReadonlyMap<string, number>) => [...counts].map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
    response.json(canonicalFeedsResponseSchema.parse({
      data: page.map((entry) => describe(entry, entry.playbackStatus ?? statuses.get(entry.feed._id) ?? 'unavailable',
        states.get(entry.feed._id) ?? 'not-mapped')),
      pagination: { page: query.page, pageSize: query.pageSize, total },
      facets: { countries: facets(countries), languages: facets(languages) },
    }));
  });

  router.get('/feeds/:id/schedule', async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    const id = parse(z.string().uuid(), request.params['id']);
    const query = parse(windowSchema.strict(), request.query);
    const entry = await findFeed(id);
    const now = new Date();
    const { feed } = entry;
    const window = dayWindow(query.date, query.timezone ?? feed.timezone, now);
    const [status, { states, allowed }] = await Promise.all([
      context.playback.statusesFor([entry.channel], { feeds: [feed] }),
      guideStates([entry], () => window, now),
    ]);
    const source = feed.guide ? allowed.get(feed.guide.sourceId) : undefined;
    const fresh = Boolean(source && feed.guide?.syncedAt &&
      feed.guide.syncedAt.getTime() >= now.getTime() - DAY);
    const today = window.from <= now && now < window.to;
    const programmes = source && feed.guide ? (await feeds.read([{
      feedId: id, sourceId: source._id, externalId: feed.guide.externalId, from: window.from,
      to: fresh && today ? new Date(Math.max(window.to.getTime(), now.getTime() + DAY)) : window.to,
    }])).get(id) ?? [] : [];
    const { now: onNow, next } = pickNowNext(fresh && today ? programmes : [], now, 1);
    const competing = onNow && programmes.some((item) => item.id !== onNow.id &&
      Date.parse(item.start) <= now.getTime() && now.getTime() < Date.parse(item.end));
    response.json(feedScheduleResponseSchema.parse({ data: {
      feed: describe(entry, status.get(id) ?? 'unavailable', states.get(id) ?? 'not-mapped'),
      ...window, from: window.from.toISOString(), to: window.to.toISOString(), asOf: now.toISOString(),
      source: source ? attribution(source) : null,
      programmes: programmes.filter((item) => Date.parse(item.start) < window.to.getTime()),
      onNow: competing ? null : onNow, upNext: next[0] ?? null,
    } }));
  });

  router.get('/feeds/:id/playback', async (request, response) => {
    const entry = await findFeed(parse(z.string().uuid(), request.params['id']));
    const descriptor = await context.playback.descriptorForSlug(entry.channel.slug, entry.feed._id);
    if (!descriptor) throw AppError.notFound('Feed no encontrado.');
    response.json({ data: descriptor });
  });

  router.get('/programme-types', (_request, response) => response.json({ data: programmeTypes }));

  router.get('/programmes', async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    const query = parse(programmesQuerySchema, request.query);
    const now = new Date();
    if (query.window === 'now' && query.date && query.date !== 'today') {
      throw AppError.badRequest('Para consultar una fecha concreta, usa window=day.');
    }
    const window = dayWindow(query.date ?? 'today', query.timezone ?? 'UTC', now);
    const countries = marketCountries(query);
    const feedIds: string[] = [];
    if (query.playbackStatus) {
      for await (const batch of candidates(query)) feedIds.push(...batch.map(({ feed }) => feed._id));
    }
    const matches: Document = query.window === 'now'
      ? { start: { $lte: now }, end: { $gt: now } }
      : { start: { $lt: window.to }, end: { $gt: window.from } };
    if (query.feedId) matches['feedId'] = query.feedId;
    if (query.playbackStatus) matches['feedId'] = { $in: feedIds.filter((id) => !query.feedId || id === query.feedId) };
    if (query.type) matches['type'] = query.type;
    if (query.genre) matches['genreKey'] = normalizeForSearch(query.genre);
    if (query.q) matches['searchTitle'] = new RegExp(escapeRegex(normalizeForSearch(query.q)));
    if (query.channelId) matches['channelId'] = query.channelId;
    const [data] = await airings.aggregate<{ rows: (FeedAiringDoc & { feed: ChannelFeedDoc; channel: ChannelDoc; source: EpgSourceDoc })[]; count: { total: number }[] }>([
      { $match: matches },
      { $lookup: { from: COLLECTIONS.channelFeeds, localField: 'feedId', foreignField: '_id', as: 'feed' } },
      { $unwind: '$feed' },
      { $match: {
        'feed.active': true,
        ...(query.window === 'now' ? { 'feed.guide.syncedAt': { $gte: new Date(now.getTime() - DAY) } } : {}),
        $expr: { $and: [
          { $eq: ['$sourceId', '$feed.guide.sourceId'] },
          { $eq: ['$upstreamChannel', '$feed.guide.externalId'] },
        ] },
      } },
      { $lookup: { from: COLLECTIONS.channels, localField: 'channelId', foreignField: '_id', as: 'channel' } },
      { $unwind: '$channel' },
      { $match: { 'channel.editorialStatus': 'published', 'channel.mergedInto': null,
        ...(query.originCountry ? { 'channel.country': query.originCountry } : {}),
        ...(query.category ? { 'channel.category': query.category } : {}),
        ...(query.region ? { 'channel.region.code': query.region } : {}) } },
      { $set: {
        'feed.country': { $cond: [{ $eq: ['$feed.key', 'default'] }, '$channel.country', '$feed.country'] },
        'feed.languages': { $cond: [{ $eq: ['$feed.key', 'default'] }, ['$channel.languageTag'], '$feed.languages'] },
      } },
      { $match: {
        ...(query.country ? { 'feed.country': query.country } : countries ? { 'feed.country': { $in: countries } } : {}),
        ...(query.language ? { 'feed.languages': languageTagPattern(query.language) } : {}),
      } },
      { $lookup: { from: COLLECTIONS.epgSources, localField: 'sourceId', foreignField: '_id', as: 'source' } },
      { $unwind: '$source' },
      { $match: { 'source.status': 'published', 'source.canonicalSync': { $exists: true }, $or: [
        { 'source.canonicalSync.expiresAt': { $type: 'null' } }, { 'source.canonicalSync.expiresAt': { $gt: now } },
      ] } },
      { $sort: { start: 1, _id: 1 } },
      { $facet: {
        rows: [{ $skip: (query.page - 1) * query.pageSize }, { $limit: query.pageSize }],
        count: [{ $count: 'total' }],
      } },
    ]).toArray();
    response.json(programmesResponseSchema.parse({
      data: (data?.rows ?? []).map((row) => ({ ...toProgramme(row), type: row.type, feedId: row.feedId,
        feedName: row.feed.key === 'default' ? row.channel.name : row.feed.name, channelSlug: row.channel.slug,
        country: row.feed.country, originCountry: row.channel.country, feedLanguages: row.feed.languages,
        source: attribution(row.source) })),
      pagination: { page: query.page, pageSize: query.pageSize, total: data?.count[0]?.total ?? 0 },
      asOf: now.toISOString(), timezone: window.timezone,
    }));
  });
  return router;
}
