# Sorcery

[sorcery.lol](https://sorcery.lol)

A static page in `public/` served by a Cloudflare Worker (`src/worker.js`). The
Worker also answers `POST /api/drunken-oracle`, which asks Workers AI for a
remark about the drink on screen.

## Development

```sh
npm ci
npm test          # Worker tests, no network and no Workers AI calls
npm run dev       # wrangler dev
```

`wrangler dev` runs the `AI` binding against your Cloudflare account, so every
"Rouse the Drunken Oracle" click while developing is a billed inference call.

## Links

- `/?drink=<id>` shows one drink (ids are in `public/data/*.json`).
- `/?tier=<tier>&mood=<mood>` divines a drink for that tier and mood.
- `/?random=true` picks a random tier and mood; `tier` or `mood` can pin one.

## The oracle endpoint

The request body is `{ "id": "<drink id>", "mood": "<mood>" }` (mood is
optional). The prompt is built from the drink data bundled into the Worker, so
no visitor text reaches the model. The Worker also:

- accepts only same-origin `POST` requests with a JSON body of at most 4 KB;
- keeps up to three remarks per drink and mood in the edge cache for a day
  (only the moods each drink is listed under, 130 pairs in all);
- limits each IP address (IPv6: each /64) to 10 uncached calls a minute per
  Cloudflare location (`ORACLE_LIMITER` in `wrangler.toml`), and all visitors
  together to 60 a minute per location (`ORACLE_BURST_LIMITER`);
- gives up on inference after 15 seconds.

`workers_dev = false` turns off the `*.workers.dev` URL, where the Cache API
does nothing. The `sorcery.lol` custom domain is attached in the Cloudflare
dashboard, not in `wrangler.toml`.

Spend caps, budget alerts and zone-wide WAF rate limiting rules are configured in
the Cloudflare dashboard, not in this repository.

Fonts are self-hosted from `public/fonts` under the SIL Open Font License 1.1.
`public/fonts/OFL.txt` has the copyright notices and the license. Cinzel
Decorative and IM FELL English have Reserved Font Names, so their subsets ship
renamed as Sorcery Display and Sorcery Old Style. Font files are cached for a
year as immutable, so a changed font goes in a new `public/fonts/vN/` folder.
