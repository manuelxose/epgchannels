/**
 * CLI: fold every *safe* duplicate group into its survivor and collapse repeated
 * stream URLs inside one channel.
 *
 *   npm run catalogue:unify -- [--dry-run]
 *
 * "Safe" is decided by `AdminConsoleService` (identical compact name in one
 * country, or one exact stream shared by a published channel and an unvetted
 * record). Every other group stays in `/admin/duplicates` for a human. Merges go
 * through `EditorialService.mergeChannels` (transactional, audited, reversible by
 * history: the duplicate is withdrawn with `mergedInto`, never deleted).
 * Idempotent: a second run finds nothing to do.
 */
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../config/config.js';
import { COLLECTIONS, connectDatabase } from '../infrastructure/mongo.js';
import type { PlaybackSourceDoc } from '../infrastructure/schema.js';
import { AdminConsoleService } from '../modules/admin/admin-console.service.js';
import { EditorialService } from '../modules/admin/editorial.service.js';
import { initCliEnvironment, reportFailure } from './cli-env.js';

const ACTOR = { type: 'system', id: 'catalogue-unify' } as const;
const MAX_PASSES = 10;

async function main(): Promise<void> {
  initCliEnvironment();
  const dryRun = process.argv.includes('--dry-run');
  const config = loadConfig();
  const database = await connectDatabase(config.MONGODB_URI, config.MONGODB_DB);
  try {
    const console_ = new AdminConsoleService(database);
    const editorial = new EditorialService(database);
    const merged: { survivor: string; duplicate: string; names: string }[] = [];
    const failed: { group: string; error: string }[] = [];

    // A merge can reveal a new safe group (A~B, B~C): repeat until stable.
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const safe = (await console_.duplicateGroups()).filter((group) => group.safe && group.suggestedPrimary !== null);
      if (safe.length === 0 || dryRun) {
        if (dryRun) merged.push(...safe.flatMap((group) => group.channelIds.filter((id) => id !== group.suggestedPrimary).map((id) => ({
          survivor: group.suggestedPrimary!, duplicate: id, names: group.channels.map((c) => `${c.name} [${c.country}]`).join(' | '),
        }))));
        break;
      }
      const touched = new Set<string>();
      for (const group of safe) {
        const survivor = group.suggestedPrimary!;
        if (group.channelIds.some((id) => touched.has(id))) continue; // re-evaluated next pass
        for (const duplicate of group.channelIds.filter((id) => id !== survivor)) {
          try {
            await editorial.mergeChannels(survivor, { duplicateId: duplicate, reason: `catalogue:unify (${group.reason})` }, ACTOR, randomUUID());
            merged.push({ survivor, duplicate, names: group.channels.map((c) => `${c.name} [${c.country}]`).join(' | ') });
          } catch (error) {
            failed.push({ group: group.key, error: error instanceof Error ? error.message : String(error) });
          }
        }
        group.channelIds.forEach((id) => touched.add(id));
      }
    }

    // The same URL twice in one channel is noise in the player's fallback list.
    const repeated = await database
      .collection<PlaybackSourceDoc>(COLLECTIONS.sources)
      .aggregate<{ _id: string }>([
        { $match: { editorialStatus: { $ne: 'withdrawn' }, url: { $ne: null } } },
        { $group: { _id: { channelId: '$channelId', url: '$url' }, n: { $sum: 1 } } },
        { $match: { n: { $gt: 1 } } },
        { $group: { _id: '$_id.channelId' } },
      ])
      .toArray();
    let collapsed = 0;
    if (!dryRun) {
      for (const row of repeated) collapsed += await editorial.collapseDuplicateSources(row._id, new Date());
    }

    const review = (await console_.duplicateGroups()).filter((group) => !group.safe).length;
    console.log(JSON.stringify({
      command: 'catalogue:unify', targetDatabase: config.MONGODB_DB, dryRun,
      merged: merged.length, channelsWithRepeatedUrls: repeated.length, sourcesCollapsed: collapsed,
      failed, reviewGroupsLeft: review, details: merged,
    }, null, 2));
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await database.close();
  }
}

main().catch((error: unknown) => {
  reportFailure('catalogue:unify', error);
  process.exit(1);
});
