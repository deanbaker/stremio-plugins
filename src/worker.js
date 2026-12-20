// Cloudflare Worker entry point. Deploy with `npm run deploy`.

import configureHtml from '../public/configure.html';
import { createApp } from './app.js';
import { configureRuntime } from './runtime.js';
import { d1Store } from './storage-d1.js';

let app = null;

export default {
  async fetch(request, env) {
    if (!app) {
      configureRuntime({
        shareInflight: false,
        // Free plan: 50 outgoing fetches per request. One is the library; keep some spare.
        maxFetchesPerRequest: 45,
        // Lookups can't continue after we respond, so wait for this request's batch to finish.
        catalogWaitMs: Infinity,
        metaStore: env.DB ? d1Store(env.DB) : null,
        accessCode: env.ACCESS_CODE || null, // set with: npx wrangler secret put ACCESS_CODE
        tmdbKey: env.TMDB_API_KEY || null, // set with: npx wrangler secret put TMDB_API_KEY
        ...(env.STREMIO_API && { stremioApi: env.STREMIO_API }), // tests only
        ...(env.TMDB_API && { tmdbApi: env.TMDB_API }), // tests only
      });
      app = createApp({ configureHtml });
    }
    return app(request);
  },
};
