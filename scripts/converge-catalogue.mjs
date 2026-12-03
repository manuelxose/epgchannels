/**
 * Brings any database to the curated catalogue state with one idempotent command,
 * so no environment depends on steps someone once ran by hand:
 *
 *   migrate → open-catalogue iptv-org → open-catalogue tdtchannels → catalogue:unify
 *
 *   CATALOGUE_OWNER="Nombre" npm run catalogue:converge [-- --dry-run]
 *
 * The owner is who took the D-024/D-026 decisions; an existing decision keeps its
 * original wording on refresh, so the name only matters for a fresh database.
 * Needs a build (`npm run build`). Stops at the first failing step.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const DIST = resolve(ROOT, 'backend/dist');
const dryRun = process.argv.includes('--dry-run');
const owner = process.env.CATALOGUE_OWNER;
if (!owner) {
  console.error('CATALOGUE_OWNER es obligatorio: quién tomó la decisión de abrir el catálogo (D-024/D-026).');
  process.exit(2);
}
if (!existsSync(resolve(DIST, 'scripts/unify-catalogue.js'))) {
  console.error('Falta la compilación: ejecuta `npm run build` primero.');
  process.exit(2);
}

const steps = [
  ...(dryRun ? [] : [['migrate', 'migrations/run.js']]),
  ['open-catalogue iptv-org', 'scripts/open-catalogue.js', '--provider', 'iptv-org', '--owner', owner],
  ['open-catalogue tdtchannels', 'scripts/open-catalogue.js', '--provider', 'tdtchannels', '--owner', owner],
  ['catalogue:unify', 'scripts/unify-catalogue.js'],
];
for (const [label, script, ...args] of steps) {
  console.log(`\n▶ ${label}`);
  const run = spawnSync(process.execPath, [resolve(DIST, script), ...args, ...(dryRun ? ['--dry-run'] : [])], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (run.status !== 0) {
    console.error(`✖ ${label} terminó con código ${run.status}`);
    process.exit(run.status ?? 1);
  }
}
console.log('\n✔ catálogo convergido');
