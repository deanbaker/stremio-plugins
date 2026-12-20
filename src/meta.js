// Looks up genres (plus year/rating/poster) for library items via Cinemeta.
// Results are kept in memory and persisted through runtime.metaStore
// (a JSON file under Node, a D1 table on Cloudflare).

import { runtime } from './runtime.js';

const CINEMETA = 'https://v3-cinemeta.strem.io';
const CONCURRENCY = 8;
const MISS_RETRY_MS = 24 * 60 * 60 * 1000; // retry titles Cinemeta didn't know after a day
const MAX_IN_MEMORY = 20000; // titles kept in memory before starting afresh (the store keeps them all)

let store = new Map();
const inflight = new Map(); // only used when runtime.shareInflight

const key = (type, id) => `${type}:${id}`;

function fresh(hit) {
  if (!hit) return null;
  if (hit.miss && Date.now() - hit.at > MISS_RETRY_MS) return null;
  return hit;
}

// Cinemeta only knows IMDb ids; anything else (e.g. kitsu: anime ids) has no genres.
const NO_GENRES = Object.freeze({ genres: [], miss: true });
const lookupable = (id) => /^tt\d+$/.test(id);

export function cachedMeta(type, id) {
  if (!lookupable(id)) return NO_GENRES;
  return fresh(store.get(key(type, id)));
}

function remember(k, meta) {
  if (store.size >= MAX_IN_MEMORY && !store.has(k)) store = new Map();
  store.set(k, meta);
}

// Pulls just these titles from the persistent store into memory.
async function loadFromStore(keys) {
  if (!runtime.metaStore || !keys.length) return;
  const found = await runtime.metaStore.load(keys);
  for (const [k, meta] of Object.entries(found)) remember(k, meta);
}

// `budget.left` counts outgoing fetches this request may still make (redirects included).
async function fetchMeta(type, id, budget) {
  try {
    budget.left--;
    let res = await fetch(`${CINEMETA}/meta/${type}/${encodeURIComponent(id)}.json`, { redirect: 'manual' });
    // Cinemeta sends titles it doesn't have cached to a second server.
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      if (budget.left <= 0) return null; // out of fetches: try again on a later request
      budget.left--;
      res = await fetch(new URL(location, CINEMETA), { redirect: 'manual' });
    }
    const body = res.ok ? await res.json().catch(() => null) : null;
    const m = body?.meta;
    if (!m?.name) {
      // Unknown title (Cinemeta returns an empty placeholder or 404): remember the miss
      // so we retry it in a day. Other errors: try again next time.
      return res.ok || res.status === 404 ? { miss: true, genres: [], at: Date.now() } : null;
    }
    return {
      genres: m.genres || m.genre || [],
      year: parseInt(m.year || m.releaseInfo, 10) || null,
      releaseInfo: m.releaseInfo || m.year || null,
      imdbRating: parseFloat(m.imdbRating) || null,
      poster: m.poster || null,
      at: Date.now(),
    };
  } catch {
    return null;
  }
}

// Runs fn over items, at most `limit` at a time.
// Stops starting new items once `budget.left` runs out.
async function pool(items, limit, budget, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && budget.left > 0) await fn(items[i++]);
  });
  await Promise.all(workers);
}

async function lookUp(missing) {
  const found = {};
  const budget = { left: runtime.maxFetchesPerRequest };
  await pool(missing, CONCURRENCY, budget, async (item) => {
    const k = key(item.type, item._id);
    let p = runtime.shareInflight ? inflight.get(k) : null;
    if (!p) {
      p = fetchMeta(item.type, item._id, budget);
      if (runtime.shareInflight) {
        inflight.set(k, p);
        p.finally(() => inflight.delete(k));
      }
    }
    const meta = await p;
    if (meta) {
      found[k] = meta;
      remember(k, meta);
    }
  });
  if (Object.keys(found).length && runtime.metaStore) {
    await runtime.metaStore.save(found).catch((e) => console.error('saving genre cache failed:', e));
  }
}

// Looks up genres for items that don't have them yet (up to the per-request limit).
// Waits at most `timeoutMs`; under Node, lookups carry on in the background after that.
// Returns each item with its meta (or null) and how many are still unknown.
export async function enrich(items, { timeoutMs = runtime.catalogWaitMs } = {}) {
  let missing = items.filter((i) => !cachedMeta(i.type, i._id));
  if (missing.length) {
    // Another server instance (or an earlier run) may have looked these up already.
    await loadFromStore(missing.map((i) => key(i.type, i._id)));
    missing = missing.filter((i) => !cachedMeta(i.type, i._id));
  }

  if (missing.length) {
    const work = lookUp(missing);
    if (Number.isFinite(timeoutMs)) {
      await Promise.race([work, new Promise((r) => setTimeout(r, timeoutMs))]);
    } else {
      await work;
    }
  }

  let pending = 0;
  const entries = items.map((item) => {
    const meta = cachedMeta(item.type, item._id);
    if (!meta) pending++;
    return { item, meta };
  });
  return { entries, pending };
}
