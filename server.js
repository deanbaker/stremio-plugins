// Library by Genre — a Stremio addon. No dependencies; needs Node 18+.
//
//   GET  /configure                      settings page (builds your personal install URL)
//   GET  /:config/configure              same, prefilled (Stremio's "Configure" button opens this)
//   GET  /manifest.json                  unconfigured manifest (tells Stremio to configure first)
//   GET  /:config/manifest.json          your manifest: one catalog per genre
//   GET  /:config/catalog/:type/:id[/:extra].json
//   POST /api/scan                       { authKey, types } -> genres found in your library

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  baseManifest, buildManifest, decodeConfig, getCatalog, scanGenres,
  GENRES, DEFAULT_GENRES, SORTS,
} from './src/addon.js';
import { AuthError } from './src/library.js';

const PORT = Number(process.env.PORT) || 7000;
const HOST = process.env.HOST || '127.0.0.1';
const here = path.dirname(fileURLToPath(import.meta.url));
const configurePage = () => fs.readFileSync(path.join(here, 'public/configure.html'), 'utf8');

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string';
  res.writeHead(status, {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function parseExtra(str) {
  if (!str) return {};
  return Object.fromEntries(new URLSearchParams(str));
}

async function readJson(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1e5) throw new Error('body too large');
  }
  return JSON.parse(data || '{}');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = decodeURIComponent(url.pathname);
  let m;

  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');

    if (p === '/' ) return send(res, 302, '', { location: '/configure' });

    if (p === '/configure' || /^\/[^/]+\/configure$/.test(p)) {
      const boot = { genres: GENRES, defaults: DEFAULT_GENRES, sorts: SORTS };
      const html = configurePage().replace('/*__BOOT__*/null', JSON.stringify(boot));
      return send(res, 200, html);
    }

    if (p === '/manifest.json') return send(res, 200, baseManifest());

    if (req.method === 'POST' && p === '/api/scan') {
      const { authKey, types } = await readJson(req);
      if (!authKey) return send(res, 400, { error: 'authKey is required' });
      return send(res, 200, await scanGenres(String(authKey).trim(), types));
    }

    if ((m = p.match(/^\/([^/]+)\/manifest\.json$/))) {
      const cfg = decodeConfig(m[1]);
      if (!cfg) return send(res, 400, { error: 'Invalid config in URL — reconfigure the addon.' });
      return send(res, 200, buildManifest(cfg), { 'cache-control': 'no-cache' });
    }

    if ((m = p.match(/^\/([^/]+)\/catalog\/([^/]+)\/([^/]+?)(?:\/([^/]+))?\.json$/))) {
      const [, cfgStr, type, id, extraStr] = m;
      const cfg = decodeConfig(cfgStr);
      if (!cfg) return send(res, 400, { metas: [] });
      const { metas, partial } = await getCatalog(cfg, type, id, parseExtra(extraStr));
      // While genres are still being looked up, ask Stremio to come back soon.
      const maxAge = partial ? 30 : 300;
      return send(res, 200, { metas, cacheMaxAge: maxAge, staleRevalidate: maxAge },
        { 'cache-control': `max-age=${maxAge}` });
    }

    return send(res, 404, { error: 'Not found' });
  } catch (err) {
    if (err instanceof AuthError) {
      console.warn('auth error:', err.message);
      if (p.startsWith('/api/')) return send(res, 401, { error: 'That auth key was rejected by Stremio. Grab a fresh one and try again.' });
      return send(res, 200, { metas: [] });
    }
    console.error(err);
    return send(res, 500, { error: String(err.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  const base = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
  console.log(`Library by Genre running — open ${base}/configure to set it up`);
});
