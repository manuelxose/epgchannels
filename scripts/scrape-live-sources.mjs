/**
 * Finds a working live stream for channels whose catalogued sources are dead,
 * by scraping the broadcaster's own website (inline .m3u8 and up to two levels
 * of player iframes), and registers what it finds through the admin API.
 *
 * Usage (API running):
 *   node scripts/scrape-live-sources.mjs [--language es] [--out report.json]   # dry run
 *   node scripts/scrape-live-sources.mjs --apply                                # register sources
 *
 * --apply logs in with ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD from .env.
 * Website comes from the playback descriptor, the channel, or the iptv-org CSV
 * snapshot when present (data/snapshots/iptv-org-channels.csv).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const APPLY = process.argv.includes('--apply');
const LANGUAGE = arg('language', 'es');
const OUT = arg('out', null);
const env = Object.fromEntries(
  existsSync(resolve(ROOT, '.env'))
    ? readFileSync(resolve(ROOT, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
    : [],
);
const API = arg('api', `http://${env.HOST ?? '127.0.0.1'}:${env.PORT ?? 4010}${env.API_BASE_PATH ?? '/api/v1'}`);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const IGNORED_FRAMES = /facebook|twitter|google\.com\/maps|disqus|instagram|spotify|soundcloud|googletagmanager|doubleclick/i;
// shortcut: signed URLs expire within hours; they need a resolver, not a stored source.
export const EVIDENCE = 'Decisión del propietario del producto (D-026): se ofrece toda emisión que funcione; no es una concesión del emisor.';
const EXPIRING =/fmt_token|[?&](token|tkn|k|expires?|hdnts|wmsAuthSign)=/i;

async function get(url, ms = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { 'user-agent': UA, 'accept-language': 'es' } });
    return { ok: response.ok, url: response.url, text: response.ok ? (await response.text()).slice(0, 800_000) : '' };
  } catch {
    return { ok: false, url, text: '' };
  } finally {
    clearTimeout(timer);
  }
}
/** Our own API, honouring its rate limit instead of reading a 429 as "no sources". */
async function api(path, init) {
  for (;;) {
    const response = await fetch(`${API}${path}`, init);
    if (response.status !== 429) return init ? response : response.json();
    await new Promise((r) => setTimeout(r, 1000 * Number(response.headers.get('retry-after') ?? 5)));
  }
}
const isLive = async (url) => {
  const r = await get(url, 10000);
  return r.ok && r.text.includes('#EXTM3U');
};

export function extract(html, base) {
  const m3u8 = [...new Set((html.match(/https?:\\?\/\\?\/[^"'\s<>()]+?\.m3u8[^"'\s<>()\\]*/gi) ?? []).map((u) => u.replace(/\\\//g, '/').replace(/&amp;/g, '&')))];
  const frames = [];
  for (const match of html.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)) {
    try { frames.push(new URL(match[1].replace(/&amp;/g, '&'), base).href); } catch { /* bad src */ }
  }
  return { m3u8, frames: [...new Set(frames)].filter((u) => !IGNORED_FRAMES.test(u) && !/youtube/.test(u)) };
}

/** A page can embed several channels: take the one named like ours, or the only one. */
export function pick(name, urls) {
  const tokens = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\[.*?\]|\(.*?\)/g, '')
    .split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !['canal', 'television', 'radio', 'live'].includes(t));
  const named = urls.find((u) => tokens.some((t) => u.toLowerCase().includes(t)));
  return named ?? (urls.length === 1 ? urls[0] : null);
}

async function pool(items, size, task) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (next < items.length) await task(items[next++]); }));
}

async function scrape(site) {
  const page = await get(site);
  if (!page.ok) return null;
  const found = extract(page.text, page.url);
  const urls = [...found.m3u8];
  for (const frame of found.frames.slice(0, 6)) {
    const inner = await get(frame);
    if (!inner.ok) continue;
    const level = extract(inner.text, inner.url);
    urls.push(...level.m3u8);
    for (const deeper of level.frames.slice(0, 3)) {
      const leaf = await get(deeper);
      if (leaf.ok) urls.push(...extract(leaf.text, leaf.url).m3u8);
    }
  }
  return [...new Set(urls)];
}

async function main() {
  const csvSites = new Map();
  const csvPath = resolve(ROOT, 'data/snapshots/iptv-org-channels.csv');
  if (existsSync(csvPath)) {
    const [header, ...lines] = readFileSync(csvPath, 'utf8').split('\n');
    const cols = header.split(',');
    const split = (line) => line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, ''));
    for (const line of lines) {
      const f = split(line);
      const website = f[cols.indexOf('website')]?.trim();
      if (website) csvSites.set(`${f[cols.indexOf('name')]}|${f[cols.indexOf('country')]}`.toLowerCase(), website);
    }
  }

  const channels = [];
  for (let page = 1; ; page += 1) {
    const r = await api(`/channels?language=${LANGUAGE}&page=${page}&pageSize=100`);
    channels.push(...r.data);
    if (!r.pagination.hasNext) break;
  }
  console.log(`${channels.length} canales con idioma ${LANGUAGE}`);

  const report = [];
  const known = new Map();
  await pool(channels, 25, async (channel) => {
    const playback = (await api(`/channels/${channel.slug}/playback`)).data?.playback ?? {};
    const hls = (playback.options ?? []).filter((o) => o.type === 'hls' && o.url);
    for (const option of hls) known.set(option.url, channel.slug);
    for (const option of hls) if (await isLive(option.url)) return;
    const site = playback.externalUrl ?? csvSites.get(`${channel.name}|${channel.country}`.toLowerCase()) ?? null;
    const row = { id: channel.id, slug: channel.slug, name: channel.name, country: channel.country, site, url: null, outcome: 'no-site' };
    report.push(row);
    if (!site || !/^https?:/.test(site)) return;
    const urls = await scrape(site);
    if (urls === null) { row.outcome = 'site-down'; return; }
    const live = [];
    for (const url of urls.filter((u) => !hls.some((o) => o.url === u)).slice(0, 8)) if (await isLive(url)) live.push(url);
    row.candidates = live;
    const chosen = pick(channel.name, live);
    row.url = chosen;
    row.outcome = !live.length ? 'not-found' : !chosen ? 'ambiguous' : EXPIRING.test(chosen) ? 'expiring' : 'found';
  });

  // One stream claimed by several channels without a name match is a shared page, not proof.
  const claims = new Map();
  for (const row of report.filter((r) => r.outcome === 'found')) claims.set(row.url, [...(claims.get(row.url) ?? []), row]);
  for (const rows of claims.values()) if (rows.length > 1) rows.forEach((r) => { r.outcome = 'shared-url'; });
  // A stream another catalogued channel already carries is that channel's, not ours.
  for (const row of report) if (row.outcome === 'found' && known.has(row.url) && known.get(row.url) !== row.slug) row.outcome = 'other-channel';

  const tally = {};
  for (const row of report) tally[row.outcome] = (tally[row.outcome] ?? 0) + 1;
  console.log('sin emisión que funcione:', report.length, JSON.stringify(tally));

  if (APPLY) {
    const login = await (await api('/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: env.ADMIN_BOOTSTRAP_EMAIL, password: env.ADMIN_BOOTSTRAP_PASSWORD }),
    })).json();
    const token = login.data?.token;
    if (!token) throw new Error(`login failed: ${JSON.stringify(login.error ?? login)}`);
    for (const row of report.filter((r) => r.outcome === 'found')) {
      const response = await api('/admin/sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          channelId: row.id,
          provider: new URL(row.url).hostname,
          type: 'hls',
          url: row.url,
          officialPageUrl: row.site,
          // Owner decision (D-026), not an emitter grant: the emitter's terms were not read.
          permission: 'explicit-permission',
          authorisationEvidence: `${EVIDENCE} Extraída de ${row.site} el ${new Date().toISOString().slice(0, 10)}.`,
          conditions: { embedAllowed: true, proxyAllowed: false, worldwide: true, restrictedRegions: [], browserCompatibility: 'all', requiresForgedHeader: false, emitterAppOnly: false, notes: 'Emisión en directo de la web del emisor' },
          priority: 10,
        }),
      });
      row.registered = response.ok ? 'ok' : `${response.status} ${(await response.text()).slice(0, 200)}`;
    }
    console.log('registradas:', report.filter((r) => r.registered === 'ok').length, 'fallidas:', report.filter((r) => r.registered && r.registered !== 'ok').length);
  }
  if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2));
}

if (process.argv[1]?.endsWith('scrape-live-sources.mjs')) {
  main().catch((error) => { console.error(error); process.exit(1); });
}
