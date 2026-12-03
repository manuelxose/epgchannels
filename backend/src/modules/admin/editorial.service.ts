/**
 * Editorial service: every catalogue mutation, with its audit entry.
 *
 * The rules that make accidental loss impossible live here:
 * - deleting a channel is not offered: channels are *withdrawn* and restored
 *   from any recorded revision;
 * - merging a duplicate folds its aliases, sources and guide mapping into the
 *   survivor and withdraws it, keeping history;
 * - every write honours an optimistic `expectedUpdatedAt` guard when the client
 *   read the record before, and every write is recorded in `audit_log`.
 */
import { randomUUID } from 'node:crypto';
import type { AuditEntry, CreateChannelInput, MergeChannelInput, UpdateChannelInput } from '@tdt/contracts';
import type { DatabaseHandle } from '../../infrastructure/mongo.js';
import { COLLECTIONS } from '../../infrastructure/mongo.js';
import type { ClientSession } from 'mongodb';
import type {
  AuditDoc,
  ChannelDoc,
  ChannelFeedDoc,
  FeedAiringDoc,
  PlaybackSourceDoc,
  ProgrammeDoc,
} from '../../infrastructure/schema.js';
import type { ChannelAliasDoc, EpgMappingDoc } from '../../catalogue/schema.js';
import { AppError } from '../../server/errors.js';
import { canonicalSlug } from '../../shared/slug.js';
import { ChannelsService } from '../channels/channels.service.js';

export interface Actor {
  readonly type: 'user' | 'system' | 'anonymous';
  readonly id: string;
}

function toAuditEntry(doc: AuditDoc): AuditEntry {
  return {
    id: doc._id,
    actor: doc.actor,
    action: doc.action,
    entityType: doc.entityType,
    entityId: doc.entityId,
    before: doc.before,
    after: doc.after,
    reason: doc.reason,
    requestId: doc.requestId,
    at: doc.at.toISOString(),
  };
}

/** Fields kept in a revision snapshot (everything a revert restores). */
const AUDITED_FIELDS = [
  'slug',
  'name',
  'shortName',
  'country',
  'region',
  'locality',
  'languageTag',
  'languageConfirmedByEditor',
  'category',
  'kind',
  'websiteUrl',
  'description',
  'branding',
  'editorialStatus',
  'timezone',
  'aliases',
] as const;

function snapshot(channel: ChannelDoc): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of AUDITED_FIELDS) {
    out[field] = channel[field] as unknown;
  }
  return out;
}

export class EditorialService {
  constructor(private readonly database: DatabaseHandle) {}

  private channels() {
    return this.database.collection<ChannelDoc>(COLLECTIONS.channels);
  }

  private sources() {
    return this.database.collection<PlaybackSourceDoc>(COLLECTIONS.sources);
  }

  private audits() {
    return this.database.collection<AuditDoc>(COLLECTIONS.audits);
  }

  private async record(
    actor: Actor,
    action: string,
    entityType: string,
    entityId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    reason: string | null,
    requestId: string,
  ): Promise<void> {
    await this.audits().insertOne({
      _id: randomUUID(),
      actor,
      action,
      entityType,
      entityId,
      before,
      after,
      reason,
      requestId,
      at: new Date(),
    });
  }

  async createChannel(input: CreateChannelInput, actor: Actor, requestId: string): Promise<ChannelDoc> {
    const slug = input.slug ?? canonicalSlug(input.name);
    const existing = await this.channels().findOne({ slug });
    if (existing) {
      throw AppError.conflict(`Ya existe un canal con el slug "${slug}".`);
    }
    const now = new Date();
    const draft: ChannelDoc = {
      _id: randomUUID(),
      slug,
      name: input.name,
      shortName: input.shortName ?? input.name.slice(0, 40),
      country: input.country,
      region: input.region ?? null,
      locality: input.locality ?? null,
      languageTag: input.language ?? 'es',
      ...(input.language ? { languageConfirmedByEditor: true } : {}),
      category: input.category,
      kind: input.kind ?? 'linear',
      websiteUrl: input.websiteUrl ?? null,
      description: input.description ?? '',
      branding: input.branding ?? null,
      editorialStatus: input.editorialStatus ?? 'draft',
      timezone: input.timezone ?? 'Europe/Madrid',
      provenance: input.provenance.map((entry) => ({
        source: entry.source,
        label: entry.label,
        url: entry.url,
        licence: entry.licence,
        attribution: entry.attribution,
        digestSha256: null,
        capturedAt: now,
        editorial: entry.editorial,
      })),
      aliases: [...(input.aliases ?? [])],
      searchText: '',
      epg: null,
      mergedInto: null,
      reviewedAt: null,
      createdAt: now,
      updatedAt: now,
      revision: 1,
    };
    draft.searchText = ChannelsService.searchTextFor(draft);
    await this.channels().insertOne(draft);
    await this.record(actor, 'channel.create', 'channel', draft._id, null, snapshot(draft), null, requestId);
    return draft;
  }

  async updateChannel(
    id: string,
    input: UpdateChannelInput,
    actor: Actor,
    requestId: string,
  ): Promise<ChannelDoc> {
    const existing = await this.channels().findOne({ _id: id });
    if (!existing) throw AppError.notFound('Canal no encontrado.');
    if (input.expectedUpdatedAt && input.expectedUpdatedAt !== existing.updatedAt.toISOString()) {
      throw AppError.conflict('El canal ha cambiado desde que lo leíste; vuelve a cargarlo.');
    }
    if (input.slug && input.slug !== existing.slug) {
      const clash = await this.channels().findOne({ slug: input.slug, _id: { $ne: id } });
      if (clash) throw AppError.conflict(`El slug "${input.slug}" ya está en uso.`);
    }
    const changes = { ...input } as Record<string, unknown>;
    delete changes['expectedUpdatedAt'];
    delete changes['reason'];
    delete changes['language'];
    const defined = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    const updated: ChannelDoc = {
      ...existing,
      ...defined,
      ...(input.language ? { languageTag: input.language, languageConfirmedByEditor: true } : {}),
      updatedAt: new Date(),
      revision: existing.revision + 1,
    };
    updated.searchText = ChannelsService.searchTextFor(updated);
    await this.channels().replaceOne({ _id: id }, updated);
    await this.record(
      actor,
      'channel.update',
      'channel',
      id,
      snapshot(existing),
      snapshot(updated),
      input.reason ?? null,
      requestId,
    );
    return updated;
  }

  /** Restores the audited state of one channel from a recorded revision. */
  async revertChannel(id: string, auditId: string, actor: Actor, requestId: string): Promise<ChannelDoc> {
    const channel = await this.channels().findOne({ _id: id });
    if (!channel) throw AppError.notFound('Canal no encontrado.');
    const entry = await this.audits().findOne({ _id: auditId, entityType: 'channel', entityId: id });
    if (!entry) throw AppError.notFound('Revisión no encontrada para este canal.');
    const target = entry.before ?? entry.after;
    if (!target) throw AppError.conflict('La revisión no contiene un estado restaurable.');
    const restored: ChannelDoc = {
      ...channel,
      ...(target as Partial<ChannelDoc>),
      updatedAt: new Date(),
      revision: channel.revision + 1,
    };
    if (target['languageConfirmedByEditor'] !== true) delete restored.languageConfirmedByEditor;
    restored.searchText = ChannelsService.searchTextFor(restored);
    await this.channels().replaceOne({ _id: id }, restored);
    await this.record(
      actor,
      'channel.revert',
      'channel',
      id,
      snapshot(channel),
      snapshot(restored),
      `Revisión ${auditId}`,
      requestId,
    );
    return restored;
  }

  /**
   * Folds `duplicateId` into `id`: aliases, sources and guide mapping move to the
   * survivor; the duplicate is withdrawn with a pointer, never deleted.
   */
  async mergeChannels(
    id: string,
    input: MergeChannelInput,
    actor: Actor,
    requestId: string,
  ): Promise<ChannelDoc> {
    if (id === input.duplicateId) throw AppError.badRequest('Un canal no se puede fusionar consigo mismo.');
    const survivor = await this.channels().findOne({ _id: id });
    const duplicate = await this.channels().findOne({ _id: input.duplicateId });
    if (!survivor || !duplicate) throw AppError.notFound('Canal no encontrado.');
    if (duplicate.mergedInto) {
      throw AppError.conflict(`El canal ya se fusionó en ${duplicate.mergedInto}.`);
    }
    const mergedAliases = [
      ...survivor.aliases,
      ...duplicate.aliases,
      { namespace: 'merged-from', value: duplicate.slug },
      { namespace: 'merged-from', value: duplicate._id },
    ];
    const uniqueAliases = [
      ...new Map(mergedAliases.map((alias) => [`${alias.namespace}|${alias.value}`, alias])).values(),
    ];
    const now = new Date();
    const updatedSurvivor: ChannelDoc = {
      ...survivor,
      aliases: uniqueAliases,
      epg: survivor.epg ?? duplicate.epg,
      updatedAt: now,
      revision: survivor.revision + 1,
    };
    updatedSurvivor.searchText = ChannelsService.searchTextFor(updatedSurvivor);
    const withdrawn: ChannelDoc = {
      ...duplicate,
      editorialStatus: 'withdrawn',
      mergedInto: survivor._id,
      updatedAt: now,
      revision: duplicate.revision + 1,
    };

    /*
     * Everything that points at the duplicate moves in ONE transaction. A merge
     * that moved only `sources` left feeds, guide mappings, aliases and candidates
     * on the dead id: moved sources kept the dead feedId and vanished from
     * playback, and a re-ingest could resolve to the withdrawn channel.
     */
    const moved = await this.database.client.withSession((session) =>
      session.withTransaction(async () => {
        await this.channels().replaceOne({ _id: survivor._id }, updatedSurvivor, { session });
        await this.channels().replaceOne({ _id: duplicate._id }, withdrawn, { session });
        return this.moveReferences(survivor._id, duplicate._id, now, session);
      }),
    );

    await this.record(
      actor,
      'channel.merge',
      'channel',
      survivor._id,
      snapshot(duplicate),
      { ...snapshot(updatedSurvivor), moved },
      input.reason,
      requestId,
    );
    return updatedSurvivor;
  }

  /** Re-points every reference from `fromId` to `toId`; returns what moved, per collection. */
  private async moveReferences(
    toId: string,
    fromId: string,
    now: Date,
    session: ClientSession,
  ): Promise<Record<string, number>> {
    const db = this.database;
    const feeds = db.collection<ChannelFeedDoc>(COLLECTIONS.channelFeeds);
    const airings = db.collection<FeedAiringDoc>(COLLECTIONS.feedAirings);
    const mappings = db.collection<EpgMappingDoc>(COLLECTIONS.epgMappings);
    const aliases = db.collection<ChannelAliasDoc>(COLLECTIONS.channelAliases);
    const moved: Record<string, number> = {};

    // Feeds. The default feed's _id is the channel id; sources point at it via feedId.
    const fromDefault = await feeds.findOne({ _id: fromId }, { session });
    const toDefault = await feeds.findOne({ _id: toId }, { session });
    if (fromDefault) {
      const guide = fromDefault.guide;
      await feeds.updateOne({ _id: fromId }, { $set: { active: false, guide: null, updatedAt: now } }, { session });
      if (toDefault && !toDefault.guide && guide) {
        // The survivor had no guide: it takes the duplicate's, and its airings.
        await feeds.updateOne({ _id: toId }, { $set: { guide, updatedAt: now } }, { session });
        moved.airings = (await airings.updateMany({ feedId: fromId }, { $set: { feedId: toId } }, { session })).modifiedCount;
      }
    }
    for (const feed of await feeds.find({ channelId: fromId, _id: { $ne: fromId } }, { session }).toArray()) {
      const clash = await feeds.findOne({ channelId: toId, key: feed.key }, { session });
      await feeds.updateOne(
        { _id: feed._id },
        { $set: clash ? { active: false, updatedAt: now } : { channelId: toId, updatedAt: now } },
        { session },
      );
    }

    // Sources: channel and the dead default feed.
    moved.sources = (
      await this.sources().updateMany({ channelId: fromId }, { $set: { channelId: toId, updatedAt: now } }, { session })
    ).modifiedCount;
    await this.sources().updateMany({ channelId: toId, feedId: fromId }, { $set: { feedId: toId } }, { session });
    moved.sourcesCollapsed = await this.collapseDuplicateSources(toId, now, session);

    // Legacy per-channel programmes follow the guide the survivor keeps.
    const programmes = db.collection<ProgrammeDoc>(COLLECTIONS.programmes);
    if ((await programmes.countDocuments({ channelId: toId }, { session, limit: 1 })) === 0) {
      moved.programmes = (await programmes.updateMany({ channelId: fromId }, { $set: { channelId: toId } }, { session })).modifiedCount;
    }

    // Guide mappings and persisted aliases: unique per channel, so a clash keeps the survivor's row.
    const rank = { confirmed: 2, proposed: 1, rejected: 0 } as const;
    moved.epgMappings = 0;
    for (const mapping of await mappings.find({ channelId: fromId }, { session }).toArray()) {
      const existing = await mappings.findOne(
        { channelId: toId, namespace: mapping.namespace, externalId: mapping.externalId },
        { session },
      );
      if (!existing) {
        await mappings.updateOne({ _id: mapping._id }, { $set: { channelId: toId } }, { session });
        moved.epgMappings += 1;
      } else if (rank[mapping.status] > rank[existing.status]) {
        await mappings.updateOne({ _id: existing._id }, { $set: { status: mapping.status } }, { session });
      }
    }
    moved.aliases = 0;
    for (const alias of await aliases.find({ channelId: fromId }, { session }).toArray()) {
      const existing = await aliases.findOne({ channelId: toId, namespace: alias.namespace, value: alias.value }, { session });
      if (existing) await aliases.deleteOne({ _id: alias._id }, { session });
      else {
        await aliases.updateOne({ _id: alias._id }, { $set: { channelId: toId } }, { session });
        moved.aliases += 1;
      }
    }

    // Ingestion state, so a re-ingest resolves to the survivor.
    moved.candidates = (
      await db.collection(COLLECTIONS.sourceCandidates).updateMany({ channelId: fromId }, { $set: { channelId: toId } }, { session })
    ).modifiedCount;
    const reviews = db.collection(COLLECTIONS.reconciliationReview);
    await reviews.updateMany({ channelId: fromId }, { $set: { channelId: toId } }, { session });
    await reviews.updateMany({ proposedChannelId: fromId }, { $set: { proposedChannelId: toId } }, { session });
    return moved;
  }

  /**
   * One channel never carries the same URL twice: the best copy stays (published,
   * then lowest priority, then oldest) and the rest are withdrawn, never deleted.
   */
  async collapseDuplicateSources(channelId: string, now: Date, session?: ClientSession): Promise<number> {
    const options = session ? { session } : {};
    const sources = await this.sources()
      .find({ channelId, url: { $ne: null }, editorialStatus: { $ne: 'withdrawn' } }, options)
      .toArray();
    const byUrl = new Map<string, PlaybackSourceDoc[]>();
    for (const source of sources) byUrl.set(source.url!, [...(byUrl.get(source.url!) ?? []), source]);
    const losers: string[] = [];
    for (const copies of byUrl.values()) {
      if (copies.length < 2) continue;
      copies.sort(
        (a, b) =>
          Number(b.editorialStatus === 'published') - Number(a.editorialStatus === 'published') ||
          a.priority - b.priority ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      );
      losers.push(...copies.slice(1).map((copy) => copy._id));
    }
    if (losers.length > 0) {
      await this.sources().updateMany(
        { _id: { $in: losers } },
        { $set: { editorialStatus: 'withdrawn', updatedAt: now }, $inc: { revision: 1 } },
        options,
      );
    }
    return losers.length;
  }

  async listAudits(
    filter: { entityType?: string | undefined; entityId?: string | undefined; action?: string | undefined },
    page: number,
    pageSize: number,
  ): Promise<{ entries: AuditEntry[]; total: number }> {
    const query: Record<string, unknown> = {};
    if (filter.entityType) query['entityType'] = filter.entityType;
    if (filter.entityId) query['entityId'] = filter.entityId;
    if (filter.action) query['action'] = filter.action;
    const [total, docs] = await Promise.all([
      this.audits().countDocuments(query),
      this.audits()
        .find(query)
        .sort({ at: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .toArray(),
    ]);
    return { entries: docs.map(toAuditEntry), total };
  }

  async recordExternal(
    actor: Actor,
    action: string,
    entityType: string,
    entityId: string,
    requestId: string,
    after: Record<string, unknown> = {},
  ): Promise<void> {
    await this.record(actor, action, entityType, entityId, null, after, null, requestId);
  }
}
