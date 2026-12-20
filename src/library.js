// Reads a user's Stremio library from the Stremio API.
// Library items carry id/name/type/poster and watch state, but no genres —
// those come from Cinemeta (see meta.js).

const API = process.env.STREMIO_API || 'https://api.strem.io/api';
const LIBRARY_TTL_MS = 2 * 60 * 1000;

const cache = new Map(); // authKey -> { at, items, pending }

export class AuthError extends Error {}

async function fetchLibrary(authKey) {
  const res = await fetch(`${API}/datastoreGet`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ authKey, collection: 'libraryItem', ids: [], all: true }),
  });
  const body = await res.json().catch(() => null);
  if (!body) throw new Error(`Stremio API returned ${res.status}`);
  if (body.error) {
    const msg = body.error.message || 'Stremio API error';
    throw /session/i.test(msg) ? new AuthError(msg) : new Error(msg);
  }
  const items = Array.isArray(body.result) ? body.result : [];
  return items.filter(
    (i) => i && !i.removed && !i.temp && (i.type === 'movie' || i.type === 'series')
  );
}

export async function getLibrary(authKey) {
  const hit = cache.get(authKey);
  if (hit?.items && Date.now() - hit.at < LIBRARY_TTL_MS) return hit.items;
  if (hit?.pending) return hit.pending;

  const pending = fetchLibrary(authKey)
    .then((items) => {
      cache.set(authKey, { at: Date.now(), items });
      return items;
    })
    .catch((err) => {
      // Keep serving stale data if we have it and the failure isn't an auth problem.
      if (hit?.items && !(err instanceof AuthError)) {
        cache.set(authKey, { at: hit.at, items: hit.items });
        return hit.items;
      }
      cache.delete(authKey);
      throw err;
    });
  cache.set(authKey, { ...hit, pending });
  return pending;
}

const toTime = (v) => (typeof v === 'number' ? v : Date.parse(v) || 0);
export const addedAt = (item) => toTime(item._ctime);
export const lastWatchedAt = (item) => toTime(item.state?.lastWatched) || 0;
