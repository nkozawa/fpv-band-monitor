// SPDX-License-Identifier: GPL-2.0-only
// Generates dist/precache.json and stamps a unique build id into dist/sw.js.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const distDir = fileURLToPath(new URL('../dist', import.meta.url));

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

const all = (await walk(distDir)).sort();
const hash = createHash('sha256');
const rels = ['./'];
for (const f of all) {
  const rel = './' + relative(distDir, f).replace(/\\/g, '/');
  if (rel === './sw.js' || rel === './precache.json') continue;
  rels.push(rel);
  hash.update(rel);
  hash.update(await readFile(f));
}
const buildId = hash.digest('hex').slice(0, 12);
await writeFile(join(distDir, 'precache.json'), JSON.stringify({ build: buildId, files: rels }, null, 2));

const swPath = join(distDir, 'sw.js');
const sw = (await readFile(swPath, 'utf8')).replace('__BUILD_ID__', buildId);
await writeFile(swPath, sw);
console.log(`precache.json generated (${rels.length} files, build ${buildId})`);
