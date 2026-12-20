// Looks up genres (plus year/rating/poster) for library items via Cinemeta,
// with a disk cache so each title is only fetched once.

import fs from 'node:fs';
import path from 'node:path';

const CINEMETA = process.env.CINEMETA_URL || 'https://v3-cinemeta.strem.io';
const CACHE_FILE = process.env.META_CACHE_FILE || path.resolve('data/meta-cache.json');
const CONCURRENCY = 8;
const MISS_RETRY_MS = 24 * 60 * 60 * 1000; // retry titles Cinemeta didn't know after a day

let store = {};
try {
  store = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
} catch {
  store = {};
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFile(CACHE_FILE, JSON.stringify(store), () => {});
  }, 2000);
}

// Small global work queue so we never hammer Cinemeta.
let active = 0;
const queue = [];
function schedule(fn) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pump();
  });
}
function pump() {
  while (active < CONCURRENCY && queue.length) {
    const { fn, resolve, reject } = queue.shift();
    active++;
    fn()
      .then(resolve, reject)
      .finally(() => {
        active--;
        pump();
      });
  }
}

const inflight = new Map();
const key = (type, id) => `${type}:${id}`;

export function cachedMeta(type, id) {
  const hit = store[key(type, id)];
  if (!hit) return null;
  if (hit.miss && Date.now() - hit.at > MISS_RETRY_MS) return null;
  return hit;
}

async function fetchMeta(type, id) {
  const res = await fetch(`${CINEMETA}/meta/${type}/${encodeURIComponent(id)}.json`);
  const body = res.ok ? await res.json().catch(() => null) : null;
  const m = body?.meta;
  if (!m) return { miss: true, genres: [], at: Date.now() };
  return {
    genres: m.genres || m.genre || [],
    year: parseInt(m.year || m.releaseInfo, 10) || null,
    releaseInfo: m.releaseInfo || m.year || null,
    imdbRating: parseFloat(m.imdbRating) || null,
    poster: m.poster || null,
    at: Date.now(),
  };
}

export function getMeta(type, id) {
  const hit = cachedMeta(type, id);
  if (hit) return Promise.resolve(hit);
  const k = key(type, id);
  if (inflight.has(k)) return inflight.get(k);
  const p = schedule(() => fetchMeta(type, id))
    .catch(() => null) // network error: don't cache, try again next time
    .then((meta) => {
      inflight.delete(k);
      if (meta) {
        store[k] = meta;
        scheduleSave();
      }
      return meta;
    });
  inflight.set(k, p);
  return p;
}

// Starts genre lookups for every item. Resolves when all are done, or after
// `timeoutMs` (lookups keep running in the background so the next request is warmer).
export async function enrich(items, { timeoutMs = Infinity } = {}) {
  const all = Promise.all(items.map((i) => getMeta(i.type, i._id)));
  if (timeoutMs !== Infinity) {
    await Promise.race([all, new Promise((r) => setTimeout(r, timeoutMs))]);
  } else {
    await all;
  }
  let pending = 0;
  const out = items.map((item) => {
    const meta = cachedMeta(item.type, item._id);
    if (!meta) pending++;
    return { item, meta };
  });
  return { entries: out, pending };
}
