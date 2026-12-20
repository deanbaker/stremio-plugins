// Library by Genre — run it locally with Node 18+ (no dependencies).
// The same app also runs on Cloudflare Workers: see src/worker.js.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';
import { configureRuntime } from './src/runtime.js';
import { fileStore } from './src/storage-file.js';

const PORT = Number(process.env.PORT) || 7002;
const HOST = process.env.HOST || '127.0.0.1';
const here = path.dirname(fileURLToPath(import.meta.url));

configureRuntime({
  metaStore: fileStore(process.env.META_CACHE_FILE || path.join(here, 'data/meta-cache.json')),
  accessCode: process.env.ACCESS_CODE || null,
  tmdbKey: process.env.TMDB_API_KEY || null,
  ...(process.env.STREMIO_API && { stremioApi: process.env.STREMIO_API }),
  ...(process.env.TMDB_API && { tmdbApi: process.env.TMDB_API }),
});

const app = createApp({
  configureHtml: fs.readFileSync(path.join(here, 'public/configure.html'), 'utf8'),
});

// Adapt Node's request/response to the fetch-style Request/Response the app uses.
const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      for await (const c of req) chunks.push(c);
    }
    const request = new Request(`http://${req.headers.host || `${HOST}:${PORT}`}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const response = await app(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    console.error(err);
    res.writeHead(500).end();
  }
});

server.listen(PORT, HOST, () => {
  const base = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
  console.log(`Library by Genre running — open ${base}/configure to set it up`);
});
