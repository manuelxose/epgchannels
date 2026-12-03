import { randomUUID } from 'node:crypto';
import { programmeTypes, type ProgrammeType } from '@tdt/contracts';
import { COLLECTIONS, type DatabaseHandle } from '../../infrastructure/mongo.js';
import type { AuditDoc, ChannelDoc, ChannelFeedDoc, EpgSourceDoc, FeedAiringDoc, PlaybackSourceDoc } from '../../infrastructure/schema.js';
import { AppError } from '../../server/errors.js';
import { normalizeForSearch } from '../../shared/search.js';
import type { ParsedEvent } from './epg.parsers.js';
import { normaliseProgrammes, toProgramme } from './epg.service.js';

export function canRedistribute(source: EpgSourceDoc, now: Date): boolean {
  return source.status === 'published' && source.canonicalSync !== undefined &&
    (source.canonicalSync.expiresAt === null || source.canonicalSync.expiresAt > now);
}

const programmeGenres: Readonly<Record<Exclude<ProgrammeType, 'unknown'>, readonly string[]>> = {
  movie: ['movie', 'film', 'cine', 'pelicula', 'peliculas', 'filme'],
  series: ['series', 'serie', 'soap', 'telenovela'],
  sports: ['sport', 'sports', 'deporte', 'deportes', 'esporte', 'futbol'],
  documentary: ['documentary', 'documentaries', 'documental', 'documentales', 'documentario'],
  news: ['news', 'informacion', 'informativo', 'informativos', 'noticias'],
  children: ['children', 'infantil', 'caricaturas', 'cartoon'],
  music: ['music', 'musica'],
  entertainment: ['entertainment', 'entretenimiento', 'reality'],
};

export function programmeType(genre: string | null): ProgrammeType {
  if (!genre) return 'unknown';
  const key = genre.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();
  for (const type of programmeTypes) {
    if (type !== 'unknown' && programmeGenres[type].includes(key)) return type;
  }
  return 'unknown';
}

export class CanonicalFeeds {
  constructor(private readonly database: DatabaseHandle) {}

  private feeds() {
    return this.database.collection<ChannelFeedDoc>(COLLECTIONS.channelFeeds);
  }

  private airings() {
    return this.database.collection<FeedAiringDoc>(COLLECTIONS.feedAirings);
  }

  defaultFeed(channel: ChannelDoc): ChannelFeedDoc {
    return {
      _id: channel._id,
      channelId: channel._id,
      key: 'default',
      name: channel.name,
      country: channel.country,
      languages: [channel.languageTag],
      timezone: channel.timezone,
      active: true,
      guide: null,
      createdAt: channel.createdAt,
      updatedAt: channel.updatedAt,
    };
  }

  async forChannels(channels: readonly ChannelDoc[]): Promise<ChannelFeedDoc[]> {
    const stored = await this.feeds().find({ channelId: { $in: channels.map((channel) => channel._id) } })
      .sort({ channelId: 1, key: 1 }).toArray();
    const byChannel = new Map<string, ChannelFeedDoc[]>();
    for (const feed of stored) {
      const existing = byChannel.get(feed.channelId);
      if (existing) existing.push(feed);
      else byChannel.set(feed.channelId, [feed]);
    }
    return channels.flatMap((channel) => {
      const feeds = byChannel.get(channel._id) ?? [];
      const primary = { ...this.defaultFeed(channel), guide: feeds.find((feed) => feed.key === 'default')?.guide ?? null };
      return [primary, ...feeds.filter((feed) => feed.key !== 'default' && feed.active)];
    });
  }

  async configure(
    channelId: string,
    input: Pick<ChannelFeedDoc, 'key' | 'name' | 'country' | 'languages' | 'timezone' | 'active' | 'guide'>,
    actor: AuditDoc['actor'],
  ): Promise<ChannelFeedDoc> {
    const channel = await this.database.collection<ChannelDoc>(COLLECTIONS.channels)
      .findOne({ _id: channelId, mergedInto: null });
    if (!channel) throw AppError.notFound('Canal no encontrado.');
    const now = new Date();
    const primary = this.defaultFeed(channel);
    const update = { ...input, channelId, updatedAt: now };
    if (input.key === 'default') {
      Object.assign(update, { name: primary.name, country: primary.country, languages: primary.languages,
        timezone: primary.timezone, active: true });
    }
    try {
      return await this.database.client.withSession((session) => session.withTransaction(async () => {
        const key = { channelId, key: input.key };
        const previous = await this.feeds().findOne(key, { session });
        const sameGuide = previous?.guide?.sourceId === input.guide?.sourceId &&
          previous?.guide?.externalId === input.guide?.externalId;
        if (input.guide) {
          const epgSources = this.database.collection<EpgSourceDoc>(COLLECTIONS.epgSources);
          const source = await epgSources.findOne({ _id: input.guide.sourceId }, { session });
          if (!source || !canRedistribute(source, now)) throw AppError.badRequest('Fuente EPG sin permiso vigente.');
          if (!sameGuide || previous?.active !== update.active) {
            await epgSources.updateOne({ _id: source._id }, {
              $set: { nextRunAt: now }, $inc: { mappingRevision: 1 },
              $unset: { httpEtag: '', httpLastModified: '' },
            }, { session });
          }
        }
        const feed = await this.feeds().findOneAndUpdate(key, {
          $set: { ...update, guide: sameGuide ? previous?.guide ?? null : input.guide },
          $setOnInsert: { _id: input.key === 'default' ? primary._id : randomUUID(), createdAt: now },
        }, { session, upsert: true, returnDocument: 'after' });
        if (!feed) throw new Error('No se pudo guardar el feed.');
        await this.database.collection<AuditDoc>(COLLECTIONS.audits).insertOne({
          _id: randomUUID(), actor, action: 'epg.feed.configure', entityType: 'channel_feed', entityId: feed._id,
          before: previous ? { ...previous } : null, after: { ...feed }, reason: null,
          requestId: `epg:${feed._id}`, at: now,
        }, { session });
        return feed;
      }));
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw AppError.conflict('El identificador de guía ya pertenece a otro feed.');
      throw error;
    }
  }

  async attachPlayback(feedId: string, sourceId: string): Promise<void> {
    const feed = await this.feeds().findOne({ _id: feedId, active: true });
    if (!feed) throw AppError.notFound('Feed activo no encontrado.');
    const result = await this.database.collection<PlaybackSourceDoc>(COLLECTIONS.sources)
      .updateOne({ _id: sourceId, channelId: feed.channelId }, { $set: { feedId } });
    if (result.matchedCount === 0) throw AppError.notFound('Fuente de reproducción del canal no encontrada.');
  }

  async ingest(source: EpgSourceDoc, events: readonly ParsedEvent[], now: Date, replaceWindow: boolean) {
    const feeds = await this.feeds().find({ 'guide.sourceId': source._id, active: true }).toArray();
    const byExternal = new Map(feeds.map((feed) => [feed.guide?.externalId, feed]));
    const groups = new Map<string, ParsedEvent[]>();
    for (const event of events) {
      if (!byExternal.has(event.upstreamChannel)) continue;
      const group = groups.get(event.upstreamChannel) ?? [];
      group.push(event);
      groups.set(event.upstreamChannel, group);
    }
    let written = 0;
    let rejected = 0;
    let channelsMatched = 0;
    for (const [externalId, group] of groups) {
      const feed = byExternal.get(externalId);
      if (!feed) continue;
      const normalized = normaliseProgrammes(group);
      rejected += normalized.rejected;
      const byKey = new Map<string, typeof normalized.programmes>();
      for (const event of normalized.programmes) {
        const existing = byKey.get(event.externalKey);
        if (existing) existing.push(event);
        else byKey.set(event.externalKey, [event]);
      }
      const eventsForFeed = [...byKey.values()].flatMap((events) => {
        if (events.length === 1) return events;
        rejected += events.length;
        return [];
      });
      const first = eventsForFeed[0];
      if (!first) continue;
      await this.database.client.withSession((session) => session.withTransaction(async () => {
        const attached = await this.feeds().findOne({ _id: feed._id, active: true,
          'guide.sourceId': source._id, 'guide.externalId': externalId }, { session });
        if (!attached) throw new Error('El mapeo cambió durante la sincronización.');
        await this.airings().bulkWrite(eventsForFeed.map((event) => ({
          updateOne: {
            filter: { feedId: feed._id, sourceId: source._id, externalKey: event.externalKey },
            update: { $set: { title: event.title, description: event.description,
              start: event.start, end: event.end, timezone: event.timezone ?? source.timezone ?? 'UTC',
              originalStart: event.originalStart ?? event.start,
              type: programmeType(event.genre), updatedAt: now,
              genre: event.genre?.slice(0, 80) ?? null,
              genreKey: event.genre ? normalizeForSearch(event.genre.slice(0, 80)) : null,
              searchTitle: normalizeForSearch(event.title),
              coverUrl: event.coverUrl?.match(/^https?:\/\//i) && URL.canParse(event.coverUrl) ? event.coverUrl : null,
              expiresAt: new Date(event.end.getTime() + 7 * 86_400_000) }, $setOnInsert: {
              _id: randomUUID(), createdAt: now, editedAt: null, feedId: feed._id,
              channelId: feed.channelId, sourceId: source._id, upstreamChannel: externalId,
            } },
            upsert: true,
          },
        })), { session });
        if (replaceWindow && normalized.rejected === 0 && byKey.size === eventsForFeed.length) await this.airings().deleteMany({
          feedId: feed._id,
          sourceId: source._id,
          upstreamChannel: externalId,
          start: { $gte: first.start, $lte: eventsForFeed.at(-1)!.start },
          updatedAt: { $lt: now },
        }, { session });
        await this.feeds().updateOne({ _id: feed._id }, {
          $set: { 'guide.syncedAt': now, 'guide.contentAt': now },
        }, { session });
      }));
      written += eventsForFeed.length;
      channelsMatched += 1;
    }
    return { written, rejected, channelsMatched };
  }

  async confirmUnchanged(source: EpgSourceDoc, now: Date) {
    if (!source.lastContentAt) return;
    await this.feeds().updateMany({
      active: true, 'guide.sourceId': source._id, 'guide.contentAt': source.lastContentAt,
    }, { $set: { 'guide.syncedAt': now } });
  }

  async read(windows: readonly { feedId: string; sourceId: string; externalId: string; from: Date; to: Date }[]) {
    const result = new Map<string, (ReturnType<typeof toProgramme> & { type: ProgrammeType })[]>();
    if (windows.length === 0) return result;
    const docs = this.airings().find({
      $or: windows.map((window) => ({
        feedId: window.feedId, sourceId: window.sourceId, upstreamChannel: window.externalId,
        start: { $lt: window.to }, end: { $gt: window.from },
      })),
    }).sort({ start: 1, _id: 1 });
    for await (const doc of docs) {
      const values = result.get(doc.feedId) ?? [];
      values.push({ ...toProgramme(doc), type: doc.type });
      result.set(doc.feedId, values);
    }
    return result;
  }
}
