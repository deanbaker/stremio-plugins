// The bundle: one addon (one install link) made of modules.
//
// A module is a file in src/modules exporting any of:
//   id                          short name, also its key in the settings page's boot data
//   parseConfig(raw)            its settings, from the config stored in the addon URL
//   catalogs(cfg)               catalogs it adds to the manifest
//   ownsCatalog(id), getCatalog(cfg, type, id, extra)   serve those catalogs
//   routes                      { 'POST /api/...': (body, { origin }) => result } for the settings page
//   boot                        data the settings page needs
// To add a module: create the file and list it in MODULES below.

import * as genres from './modules/genres.js';
import * as order from './modules/addon-order.js';

export const MODULES = [genres, order];

const BASE_MANIFEST = {
  id: 'community.library-by-genre', // kept from before the bundle, so it stays the same addon
  version: '1.1.0',
  name: 'Library Toolbox',
  description: 'Your Stremio library, grouped into genre rows on the Board, plus a tool to reorder your addons.',
  logo: 'https://www.stremio.com/website/stremio-logo-small.png',
  resources: ['catalog'],
  types: ['movie', 'series'],
  catalogs: [],
  behaviorHints: { configurable: true, configurationRequired: true },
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

export const baseManifest = () => BASE_MANIFEST;

export function buildManifest(cfg) {
  return {
    ...BASE_MANIFEST,
    catalogs: MODULES.flatMap((m) => m.catalogs?.(cfg) ?? []),
    behaviorHints: { configurable: true, configurationRequired: false },
  };
}

export async function getCatalog(cfg, type, catalogId, extra) {
  const m = MODULES.find((mod) => mod.ownsCatalog?.(catalogId));
  return m ? m.getCatalog(cfg, type, catalogId, extra) : { metas: [], partial: false };
}

// ---- settings page ----

export const routes = new Map(MODULES.flatMap((m) => Object.entries(m.routes ?? {})));

export const boot = Object.fromEntries(MODULES.filter((m) => m.boot).map((m) => [m.id, m.boot]));
