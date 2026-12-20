# stremio-plugins

Stremio addons served from one small server (Node, or a free Cloudflare Worker): **Library Toolbox**, a bundle of library tools with one install link, and **Recommendations**, a separate addon that can sit at the top of your addon list.

## Library Toolbox

- **Library by Genre** shows your Stremio library as genre rows on the Board, the same way the home screen groups popular titles. For example: "Sci-Fi – Movie", "Comedy – Series", "Horror – Movie".
- **Smart rows** builds rows from your library and what you've watched: Not watched yet, Top rated (not watched yet), Today's picks, Recently added, Worth a rewatch, and a By decade browser in Discover.
- **Recommendations** is a separate addon from the same server, with its own install link. It shows a row of titles not yet in your library, recommended by TMDB for what you've watched most recently. Because it's separate, you can move it to the top of your addon list, above other addons. It needs a free TMDB API key on the server.
- **Addon order** reorders the addons on your Stremio account. That order controls the order of rows on the Board and of catalogs in Discover.

More tools can be added as modules (see [Adding a module](#adding-a-module)).

## Library by Genre: how it works

- Stremio stores your library in your account. This addon reads it with your **auth key**.
- Library items don't include genres, so the addon looks up each title on Cinemeta (Stremio's official metadata addon). It caches the results, so each title is only looked up once.
- Each genre you pick becomes its own catalog, and Stremio shows every catalog as its own row on the Board.
- An optional **My Library** catalog has a genre dropdown, so you can browse in Discover.
- Each row can be sorted by recently added, recently watched, title, year, or IMDb rating.

## Smart rows

| Row | What's in it |
|---|---|
| Not watched yet | Titles you haven't started, newest additions first |
| Top rated, not watched yet | Titles you haven't started, highest IMDb rating first |
| Today's picks | 20 titles you haven't started, reshuffled every day (UTC) |
| Recently added | Your whole library, newest additions first |
| Worth a rewatch | Titles you've finished, rated 7.5+ on IMDb, not watched for over a year |
| By decade | A Discover menu (2020s … 1950s, Older), not a row on the Board |

"Started" means Stremio recorded any playback; "finished" means watched to the end or marked as watched. Choose rows on the **Smart rows** tab. On the Board, each type shows My Library first, then the smart rows, then your genre rows. Install URLs from before smart rows existed get the first three rows and By decade when reinstalled.

## Recommendations (separate addon)

Stremio shows each addon's rows together, in addon order, so a row can't sit above another addon's rows while it's part of the toolbox. That's why Recommendations is served as its own addon, at `/<config>/recs/manifest.json`. It shares the toolbox's server, cache, access code and settings page. Install it from the **Recommendations** tab, then move it to the top on the **Addon order** tab.

The starting points are your 5 most recently watched titles: films you've finished and series you've started. If you haven't watched enough yet, recent additions fill the gap. The addon asks TMDB what it recommends for each one and converts the results to IMDb ids, so stream addons work with them. Titles recommended for more than one of your starting points come first. Anything already in your library is left out. There's one row per type, with up to 40 titles.

Lookups are cached: recommendations for 30 days, and id lookups for 180 days. Each request stays within the Workers free plan's limit of 50 outgoing fetches. On a cold cache the row fills in over a few loads, and **Scan my library** on the settings page gets it ready in advance.

### Turning it on (free TMDB key)

1. Create a free account at [themoviedb.org](https://www.themoviedb.org/signup), then request an API key under **Settings → API**. Personal, non-commercial use is free.
2. Give the key to your Worker. Either the "API Key" or the "API Read Access Token" works:
   ```bash
   npx wrangler secret put TMDB_API_KEY
   ```
3. Reload the settings page, open the **Recommendations** tab, click **Get recommendations ready**, and install the Recommendations addon from there.

For the local Node server, set the `TMDB_API_KEY` environment variable instead. Without a key the row is simply hidden.

This product uses the TMDB API but is not endorsed or certified by TMDB.

## Addon order

On the settings page, open the **Addon order** tab, click **Load my addons**, then drag (or use the arrows) and click **Save order**. The change is saved to your Stremio account straight away, on every device, and nothing needs reinstalling. **Undo last save** puts the previous order back.

Saving can only reorder. The server re-reads your current addon list and refuses the save if the new order isn't exactly the same addons. So it can't add, remove or change an addon. It also won't overwrite a list that changed somewhere else after you loaded it.

## Running it

It runs in two ways from the same code:

- **On Cloudflare Workers** (free, always on, works on every device). The genre cache is stored in a D1 database.
- **Locally with Node 18+** (no dependencies). The genre cache is stored in `data/meta-cache.json`.

## Deploy to Cloudflare Workers (free)

```bash
npm install
npx wrangler login
npm run deploy
```

The first deploy creates the Worker and its D1 database. Wrangler then prints your address, e.g. `https://stremio-library-genres.<your-subdomain>.workers.dev`. Open `/configure` on that address to set up the addon.

On the free plan, each request may make only 50 outgoing fetches. The addon therefore looks up genres in batches of up to about 40 titles per request. The settings page's **Scan my library** button keeps going until every title is done, so scan before installing. Titles added later are looked up a batch at a time when Stremio loads your rows.

To see live logs, run `npx wrangler tail`.

### Keep your copy private (access code)

Anyone who finds your Worker's address could use it, and every request counts toward the free plan's daily limits. Set an access code so only people you give it to can:

```bash
npx wrangler secret put ACCESS_CODE
```

Wrangler asks for the code, so it never appears in your shell history. The settings page then shows an **Access code** box, and the code is saved in your install URL. Requests without it are refused before they reach Stremio, Cinemeta or the database. After setting or changing the code, reinstall the addon from the settings page. To remove it, run `npx wrangler secret delete ACCESS_CODE`.

Refused requests still count toward the 100,000 requests a day, but they cost almost nothing to handle. On the free plan, going over a limit never costs money. The addon just stops working until midnight UTC.

If other people want to use the toolbox, they can deploy their own copy to their own free Cloudflare account. Their use then never counts against yours.

## Run it locally

```bash
npm start
```

Then open http://127.0.0.1:7002/configure. This only works for Stremio on the same computer, because Stremio only allows plain `http://` for local addresses.

## Set it up

1. Paste your auth key. The page explains how to get it: sign in at web.stremio.com, open the browser console, and run `JSON.parse(localStorage.getItem("profile")).auth.key`.
2. Click **Scan my library**. This finds the genres you actually have and picks your 12 biggest.
3. Choose your rows, the sort order and an optional prefix.
4. Click **Install**, or copy the URL and paste it into the search box on Stremio's **Add-ons** page.

To change settings later, open the addon in Stremio and click **Configure**, then install the new URL.

**Tip:** Stremio shows rows in addon order. To move these rows (or the My Library catalog) up, use the **Addon order** tab.

Addons can't change Stremio's own Library tab. Your genres show up on the Board and in Discover (choose **My Library**, then pick a genre).

## Adding a module

A module is a file in `src/modules/` that exports any of the following:

| Export | What it's for |
|---|---|
| `id` | Short name. Its settings and settings-page data are stored under this key. |
| `parseConfig(raw)` | Reads its settings from the config in the install URL. |
| `catalogs(cfg)` | Catalogs it adds to the manifest. Give each a `rank` (0 My Library, 1 smart rows, 2 genre rows) to set its place within its type. |
| `addon` | Optional. Serve the module as a separate addon instead of in the toolbox: a key of `ADDONS` in [src/bundle.js](src/bundle.js), served under `/<config>/<key>/`. |
| `ownsCatalog(id)`, `getCatalog(cfg, type, id, extra)` | Serves those catalogs. |
| `routes` | `{ 'POST /api/...': (body, { origin }) => result }` for its part of the settings page. `body.authKey` is always present. |
| `boot` | Data its part of the settings page needs. |

List it in `MODULES` in [src/bundle.js](src/bundle.js), then add a tab for it in [public/configure.html](public/configure.html). See [src/modules/genres.js](src/modules/genres.js) or [src/modules/smart.js](src/modules/smart.js) for modules that add catalogs, and [src/modules/addon-order.js](src/modules/addon-order.js) for one that only uses the settings page.

## Privacy

Your auth key is stored **in the addon URL**. Anyone with that URL can read your library, so don't share it. If the key leaks, log out of Stremio everywhere to revoke it, then get a new one.

The addon's own log lines hide that part of the URL. On Cloudflare, the automatic per-request logs and traces, which would record the full URL, are turned off in `wrangler.jsonc`.

## Settings (local Node server)

| Env var | Default | |
|---|---|---|
| `PORT` | `7002` | 7000 is avoided because macOS AirPlay uses it |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to serve other devices |
| `META_CACHE_FILE` | `data/meta-cache.json` | Genre cache |
| `ACCESS_CODE` | none | If set, requests must carry this code |
| `TMDB_API_KEY` | none | Turns on "Recommended for you" |

## Test

```bash
npm test
npm run test:worker
```

These run the addon against a fake Stremio account (library and addon list) and a fake TMDB, using the real Cinemeta for genres. They also check that the addon order tool refuses saves that would add, remove or overwrite addons. `test:worker` runs the Cloudflare version under `wrangler dev` with a local D1 database, and checks that large libraries are looked up in batches.
