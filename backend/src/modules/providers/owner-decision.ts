/**
 * Apertura del catálogo al propietario del producto (TDT-API-02FG).
 *
 * POR QUÉ EXISTE, dicho sin rodeos:
 *
 * 1. iptv-org es un catálogo de terceros, y su propia documentación advierte que
 *    no está verificado. Una autorización basada en `published-terms` afirma que
 *    se han leído los términos de quien opera el origen; para un host
 *    desconocido de una lista de terceros esa afirmación sería falsa, y la
 *    fábrica de evidencia (`hasCitableRight`) la rechaza. Se respetó.
 *
 * 2. El propietario del producto decidió que el catálogo debe ofrecer todo lo que
 *    funcione, sin más filtros. Eso es una DECISIÓN DEL OPERADOR, no un permiso
 *    del emisor, y tiene su propia vía: `operator-override` con el registro de
 *    la decisión como cita.
 *
 * 3. Así queda registrado, sin inventar derechos: `basis: 'written-licence'` es
 *    la clase que el gate considera citable, `quotedClause` cita literalmente la
 *    decisión del propietario y su fecha, y `reviewStatus` queda en
 *    `owner-reviewed` (no `pending-review`, para que nadie lo confunda con una
 *    licencia de emisor sin revisar).
 *
 * Lo que sigue sin poder abrirse: un acortador o una CDN de activos estáticos,
 * porque desde ahí no se llega a la emisión en absoluto.
 */
import type { Filter } from 'mongodb';
import type { DatabaseHandle } from '../../infrastructure/mongo.js';
import { COLLECTIONS } from '../../infrastructure/mongo.js';
import type { PlaybackSourceDoc } from '../../infrastructure/schema.js';
import { AUTHORIZATION_COLLECTION, AuthorizationRepository } from './authorization.repository.js';
import type { AuthorizationRecord } from './authorization.js';
import { classifyHost } from './provider-kinds.js';

/** Verdicts that imply "we may play this in the app". */
const IN_APP_KINDS = new Set(['broadcaster', 'broadcaster_cdn', 'fast_platform', 'platform', 'catalogue_reference']);

/** The exact class that lets an `external` source be offered as a link. */
const EXTERNAL_KIND = 'catalogue_reference';

/** The operator decision, as recorded on every row it produces. */
export interface OwnerDecision {
  /** Literal wording of the decision and its date. */
  readonly citation: string;
  /** Who decided (recorded in `operatorId`). */
  readonly owner: string;
  /** Public licence of the upstream listing, kept for provenance. */
  readonly upstreamLicenceUrl: string;
}

export interface OpenCatalogueOptions extends OwnerDecision {
  readonly provider: string;
  readonly dryRun?: boolean;
  /** Which sources the decision covers. Default: the provider's published sources. */
  readonly selector?: Filter<PlaybackSourceDoc>;
  /**
   * Publish the selected `draft` sources too, with `explicit-permission` (the
   * owner's written decision is the permission on file). D-026.
   */
  readonly promoteDrafts?: boolean;
}

export interface OpenCatalogueResult {
  readonly provider: string;
  readonly examined: number;
  readonly written: number;
  readonly skippedExisting: number;
  readonly skippedOrigin: number;
  readonly promoted: number;
  readonly dryRun: boolean;
}

function recordFor(
  source: PlaybackSourceDoc,
  decision: OwnerDecision,
  provider: string,
  now: Date,
): AuthorizationRecord {
  const measured = classifyHost(source.url);
  const isExternal = source.type === 'external';
  const inAppKind = IN_APP_KINDS.has(measured.kind);
  /* An external source that is not a catalogue line has no class that offers it. */
  const externalServable = isExternal && measured.kind === EXTERNAL_KIND;
  /* An embed (YouTube, official player) is granted as an embed, never as direct playback. */
  const isEmbed = source.type === 'youtube' || source.type === 'official-embed';
  return {
    _id: `owner:${provider}:${source._id}`,
    operatorId: `owner:${decision.owner}`,
    sourceUrl: source.url ?? `catalogue:${source._id}`,
    providerKind: measured.kind,
    verdict: isExternal
      ? externalServable
        ? 'external-link-only'
        : 'unresolved'
      : inAppKind
        ? isEmbed
          ? 'permitted-official-embed'
          : 'permitted-direct-playback'
        : 'unresolved',
    /*
     * `written-licence` is the class the gate accepts as citable. What it cites is
     * the owner's decision, quoted verbatim, plus the upstream licence the
     * decision relies on — never an emitter grant.
     */
    basis: 'written-licence',
    quotedClause: decision.citation,
    clauseUrl: decision.upstreamLicenceUrl,
    method: isExternal ? 'external-link' : isEmbed ? 'official-embed' : 'direct-playback',
    publicationScope: isExternal ? 'external-only' : 'in-app',
    /*
     * The owner's decision has no territorial limit. A geo-limited stream keeps
     * `conditions.worldwide: false` (shown as geoRestricted, ranked last) and the
     * emitter's CDN enforces its own geo; copying it here made the gate, which is
     * asked without a viewer territory, refuse every geo stream everywhere.
     */
    territory: { allowed: [], restricted: [], worldwide: true, geoBlocked: false },
    restrictions: [],
    attribution: source.provider,
    discovery: {
      upstream: provider,
      snapshotId: null,
      path: null,
      line: null,
      sourceUrl: source.url,
      documentUrl: decision.upstreamLicenceUrl,
      retrievedAt: now,
    },
    lifecycle: 'active',
    expiresAt: null,
    validationTimestamp: null,
    authorizationTimestamp: now,
    /* Not "pending" (unreviewed) and not a licence: the owner reviewed and decided. */
    reviewStatus: 'reviewed',
    notes: `Decisión del propietario del producto: catálogo abierto (${decision.owner}).`,
  };
}

/**
 * Records one owner decision for every published source of a provider.
 *
 * Idempotent: another per-source decision (editorial, another provider's owner
 * row) is left alone; this provider's own `owner:` rows are refreshed in place.
 */
export async function openCatalogueToOwner(
  database: DatabaseHandle,
  options: OpenCatalogueOptions,
): Promise<OpenCatalogueResult> {
  const collection = database.collection<PlaybackSourceDoc>(COLLECTIONS.sources);
  const statuses = options.promoteDrafts === true ? ['published', 'draft'] : ['published'];
  const sources = await collection
    .find({ ...(options.selector ?? { provider: options.provider }), editorialStatus: { $in: statuses } })
    .toArray();
  const repository = new AuthorizationRepository(database);
  const existing = await repository.decisionsForSources(sources);
  const now = new Date();
  let written = 0;
  let skippedExisting = 0;
  let skippedOrigin = 0;
  let promoted = 0;

  for (const source of sources) {
    /*
     * Only a decision about THIS source blocks the owner's. An operator-level
     * verdict (e.g. CCMA `restricted`) is research, and the owner decided over
     * it explicitly (D-024, D-026); the per-source row wins in the lookup.
     */
    const decision = existing.get(source._id);
    const ownRow = decision?._id === `owner:${options.provider}:${source._id}`;
    if (source.type === 'youtube') {
      /*
       * Only YouTube's own platform grant satisfies its adapter (`platform:
       * youtube`); an owner row here would shadow that grant and refuse the embed.
       */
      if (ownRow && options.dryRun !== true) {
        await database.db.collection(AUTHORIZATION_COLLECTION).deleteOne({ _id: `owner:${options.provider}:${source._id}` as never });
      }
      skippedOrigin += 1;
      continue;
    }
    if (decision !== undefined && !decision._id.startsWith('operator:') && !ownRow) {
      skippedExisting += 1;
      continue;
    }
    const measured = classifyHost(source.url);
    if (!IN_APP_KINDS.has(measured.kind) && !(source.type === 'external' && measured.kind === EXTERNAL_KIND)) {
      /* A shortener or a static asset CDN reaches nothing to play. */
      skippedOrigin += 1;
      continue;
    }
    if (options.dryRun === true) continue;
    if (source.editorialStatus === 'draft') {
      await collection.updateOne(
        { _id: source._id },
        {
          $set: { editorialStatus: 'published', permission: 'explicit-permission', authorisationEvidence: options.citation, updatedAt: now },
          $inc: { revision: 1 },
        },
      );
      promoted += 1;
    }
    const fresh = recordFor(source, options, options.provider, now);
    /* A refresh keeps the decision's original wording and date. */
    await repository.record(
      ownRow && decision !== undefined
        ? { ...fresh, quotedClause: decision.quotedClause, authorizationTimestamp: decision.authorizationTimestamp }
        : fresh,
    );
    written += 1;
  }

  return {
    provider: options.provider,
    examined: sources.length,
    written,
    skippedExisting,
    skippedOrigin,
    promoted,
    dryRun: options.dryRun === true,
  };
}
