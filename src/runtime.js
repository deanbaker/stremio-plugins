// Settings that differ between the Node server and the Cloudflare Worker.

export const runtime = {
  stremioApi: 'https://api.strem.io/api',
  // Node can share one in-flight fetch between concurrent requests. Workers can't
  // (I/O belongs to the request that started it), so there each request fetches its own.
  shareInflight: true,
  // Most Cinemeta fetches (redirects included) one incoming request may make.
  // Workers' free plan allows 50 outgoing fetches per request, one of which is the library.
  maxFetchesPerRequest: Infinity,
  // Longest a catalog request waits for genre lookups before answering with what it has.
  catalogWaitMs: 8000,
  // TMDB, for recommendations. Without a key the recommendations row is hidden.
  tmdbApi: 'https://api.themoviedb.org/3',
  tmdbKey: null,
  // If set, requests must carry this code (see access.js).
  accessCode: null,
  // Where looked-up genres are kept: { load(): Promise<object>, save(entries): Promise<void> }.
  metaStore: null,
};

export function configureRuntime(opts) {
  Object.assign(runtime, opts);
}
