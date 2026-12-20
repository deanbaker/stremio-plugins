// End-to-end smoke test: a fake Stremio API (stub library) + the real Cinemeta.
// Run: npm test

import http from 'node:http';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const LIB = [
  { _id: 'tt0133093', name: 'The Matrix', type: 'movie', _ctime: '2024-01-01T00:00:00Z', state: {} },
  { _id: 'tt0816692', name: 'Interstellar', type: 'movie', _ctime: '2024-03-01T00:00:00Z', state: {} },
  { _id: 'tt0107048', name: 'Groundhog Day', type: 'movie', _ctime: '2024-02-01T00:00:00Z', state: {} },
  { _id: 'tt0081505', name: 'The Shining', type: 'movie', _ctime: '2023-01-01T00:00:00Z', state: {} },
  { _id: 'tt0903747', name: 'Breaking Bad', type: 'series', _ctime: '2024-01-05T00:00:00Z', state: {} },
  { _id: 'tt0386676', name: 'The Office', type: 'series', _ctime: '2024-01-06T00:00:00Z', state: {} },
  { _id: 'tt9999999', name: 'Removed one', type: 'movie', removed: true },
  { _id: 'tt0110912', name: 'Temp one', type: 'movie', temp: true },
];

const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const { authKey } = JSON.parse(body || '{}');
    res.setHeader('content-type', 'application/json');
    if (authKey !== 'good-key') return res.end(JSON.stringify({ error: { code: 1, message: 'Session does not exist' } }));
    res.end(JSON.stringify({ result: LIB }));
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const stubUrl = `http://127.0.0.1:${stub.address().port}/api`;

const PORT = 7123;
const proc = spawn(process.execPath, ['server.js'], {
  env: { ...process.env, PORT, STREMIO_API: stubUrl,
    META_CACHE_FILE: path.join(os.tmpdir(), `lbg-test-${process.pid}.json`) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((r) => proc.stdout.once('data', r));
const base = `http://127.0.0.1:${PORT}`;
const get = async (p) => (await fetch(base + p)).json();
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

try {
  // Unconfigured manifest asks for configuration
  const m0 = await get('/manifest.json');
  assert.equal(m0.behaviorHints.configurationRequired, true);

  // Scan
  const scanRes = await fetch(base + '/api/scan', { method: 'POST', body: JSON.stringify({ authKey: 'good-key' }) });
  const scan = await scanRes.json();
  console.log('scan:', JSON.stringify(scan));
  assert.equal(scan.total, 6);
  assert.ok(scan.genres.find((g) => g.name === 'Sci-Fi')?.count >= 2);

  const bad = await fetch(base + '/api/scan', { method: 'POST', body: JSON.stringify({ authKey: 'nope' }) });
  assert.equal(bad.status, 401);

  // Configured manifest
  const cfg = enc({ k: 'good-key', t: ['movie', 'series'], g: ['Sci-Fi', 'Comedy', 'Horror'], s: 'added', p: 'My ', a: true });
  const m = await get(`/${cfg}/manifest.json`);
  console.log('catalogs:', m.catalogs.map((c) => `${c.type}/${c.id} "${c.name}"`).join(', '));
  assert.equal(m.catalogs.length, 8);
  assert.equal(m.catalogs[0].name, 'My Sci-Fi');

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
  assert.equal(all.metas.length, 4);
  const page2 = await get(`/${cfg}/catalog/movie/lbg.all/skip=100.json`);
  assert.equal(page2.metas.length, 0);

  // Series + rating sort
  const cfg2 = enc({ k: 'good-key', g: ['Comedy'], s: 'rating' });
  const sc = await get(`/${cfg2}/catalog/series/lbg.comedy.json`);
  console.log('Comedy series:', sc.metas.map((x) => `${x.name} (${x.imdbRating})`));
  assert.ok(sc.metas.some((x) => x.name === 'The Office'));

  // Configure page renders with boot data
  const html = await (await fetch(`${base}/${cfg}/configure`)).text();
  assert.ok(html.includes('"Sci-Fi"') && !html.includes('__BOOT__'));

  console.log('\nAll checks passed.');
} finally {
  proc.kill();
  stub.close();
}
