// SPDX-License-Identifier: GPL-2.0-only
// Local static server with COOP/COEP headers required by WebAssembly threads + WebUSB.
//   node phase0/serve.mjs [port] [directory]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = Number(process.argv[2] ?? 8080);
const root = process.argv[3]
  ? resolve(process.argv[3])
  : join(fileURLToPath(new URL('..', import.meta.url)), 'build', 'phase0', 'site');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

createServer(async (req, res) => {
  let reqPath;
  try {
    reqPath = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  } catch {
    return res.writeHead(400).end('bad request');
  }
  const file = join(root, reqPath.endsWith('/') ? reqPath + 'index.html' : reqPath);
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`Phase 0 WebUSB server listening at http://localhost:${port}/`);
  console.log(`Serving: ${root}`);
});
