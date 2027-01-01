# NewsDiff

Monitor RSS feeds for article changes and display visual diffs. When a news article silently updates its headline or content, NewsDiff catches it, stores every version, and shows you exactly what changed.

Draws inspiration from [newsdiffs](https://github.com/danielsci/newsdiffs), [diffengine](https://github.com/edsu/diffengine), and [NYTdiff](https://github.com/j-e-d/NYTdiff) — rebuilt with modern tooling.

## Features

- Monitor any RSS/Atom/JSON Feed for article changes
- Automatic content extraction via [Defuddle](https://github.com/kepano/defuddle) with Readability fallback (no per-site parsers)
- Word-level diffs with inline highlighting
- Visual diff card images for social sharing + full-height diff image download
- ActivityPub bot (Fediverse/Mastodon-compatible) via [Botkit](https://botkit.fedify.dev) with threaded replies
- Bluesky syndication with image embeds, rich link cards, and threaded replies
- Internet Archive integration — each version archived to the Wayback Machine
- Atom output feeds: `/feed.xml` (all diffs), `/feed/{feedId}.xml` (per source), `/article/{id}/feed.xml` (per article)
- Web Share API on mobile, share dropdown on desktop
- "Boring" diff detection — hides a change only when the whole line that changed is a timestamp ("Updated 3:10 PM", "3 hours ago"), an engagement counter or a tiny punctuation tweak. A date or time inside a headline or sentence is always treated as a real edit; when in doubt, the diff is shown
- Page furniture is not an edit — a line that at least half of a feed's other recent articles also carry (promo links, "latest news" lists, alert banners), or that sits in a rail of link cards on its own page and that two other articles carry, is left out when judging a change
- A flip seen before is not news — when a page keeps switching between the same two states (two server variants, an A/B test), the same transition is shown twice, so a change, its revert and a repeat of the change all appear; from the third identical transition on it is hidden
- Diff pages show the change, not the article — unchanged stretches are folded with a paragraph of context, and a paragraph that differs only in its timestamp is shown unmarked
- A page with no article text (photo gallery, cartoon) is not tracked on the strength of its copyright footer alone
- Ticking timestamps in any language — a stamp the page marks with `<time datetime>` ("Vor 7 Minuten", "idag 12:59") is ignored while the moment it names is unchanged; a date that actually moves is always shown
- WebSub support — instant push updates from hubs, with polling as fallback
- Keeps watching after the feed moves on — articles are re-checked for 30 days after they are first seen, tapering from every 3 hours to every 3 days (`ARTICLE_RECHECK_DAYS`, `0` disables)
- Sitemap import — seed baseline versions for an entire site so future edits are detected
- Rate-limited syndication (configurable, default: 1 post per 5 minutes)
- Protected feed management, bot profile editor, and sitemap importer (OIDC on Cloudron or with your own provider, or an admin password)

## Tech Stack

| Component | Library |
|-----------|---------|
| Framework | SvelteKit (adapter-node) |
| Database | PostgreSQL + Drizzle ORM |
| Job Queue | BullMQ (Redis-backed) |
| Feed Parsing | rss-parser + JSON Feed |
| Content Extraction | Defuddle (primary) + @mozilla/readability (fallback) + JSDOM |
| Diffing | diff (jsdiff) — word-level |
| ActivityPub | @fedify/botkit |
| Bluesky | @atproto/api |
| Diff Images | satori + sharp (no browser needed) |
| Runtime | Node.js 22 |

## Deployment on Cloudron

NewsDiff is packaged as a [Cloudron](https://cloudron.io) app. It requires the following addons:

- **postgresql** — database
- **redis** — job queue
- **localstorage** — bot profile config and uploaded images
- **oidc** — protects `/feeds` and `/bot/profile` routes

### Build and install

```bash
# Build the Docker image
cloudron build

# Install on your Cloudron instance
cloudron install --image <your-registry>/com.newsdiff.app:<tag>

# Update an existing install
cloudron update --app <app-id> --image <your-registry>/com.newsdiff.app:<tag>
```

### Environment variables (injected by Cloudron addons)

| Variable | Source | Purpose |
|----------|--------|---------|
| `CLOUDRON_POSTGRESQL_URL` | postgresql addon | Database connection |
| `CLOUDRON_REDIS_URL` | redis addon | Job queue |
| `CLOUDRON_OIDC_ISSUER` | oidc addon | Auth provider URL |
| `CLOUDRON_OIDC_CLIENT_ID` | oidc addon | Auth client ID |
| `CLOUDRON_OIDC_CLIENT_SECRET` | oidc addon | Auth client secret |
| `CLOUDRON_APP_ORIGIN` | Cloudron runtime | Public URL of the app |
| `CLOUDRON_DATA_DIR` | Cloudron runtime | Persistent storage path |

These are mapped to the app's internal env vars in `start.sh`.

## Self-hosted (without Cloudron)

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
npm install
npm run migrate
npm run build
node build/index.js
```

The ActivityPub bot server runs on port 8001. An nginx reverse proxy routes ActivityPub paths to Botkit and everything else to SvelteKit on port 3000 — see [newsdiff-deploy](https://github.com/rmdes/newsdiff-deploy) for a ready-made Docker Compose stack with that nginx config.

### Maintenance scripts

Run inside the app container (or the project directory) with `node --import tsx/esm scripts/<name>.ts`:

- `recompute-boring.ts` — re-evaluates the "boring" flag of stored diffs with the current noise filter. Dry run by default; add `--apply` to write, `--from-id=N` to start at a diff id. It never posts anything.
- `reextract.ts` — after a change to the extractor, re-reads the articles a feed still watches and records text that now reads differently as a hidden diff, so it is neither shown as an edit nor posted. Pause the feed first (`--feed=N`, dry run by default, `--apply` to write).
- `delete-all-posts.ts` — deletes all bot posts, diffs and queued syndication jobs.

### Admin access

`/feeds` (including the sitemap importer) and `/bot/profile` are admin pages. Everything else is public. There are three ways to protect them; with none configured **the admin pages are disabled** (they answer 403) rather than left open.

| | Set | Who gets in |
|---|---|---|
| **Cloudron** | nothing: the oidc addon provides it | Whoever Cloudron lets into the app |
| **Your own sign-in provider** (OpenID Connect) | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_ALLOWED_EMAILS` | The addresses you list |
| **One shared password** | `ADMIN_PASSWORD` | Anyone who has it (HTTP Basic auth, any username) |

**Your own provider.** Works with any OpenID Connect provider (Authentik, Keycloak, Pocket ID, Google, ...). Register NewsDiff there as a confidential web client with the redirect address `<ORIGIN>/auth/callback`, and set the three `OIDC_*` values it gives you. A provider signs in anyone who has an account with it, so **nobody is an admin until you name them**: `OIDC_ALLOWED_EMAILS=ana@example.org,ben@example.org` (an address the provider marks as unverified is refused; one it says nothing about is accepted, so do not list addresses for a provider that lets its users set any address they like without checking it). Set it to `*` only when the provider itself already limits who can reach this app. Removing an address takes effect at the next restart, whatever session that person has. A signed-in admin sees a Sign out button in the header; sessions last 7 days. When OIDC is configured `ADMIN_PASSWORD` is ignored.

**Shared password.** Set `ADMIN_PASSWORD` and log in with any username and that password. Serve the app over HTTPS so it is not sent in clear text. A browser keeps sending it until it is closed: there is no sign-out.

Wrong passwords are throttled per client address (10 a minute; once exceeded, even the right password is refused until the minute is up). Behind a reverse proxy the app only sees the proxy's address unless you set `ADDRESS_HEADER=X-Forwarded-For` and `XFF_DEPTH` (the number of trusted proxies in front of the app); without them all visitors share one bucket, so someone guessing passwords can lock you out for as long as they keep trying.

## Development

```bash
npm install
npm run dev     # SvelteKit dev server on :5173
npm test        # Vitest unit tests
npm run migrate # Run DB migrations
```

### Test coverage

390 tests across 17 test files covering all core services:

| Module | Tests | What's covered |
|--------|-------|----------------|
| `differ` | 202 | Word-level diffing, boring detection (timestamps vs real numeric edits), title noise, live-blog appends |
| `extractor` | 34 | Content extraction (microformats2/Defuddle/Readability), live-blog detection, feed-listing rejection |
| `websub` | 21 | Subscription params, push signature verification, lease renewal |
| `auth` | 25 | Session cookies, HMAC signing, tampering, expiry, OIDC (Cloudron or own provider, allowed addresses) and admin-password access |
| `feed-parser` | 10 | RSS, Atom, JSON Feed parsing, hub discovery (WebSub) |
| `atom-builder` | 7 | XML generation, escaping, self links |
| `bluesky` | 5 | Post construction, config check, character limits |
| `schema` | 5 | Database schema validation |
| `thread` | 6 | Reply/root selection for social threads |
| `rate-limit` | 6 | Allow/block/reset/key isolation |
| `card-generator` | 6 | Diff card image generation, alt text, room for both sides of a replaced paragraph |
| `recheck` | 4 | Off-feed re-check window parsing and catch-up threshold |
| `furniture` | 16 | Page furniture shared across a feed's articles is not an edit |
| `time-marks` | 22 | A stamp the page marks with `<time datetime>` is noise only while its moment is unchanged |
| `startup` | 4 | Every active feed's polling schedule is registered, even when one fails; a feed that stopped being polled is flagged |
| `sitemap` | 11 | Sitemap and sitemap index parsing, page dates, grouping pages by the shape of their address |
| `live-entries` | 6 | The entries a live blog declares on its page |

Workers (feed-poller, syndicator) and the AP bot require Redis/Postgres connections and are covered by integration testing against the live deployment.

### Testing against real outlets

`npm run corpus:collect` saves recent article pages from about 60 news outlets worldwide to a local, git-ignored folder; run it again later and `npm run corpus:replay` shows which articles changed and whether NewsDiff would show or hide each change. Use it before and after touching the extractor or the noise filters. See [scripts/corpus/README.md](scripts/corpus/README.md).

## Architecture

```
RSS feeds
  └─ feed-poller (BullMQ)
       └─ readability extraction
       └─ word-level diff
       └─ PostgreSQL
            └─ syndicator (BullMQ)
                 ├─ Bluesky (atproto)
                 └─ ActivityPub (Botkit/Fedify)

SvelteKit (:3000) ─┐
                    ├─ nginx (:8000, public)
Botkit (:8001) ────┘
```

### Live blogs

A page is treated as a live blog when it declares itself one (`LiveBlogPosting` metadata) or has a `/live/` path. Such a page is recorded at most every 30 minutes, and what is shown as an edit is what changed in entries already published:

- New entries, and timers ticking on older ones, are growth: recorded, not shown, not posted.
- A published entry reworded, extended, cut or removed is an edit.
- A live blog shows its latest entries only. When the oldest move to an older page, the text cannot tell that from a removal, so it is shown as one. Each version keeps the list of entries the page declares (`liveBlogUpdate` in its metadata), so that such a change can be told apart later.

### Sitemap import

To detect edits on articles published before NewsDiff was set up, import a sitemap to seed baseline versions:

1. Go to `/feeds` → "Import from sitemap"
2. Enter your sitemap URL (e.g., `https://example.com/sitemap.xml`; a sitemap index and `.xml.gz` files work too) and select the feed to associate articles with
3. Optionally give a date: only pages dated on or after it are kept. The date is the one in the address (`/2026/08/15/`), else the one the sitemap gives (`lastmod`)
4. Click "Read sitemap". Nothing is imported yet: the pages are listed by kind, grouped by the shape of their address (`/notes/N/N/N/*`, `/blog/page/*`, `/*`), with counts and examples
5. Tick the kinds that are articles and click "Import"

A sitemap lists every page of a site: archive and index pages, the front page and static pages as well as articles. NewsDiff does not guess which is which. The kinds the feed itself lists are ticked to start with; the rest is your choice. Do not tick pages that change whenever the site is rebuilt (archives, indexes, statistics): each rebuild would be recorded as an edit.

The import stores version 1 for each page without creating any diffs or social posts. An imported page is a baseline, not news: it is re-checked according to its own date, so a page older than the re-check window (30 days), or with no known date, is compared again only when a feed lists it.

### WebSub

Feeds that advertise a [WebSub](https://www.w3.org/TR/websub/) hub are automatically subscribed for instant push updates. The hub pushes updated feed content to NewsDiff when the source changes, so diffs appear within seconds rather than waiting for the next poll. Polling continues as a fallback for all feeds.

nginx routes ActivityPub paths (`/.well-known/webfinger`, `/users/`, `/ap/`, `/nodeinfo/`) to Botkit; everything else goes to SvelteKit.

## ActivityPub Bot

The bot exposes a Fediverse actor at `@<BOT_USERNAME>@<your-domain>`. Configure the profile at `/bot/profile` (login required). Users can follow the bot from any ActivityPub client (Mastodon, Misskey, etc.) to receive diffs in their feed.

## Credits

- [newsdiffs](https://github.com/danielsci/newsdiffs) — full body diffing, web UI, boring-version filtering
- [diffengine](https://github.com/edsu/diffengine) — feed-agnostic design, readability extraction
- [NYTdiff](https://github.com/j-e-d/NYTdiff) — visual diff images, Bluesky support
- [Botkit](https://botkit.fedify.dev) — ActivityPub bot framework
- [Fedify](https://fedify.dev) — ActivityPub federation library

## License

MIT
