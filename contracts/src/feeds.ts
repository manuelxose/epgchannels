import { z } from 'zod';
import { channelCategorySchema, idSchema, isoTimestampSchema, playbackStatusSchema, slugSchema, timezoneSchema } from './common.js';
import { programmeSchema } from './epg.js';

export const programmeTypes = [
  'movie', 'series', 'sports', 'documentary', 'news', 'children', 'music', 'entertainment', 'unknown',
] as const;
export const programmeTypeSchema = z.enum(programmeTypes);
export type ProgrammeType = z.infer<typeof programmeTypeSchema>;

export const feedEpgStatusSchema = z.enum(['not-mapped', 'blocked', 'empty', 'fresh', 'stale']);
export const canonicalFeedSchema = z.object({
  id: idSchema,
  key: z.string(),
  name: z.string(),
  country: z.string(),
  languages: z.array(z.string()),
  timezone: timezoneSchema,
  channel: z.object({
    id: idSchema, slug: slugSchema, name: z.string(), category: channelCategorySchema, originCountry: z.string(),
  }),
  playbackStatus: playbackStatusSchema,
  epgStatus: feedEpgStatusSchema,
  guideUpdatedAt: isoTimestampSchema.nullable(),
});
export type CanonicalFeed = z.infer<typeof canonicalFeedSchema>;
export const feedAttributionSchema = z.object({
  id: idSchema,
  name: z.string(),
  licence: z.string(),
  attribution: z.string().nullable(),
});
export const typedAiringSchema = programmeSchema.extend({ type: programmeTypeSchema });
const pageSchema = z.object({ page: z.number().int(), pageSize: z.number().int(), total: z.number().int() });
const facetSchema = z.array(z.object({ code: z.string(), count: z.number().int() }));
export const canonicalFeedsResponseSchema = z.object({
  data: z.array(canonicalFeedSchema),
  pagination: pageSchema,
  facets: z.object({ countries: facetSchema, languages: facetSchema }),
});
export const feedScheduleResponseSchema = z.object({
  data: z.object({
    feed: canonicalFeedSchema,
    date: z.string(),
    timezone: timezoneSchema,
    from: isoTimestampSchema,
    to: isoTimestampSchema,
    asOf: isoTimestampSchema,
    source: feedAttributionSchema.nullable(),
    programmes: z.array(typedAiringSchema),
    onNow: typedAiringSchema.nullable(),
    upNext: typedAiringSchema.nullable(),
  }),
});
export const programmesResponseSchema = z.object({
  data: z.array(typedAiringSchema.extend({
    feedId: idSchema,
    feedName: z.string(),
    channelSlug: slugSchema,
    country: z.string(),
    originCountry: z.string(),
    feedLanguages: z.array(z.string()),
    source: feedAttributionSchema,
  })),
  pagination: pageSchema,
  asOf: isoTimestampSchema,
  timezone: timezoneSchema,
});
