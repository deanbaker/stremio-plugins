# Library by Genre: a Stremio addon

Shows your Stremio **library** as genre rows on the Board, the same way the home screen groups popular titles. For example: "Sci-Fi – Movie", "Comedy – Series", "Horror – Movie".

## How it works

- Stremio stores your library in your account. This addon reads it with your **auth key**.
- Library items don't include genres, so the addon looks up each title on Cinemeta (Stremio's official metadata addon). It caches the results in `data/meta-cache.json`, so each title is only looked up once.
- Each genre you pick becomes its own catalog, and Stremio shows every catalog as its own row on the Board.
- An optional **My Library** catalog has a genre dropdown, so you can browse in Discover.
- Each row can be sorted by recently added, recently watched, title, year, or IMDb rating.

No dependencies are needed, just Node 18 or newer.

## Run it

```bash
npm start
```

Then open http://127.0.0.1:7000/configure.

1. Paste your auth key. The page explains how to get it: sign in at web.stremio.com, open the browser console, and run `JSON.parse(localStorage.getItem("profile")).auth.key`.
2. Click **Scan my library**. This finds the genres you actually have and picks your 12 biggest. The first scan of a large library can take up to a minute.
3. Choose your rows, the sort order and an optional prefix.
4. Copy the URL. In Stremio, go to **Add-ons**, paste the URL into the search box and install.

To change settings later, open the addon in Stremio and click **Configure**, then install the new URL.

**Tip:** Stremio shows rows in addon order. To get these rows near the top of the Board, reorder your addons (for example with the Stremio Addon Manager).

## Using it on other devices (TV, phone)

The server listens on `127.0.0.1`, so it only works for Stremio on the same computer. Other devices need it hosted somewhere they can reach over **HTTPS**, because Stremio only allows plain `http://` for localhost. Some options:

- Run it on a home server and expose it with a Cloudflare Tunnel or Tailscale Funnel.
- Deploy it to any Node host (Render, Railway, Fly.io, and so on) with `HOST=0.0.0.0`.

On a public host the `data/` cache is optional. It just makes cold starts faster.

## Privacy

Your auth key is stored **in the addon URL**. Anyone with that URL can read your library, so don't share it. If you host the addon publicly, the host's logs will also see URLs. If the key leaks, log out of Stremio everywhere to revoke it, then get a new one.

## Settings

| Env var | Default | |
|---|---|---|
| `PORT` | `7000` | |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to serve other devices |
| `META_CACHE_FILE` | `data/meta-cache.json` | Genre cache |

## Test

```bash
npm test
```

This runs the addon against a fake library, using the real Cinemeta for genres.
