/**
 * Widget API v1: the public, embeddable programme grid.
 *
 * Lives outside `/api/v1` on purpose: it is read-only, open to every origin
 * (the widget runs on third-party sites) and has its own small, versioned
 * contract (`WidgetGrid`, documented in `widget/README.md`), so it can evolve
 * without touching the platform API and any other backend can serve the same
 * shape to the same widget.
 *
 *   GET /widget/v1/grid          JSON grid for a time window
 *   GET /widget/v1/epg-grid.js   the framework-agnostic <epg-grid> element
 *   GET /widget/v1/embed         a ready-to-iframe page around the element
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { ChannelDoc, ProgrammeDoc } from '../../infrastructure/schema.js';
import { COLLECTIONS } from '../../infrastructure/mongo.js';
import type { AppContext } from '../../server/context.js';
import { AppError } from '../../server/errors.js';

const HOUR = 3_600_000;

export const widgetGridQuerySchema = z.object({
  country: z
    .string()
    .regex(/^[A-Za-z]{2,3}$/)
    .transform((value) => value.toUpperCase())
    .optional(),
  channels: z
    .string()
    .transform((value) => value.split(',').map((slug) => slug.trim()).filter(Boolean))
    .pipe(z.array(z.string().max(120)).max(100))
    .optional(),
  category: z.string().max(40).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  hours: z.coerce.number().int().min(1).max(24).default(6),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export interface WidgetGrid {
  readonly version: 1;
  readonly window: { readonly start: string; readonly end: string };
  readonly channels: readonly {
    readonly id: string;
    readonly name: string;
    readonly logo: string | null;
    readonly country: string | null;
    readonly programmes: readonly { title: string; start: string; end: string; genre: string | null }[];
  }[];
  readonly page: { readonly page: number; readonly limit: number; readonly hasMore: boolean };
  readonly attribution: string | null;
}

/** Window start: the hour that contains `from` (or now), so ticks land on round times. */
export function windowFor(from: Date, hours: number): { start: Date; end: Date } {
  const start = new Date(Math.floor(from.getTime() / HOUR) * HOUR);
  return { start, end: new Date(start.getTime() + hours * HOUR) };
}

// Same path from src/ (dev) and dist/ (build): backend/{src,dist}/modules/widget → <repo>/widget.
const WIDGET_DIR = fileURLToPath(new URL('../../../../widget/', import.meta.url));

export function createWidgetRouter(context: AppContext, rateLimit: RequestHandler): Router {
  const router = Router();
  // Embeds run on any site: GET only, no credentials, so an open origin leaks nothing.
  router.use(cors({ origin: '*', methods: ['GET', 'OPTIONS'], maxAge: 86_400 }));
  router.use(rateLimit);

  router.get('/grid', async (request, response, next) => {
    try {
      const parsed = widgetGridQuerySchema.safeParse(request.query);
      if (!parsed.success) throw new AppError(400, 'validation_failed', 'Parámetros del widget no válidos.');
      const query = parsed.data;
      const { start, end } = windowFor(query.from ? new Date(query.from) : new Date(), query.hours);

      const filter: Record<string, unknown> = { editorialStatus: 'published', mergedInto: null };
      if (query.channels?.length) filter['slug'] = { $in: query.channels };
      if (query.country) filter['country'] = query.country;
      if (query.category) filter['category'] = query.category;

      const channels = context.database.collection<ChannelDoc>(COLLECTIONS.channels);
      const programmes = context.database.collection<ProgrammeDoc>(COLLECTIONS.programmes);
      // Some aggregated sources fill gaps with placeholder titles; they are not programmes.
      const overlap = {
        start: { $lt: end },
        end: { $gt: start },
        duplicateOf: null,
        title: { $not: /^(no data|no information|sin informaci[oó]n|to be announced|tba)$/i },
      };

      // A grid is about content: only channels with something in the window.
      const scoped = await channels.distinct('_id', filter);
      const covering = await programmes.distinct('channelId', { channelId: { $in: scoped }, ...overlap });
      let docs = await channels
        .find({ _id: { $in: covering } }, { projection: { _id: 1, slug: 1, name: 1, country: 1, branding: 1 } })
        .sort({ name: 1, _id: 1 })
        .toArray();
      if (query.channels?.length) {
        const order = new Map(query.channels.map((slug, index) => [slug, index]));
        docs.sort((a, b) => (order.get(a.slug) ?? 0) - (order.get(b.slug) ?? 0));
      }
      const total = docs.length;
      docs = docs.slice((query.page - 1) * query.limit, query.page * query.limit);

      const rows = await programmes
        .find(
          { channelId: { $in: docs.map((doc) => doc._id) }, ...overlap },
          { projection: { channelId: 1, title: 1, start: 1, end: 1, genre: 1, sourceId: 1 } },
        )
        .sort({ start: 1 })
        .toArray();
      const byChannel = new Map<string, WidgetGrid['channels'][number]['programmes'][number][]>();
      for (const row of rows) {
        const list = byChannel.get(row.channelId) ?? [];
        list.push({ title: row.title, start: row.start.toISOString(), end: row.end.toISOString(), genre: row.genre ?? null });
        byChannel.set(row.channelId, list);
      }

      const sourceIds = [...new Set(rows.map((row) => row.sourceId).filter(Boolean))];
      const sources = sourceIds.length
        ? await context.database
            .collection<{ _id: string; attribution?: string | null }>(COLLECTIONS.epgSources)
            .find({ _id: { $in: sourceIds } }, { projection: { attribution: 1 } })
            .toArray()
        : [];
      const attribution = [...new Set(sources.map((source) => source.attribution).filter(Boolean))].join(' ');

      const body: WidgetGrid = {
        version: 1,
        window: { start: start.toISOString(), end: end.toISOString() },
        channels: docs.map((doc) => ({
          id: doc.slug,
          name: doc.name,
          logo: doc.branding?.logoSrc ?? null,
          country: doc.country ?? null,
          programmes: byChannel.get(doc._id) ?? [],
        })),
        page: { page: query.page, limit: query.limit, hasMore: query.page * query.limit < total },
        attribution: attribution || null,
      };
      response.setHeader('cache-control', 'public, max-age=60');
      response.json(body);
    } catch (error) {
      next(error);
    }
  });

  router.get('/epg-grid.js', (_request, response) => {
    response.setHeader('content-type', 'text/javascript; charset=utf-8');
    response.setHeader('cache-control', 'public, max-age=300');
    response.send(readFileSync(`${WIDGET_DIR}epg-grid.js`, 'utf8'));
  });

  router.get('/embed', (_request, response) => {
    // This page exists to be framed by other sites.
    response.removeHeader('x-frame-options');
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.setHeader('cache-control', 'public, max-age=300');
    response.send(readFileSync(`${WIDGET_DIR}embed.html`, 'utf8'));
  });

  return router;
}
