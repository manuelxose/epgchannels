/**
 * Links GuíaTV channels to platform channels with the `guiatv` alias that
 * `/integration/guiatv/identity-map` exposes (D-027).
 *
 *   node scripts/link-guiatv.mjs --guiatv https://guiaprogramaciontv.com [--out report.json]   # dry run
 *   node scripts/link-guiatv.mjs --guiatv … --apply                                          # write aliases
 *
 * Only unambiguous matches are written: the same name key (or slug) on exactly
 * one channel on each side, in Spain or international. Everything else is
 * reported for a human, because a wrong link would play another channel.
 * --apply logs in with ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD (.env).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { nameKey } from './link-epg.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const env = Object.fromEntries(
  existsSync(resolve(ROOT, '.env'))
    ? readFileSync(resolve(ROOT, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
    : [],
);
const API = arg('api', `http://${env.HOST ?? '127.0.0.1'}:${env.PORT ?? 4010}${env.API_BASE_PATH ?? '/api/v1'}`);

/**
 * guiatv: [{ id, name }]; platform: [{ tdtId, slug, name, country }]; mapped: Set of
 * tdtIds already linked. Returns { links: [{ tdtId, guiatvSlug, by }], review: [...] }.
 */
export function proposeLinks(guiatv, platform, mapped) {
  const candidates = platform.filter((c) => (c.country === 'ES' || c.country === 'INT') && !mapped.has(c.tdtId));
  const index = (rows, keyOf) => {
    const map = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      if (key) map.set(key, [...(map.get(key) ?? []), row]);
    }
    return map;
  };
  const platformByName = index(candidates, (c) => nameKey(c.name));
  const platformBySlug = index(candidates, (c) => c.slug);
  const guiatvByName = index(guiatv, (g) => nameKey(g.name));
  const links = [];
  const review = [];
  const taken = new Set();
  for (const channel of guiatv) {
    const key = nameKey(channel.name);
    const bySlug = platformBySlug.get(channel.id) ?? [];
    const byName = platformByName.get(key) ?? [];
    const pick = bySlug.length === 1 ? { row: bySlug[0], by: 'slug' }
      : byName.length === 1 && (guiatvByName.get(key) ?? []).length === 1 ? { row: byName[0], by: 'name' }
      : null;
    if (pick && !taken.has(pick.row.tdtId)) {
      taken.add(pick.row.tdtId);
      links.push({ tdtId: pick.row.tdtId, slug: pick.row.slug, guiatvSlug: channel.id, by: pick.by, names: `${channel.name} ⇄ ${pick.row.name}` });
    } else if (byName.length > 0 || bySlug.length > 0) {
      review.push({ guiatvSlug: channel.id, name: channel.name, candidates: [...new Set([...bySlug, ...byName])].map((c) => `${c.slug} (${c.name}, ${c.country})`) });
    }
  }
  return { links, review };
}

async function getJson(url, init) {
  for (;;) {
    const response = await fetch(url, init);
    if (response.status === 429) { await new Promise((r) => setTimeout(r, 1000 * Number(response.headers.get('retry-after') ?? 5))); continue; }
    if (!response.ok) throw new Error(`${init?.method ?? 'GET'} ${url} → ${response.status} ${(await response.text()).slice(0, 200)}`);
    return response.json();
  }
}

async function main() {
  const guiatvBase = arg('guiatv');
  if (!guiatvBase) throw new Error('Uso: --guiatv <url base de GuíaTV> [--apply] [--out informe.json]');
  const key = process.env.TDT_SERVICE_KEY ?? env.TDT_SERVICE_KEY;
  const headers = key ? { authorization: `Bearer ${key}` } : {};

  // GuíaTV lists each channel group separately; the default call returns only one.
  const byId = new Map();
  for (const group of ['', 'tdt', 'autonomico', 'online', 'movistar', 'cable']) {
    const body = await getJson(`${guiatvBase.replace(/\/$/, '')}/v2/tv/read/channels?limit=1000${group ? `&group=${group}` : ''}`);
    for (const entry of body.data?.channels ?? []) if (entry.channel?.id && entry.channel?.name) byId.set(entry.channel.id, entry.channel);
  }
  const guiatv = [...byId.values()];

  const platform = [];
  const mapped = new Set();
  for (let page = 1; ; page += 1) {
    const body = await getJson(`${API}/integration/guiatv/channels?page=${page}&pageSize=200`, { headers });
    platform.push(...body.data);
    if (body.data.length < 200) break;
  }
  for (let page = 1; ; page += 1) {
    const body = await getJson(`${API}/integration/guiatv/identity-map?page=${page}&pageSize=500`, { headers });
    for (const row of body.data) if (row.guiatvSlug) mapped.add(row.tdtId);
    if (body.data.length < 500) break;
  }

  const { links, review } = proposeLinks(guiatv, platform, mapped);
  console.log(`GuíaTV ${guiatv.length} canales · plataforma ${platform.length} · ya enlazados ${mapped.size} · nuevos ${links.length} · en revisión ${review.length}`);

  if (process.argv.includes('--apply')) {
    const login = await getJson(`${API}/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: env.ADMIN_BOOTSTRAP_EMAIL, password: env.ADMIN_BOOTSTRAP_PASSWORD }),
    });
    const auth = { authorization: `Bearer ${login.data.token}` };
    for (const link of links) {
      const current = (await getJson(`${API}/admin/channels/${link.tdtId}`, { headers: auth })).data;
      if ((current.aliases ?? []).some((a) => a.namespace === 'guiatv')) continue;
      await getJson(`${API}/admin/channels/${link.tdtId}`, {
        method: 'PATCH', headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          aliases: [...(current.aliases ?? []), { namespace: 'guiatv', value: link.guiatvSlug }],
          expectedUpdatedAt: current.updatedAt,
          reason: `link-guiatv (${link.by}): ${link.names}`,
        }),
      });
      link.applied = true;
    }
    console.log('aplicados:', links.filter((l) => l.applied).length);
  }
  const out = arg('out');
  if (out) writeFileSync(out, JSON.stringify({ links, review }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
