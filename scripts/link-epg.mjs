#!/usr/bin/env node
/**
 * Enlaza canales publicados SIN guía con un id de guía XMLTV por nombre.
 *
 *   node scripts/link-epg.mjs --dry-run   # cuenta y muestra ejemplos
 *   node scripts/link-epg.mjs             # escribe los enlaces en epg_mappings
 *
 * Lee los `<channel>` de `data/epg-cache/iptvepg-<cc>.xml` (los deja ahí
 * `scripts/refresh-epg.mjs`). Solo enlaza cuando, dentro del MISMO país, el
 * nombre normalizado coincide con UN único id de guía libre. Los enlaces llevan
 * `origin: 'auto-name'` para poder revisarlos o retirarlos en bloque.
 * Después: `node scripts/refresh-epg.mjs` para descargar su programación.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { MongoClient } from 'mongodb';

const ROOT = path.resolve(import.meta.dirname, '..');
const CACHE = path.join(ROOT, 'data', 'epg-cache');
const SOURCE_ID = 'epg-global-merged';
const DRY = process.argv.includes('--dry-run');
const log = (message) => process.stdout.write(`[link-epg] ${message}\n`);

/** Clave de comparación: sin acentos, sin calidad de imagen ni signos. */
export function nameKey(value) {
  return String(value ?? '')
    .replace(/^[A-Z]{2,3}\s*[-|:]\s+/, '') // prefijo de país de iptv-epg: "ES - M+ Baloncesto"
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\b(f?hd|uhd|4k|sd|hevc|\d{3,4}p)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** `<channel id>` → nombres, leyendo solo la cabecera del fichero. */
async function readGuideChannels(filePath) {
  const channels = new Map();
  let id = null;
  const lines = readline.createInterface({ input: fs.createReadStream(filePath, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.includes('<programme')) break; // los <channel> van antes que las emisiones
    const open = line.match(/<channel id="([^"]+)"/);
    if (open) id = open[1];
    if (!id) continue;
    for (const match of line.matchAll(/<display-name[^>]*>([^<]+)<\/display-name>/g)) {
      const names = channels.get(id) ?? new Set();
      names.add(match[1].trim());
      channels.set(id, names);
    }
    if (line.includes('</channel>')) id = null;
  }
  return channels;
}

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27117/?replicaSet=rs0', {
    serverSelectionTimeoutMS: 5_000,
  });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB ?? 'tdt_platform');
  try {
    const mappings = db.collection('epg_mappings');
    const existing = await mappings.find({}, { projection: { externalId: 1, channelId: 1 } }).toArray();
    const usedGuides = new Set(existing.map((row) => row.externalId));
    const linkedChannels = new Set(existing.map((row) => row.channelId));

    const channels = await db
      .collection('channels')
      .find(
        { editorialStatus: 'published', mergedInto: null, 'epg.externalId': null },
        { projection: { _id: 1, name: 1, shortName: 1, country: 1, slug: 1 } },
      )
      .toArray();
    const unlinked = channels.filter((channel) => !linkedChannels.has(channel._id) && channel.country);
    log(`canales publicados sin guía: ${unlinked.length}`);

    const byCountry = new Map();
    for (const channel of unlinked) {
      const cc = channel.country.toLowerCase();
      byCountry.set(cc, [...(byCountry.get(cc) ?? []), channel]);
    }

    const now = new Date();
    const links = [];
    for (const [cc, list] of byCountry) {
      const file = path.join(CACHE, `iptvepg-${cc}.xml`);
      if (!fs.existsSync(file)) continue;
      // clave -> ids de guía libres con ese nombre
      const index = new Map();
      for (const [guideId, names] of await readGuideChannels(file)) {
        if (usedGuides.has(guideId)) continue;
        for (const name of [...names, guideId.replace(/\.[a-z]{2,3}$/i, '')]) {
          const key = nameKey(name);
          if (!key) continue;
          index.set(key, (index.get(key) ?? new Set()).add(guideId));
        }
      }
      for (const channel of list) {
        const candidates = new Set();
        for (const name of [channel.name, channel.shortName]) {
          for (const guideId of index.get(nameKey(name)) ?? []) candidates.add(guideId);
        }
        if (candidates.size !== 1) continue; // ambiguo o sin coincidencia: no se adivina
        const [guideId] = candidates;
        if (usedGuides.has(guideId)) continue;
        usedGuides.add(guideId);
        links.push({ channel, guideId });
      }
    }

    log(`enlaces nuevos por nombre: ${links.length}`);
    for (const { channel, guideId } of links.slice(0, 15)) log(`  ${channel.country} ${channel.name} -> ${guideId}`);
    if (DRY || links.length === 0) return;

    await mappings.insertMany(
      links.map(({ channel, guideId }) => ({
        externalId: guideId,
        channelId: channel._id,
        confidence: 0.9,
        confirmedAt: now,
        createdAt: now,
        epgSourceId: SOURCE_ID,
        origin: 'auto-name',
        reason: 'Nombre normalizado idéntico y único en la guía XMLTV del mismo país (iptv-epg.org)',
        status: 'confirmed',
        updatedAt: now,
      })),
    );
    log('escritos. Ejecuta ahora: node scripts/refresh-epg.mjs');
  } finally {
    await client.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  await main();
}
