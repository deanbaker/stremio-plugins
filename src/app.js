// Request handling shared by the Node server (server.js) and the Cloudflare Worker (src/worker.js).
//
//   GET  /configure                      settings page (builds your personal install URL)
//   GET  /:config/configure              same, prefilled (Stremio's "Configure" button opens this)
//   GET  /manifest.json                  unconfigured manifest (tells Stremio to configure first)
//   GET  /:config/manifest.json          your manifest: one catalog per genre
//   GET  /:config/catalog/:type/:id[/:extra].json
//   GET  [/:config]/:addon/...           the same for a separate addon (e.g. /recs), see bundle.js
//   POST /api/...                        settings-page calls, one set per module (see src/modules)

import { ADDONS, baseManifest, buildManifest, decodeConfig, getCatalog, routes, boot } from './bundle.js';
import { AuthError, HttpError } from './errors.js';
import { accessAllowed, accessRequired } from './access.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
};

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function html(body) {
  return new Response(body, { headers: { ...CORS, 'content-type': 'text/html; charset=utf-8' } });
}

// The config segment holds the auth key: never log it.
const redact = (p) => p.replace(/^\/[A-Za-z0-9_-]{20,}(?=\/)/, '/<config>');

const ACCESS_DENIED = 'This toolbox needs an access code. Enter it on the settings page, then reinstall.';

// Path segment for each separate addon, e.g. "recs". The main addon has none.
const SUB = Object.keys(ADDONS).filter((k) => k !== 'main').join('|');
const BASE_RE = new RegExp(`^/(${SUB})/manifest\\.json$`);
const CONFIGURE_RE = new RegExp(`^/[^/]+(?:/(?:${SUB}))?/configure$|^/(?:${SUB})/configure$`);
const MANIFEST_RE = new RegExp(`^/([^/]+)(?:/(${SUB}))?/manifest\\.json$`);
const CATALOG_RE = new RegExp(`^/([^/]+)(?:/(${SUB}))?/catalog/([^/]+)/([^/]+?)(?:/([^/]+))?\\.json$`);

export function createApp({ configureHtml }) {
  const page = configureHtml.replace('/*__BOOT__*/null',
    JSON.stringify({ ...boot, access: { required: accessRequired() } }));

  async function route(request, p) {
    let m;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (p === '/') return Response.redirect(new URL('/configure', request.url).toString(), 302);

    if (p === '/configure' || CONFIGURE_RE.test(p)) return html(page);

    if (p === '/manifest.json') return json(baseManifest());
    if ((m = p.match(BASE_RE))) return json(baseManifest(m[1]));

    const handler = routes.get(`${request.method} ${p}`);
    if (handler) {
      const body = await request.json().catch(() => ({}));
      if (!accessAllowed(body.accessCode)) return json({ error: 'Wrong or missing access code.' }, 403);
      if (!body.authKey) return json({ error: 'authKey is required' }, 400);
      body.authKey = String(body.authKey).trim();
      return json(await handler(body, { origin: new URL(request.url).origin }));
    }

    if ((m = p.match(MANIFEST_RE))) {
      const cfg = decodeConfig(m[1]);
      if (!cfg) return json({ error: 'Invalid config in URL — reconfigure the addon.' }, 400);
      if (!accessAllowed(cfg.accessCode)) return json({ error: ACCESS_DENIED }, 403);
      return json(buildManifest(cfg, m[2] || 'main'), 200, { 'cache-control': 'no-cache' });
    }

    if ((m = p.match(CATALOG_RE))) {
      const [, cfgStr, addon, type, id, extraStr] = m;
      const cfg = decodeConfig(cfgStr);
      if (!cfg) return json({ metas: [] }, 400);
      if (!accessAllowed(cfg.accessCode)) return json({ metas: [], error: ACCESS_DENIED }, 403);
      const extra = extraStr ? Object.fromEntries(new URLSearchParams(extraStr)) : {};
      const { metas, partial } = await getCatalog(cfg, type, id, extra, addon || 'main');
      // While genres are still being looked up, ask Stremio to come back soon.
      const maxAge = partial ? 30 : 300;
      return json({ metas, cacheMaxAge: maxAge, staleRevalidate: maxAge }, 200,
        { 'cache-control': `max-age=${maxAge}` });
    }

    return json({ error: 'Not found' }, 404);
  }

  return async function handle(request) {
    const started = Date.now();
    const url = new URL(request.url);
    let p;
    try {
      p = decodeURIComponent(url.pathname);
    } catch {
      p = url.pathname;
    }
    let res;
    try {
      res = await route(request, p);
    } catch (err) {
      if (err instanceof AuthError) {
        console.warn('auth error:', err.message);
        res = p.startsWith('/api/')
          ? json({ error: 'That auth key was rejected by Stremio. Grab a fresh one and try again.' }, 401)
          : json({ metas: [] });
      } else if (err instanceof HttpError) {
        res = json({ error: err.message }, err.status);
      } else {
        console.error(err);
        res = json({ error: String(err?.message || err) }, 500);
      }
    }
    console.log(`${request.method} ${redact(p)} -> ${res.status} (${Date.now() - started}ms)`);
    return res;
  };
}
