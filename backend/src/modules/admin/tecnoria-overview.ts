/**
 * Read-only operations summary for TecnoRia's admin (D-028): the platform's own
 * console stays unpublished; TecnoRia's API reads this with its service key and
 * shows what fits a business admin. Never a stream URL — hosts only.
 */
import type { DatabaseHandle } from '../../infrastructure/mongo.js';
import { COLLECTIONS } from '../../infrastructure/mongo.js';
import type { ChannelDoc } from '../../infrastructure/schema.js';
import { HEALTH_COLLECTIONS } from '../../verification/health.schema.js';
import type { AdminConsoleService } from './admin-console.service.js';

interface Deps {
  readonly database: DatabaseHandle;
  readonly console: AdminConsoleService;
  readonly playback: { statusesFor(channels: readonly ChannelDoc[]): Promise<Map<string, string>> };
}

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
};

export async function tecnoriaOverview(deps: Deps) {
  const db = deps.database.db;
  const channels = deps.database.collection<ChannelDoc>(COLLECTIONS.channels);
  const [overview, duplicates, errors, healthCounts, failing, jobs, linked] = await Promise.all([
    deps.console.overview(deps.playback),
    deps.console.duplicateGroups(),
    deps.console.operationalErrors({ hours: 24, page: 1, pageSize: 10 }),
    db.collection(HEALTH_COLLECTIONS.health).aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
    db.collection<{ _id: string; lastFailureAt: Date | null }>(HEALTH_COLLECTIONS.health)
      .find({ status: 'failing' }).sort({ lastFailureAt: -1 }).limit(10).toArray(),
    // The API process schedules no jobs (the worker does): read the run history itself.
    deps.database.collection<{ _id: string; job: string; status: string; startedAt: Date; finishedAt: Date; message: string | null }>(COLLECTIONS.jobRuns)
      .aggregate<{ _id: string; status: string; startedAt: Date; finishedAt: Date; message: string | null }>([
        { $sort: { startedAt: -1 } },
        { $group: { _id: '$job', status: { $first: '$status' }, startedAt: { $first: '$startedAt' }, finishedAt: { $first: '$finishedAt' }, message: { $first: '$message' } } },
        { $sort: { _id: 1 } },
      ]).toArray(),
    channels.find({ 'aliases.namespace': 'guiatv', editorialStatus: 'published' }).toArray(),
  ]);

  const sources = await deps.database
    .collection<{ _id: string; channelId: string; provider: string; url: string | null }>(COLLECTIONS.sources)
    .find({ _id: { $in: failing.map((row) => row._id) } })
    .toArray();
  const names = new Map(
    (await channels.find({ _id: { $in: sources.map((source) => source.channelId) } }, { projection: { name: 1 } }).toArray())
      .map((channel) => [channel._id, channel.name]),
  );
  const sourceById = new Map(sources.map((source) => [source._id, source]));
  const statuses = await deps.playback.statusesFor(linked);
  const health = Object.fromEntries(healthCounts.map((row) => [row._id, row.n]));

  return {
    asOf: new Date().toISOString(),
    catalogue: overview.catalogue,
    playableChannels: overview.countries.reduce((sum, country) => sum + country.playableCount, 0),
    countries: overview.countries.length,
    guiatv: {
      linkedChannels: linked.length,
      playableChannels: [...statuses.values()].filter((status) => status === 'available').length,
    },
    verification: {
      checked: healthCounts.reduce((sum, row) => sum + row.n, 0),
      publishedSources: overview.sources.total,
      healthy: health['healthy'] ?? 0,
      degraded: health['degraded'] ?? 0,
      failing: health['failing'] ?? 0,
      unverifiable: health['unverifiable'] ?? 0,
      unknown: health['unknown'] ?? 0,
      latestFailing: failing.map((row) => {
        const source = sourceById.get(row._id);
        return {
          channel: source ? names.get(source.channelId) ?? null : null,
          provider: source?.provider ?? null,
          host: hostOf(source?.url),
          since: row.lastFailureAt?.toISOString() ?? null,
        };
      }),
    },
    epg: overview.epg,
    duplicates: { groups: duplicates.length, safe: duplicates.filter((group) => group.safe).length },
    jobs: jobs.map((job) => ({
      name: job._id,
      lastStatus: job.status,
      lastStartedAt: job.startedAt.toISOString(),
      lastDurationMs: job.finishedAt ? job.finishedAt.getTime() - job.startedAt.getTime() : null,
      lastError: job.status === 'failed' ? job.message : null,
    })),
    errors24h: { total: errors.total, top: errors.data },
  };
}
