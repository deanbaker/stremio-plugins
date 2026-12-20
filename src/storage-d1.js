// Genre cache kept in a Cloudflare D1 table, shared by every Worker instance.
// Reads fetch only the titles asked for (by primary key), so rows read per request
// stay in line with one user's library, not with everything ever cached.

const SCHEMA = 'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)';
const MAX_PARAMS = 100; // D1's limit on bound parameters per query

function chunks(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function d1Store(db) {
  let ready = null;
  const init = () => (ready ??= db.prepare(SCHEMA).run().catch((e) => {
    ready = null;
    throw e;
  }));

  return {
    async load(keys) {
      if (!keys.length) return {};
      await init();
      const stmts = chunks(keys, MAX_PARAMS).map((part) =>
        db.prepare(`SELECT k, v FROM meta WHERE k IN (${part.map(() => '?').join(',')})`).bind(...part));
      const out = {};
      for (const { results } of await db.batch(stmts)) {
        for (const row of results) {
          try {
            out[row.k] = JSON.parse(row.v);
          } catch { /* skip a bad row */ }
        }
      }
      return out;
    },
    async save(entries) {
      await init();
      const stmt = db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?1, ?2)');
      await db.batch(Object.entries(entries).map(([k, v]) => stmt.bind(k, JSON.stringify(v))));
    },
  };
}
