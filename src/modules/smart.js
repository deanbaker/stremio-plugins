// Module: Smart rows. Rows built from your library and what you've watched:
// not watched yet, top rated, a daily shuffle, worth a rewatch, and a by-decade browser.

import { getLibrary, addedAt, lastWatchedAt, isStarted, isFinished } from '../library.js';
import { enrich } from '../meta.js';
import { page, toMetaPreview } from '../previews.js';

export const id = 'smart';

const TYPES = ['movie', 'series'];
const PREFIX = 'smart.';
const PICKS = 20;
const REWATCH_MIN_RATING = 7.5;
const REWATCH_AFTER_MS = 365 * 24 * 60 * 60 * 1000;
const DECADES = ['2020s', '2010s', '2000s', '1990s', '1980s', '1970s', '1960s', '1950s', 'Older'];

// Shown on the settings page, in this order.
export const ROWS = {
  unwatched: { name: 'Not watched yet', description: 'Titles in your library you haven’t started, newest additions first.' },
  toprated: { name: 'Top rated, not watched yet', description: 'Titles you haven’t started, highest IMDb rating first.' },
  picks: { name: 'Today’s picks', description: `${PICKS} titles you haven’t started, reshuffled every day.` },
  recent: { name: 'Recently added', description: 'Everything in your library, newest additions first.' },
  rewatch: { name: 'Worth a rewatch', description: `Titles you’ve finished, rated ${REWATCH_MIN_RATING}+ on IMDb, not watched for over a year.` },
  decade: { name: 'By decade', description: 'Browse your library by decade in Discover (a menu there, not a row on the Board).' },
};
const DEFAULT_ROWS = ['unwatched', 'toprated', 'picks', 'decade'];

export const boot = {
  rows: Object.entries(ROWS).map(([rowId, r]) => ({ id: rowId, ...r })),
  defaults: DEFAULT_ROWS,
};

export function parseConfig(raw) {
  const types = (Array.isArray(raw.t) ? raw.t : TYPES).filter((t) => TYPES.includes(t));
  return {
    types: types.length ? types : TYPES,
    // Install URLs from before this module have no `r`: they get the default rows.
    rows: (Array.isArray(raw.r) ? raw.r : DEFAULT_ROWS).filter((r) => r in ROWS),
  };
}

// ---- manifest ----

export function catalogs({ smart: cfg }) {
  const out = [];
  for (const type of cfg.types) {
    for (const row of cfg.rows) {
      const extra = row === 'decade'
        ? [{ name: 'genre', options: DECADES, isRequired: true }, { name: 'skip' }]
        : row === 'picks' ? [] : [{ name: 'skip' }];
      // rank 1: after My Library, before the genre rows (see bundle.js).
      out.push({ type, id: `${PREFIX}${row}`, name: ROWS[row].name, extra, rank: 1 });
    }
  }
  return out;
}

// ---- catalogs ----

export const ownsCatalog = (catalogId) => catalogId.startsWith(PREFIX);

const newestFirst = (a, b) => addedAt(b.item) - addedAt(a.item);
const ratingOf = (e) => e.meta?.imdbRating || 0;

function decadeOf(year) {
  if (!year) return null;
  if (year < 1950) return 'Older';
  return `${Math.floor(year / 10) * 10}s`;
}

// Small seeded random generator, so today's picks stay the same all day.
function seededRandom(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dailyPicks(entries, seed) {
  const pool = [...entries].sort((a, b) => a.item._id.localeCompare(b.item._id));
  const rand = seededRandom(seed);
  const n = Math.min(PICKS, pool.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rand() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}

export async function getCatalog({ authKey, smart: cfg }, type, catalogId, extra = {}) {
  const row = catalogId.slice(PREFIX.length);
  if (!cfg.types.includes(type) || !cfg.rows.includes(row)) return { metas: [], partial: false };

  const library = (await getLibrary(authKey)).filter((i) => i.type === type);
  const { entries, pending } = await enrich(library);
  const partial = pending > 0;
  const notStarted = entries.filter((e) => !isStarted(e.item));

  switch (row) {
    case 'unwatched':
      return { metas: page(notStarted.sort(newestFirst), extra), partial };
    case 'toprated':
      return {
        metas: page(notStarted.filter((e) => ratingOf(e) > 0).sort((a, b) => ratingOf(b) - ratingOf(a) || newestFirst(a, b)), extra),
        partial,
      };
    case 'picks': {
      const day = new Date().toISOString().slice(0, 10);
      return { metas: dailyPicks(notStarted, `${day}|${type}|${authKey}`).map(toMetaPreview), partial };
    }
    case 'recent':
      return { metas: page([...entries].sort(newestFirst), extra), partial };
    case 'rewatch': {
      const cutoff = Date.now() - REWATCH_AFTER_MS;
      const due = entries.filter((e) => isFinished(e.item) && ratingOf(e) >= REWATCH_MIN_RATING && lastWatchedAt(e.item) < cutoff);
      return { metas: page(due.sort((a, b) => ratingOf(b) - ratingOf(a)), extra), partial };
    }
    case 'decade': {
      const decade = extra.genre || DECADES[0];
      const inDecade = entries.filter((e) => decadeOf(e.meta?.year) === decade);
      return { metas: page(inDecade.sort((a, b) => (b.meta.year - a.meta.year) || newestFirst(a, b)), extra), partial };
    }
    default:
      return { metas: [], partial: false };
  }
}
