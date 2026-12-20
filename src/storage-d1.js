// Genre cache kept in a Cloudflare D1 table, shared by every Worker instance.

const SCHEMA = 'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)';

export function d1Store(db) {
  let ready = null;
  const init = () => (ready ??= db.prepare(SCHEMA).run().catch((e) => {
    ready = null;
    throw e;
  }));

  return {
    async load() {
      await init();
      const { results } = await db.prepare('SELECT k, v FROM meta').all();
      const out = {};
      for (const row of results) {
        try {
          out[row.k] = JSON.parse(row.v);
        } catch { /* skip a bad row */ }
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
