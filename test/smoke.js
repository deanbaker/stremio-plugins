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

const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    stubCalls++;
    const data = JSON.parse(body || '{}');
    res.setHeader('content-type', 'application/json');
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

const PORT = WORKER ? 8799 : 7123;
const tmp = path.join(os.tmpdir(), `lbg-test-${process.pid}`);
const base = `http://127.0.0.1:${PORT}`;

async function startServer() {
  const child = WORKER
    ? spawn('npx', ['wrangler', 'dev', '--port', PORT, '--ip', '127.0.0.1', '--persist-to', tmp,
        '--var', `STREMIO_API:${stubUrl}`, '--var', `ACCESS_CODE:${CODE}`], { stdio: ['ignore', 'ignore', 'inherit'], detached: true })
    : spawn(process.execPath, ['server.js'], {
        env: { ...process.env, PORT, STREMIO_API: stubUrl, ACCESS_CODE: CODE, META_CACHE_FILE: `${tmp}.json` },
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
  }
  for (const accessCode of [undefined, 'nope', 'test-cod', 'test-code!']) {
    for (const p of ['/api/scan', '/api/addons', '/api/addons/order']) {
      assert.equal(await status(p, { method: 'POST', body: JSON.stringify({ authKey: 'good-key', accessCode, order: [] }) }), 403, `${p} with ${accessCode}`);
    }
  }
  assert.equal(stubCalls, before, 'refused requests must not reach Stremio');
  assert.equal(await status('/manifest.json'), 200); // the bare manifest and settings page stay public
  console.log('access code: refused 16 requests without the right code, none reached Stremio');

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
