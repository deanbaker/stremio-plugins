// Module: Addon Order. Lets the settings page reorder the addons installed on the
// user's Stremio account (the order Stremio shows their rows and catalogs in).
// It adds nothing to the manifest; it only works through the settings page.
//
// Safety: saving can only reorder. The server re-reads the current list and refuses
// unless the new order contains exactly the same addons, so nothing can be added,
// removed or altered, and a list that changed elsewhere in the meantime isn't overwritten.

import { stremioCall } from '../stremio-api.js';
import { HttpError } from '../errors.js';

export const id = 'order';

async function getAddons(authKey) {
  const result = await stremioCall('addonCollectionGet', { type: 'AddonCollectionGet', authKey, update: true });
  if (!Array.isArray(result?.addons)) throw new Error('Stremio returned an unexpected addon list.');
  return result.addons;
}

function summarize(addon, origin) {
  const m = addon.manifest || {};
  return {
    url: addon.transportUrl,
    name: m.name || addon.transportUrl,
    logo: m.logo || null,
    description: m.description || '',
    protected: !!addon.flags?.protected,
    self: typeof addon.transportUrl === 'string' && addon.transportUrl.startsWith(`${origin}/`),
  };
}

async function list({ authKey }, { origin }) {
  const addons = await getAddons(authKey);
  return { addons: addons.map((a) => summarize(a, origin)) };
}

async function save({ authKey, order, previous }, { origin }) {
  if (!Array.isArray(order) || !order.every((u) => typeof u === 'string')) {
    throw new HttpError(400, 'order must be a list of addon URLs');
  }
  const current = await getAddons(authKey);
  const currentUrls = current.map((a) => a.transportUrl);

  // If the page tells us what it loaded, make sure nothing changed since.
  if (Array.isArray(previous) && previous.join('\n') !== currentUrls.join('\n')) {
    throw new HttpError(409, 'Your addons changed since this list was loaded (maybe on another device). Reload the list and try again.');
  }
  // The new order must be the same addons, each exactly as many times as before.
  const sorted = (arr) => [...arr].sort().join('\n');
  if (order.length !== currentUrls.length || sorted(order) !== sorted(currentUrls)) {
    throw new HttpError(409, 'The new order doesn’t match your installed addons. Reload the list and try again.');
  }

  const pool = [...current];
  const reordered = order.map((url) => pool.splice(pool.findIndex((a) => a.transportUrl === url), 1)[0]);
  const result = await stremioCall('addonCollectionSet', { type: 'AddonCollectionSet', authKey, addons: reordered });
  if (result && result.success === false) throw new Error(result.error || 'Stremio refused the new order.');
  return { ok: true, previous: currentUrls, addons: reordered.map((a) => summarize(a, origin)) };
}

export const routes = {
  'POST /api/addons': list,
  'POST /api/addons/order': save,
};
