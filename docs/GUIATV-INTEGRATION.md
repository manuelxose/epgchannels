# TDT Platform — GuíaTV integration guide

`@tdt/api-client` is the supported way for GuíaTV to consume this platform. This
guide states what GuíaTV can rely on, what it must decide on its side, and how to
migrate without creating two identities for one channel.

## 1. What the SDK gives you

```ts
import { createGuiaTvPlaybackAdapter } from '@tdt/api-client';

const guiatv = createGuiaTvPlaybackAdapter({
  baseUrl: process.env.TDT_API_URL!,       // server-to-server, no browser secrets
  headers: { 'x-client': 'guiatv' },
});

const link = await guiatv.link('la-1');            // our slug or GuíaTV's slug
const availability = await guiatv.resolvePlayback(link!.slug);

switch (availability.selectable.kind) {
  case 'hls':      playWithHls(availability.selectable.url); break;
  case 'dash':     playWithDash(availability.selectable.url); break;
  case 'youtube':  mountOfficialPlayer(availability.selectable.url); break;
  case 'external': openOfficialPage(availability.selectable.url); break;
  case 'none':     showReason(availability.selectable.reason); break;
}
```

`resolvePlayback` never returns a URL we are not authorised to expose, and it
never turns an `external` route into in-app playback: `kind: 'external'` is the
emitter's own player, and the consumer should open it, not embed it.

## 2. Identity: one public URL per channel

The identity map (`GET /integration/guiatv/identity-map`) is the cross-reference
table:

| Field | Meaning |
| --- | --- |
| `tdtId` | Our internal UUID (never a URL segment) |
| `slug` | Our public slug |
| `guiatvSlug` | GuíaTV's own slug when already mapped |
| `match` | `alias` when mapped, `unmapped` otherwise |

**Policy (also exposed in `/integration/manifest`):**

1. When `guiatvSlug` is present, **GuíaTV's slug is the public one**; we do not
   mint a competing URL and we keep the mapping recorded on our side.
2. When it is absent, the first side to publish decides, and the other records
   the alias. Do not publish both.
3. A channel merged on our side keeps its old identifiers as `merged-from`
   aliases, so a stale link in GuíaTV resolves instead of breaking.

Mapping a channel on our side is an administrator operation (add an
`{ namespace: 'guiatv', value: '<slug>' }` alias). It is deliberately not
automatic: a wrong match would silently merge two different channels.

## 3. Server-to-server and SSR

- The SDK uses `fetch`; it works in Node, in a browser and inside Angular SSR
  without changes.
- GuíaTV calls the API **server to server** on `http://127.0.0.1:4020/api/v1`
  (same host, D-027) with `Authorization: Bearer <TDT_API_KEY>`. Every
  `/integration/guiatv/*` route requires that key; the platform stores only its
  SHA-256 (`SERVICE_API_KEY_SHA256`, a list, so keys rotate without a gap —
  RUNBOOK §9.6). `/integration/manifest` stays public and reports
  `serverToServer.requiresApiKey: true`.
- A request with a valid key has its own rate-limit bucket
  (`SERVICE_RATE_LIMIT_MAX_REQUESTS`), so every GuíaTV visitor arriving from
  127.0.0.1 is not throttled as one client.
- A merged channel's old slug answers `308` to the surviving channel: follow
  redirects (the SDK's `fetch` does) and update stored slugs when you see one.
- Do not ship any credential to a browser: the public API needs none, and the
  administrative API uses per-user sessions.
- If GuíaTV is offline, this platform is unaffected, and vice versa: there is no
  import, no shared database and no callback between the two.

## 4. Caching

Every public GET carries `Cache-Control` and a weak `ETag`. Send
`If-None-Match` and expect `304`: the SDK does this automatically and reuses the
body. That keeps SSR renders cheap and client navigation instant.

## 5. EPG: one guide or two?

Both projects hold a guide. Two integration options:

| Option | When it fits | Work |
| --- | --- | --- |
| GuíaTV keeps its guide and ignores ours | GuíaTV's guide is broader or better sourced | Use `playback` and `channels` only; skip `/schedule` |
| GuíaTV consumes our guide | Our sources are the ones it is licensed to serve | Map our `schedule` into GuíaTV's model; keep our `provenance` block for the attribution |

Do not run both guides *and* merge them automatically: two sources can disagree
about the same emission, and merging them silently would fabricate a schedule.
If merging is needed, do it per channel with an explicit precedence rule.

## 6. Migration checklist for GuíaTV

1. Import our channels once (`/integration/guiatv/channels`, paged) and store
   `tdtId` + `slug` against your records.
2. For every channel you already publish, record your slug as the `guiatv` alias
   on our side; do not create a second public URL.
3. Start resolving playback through `playback.get(slug)` and drive whichever
   engine the descriptor selects.
4. Keep your own `external` handling: an `external` descriptor is a link, not an
   embed.
5. Run both consumers against the same channel for a period and compare the
   descriptors before switching.

## 7. Spanish-language online catalogue and daily guide

Use the typed server-side adapter for the Spanish-online profile.

```ts
const guiatv = createGuiaTvPlaybackAdapter({
  baseUrl: process.env.TDT_API_URL!,
  headers: { authorization: `Bearer ${process.env.TDT_API_SERVICE_KEY!}` },
});
const guide = await guiatv.spanishOnline({ country: 'ES', date: 'today', pageSize: 24 });
```

The base URL ends in `/api/v1`. The adapter calls
`GET /integration/guiatv/spanish-online`. It returns the eligible count, country
facets, a page of channels and, when requested, the guide for that page. Use
`date=today`, `date=tomorrow` or a calendar date. Each channel uses its own
timezone unless the request supplies an IANA timezone.

The primary market scope is the default. Use `marketScope=all` to include
channels broadcasting in Spanish from other markets. Eligibility requires a
published channel, a Spanish declaration from a reconciled source or an
explicit editorial language setting, and a selectable source with reviewed
playback rights. Country-derived language tags and bulk playback decisions do
not qualify.

Configure `SERVICE_API_KEY_SHA256` to require the private bearer token and
`GUIATV_EPG_SOURCE_IDS` with published guide IDs approved for this integration.
The consumer receives attribution and licence information for the mapped
guide. Without a permitted mapping, the channel remains eligible and its
schedule reports `not-mapped`. Live programme fields are populated only for the
current local day and airings updated within 24 hours.

Use `GET /countries?language=es&marketScope=primary` for language-dependent
facets over the general published catalogue. The GuíaTV response carries facets
computed over its own eligibility rules.

## 8. Contract stability

- The API is versioned (`/api/v1`); a breaking change ships as `/api/v2`.
- The OpenAPI 3.1 document (`openapi/openapi.json`) is generated from the same
  Zod contracts the server validates with, and the contract tests fail if a
  response stops matching them.
- Generated TypeScript types are checked in
  (`api-client/src/generated/openapi-types.ts`); regenerate them with
  `npm run client:generate`.
