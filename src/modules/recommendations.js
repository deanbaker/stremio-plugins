// Module: Recommendations, served as its own addon (see ADDONS in bundle.js) so it can
// sit at the top of the user's addon list. A "Recommended for you" row per type, built from TMDB's
// recommendations for what you've watched most recently, minus what's already in your
// library. Hidden unless the server has a TMDB key (see src/tmdb.js).
//
// TMDB speaks its own ids; Stremio (and stream addons) need IMDb ids. So for each
// starting title we look up its TMDB id, fetch its recommendations, then look up each
// recommendation's IMDb id. Everything is cached, and each request makes at most
// runtime.maxFetchesPerRequest calls (the Workers free plan allows 50), so on a cold
// cache the row fills in over a few loads; the settings page warms it up in advance.

import { getLibrary, addedAt, lastWatchedAt, isStarted, isFinished } from '../library.js';
import { cacheGetMany, cacheSetMany, isFresh } from '../cache.js';
import { tmdb, tmdbAvailable } from '../tmdb.js';
import { runtime } from '../runtime.js';
import { HttpError } from '../errors.js';

export const id = 'recs';
export const addon = 'recs';

const TYPES = ['movie', 'series'];
const CATALOG_ID = 'recs.for-you';
const SEEDS = 5;          // most recently watched titles to start from
const PER_SEED = 10;      // recommendations used per starting title
const ROW_SIZE = 40;
const DAY = 24 * 60 * 60 * 1000;
const RECS_TTL = 30 * DAY;     // TMDB recommendations change slowly
const ID_TTL = 180 * DAY;      // id mappings barely change
const MISSING_TTL = 7 * DAY;   // retry "not found" sooner
const CONCURRENCY = 8;
const TMDB_TYPE = { movie: 'movie', series: 'tv' };

export const boot = {
  get available() { return tmdbAvailable(); }, // read when the settings page is built
};

export function parseConfig(raw) {
  const types = (Array.isArray(raw.t) ? raw.t : TYPES).filter((t) => TYPES.includes(t));
  return { types: types.length ? types : TYPES };
}

export function catalogs({ recs: cfg }) {
  if (!tmdbAvailable()) return [];
  return cfg.types.map((type) => ({ type, id: CATALOG_ID, name: 'Recommended for you', extra: [] }));
}

export const ownsCatalog = (catalogId) => catalogId === CATALOG_ID;

async function pool(items, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

const isImdb = (x) => /^tt\d+$/.test(x);

// Starting titles: most recently watched (finished films; series you've started),
// topped up with recent additions if there isn't enough watch history yet.
function pickSeeds(library, type) {
  const candidates = library.filter((i) => isImdb(i._id));
  const watched = candidates
    .filter(type === 'movie' ? isFinished : isStarted)
    .sort((a, b) => lastWatchedAt(b) - lastWatchedAt(a));
  const rest = candidates.filter((i) => !watched.includes(i)).sort((a, b) => addedAt(b) - addedAt(a));
  return [...watched, ...rest].slice(0, SEEDS);
}

// Returns { metas, complete }. `budget` is shared by everything this request does.
async function recommend(authKey, type, budget) {
  const t = TMDB_TYPE[type];
  const library = (await getLibrary(authKey)).filter((i) => i.type === type);
  const owned = new Set(library.map((i) => i._id));
  const seeds = pickSeeds(library, type);
  const now = Date.now();
  const fresh = {};       // new cache entries to save
  let complete = true;

  // 1. Starting titles' TMDB ids.
  const idKey = (tt) => `tmdb:id:${t}:${tt}`;
  const ids = await cacheGetMany(seeds.map((s) => idKey(s._id)));
  await pool(seeds, async (s) => {
    const k = idKey(s._id);
    if (isFresh(ids[k], ids[k]?.tmdbId ? ID_TTL : MISSING_TTL)) return;
    const r = await tmdb(`/find/${s._id}?external_source=imdb_id`, budget);
    if (r === undefined) { complete = false; return; }
    ids[k] = fresh[k] = { tmdbId: r?.[`${t}_results`]?.[0]?.id ?? null, at: now };
  });

  // 2. Their recommendations.
  const seedTmdbIds = seeds.map((s) => ids[idKey(s._id)]?.tmdbId).filter(Boolean);
  const recKey = (tid) => `tmdb:recs:${t}:${tid}`;
  const recs = await cacheGetMany(seedTmdbIds.map(recKey));
  await pool(seedTmdbIds, async (tid) => {
    const k = recKey(tid);
    if (isFresh(recs[k], RECS_TTL)) return;
    const r = await tmdb(`/${t}/${tid}/recommendations?page=1`, budget);
    if (r === undefined) { complete = false; return; }
    recs[k] = fresh[k] = {
      at: now,
      items: (r?.results || []).slice(0, PER_SEED).map((x) => ({
        id: x.id,
        name: x.title || x.name,
        year: (x.release_date || x.first_air_date || '').slice(0, 4) || null,
        poster: x.poster_path || null,
      })),
    };
  });

  // 3. IMDb ids for the recommendations.
  const recLists = seedTmdbIds.map((tid) => recs[recKey(tid)]?.items || []);
  const recIds = [...new Set(recLists.flat().map((x) => x.id))];
  const imdbKey = (tid) => `tmdb:imdb:${t}:${tid}`;
  const imdb = await cacheGetMany(recIds.map(imdbKey));
  await pool(recIds, async (tid) => {
    const k = imdbKey(tid);
    if (isFresh(imdb[k], imdb[k]?.imdb ? ID_TTL : MISSING_TTL)) return;
    const r = await tmdb(`/${t}/${tid}/external_ids`, budget);
    if (r === undefined) { complete = false; return; }
    imdb[k] = fresh[k] = { imdb: isImdb(r?.imdb_id) ? r.imdb_id : null, at: now };
  });

  await cacheSetMany(fresh);

  // Score: recommended by more of your recent titles first; earlier in a list scores a bit more.
  const scored = new Map();
  recLists.forEach((list) => list.forEach((x, pos) => {
    const tt = imdb[imdbKey(x.id)]?.imdb;
    if (!tt || owned.has(tt)) return;
    const prev = scored.get(tt) || { x, score: 0 };
    prev.score += 1 + (PER_SEED - pos) / (PER_SEED * 10);
    scored.set(tt, prev);
  }));
  const metas = [...scored.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, ROW_SIZE)
    .map(([tt, { x }]) => ({
      id: tt,
      type,
      name: x.name,
      poster: x.poster ? `https://image.tmdb.org/t/p/w342${x.poster}` : `https://images.metahub.space/poster/medium/${tt}/img`,
      posterShape: 'poster',
      releaseInfo: x.year || undefined,
    }));
  return { metas, complete };
}

const newBudget = () => ({ left: runtime.maxFetchesPerRequest });

export async function getCatalog({ authKey, recs: cfg }, type, catalogId) {
  if (!tmdbAvailable() || !cfg.types.includes(type)) return { metas: [], partial: false };
  const { metas, complete } = await recommend(authKey, type, newBudget());
  return { metas, partial: !complete };
}

// Settings page: warm the cache for both types, one budget's worth per call.
async function prepare({ authKey, types = TYPES }) {
  if (!tmdbAvailable()) return { available: false, pending: false, count: 0 };
  const budget = newBudget();
  let count = 0;
  let pending = false;
  for (const type of types.filter((x) => TYPES.includes(x))) {
    const { metas, complete } = await recommend(authKey, type, budget);
    count += metas.length;
    if (!complete) pending = true;
  }
  if (budget.keyRejected) throw new HttpError(502, 'TMDB rejected the server’s API key. Check TMDB_API_KEY.');
  return { available: true, pending, count };
}

export const routes = {
  'POST /api/recommendations': prepare,
};
