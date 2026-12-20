// Reads a user's Stremio library from the Stremio API.
// Library items carry id/name/type/poster and watch state, but no genres —
// those come from Cinemeta (see meta.js).

import { runtime } from './runtime.js';
import { stremioCall } from './stremio-api.js';
import { AuthError } from './errors.js';

const LIBRARY_TTL_MS = 2 * 60 * 1000;

const cache = new Map(); // authKey -> { at, items, pending? }

async function fetchLibrary(authKey) {
  const result = await stremioCall('datastoreGet', { authKey, collection: 'libraryItem', ids: [], all: true });
  const items = Array.isArray(result) ? result : [];
  return items
    .filter((i) => i && !i.removed && !i.temp && (i.type === 'movie' || i.type === 'series'))
    // Keep only what we use, so the cached copy stays small.
    .map(({ _id, name, type, poster, posterShape, _ctime, state }) => ({
      _id, name, type, poster, posterShape, _ctime,
      state: {
        lastWatched: state?.lastWatched,
        timesWatched: state?.timesWatched || 0,
        flaggedWatched: state?.flaggedWatched || 0, // "mark as watched"
        overallTimeWatched: state?.overallTimeWatched || 0,
      },
    }));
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
  if (runtime.shareInflight) cache.set(authKey, { ...hit, pending });
  return pending;
}

const toTime = (v) => (typeof v === 'number' ? v : Date.parse(v) || 0);
export const addedAt = (item) => toTime(item._ctime);
export const lastWatchedAt = (item) => toTime(item.state?.lastWatched) || 0;

// Watched to the end (or marked as watched) at least once.
export const isFinished = (item) => item.state?.timesWatched > 0 || item.state?.flaggedWatched > 0;
// Played at all, even a few minutes, or finished.
export const isStarted = (item) => isFinished(item) || item.state?.overallTimeWatched > 0;
