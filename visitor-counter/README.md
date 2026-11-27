# visitor-counter

Cloudflare Worker that counts **unique visitors** to 4ever.ai.id: 1 IP = 1 visitor, all-time and per day (WIB). The numbers appear live on the homepage, appended to the `2303 lagu · 17 game · 28 tools …` line, and in the footer of every page (via `assets/visitor-counter.js`, which `assets/ed-footer.js` loads).

## How it works
- Each page sends `POST /hit` once a day per browser. The browser marker is set only when the Worker answers OK. After that the page uses `GET /stats`, refreshed every 60 seconds while the tab is open.
- The Worker reads the IP from the `CF-Connecting-IP` header and computes `sha256(IP_SALT + "|" + IP)`. **The raw IP is never stored.**
- The hashes and the counts live in a single **Durable Object** (`VisitorCounter`, SQLite-backed):

  | Key | Contents |
  |---|---|
  | `ip:<hash>` | has visited before (permanent) |
  | `d:<YYYY-MM-DD>:<hash>` | has visited on that day (days older than yesterday are deleted once the date moves forward) |
  | `total` | unique visitors all-time |
  | `today:<YYYY-MM-DD>` | unique visitors that day (today and yesterday are kept) |

  Each marker and its counter increment are written in one atomic `put`, and the Durable Object handles one request at a time. Counts are never lost or double-counted, even when many visitors arrive at once.
- `GET /stats` is cached for 30 seconds in each Cloudflare location, so polling doesn't hit the Durable Object on every request.
- **Bot filter:** requests with an empty User-Agent, or one matching bot/crawler/preview/curl/python and similar, are not counted.
- **Origin filter:** `POST /hit` is accepted only from the origins in `ALLOWED_ORIGINS`.

## Why a Durable Object, not KV
KV is eventually consistent (reads are cached per location for up to about 60 s) and has no atomic increment. A "read the count, add 1, write" counter in KV can lose completed increments. It can also write the marker but miss the increment, so that visitor never gets counted. A Durable Object has neither problem, and it is free on the Workers Free plan.

## Deploy (wrangler)
```bash
cd visitor-counter
npx wrangler login
npx wrangler secret put IP_SALT     # a long random string, e.g. the output of: openssl rand -hex 32
npx wrangler deploy                 # creates the Durable Object automatically (migration v1)
```
The deploy URL is `https://visitor-counter.<subdomain>.workers.dev`. The pages call `https://visitor-counter.instayul01.workers.dev`. If your subdomain or Worker name is different, change the `API` constant in `assets/visitor-counter.js`.

Via the dashboard / `cf.py`, upload `worker.js` (module format), then:
- add a Durable Object binding `COUNTER` → class `VisitorCounter` (SQLite);
- add the secret `IP_SALT`;
- add the var `ALLOWED_ORIGINS` = `https://4ever.ai.id,https://www.4ever.ai.id`.

Check after deploy:
```bash
curl https://visitor-counter.instayul01.workers.dev/stats      # {"total":0,"today":0}
```

## Limits
- **Shared IP:** visitors behind one public IP (one office/boarding-house WiFi, a mobile carrier's NAT) count as one, following the "1 IP = 1 visitor" rule.
- **Spoofed requests:** `Origin` and `User-Agent` can be faked by a non-browser script. Each fake IP still counts only once, but someone with many IPs can inflate the number. Blocking that fully needs a challenge such as Cloudflare Turnstile.
- **Free-plan quota:** Durable Objects on the free plan allow 100,000 requests/day. That is far more than this site's traffic, since each browser sends at most one `/hit` per day and `/stats` is cached.
- **If the Worker is down or not deployed yet:** no numbers are shown at all. There is no broken text and no console error.
