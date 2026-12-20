// A general key/value cache: memory first, then the persistent store (D1 on Cloudflare,
// a JSON file under Node). Values should carry an `at` timestamp so callers can decide
// what's too old. Used for TMDB lookups; Cinemeta genres keep their own cache in meta.js.

import { runtime } from './runtime.js';

const MAX_IN_MEMORY = 20000;
let mem = new Map();

function remember(k, v) {
  if (mem.size >= MAX_IN_MEMORY && !mem.has(k)) mem = new Map();
  mem.set(k, v);
}

export async function cacheGetMany(keys) {
  const out = {};
  const missing = [];
  for (const k of new Set(keys)) {
    if (mem.has(k)) out[k] = mem.get(k);
    else missing.push(k);
  }
  if (missing.length && runtime.metaStore) {
    for (const [k, v] of Object.entries(await runtime.metaStore.load(missing))) {
      remember(k, v);
      out[k] = v;
    }
  }
  return out;
}

export async function cacheSetMany(entries) {
  const keys = Object.keys(entries);
  if (!keys.length) return;
  for (const k of keys) remember(k, entries[k]);
  if (runtime.metaStore) {
    await runtime.metaStore.save(entries).catch((e) => console.error('saving cache failed:', e));
  }
}

export const isFresh = (entry, maxAgeMs) => !!entry && Date.now() - entry.at < maxAgeMs;
