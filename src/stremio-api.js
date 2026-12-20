// Calls to Stremio's account API (api.strem.io), authenticated with the user's auth key.

import { runtime } from './runtime.js';
import { AuthError } from './errors.js';

export async function stremioCall(method, body) {
  const res = await fetch(`${runtime.stremioApi}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!data) throw new Error(`Stremio API returned ${res.status}`);
  if (data.error) {
    const msg = data.error.message || 'Stremio API error';
    throw /session/i.test(msg) ? new AuthError(msg) : new Error(msg);
  }
  return data.result;
}
