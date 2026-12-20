// End-to-end smoke test: a fake Stremio API (stub library) + the real Cinemeta.
// Run: npm test             (Node server)
//      npm run test:worker  (Cloudflare Worker under `wrangler dev`, with a local D1)

import http from 'node:http';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const LIB = [
  // Finished long ago: a rewatch candidate.
  { _id: 'tt0133093', name: 'The Matrix', type: 'movie', _ctime: '2024-01-01T00:00:00Z',
    state: { timesWatched: 1, lastWatched: '2022-05-01T00:00:00Z', overallTimeWatched: 8160000 } },
  { _id: 'tt0816692', name: 'Interstellar', type: 'movie', _ctime: '2024-03-01T00:00:00Z', state: {} },
  { _id: 'tt0107048', name: 'Groundhog Day', type: 'movie', _ctime: '2024-02-01T00:00:00Z', state: {} },
  // Marked as watched just now: finished, but too recent to rewatch.
  { _id: 'tt0081505', name: 'The Shining', type: 'movie', _ctime: '2023-01-01T00:00:00Z',
    state: { flaggedWatched: 1, lastWatched: new Date().toISOString() } },
  // Partway through: started, so not in "not watched yet".
  { _id: 'tt0903747', name: 'Breaking Bad', type: 'series', _ctime: '2024-01-05T00:00:00Z',
    state: { overallTimeWatched: 5400000, lastWatched: '2024-06-01T00:00:00Z' } },
  { _id: 'tt0386676', name: 'The Office', type: 'series', _ctime: '2024-01-06T00:00:00Z', state: {} },
  { _id: 'tt9999999', name: 'Removed one', type: 'movie', removed: true },
  { _id: 'tt0110912', name: 'Temp one', type: 'movie', temp: true },
];

const WORKER = process.argv[2] === 'worker';
// On the Worker, genre lookups are capped at 40 per request: add titles Cinemeta
// doesn't know (old, so they sort last) to check the scan finishes in several batches.
const FILLER = WORKER ? 45 : 0;
for (let i = 0; i < FILLER; i++) {
  LIB.push({ _id: `tt99${String(i).padStart(6, '0')}`, name: `Filler ${i}`, type: 'movie', _ctime: '2000-01-01T00:00:00Z', state: {} });
}

// The account's installed addons (filled in once we know the server's address).
let COLLECTION = [];
let setCalls = 0;
let stubCalls = 0; // every request that reached the fake Stremio API
const CODE = 'test-code'; // the access code the server under test requires

// Fake TMDB: what it recommends for the titles the fake library has watched.
let tmdbCalls = 0;
const TMDB = {
  find: { tt0133093: { movie: 603 }, tt0081505: { movie: 694 }, tt0903747: { tv: 1396 } },
  recs: {
    'movie/603': [[27205, 'Inception'], [157336, 'Interstellar'], [2666, 'Dark City']], // from The Matrix
    'movie/694': [[27205, 'Inception'], [1091, 'The Thing']],                           // from The Shining
    'tv/1396': [[60059, 'Better Call Saul']],                                            // from Breaking Bad
  },
  imdb: { 'movie/27205': 'tt1375666', 'movie/157336': 'tt0816692', 'movie/2666': 'tt0118929', 'movie/1091': 'tt0084787', 'tv/60059': 'tt3032476' },
};
// A second account ("big-key"): 5 finished films, each with 10 recommendations of its own.
// Cold, that's 5 + 5 + 50 = 60 TMDB calls: more than one Worker request may make.
const BIG_LIB = [];
for (let i = 0; i < 5; i++) {
  const tt = `tt50000${i}0`;
  BIG_LIB.push({ _id: tt, name: `Seed ${i}`, type: 'movie', _ctime: '2024-01-01T00:00:00Z',
    state: { timesWatched: 1, lastWatched: `2024-0${i + 1}-01T00:00:00Z` } });
  TMDB.find[tt] = { movie: 9000 + i };
  TMDB.recs[`movie/${9000 + i}`] = Array.from({ length: 10 }, (_, j) => [10000 + i * 10 + j, `Rec ${i}-${j}`]);
  for (let j = 0; j < 10; j++) TMDB.imdb[`movie/${10000 + i * 10 + j}`] = `tt60${i}${j}000`;
}

function fakeTmdb(url, res) {
  tmdbCalls++;
  const u = new URL(url, 'http://x');
  if (TMDB.badKey || u.searchParams.get('api_key') !== 'test-tmdb') { res.statusCode = 401; return res.end('{}'); }
  let m;
  if ((m = u.pathname.match(/^\/3\/find\/(tt\d+)$/))) {
    const hit = TMDB.find[m[1]] || {};
    return res.end(JSON.stringify({ movie_results: hit.movie ? [{ id: hit.movie }] : [], tv_results: hit.tv ? [{ id: hit.tv }] : [] }));
  }
  if ((m = u.pathname.match(/^\/3\/(movie|tv)\/(\d+)\/recommendations$/))) {
    const list = TMDB.recs[`${m[1]}/${m[2]}`] || [];
    return res.end(JSON.stringify({ results: list.map(([id, title]) => ({ id, title, name: title, release_date: '2000-01-01', poster_path: `/${id}.jpg` })) }));
  }
  if ((m = u.pathname.match(/^\/3\/(movie|tv)\/(\d+)\/external_ids$/))) {
    return res.end(JSON.stringify({ imdb_id: TMDB.imdb[`${m[1]}/${m[2]}`] || null }));
  }
  res.statusCode = 404;
  res.end('{}');
}

const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url.startsWith('/3/')) return fakeTmdb(req.url, res);
    stubCalls++;
    const data = JSON.parse(body || '{}');
    res.setHeader('content-type', 'application/json');
    if (data.authKey === 'big-key' && req.url.endsWith('/datastoreGet')) return res.end(JSON.stringify({ result: BIG_LIB }));
    if (data.authKey === 'fresh-key' && req.url.endsWith('/datastoreGet')) return res.end(JSON.stringify({ result: [
      { _id: 'tt7000000', name: 'Fresh', type: 'movie', _ctime: '2024-01-01T00:00:00Z', state: { timesWatched: 1 } }] }));
    if (data.authKey !== 'good-key') return res.end(JSON.stringify({ error: { code: 1, message: 'Session does not exist' } }));
    if (req.url.endsWith('/datastoreGet')) return res.end(JSON.stringify({ result: LIB }));
    if (req.url.endsWith('/addonCollectionGet')) return res.end(JSON.stringify({ result: { addons: COLLECTION } }));
    if (req.url.endsWith('/addonCollectionSet')) {
      setCalls++;
      COLLECTION = data.addons;
      return res.end(JSON.stringify({ result: { success: true } }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const stubUrl = `http://127.0.0.1:${stub.address().port}/api`;
const tmdbUrl = `http://127.0.0.1:${stub.address().port}/3`;

const PORT = WORKER ? 8799 : 7123;
const tmp = path.join(os.tmpdir(), `lbg-test-${process.pid}`);
const base = `http://127.0.0.1:${PORT}`;

async function startServer() {
  const child = WORKER
    ? spawn('npx', ['wrangler', 'dev', '--port', PORT, '--ip', '127.0.0.1', '--persist-to', tmp,
        '--var', `STREMIO_API:${stubUrl}`, '--var', `ACCESS_CODE:${CODE}`,
        '--var', `TMDB_API:${tmdbUrl}`, '--var', 'TMDB_API_KEY:test-tmdb'], { stdio: ['ignore', 'ignore', 'inherit'], detached: true })
    : spawn(process.execPath, ['server.js'], {
        env: { ...process.env, PORT, STREMIO_API: stubUrl, ACCESS_CODE: CODE, META_CACHE_FILE: `${tmp}.json`,
          TMDB_API: tmdbUrl, TMDB_API_KEY: 'test-tmdb' },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
  for (let i = 0; ; i++) {
    try { await fetch(base + '/manifest.json'); break; } catch {}
    if (i > 120) throw new Error('server did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
  return child;
}

async function stopServer(child) {
  if (WORKER) process.kill(-child.pid); else child.kill();
  await new Promise((r) => child.once('exit', r));
  // Wait until the port is free again.
  for (let i = 0; i < 60; i++) {
    try { await fetch(base + '/manifest.json'); } catch { return; }
    await new Promise((r) => setTimeout(r, 250));
  }
}

let proc = await startServer();
const get = async (p) => (await fetch(base + p)).json();
// Configs and API bodies carry the access code unless a test says otherwise.
const enc = (o) => Buffer.from(JSON.stringify('c' in o ? o : { c: CODE, ...o })).toString('base64url');
const withCode = (b) => JSON.stringify('accessCode' in b ? b : { accessCode: CODE, ...b });

try {
  // Unconfigured manifest asks for configuration
  const m0 = await get('/manifest.json');
  assert.equal(m0.behaviorHints.configurationRequired, true);

  // Scan
  const scanOnce = async () =>
    (await fetch(base + '/api/scan', { method: 'POST', body: withCode({ authKey: 'good-key' }) })).json();
  let scan = await scanOnce();
  let rounds = 1;
  if (WORKER) assert.ok(scan.pending > 0, 'first Worker scan should stop after one batch');
  while (scan.pending && rounds < 10) { scan = await scanOnce(); rounds++; }
  console.log(`scan (${rounds} round${rounds > 1 ? 's' : ''}):`, JSON.stringify(scan));
  assert.equal(scan.total, 6 + FILLER);
  assert.equal(scan.pending, 0);
  assert.equal(scan.other, FILLER);
  assert.ok(scan.genres.find((g) => g.name === 'Sci-Fi')?.count >= 2);

  const bad = await fetch(base + '/api/scan', { method: 'POST', body: withCode({ authKey: 'nope' }) });
  assert.equal(bad.status, 401);

  // Configured manifest
  const cfg = enc({ k: 'good-key', t: ['movie', 'series'], g: ['Sci-Fi', 'Comedy', 'Horror'], s: 'added', p: 'My ', a: true });
  const m = await get(`/${cfg}/manifest.json`);
  console.log('catalogs:', m.catalogs.map((c) => `${c.type}/${c.id} "${c.name}"`).join(', '));
  assert.equal(m.catalogs.length, 16);
  // For each type: My Library, then the smart rows (default set), then the genre rows
  const rowsFor = (type) => m.catalogs.filter((c) => c.type === type).map((c) => c.name);
  const expected = ['My Library', 'Not watched yet', 'Top rated, not watched yet', 'Today’s picks', 'By decade', 'My Sci-Fi', 'My Comedy', 'My Horror'];
  assert.deepEqual(rowsFor('movie'), expected);
  assert.deepEqual(rowsFor('series'), expected);
  assert.deepEqual(m.catalogs.map((c) => c.type), [...Array(8).fill('movie'), ...Array(8).fill('series')]);
  assert.ok(!m.catalogs.some((c) => 'rank' in c), 'internal rank must not reach Stremio');

  // Genre row, sorted by recently added
  const scifi = await get(`/${cfg}/catalog/movie/lbg.sci-fi.json`);
  console.log('Sci-Fi movies:', scifi.metas.map((x) => x.name));
  assert.deepEqual(scifi.metas.map((x) => x.name), ['Interstellar', 'The Matrix']);

  const comedy = await get(`/${cfg}/catalog/movie/lbg.comedy.json`);
  assert.ok(comedy.metas.some((x) => x.name === 'Groundhog Day'));
  assert.ok(!comedy.metas.some((x) => x.name === 'Temp one' || x.name === 'Removed one'));

  // Browse catalog with genre extra + paging
  const horror = await get(`/${cfg}/catalog/movie/lbg.all/genre=Horror.json`);
  assert.deepEqual(horror.metas.map((x) => x.name), ['The Shining']);
  const all = await get(`/${cfg}/catalog/movie/lbg.all.json`);
  assert.equal(all.metas.length, 4 + FILLER);
  const page2 = await get(`/${cfg}/catalog/movie/lbg.all/skip=100.json`);
  assert.equal(page2.metas.length, 0);

  // Series + rating sort
  // ---- Smart rows ----
  const smartCfg = enc({ k: 'good-key', g: [], r: ['unwatched', 'toprated', 'picks', 'recent', 'rewatch', 'decade'] });
  const names = async (p) => (await get(`/${smartCfg}/catalog/${p}.json`)).metas.map((x) => x.name);
  const realMovies = (list) => list.filter((n) => !n.startsWith('Filler'));
  assert.deepEqual(realMovies(await names('movie/smart.unwatched')), ['Interstellar', 'Groundhog Day']);
  assert.deepEqual(await names('series/smart.unwatched'), ['The Office']);
  assert.deepEqual(await names('movie/smart.toprated'), ['Interstellar', 'Groundhog Day']); // 8.7 then 8.0; no rating = left out
  assert.deepEqual(await names('movie/smart.rewatch'), ['The Matrix']);
  assert.deepEqual(await names('movie/smart.recent').then(realMovies), ['Interstellar', 'Groundhog Day', 'The Matrix', 'The Shining']);
  assert.deepEqual(await names('movie/smart.decade/genre=1990s'), ['The Matrix', 'Groundhog Day']);
  assert.deepEqual(await names('movie/smart.decade/genre=1980s'), ['The Shining']);
  const picks = await names('movie/smart.picks');
  assert.deepEqual(await names('movie/smart.picks'), picks, 'picks stay the same within a day');
  assert.equal(picks.length, Math.min(20, 2 + FILLER));
  assert.ok(!picks.includes('The Matrix') && !picks.includes('The Shining'), 'picks are only unstarted titles');
  // A row that isn't switched on in the config returns nothing.
  assert.equal((await get(`/${enc({ k: 'good-key', r: ['picks'] })}/catalog/movie/smart.rewatch.json`)).metas.length, 0);
  console.log('smart rows: not watched yet, top rated, picks, recent, rewatch, decade');

  // ---- Recommendations ----
  // Seeds: films finished most recently (The Shining, The Matrix), series started (Breaking Bad).
  // Inception is recommended by both films, so it comes first; Interstellar is already owned.
  const recCfg = enc({ k: 'good-key' });
  const prepared = await (await fetch(base + '/api/recommendations', { method: 'POST', body: withCode({ authKey: 'good-key' }) })).json();
  assert.deepEqual(prepared, { available: true, pending: false, count: 4 });
  const callsAfterPrepare = tmdbCalls;
  const recMovies = (await get(`/${recCfg}/recs/catalog/movie/recs.for-you.json`)).metas;
  assert.deepEqual(recMovies.map((x) => x.name), ['Inception', 'The Thing', 'Dark City']);
  assert.deepEqual(recMovies.map((x) => x.id), ['tt1375666', 'tt0084787', 'tt0118929']);
  assert.ok(recMovies[0].poster.endsWith('/27205.jpg'));
  assert.deepEqual((await get(`/${recCfg}/recs/catalog/series/recs.for-you.json`)).metas.map((x) => x.name), ['Better Call Saul']);
  assert.equal(tmdbCalls, callsAfterPrepare, 'rows should come from the cache once prepared');
  // Recommendations is its own addon: its own manifest, and nothing of it in the main one.
  const recsManifest = await get(`/${recCfg}/recs/manifest.json`);
  assert.equal(recsManifest.id, 'community.library-toolbox.recommendations');
  assert.equal(recsManifest.name, 'Recommendations');
  assert.deepEqual(recsManifest.catalogs.map((c) => `${c.type}/${c.id}`), ['movie/recs.for-you', 'series/recs.for-you']);
  assert.equal(recsManifest.behaviorHints.configurationRequired, false);
  assert.equal((await get('/recs/manifest.json')).behaviorHints.configurationRequired, true);
  assert.ok(!(await get(`/${recCfg}/manifest.json`)).catalogs.some((c) => c.id === 'recs.for-you'));
  assert.equal((await get(`/${recCfg}/catalog/movie/recs.for-you.json`)).metas.length, 0);
  assert.equal((await get(`/${recCfg}/recs/catalog/movie/lbg.all.json`)).metas.length, 0);
  const recsPage = await fetch(`${base}/${recCfg}/recs/configure`);
  assert.equal(recsPage.status, 200);
  assert.match(await recsPage.text(), /Library Toolbox/);
  console.log('recommendations: served as its own addon, kept out of the main one');
  console.log(`recommendations: ranked, owned titles left out, served from cache (${callsAfterPrepare} TMDB calls to prepare)`);

  // A big library needs more lookups than one Worker request may make: it fills over a few calls.
  const bigCalls = [];
  let big;
  for (let i = 0; i < 5; i++) {
    const before = tmdbCalls;
    big = await (await fetch(base + '/api/recommendations', { method: 'POST', body: withCode({ authKey: 'big-key' }) })).json();
    bigCalls.push(tmdbCalls - before);
    if (!big.pending) break;
  }
  assert.equal(big.pending, false);
  assert.equal(big.count, 40, 'row is capped at 40');
  if (WORKER) {
    assert.ok(bigCalls.length >= 2, 'should need more than one request on the Worker');
    assert.ok(bigCalls.every((n) => n <= 45), `each request stays within 45 fetches: ${bigCalls}`);
  }
  const bigRow = (await get(`/${enc({ k: 'big-key' })}/recs/catalog/movie/recs.for-you.json`)).metas;
  assert.equal(bigRow.length, 40);
  // A key TMDB rejects is reported, rather than looking like "nothing yet" forever.
  TMDB.badKey = true;
  const rejected = await fetch(base + "/api/recommendations", { method: "POST", body: withCode({ authKey: "fresh-key" }) });
  TMDB.badKey = false;
  assert.equal(rejected.status, 502);
  assert.match((await rejected.json()).error, /rejected/);
  console.log('recommendations: a rejected TMDB key is reported');
  console.log(`recommendations: big library prepared in ${bigCalls.length} call(s) of ${bigCalls.join(', ')} TMDB fetches`);

  const cfg2 = enc({ k: 'good-key', g: ['Comedy'], s: 'rating' });
  const sc = await get(`/${cfg2}/catalog/series/lbg.comedy.json`);
  console.log('Comedy series:', sc.metas.map((x) => `${x.name} (${x.imdbRating})`));
  assert.ok(sc.metas.some((x) => x.name === 'The Office'));

  // Configure page renders with boot data
  const html = await (await fetch(`${base}/${cfg}/configure`)).text();
  assert.ok(html.includes('"Sci-Fi"') && !html.includes('__BOOT__'));
  assert.ok(html.includes('"access":{"required":true}'), 'settings page should ask for the access code');

  // ---- Access code: refused before anything reaches Stremio ----
  const before = stubCalls;
  const status = async (p, init) => (await fetch(base + p, init)).status;
  const noCode = enc({ k: 'good-key', c: undefined });
  const wrongCode = enc({ k: 'good-key', c: 'nope' });
  for (const c of [noCode, wrongCode]) {
    assert.equal(await status(`/${c}/manifest.json`), 403);
    assert.equal(await status(`/${c}/catalog/movie/lbg.sci-fi.json`), 403);
    assert.equal(await status(`/${c}/recs/manifest.json`), 403);
    assert.equal(await status(`/${c}/recs/catalog/movie/recs.for-you.json`), 403);
  }
  for (const accessCode of [undefined, 'nope', 'test-cod', 'test-code!']) {
    for (const p of ['/api/scan', '/api/addons', '/api/addons/order', '/api/recommendations']) {
      assert.equal(await status(p, { method: 'POST', body: JSON.stringify({ authKey: 'good-key', accessCode, order: [] }) }), 403, `${p} with ${accessCode}`);
    }
  }
  assert.equal(stubCalls, before, 'refused requests must not reach Stremio');
  assert.equal(await status('/manifest.json'), 200); // the bare manifest and settings page stay public
  console.log('access code: refused 24 requests without the right code, none reached Stremio');

  // ---- Addon order module ----
  const addon = (url, name, extra = {}) => ({
    transportUrl: url, transportName: '', manifest: { id: name, name, version: '1.0.0', catalogs: [], resources: [] },
    flags: {}, ...extra,
  });
  COLLECTION = [
    addon('https://v3-cinemeta.strem.io/manifest.json', 'Cinemeta', { flags: { official: true, protected: true } }),
    addon('https://trending.example/manifest.json', 'Trending'),
    addon('https://streaming.example/manifest.json', 'Streaming Catalogs'),
    addon(`${base}/${cfg}/manifest.json`, 'Library Toolbox'),
  ];
  const original = structuredClone(COLLECTION);
  const post = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', body: withCode(body) });
    return { status: r.status, body: await r.json() };
  };

  const listed = await post('/api/addons', { authKey: 'good-key' });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.addons.map((a) => a.name), ['Cinemeta', 'Trending', 'Streaming Catalogs', 'Library Toolbox']);
  assert.deepEqual(listed.body.addons.map((a) => a.self), [false, false, false, true]);
  assert.equal(listed.body.addons[0].protected, true);
  const loaded = listed.body.addons.map((a) => a.url);

  // Refused: an addon missing, an addon added, a stale list, a bad key. None may write.
  const missing = await post('/api/addons/order', { authKey: 'good-key', order: loaded.slice(1), previous: loaded });
  assert.equal(missing.status, 409);
  const added = await post('/api/addons/order', { authKey: 'good-key', order: [...loaded, 'https://evil.example/manifest.json'].slice(1), previous: loaded });
  assert.equal(added.status, 409);
  const stale = await post('/api/addons/order', { authKey: 'good-key', order: loaded, previous: [...loaded].reverse() });
  assert.equal(stale.status, 409);
  const badKey = await post('/api/addons/order', { authKey: 'nope', order: loaded });
  assert.equal(badKey.status, 401);
  assert.equal(setCalls, 0, 'refused saves must not write');
  assert.deepEqual(COLLECTION, original);

  // Allowed: move the toolbox right after Trending. Every addon's details must survive untouched.
  const wanted = [loaded[0], loaded[1], loaded[3], loaded[2]];
  const saved = await post('/api/addons/order', { authKey: 'good-key', order: wanted, previous: loaded });
  assert.equal(saved.status, 200);
  assert.equal(setCalls, 1);
  assert.deepEqual(COLLECTION.map((a) => a.transportUrl), wanted);
  assert.deepEqual(COLLECTION, [original[0], original[1], original[3], original[2]]);
  assert.deepEqual(saved.body.previous, loaded);

  // Undo puts it back.
  const undone = await post('/api/addons/order', { authKey: 'good-key', order: saved.body.previous, previous: wanted });
  assert.equal(undone.status, 200);
  assert.deepEqual(COLLECTION, original);
  console.log('addon order: refused 4 bad saves, reordered, undid');

  // ---- Genre cache survives a restart and is read back per title ----
  // After a restart nothing is in memory. If the store didn't return the cached titles,
  // the Worker (45 fetches per request) couldn't finish all 51 in a single scan.
  await stopServer(proc);
  proc = await startServer();
  const after = await scanOnce();
  assert.equal(after.total, 6 + FILLER);
  assert.equal(after.pending, 0, 'cached genres should come back from the store after a restart');
  assert.ok(after.genres.find((g) => g.name === 'Sci-Fi')?.count >= 2);
  console.log('genre cache: read back from the store after a restart');

  console.log('\nAll checks passed.');
} finally {
  await stopServer(proc).catch(() => {});
  stub.close();
}
