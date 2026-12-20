// Manifest + catalog logic. Each selected genre becomes its own catalog, so it
// shows up as its own row on Stremio's Board (home screen).

import { getLibrary, addedAt, lastWatchedAt } from './library.js';
import { enrich } from './meta.js';

export const GENRES = [
  'Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary',
  'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Musical', 'Mystery',
  'Romance', 'Sci-Fi', 'Sport', 'Thriller', 'War', 'Western',
  'Reality-TV', 'Talk-Show', 'Game-Show',
];
export const DEFAULT_GENRES = ['Action', 'Comedy', 'Sci-Fi', 'Drama', 'Thriller', 'Horror', 'Animation', 'Documentary'];
export const SORTS = {
  added: 'Recently added',
  watched: 'Recently watched',
  name: 'Title (A–Z)',
  year: 'Newest first',
  rating: 'Highest IMDb rating',
};
const TYPES = ['movie', 'series'];
const PAGE = 100;
const OTHER = 'Other'; // items Cinemeta has no genres for

const BASE_MANIFEST = {
  id: 'community.library-by-genre',
  version: '1.0.0',
  name: 'Library by Genre',
  description: 'Your Stremio library, grouped into genre rows on the Board.',
  logo: 'https://www.stremio.com/website/stremio-logo-small.png',
  resources: ['catalog'],
  types: TYPES,
  catalogs: [],
  behaviorHints: { configurable: true, configurationRequired: true },
};

// ---- config (lives base64url-encoded in the addon URL) ----

export function encodeConfig(cfg) {
  return Buffer.from(JSON.stringify(cfg)).toString('base64url');
}

export function decodeConfig(str) {
  let raw;
  try {
    raw = JSON.parse(Buffer.from(str, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!raw || typeof raw.k !== 'string' || !raw.k) return null;
  const types = (Array.isArray(raw.t) ? raw.t : TYPES).filter((t) => TYPES.includes(t));
  const genres = (Array.isArray(raw.g) ? raw.g : DEFAULT_GENRES).filter((g) => GENRES.includes(g));
  return {
    authKey: raw.k,
    types: types.length ? types : TYPES,
    genres,
    sort: SORTS[raw.s] ? raw.s : 'added',
    prefix: typeof raw.p === 'string' ? raw.p.slice(0, 40) : '',
    browse: raw.a !== false, // extra "whole library" catalog with a genre dropdown
    other: raw.o === true,   // row for items with no known genre
  };
}

// ---- manifest ----

const slug = (g) => g.toLowerCase().replace(/[^a-z0-9]+/g, '-');

export function baseManifest() {
  return BASE_MANIFEST;
}

export function buildManifest(cfg) {
  const catalogs = [];
  for (const type of cfg.types) {
    const rows = cfg.other ? [...cfg.genres, OTHER] : cfg.genres;
    for (const genre of rows) {
      catalogs.push({
        type,
        id: `lbg.${slug(genre)}`,
        name: `${cfg.prefix}${genre}`,
        extra: [{ name: 'skip' }],
      });
    }
    if (cfg.browse) {
      catalogs.push({
        type,
        id: 'lbg.all',
        name: 'My Library',
        extra: [
          { name: 'genre', options: [...GENRES, OTHER], isRequired: false },
          { name: 'skip' },
        ],
      });
    }
  }
  return {
    ...BASE_MANIFEST,
    description: `${BASE_MANIFEST.description} Sorted by: ${SORTS[cfg.sort].toLowerCase()}.`,
    catalogs,
    behaviorHints: { configurable: true, configurationRequired: false },
  };
}

// ---- catalogs ----

const sorters = {
  added: (a, b) => addedAt(b.item) - addedAt(a.item),
  watched: (a, b) =>
    lastWatchedAt(b.item) - lastWatchedAt(a.item) || addedAt(b.item) - addedAt(a.item),
  name: (a, b) => (a.item.name || '').localeCompare(b.item.name || ''),
  year: (a, b) => (b.meta?.year || 0) - (a.meta?.year || 0),
  rating: (a, b) => (b.meta?.imdbRating || 0) - (a.meta?.imdbRating || 0),
};

function genreForCatalogId(id, extra) {
  if (id === 'lbg.all') return extra.genre || null;
  const s = id.replace(/^lbg\./, '');
  if (s === slug(OTHER)) return OTHER;
  return GENRES.find((g) => slug(g) === s) || null;
}

function matchesGenre(entry, genre) {
  if (!genre) return true;
  const genres = entry.meta?.genres || [];
  if (genre === OTHER) return entry.meta && genres.length === 0;
  return genres.includes(genre);
}

function toMetaPreview({ item, meta }) {
  return {
    id: item._id,
    type: item.type,
    name: item.name,
    poster: item.poster || meta?.poster || `https://images.metahub.space/poster/medium/${item._id}/img`,
    posterShape: item.posterShape || 'poster',
    genres: meta?.genres,
    releaseInfo: meta?.releaseInfo || undefined,
    imdbRating: meta?.imdbRating ? meta.imdbRating.toFixed(1) : undefined,
  };
}

// Returns { metas, partial } — partial means some genre lookups weren't done yet.
export async function getCatalog(cfg, type, id, extra = {}) {
  if (!cfg.types.includes(type) || !id.startsWith('lbg.')) return { metas: [], partial: false };
  const genre = genreForCatalogId(id, extra);
  if (id !== 'lbg.all' && !genre) return { metas: [], partial: false };

  const library = (await getLibrary(cfg.authKey)).filter((i) => i.type === type);
  // Don't keep Stremio waiting forever on a cold cache; return what we have.
  const { entries, pending } = await enrich(library, { timeoutMs: 8000 });

  const skip = Math.max(0, parseInt(extra.skip, 10) || 0);
  const metas = entries
    .filter((e) => matchesGenre(e, genre))
    .sort(sorters[cfg.sort])
    .slice(skip, skip + PAGE)
    .map(toMetaPreview);
  return { metas, partial: pending > 0 };
}

// Used by the configure page: which genres exist in this library, and how many titles each.
export async function scanGenres(authKey, types = TYPES) {
  const library = (await getLibrary(authKey)).filter((i) => types.includes(i.type));
  const { entries, pending } = await enrich(library, { timeoutMs: 60000 });
  const counts = {};
  let other = 0;
  for (const e of entries) {
    const g = e.meta?.genres || [];
    if (e.meta && g.length === 0) other++;
    for (const name of g) counts[name] = (counts[name] || 0) + 1;
  }
  const genres = Object.entries(counts)
    .filter(([name]) => GENRES.includes(name))
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  return { total: library.length, pending, other, genres };
}
