// Minimal TMDB API client. The key is the server owner's (Worker secret TMDB_API_KEY,
// or an env var for Node); it accepts either a v3 API key or a v4 read access token.
// This product uses the TMDB API but is not endorsed or certified by TMDB.

import { runtime } from './runtime.js';

export const tmdbAvailable = () => !!runtime.tmdbKey;

// Returns the parsed body; null if TMDB doesn't have it (404); undefined if the call
// couldn't be made now (out of fetches for this request, or a network/server error),
// in which case the caller should try again later rather than cache anything.
export async function tmdb(path, budget) {
  if (budget.left <= 0) return undefined;
  budget.left--;
  const key = runtime.tmdbKey;
  const bearer = key.startsWith('eyJ'); // v4 read access tokens are JWTs
  const url = new URL(runtime.tmdbApi + path);
  if (!bearer) url.searchParams.set('api_key', key);
  try {
    const res = await fetch(url, { headers: bearer ? { authorization: `Bearer ${key}` } : {} });
    if (res.status === 404) return null;
    if (!res.ok) {
      if (res.status === 401) {
        console.error('TMDB rejected the API key');
        budget.keyRejected = true;
      }
      return undefined;
    }
    return await res.json();
  } catch {
    return undefined;
  }
}
