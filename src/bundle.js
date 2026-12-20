// The bundle: addons made of modules. Most modules make up the main addon (Library
// Toolbox). A module that exports `addon` is served as a separate addon instead, at
// /<config>/<addon>/manifest.json, so it can be placed on its own in the user's addon
// list (Stremio shows each addon's rows together, in addon order).
//
// A module is a file in src/modules exporting any of:
//   id                          short name, also its key in the settings page's boot data
//   parseConfig(raw)            its settings, from the config stored in the addon URL
//   catalogs(cfg)               catalogs it adds to the manifest; `rank` sets their place
//                               within each type (0 My Library, 1 smart rows, 2 genre rows)
//   ownsCatalog(id), getCatalog(cfg, type, id, extra)   serve those catalogs
//   routes                      { 'POST /api/...': (body, { origin }) => result } for the settings page
//   boot                        data the settings page needs
//   addon                       optional: key in ADDONS below, to serve it as its own addon
// To add a module: create the file and list it in MODULES below.

import * as genres from './modules/genres.js';
import * as smart from './modules/smart.js';
import * as recs from './modules/recommendations.js';
import * as order from './modules/addon-order.js';

export const MODULES = [genres, smart, recs, order];

const BASE_MANIFEST = {
  id: 'community.library-by-genre', // kept from before the bundle, so it stays the same addon
  version: '1.4.0',
  name: 'Library Toolbox',
  description: 'Your Stremio library as smart rows (not watched yet, top rated, daily picks…) and genre rows on the Board, plus a tool to reorder your addons.',
  logo: 'https://www.stremio.com/website/stremio-logo-small.png',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs: [],
  behaviorHints: { configurable: true, configurationRequired: true },
};

const RECS_MANIFEST = {
  id: 'community.library-toolbox.recommendations',
  version: '1.0.0',
  name: 'Recommendations',
  description: 'Part of Library Toolbox: titles not yet in your Stremio library, recommended by TMDB for what you’ve watched recently.',
  logo: 'https://www.stremio.com/website/stremio-logo-small.png',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs: [],
  behaviorHints: { configurable: true, configurationRequired: true },
};

// key → the manifest and the modules that make up that addon. 'main' is served at the root.
export const ADDONS = {
  main: { manifest: BASE_MANIFEST, modules: MODULES.filter((m) => !m.addon) },
  recs: { manifest: RECS_MANIFEST, modules: MODULES.filter((m) => m.addon === 'recs') },
};

// ---- config (lives base64url-encoded in the addon URL) ----

// base64url without Buffer, so this runs on Workers as well as Node.
export function encodeConfig(cfg) {
  const bytes = new TextEncoder().encode(JSON.stringify(cfg));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeConfig(str) {
  let raw;
  try {
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
  if (!raw || typeof raw.k !== 'string' || !raw.k) return null;
  const cfg = { authKey: raw.k, accessCode: typeof raw.c === 'string' ? raw.c : null };
  for (const m of MODULES) if (m.parseConfig) cfg[m.id] = m.parseConfig(raw);
  return cfg;
}

// ---- manifest & catalogs ----

export const baseManifest = (addon = 'main') => ADDONS[addon].manifest;

// Stremio shows catalogs in manifest order: group them by type (in the order the
// user picked types), then by rank, keeping each module's own order within a rank.
function orderCatalogs(list) {
  const typeOrder = [...new Set(list.map((c) => c.type))];
  return list
    .map((c, i) => ({ c, i }))
    .sort((a, b) => typeOrder.indexOf(a.c.type) - typeOrder.indexOf(b.c.type)
      || (a.c.rank ?? 1) - (b.c.rank ?? 1) || a.i - b.i)
    .map(({ c: { rank, ...catalog } }) => catalog);
}

export function buildManifest(cfg, addon = 'main') {
  const { manifest, modules } = ADDONS[addon];
  return {
    ...manifest,
    catalogs: orderCatalogs(modules.flatMap((m) => m.catalogs?.(cfg) ?? [])),
    behaviorHints: { configurable: true, configurationRequired: false },
  };
}

export async function getCatalog(cfg, type, catalogId, extra, addon = 'main') {
  const m = ADDONS[addon].modules.find((mod) => mod.ownsCatalog?.(catalogId));
  return m ? m.getCatalog(cfg, type, catalogId, extra) : { metas: [], partial: false };
}

// ---- settings page ----

export const routes = new Map(MODULES.flatMap((m) => Object.entries(m.routes ?? {})));

export const boot = Object.fromEntries(MODULES.filter((m) => m.boot).map((m) => [m.id, m.boot]));
