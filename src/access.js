// Optional access code. When ACCESS_CODE is set (a Worker secret, or an env var for
// the Node server), every request that would do real work must carry it: the install
// URL's config holds it for Stremio, and the settings page sends it with API calls.
// Requests without it are refused before anything reaches Stremio, Cinemeta or the
// database, so strangers who find the URL can't use up the free plan's limits.

import { runtime } from './runtime.js';

export const accessRequired = () => !!runtime.accessCode;

// Compares in constant time, so the code can't be guessed from response timings.
export function accessAllowed(code) {
  const expected = runtime.accessCode;
  if (!expected) return true;
  if (typeof code !== 'string') return false;
  const a = new TextEncoder().encode(code);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}
