# Simkl MCP for Cloudflare Workers

[![Buy Me a Coffee](https://img.shields.io/badge/Buy_Me_a_Coffee-Support_this_project-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=000000)](https://buymeacoffee.com/vitorhugo1207)

Support for this independent project is entirely optional.

An independently maintained [Model Context Protocol (MCP)](https://modelcontextprotocol.io/docs/getting-started/intro) server for [Simkl](https://simkl.com), built with **TypeScript, Bun, and Cloudflare Workers**. Search, discover, and track movies, TV shows, and anime from MCP-compatible clients.

> [!IMPORTANT]
> **Unofficial, independent community project.** This MCP server is developed, hosted, and maintained by [@hugoalves-dev](https://github.com/hugoalves-dev), **not by Simkl**. There is **no official affiliation, partnership, sponsorship, endorsement, or support from Simkl**. Originally based on [srevinsaju/simkl-mcp](https://github.com/srevinsaju/simkl-mcp), this repository is maintained separately, with its own technical direction, releases, and roadmap. It is **not an upstream mirror** or an official continuation of the original project, and is not endorsed by its original maintainer.

## Public MCP server

**Public endpoint operated by this project's independent maintainer (not Simkl):**

- **Streamable HTTP (recommended):** https://mcp-simkl.hugojava.dev/mcp
- **Legacy SSE:** https://mcp-simkl.hugojava.dev/sse
- **Landing page and capability catalog:** https://mcp-simkl.hugojava.dev/
- **Health check:** https://mcp-simkl.hugojava.dev/health

Point a compatible MCP client at the `/mcp` URL and complete Simkl OAuth authorization. This deployment is operated by [@hugoalves-dev](https://github.com/hugoalves-dev); **it is not an official Simkl-hosted or Simkl-endorsed integration**.

```json
{
  "mcpServers": {
    "simkl": {
      "transport": "streamable-http",
      "url": "https://mcp-simkl.hugojava.dev/mcp"
    }
  }
}
```

## MCP Apps in action

Interactive Simkl workflows inside ChatGPT.

### [Trending anime on Simkl](https://simkl.com/anime/best-anime/most-watched/)

![Trending anime on Simkl](static/screenshots/trending-anime.webp)

### Personalized recommendations

![Personalized recommendations](static/screenshots/personalized-recommendations.webp)

### Watchlist tracking

![Successful watchlist update with sample data](static/screenshots/watchlist-tracking-demo.webp)

### Viewing statistics

![Viewing statistics](static/screenshots/viewing-statistics.webp)

## Highlights

- **Cloudflare-native runtime:** serverless Worker with KV-backed OAuth state and SQLite-backed Durable Objects for MCP sessions and per-user library storage.
- **MCP connectivity:** Streamable HTTP (`/mcp`) with a legacy SSE (`/sse`) endpoint for clients that still need it.
- **Simkl authentication:** OAuth authorization and access-token refresh, with per-user authentication for private data.
- **Tracking and discovery:** search, watchlists, ratings, scrobbling, rewatches, title details, episodes, and genre-based discovery.
- **Efficient reads:** lazy incremental library synchronization and public API response caching to reduce unnecessary Simkl requests.
- **Repeatable development:** OpenAPI-based tool generation, automated tests, typechecking, and GitHub Actions deployment.

## Project direction

This project prioritizes a **TypeScript/Bun implementation deployed on Cloudflare Workers**, rather than requiring a separately operated server or Kubernetes cluster. It is developed independently of the original repository; upstream features, architectural changes, and release schedules are not automatically inherited.

For issues and contributions specific to this implementation, use this repository's [issues](https://github.com/hugoalves-dev/simkl-mcp-cloudflare-workers/issues) and [pull requests](https://github.com/hugoalves-dev/simkl-mcp-cloudflare-workers/pulls).

## Why Cloudflare Workers?

This community MCP server runs on **Cloudflare Workers** to minimize hosting cost and operational overhead. A managed, request-driven runtime avoids keeping a VPS or container cluster running for an HTTP integration.

- **Low maintenance:** Cloudflare handles the runtime, public routing, and edge TLS; no OS updates, container orchestration, or always-on server to manage.
- **Cost-conscious:** a generous free tier for modest workloads, with usage-based costs when quotas are exceeded. Actual costs depend on request volume, CPU, KV, Durable Objects, storage and plan limits; free hosting is not guaranteed.
- **Durable state:** SQLite-backed **Durable Objects** persist per-user Simkl library snapshots and MCP sessions; **Workers KV** supports short-lived OAuth state.
- **Fewer Simkl API calls:** **Workers Cache API** caches eligible public catalog responses, while incremental per-account sync avoids needless full-library refreshes.
- **Easy releases:** TypeScript/Bun, Wrangler, tests and GitHub Actions produce reproducible deployments.

**Trade-offs:** these services create Cloudflare vendor lock-in and platform-specific limits. Cache API entries are local to each data center, not a globally consistent shared store. Usage can become billable at scale. This is an intentional trade-off against the ongoing cost and maintenance of running dedicated infrastructure.

## Setup
- Create a Simkl OAuth app and grab `SIMKL_CLIENT_ID` and `SIMKL_CLIENT_SECRET` (redirect URI must match `.../oauth/callback`).
- Add a `.dev.vars` (or Wrangler secrets) with:
  ```bash
  SIMKL_CLIENT_ID=your_client_id
  SIMKL_CLIENT_SECRET=your_client_secret
  OAUTH_REDIRECT_URI=http://localhost:8787/oauth/callback
  ```
- Install deps: `bun install`

## Local (Streamable HTTP)
Run the worker with Wrangler and point your MCP client at the Streamable HTTP endpoint.
```bash
bun run dev
```
Add to `claude_desktop_config.json` (or equivalent):
```json
{
  "mcpServers": {
    "simkl": {
      "transport": "streamable-http",
      "url": "http://localhost:8787/mcp"
    }
  }
}
```
For local development, use `http://localhost:8787/mcp`; for this public deployment, use `https://mcp-simkl.hugojava.dev/mcp`. For your own deployment, substitute your Worker hostname. On first connect, you’ll be redirected to Simkl to approve access, then returned to the configured OAuth callback.

The `/sse` endpoint remains available for MCP clients that require the legacy SSE transport. Prefer `/mcp` for new connections.

## Deploy (Cloudflare Workers)
```bash
wrangler secret put SIMKL_CLIENT_ID
wrangler secret put SIMKL_CLIENT_SECRET
wrangler secret put OAUTH_REDIRECT_URI # must match your registered Simkl OAuth callback
bun run deploy            # staging
bun run deploy:production # optional
```
Configure remote MCP clients to use `https://mcp-simkl.hugojava.dev/mcp` for this public deployment (Claude: Settings → Connectors → Add Server). For self-hosted deployments, substitute your own hostname. Use `/sse` only for clients that still require legacy SSE.

The public domain is provisioned as a **Workers Custom Domain** and declared in `wrangler.toml`; Cloudflare manages its proxied DNS record and TLS certificate. **OAuth requires a matching Simkl-registered callback:** register `https://<your-host>/oauth/callback` in your Simkl app and set `OAUTH_REDIRECT_URI` accordingly for your own deployment. The public deployment's callback is stored as a Cloudflare secret. Its value and the callback authorized in the Simkl app must be verified before changing it; attaching a domain alone does not migrate OAuth credentials.

### GitHub Actions deployment

The `CI and Deploy` workflow runs separate jobs in order:
Install → Codegen → Typecheck → Test → Deploy. Generated bindings are uploaded once
and downloaded by the later jobs. Tests include the Worker RPC/persistence fixture.
Pull requests run validation; successful pushes to `main` deploy the `simkl-mcp`
Worker from `wrangler.toml`. A manual run on `main` can retry deployment.

Both the `CI and Deploy` and `Code generation` workflows skip push/PR events
when **all changed files are documentation-only**: Markdown (`**/*.md`),
`docs/**`, `.simkl-doc-watch/**`, `.github/ISSUE_TEMPLATE/**`, or `LICENSE`.
Source code, runtime/configuration files, workflow YAML, and mixed changes still
trigger the workflows. Manual deployment and the scheduled Simkl API documentation
watch remain available.

Set the repository Actions secrets `CLOUDFLARE_API_TOKEN` (with permission to deploy
this Worker and its configured bindings) and `CLOUDFLARE_ACCOUNT_ID`. Existing
Worker secrets such as `SIMKL_CLIENT_SECRET` remain configured in Cloudflare;
the workflow does not replace them. Deployments are serialized and are not
cancelled when another deployment is queued. Within the deployment lock, runs whose
commit no longer matches `main` skip deployment, including retries of old runs.

## Tools
- **Search**: `simkl_search_by_text`, `simkl_search_by_id`
- **Scrobble**: `simkl_start_watching`, `simkl_pause_watching`, `simkl_stop_watching`
- **Sync/tracking**: `simkl_add_to_watchlist`, `simkl_mark_watched`, `simkl_remove_from_history`, `simkl_edit_watch_dates`, `simkl_edit_memos`, `simkl_add_rating`, `simkl_get_watchlist`
- **Discovery**: `simkl_get_trending_by_genre`, `simkl_get_trending_shows`, `simkl_get_trending_movies`, `simkl_get_trending_anime`, `simkl_get_best_shows`, `simkl_get_best_anime`, `simkl_get_show_by_id`, `simkl_get_movie_by_id`, `simkl_get_anime_by_id`, `simkl_get_show_episodes`, `simkl_get_anime_episodes`, `simkl_get_shows_by_genre`, `simkl_get_movies_by_genre`, `simkl_get_anime_by_genre`, `simkl_get_airing_shows`, `simkl_get_airing_anime`

Calendar airing tools (`simkl_get_airing_shows` and `simkl_get_airing_anime`) accept `date: today | tomorrow | DD-MM-YYYY` and optional `timeZone` (IANA, for example `America/Sao_Paulo`). **Default: UTC** for backwards compatibility. Results are filtered by the requested **local calendar day**, respecting daylight saving time. Returned airing timestamps remain in UTC (`Z`). Explicit dates must fall within Simkl's monthly archives, July 2024 through the current month + 3; other dates are rejected locally. Anime movies and other releases without an `episode` are shown as releases, specials (`season: 0`) as `special ep N`, and sparse or older archive records remain readable.

- **User**: `simkl_get_user_stats`, `simkl_my_stats`
- **Rewatches**: `simkl_start_rewatch`, `simkl_update_rewatch`, `simkl_delete_rewatch`, `simkl_get_rewatches`, and `simkl_stop_watching` with optional explicit rewatch intent
- **Custom Lists** (beta, PRO/VIP): `simkl_get_user_custom_lists`, `simkl_get_custom_list`, `simkl_create_custom_list`, `simkl_update_custom_list`, `simkl_delete_custom_list`, `simkl_add_custom_list_items`, `simkl_remove_custom_list_items`, `simkl_add_favorites`, `simkl_remove_favorites`
- **Resources**: `watchlist/{type}/{status}`, `trending/{type}/{interval}`

Under AUTH V2, search, best, live genre, user stats, Custom Lists and all writes need the user's access token; without one these tools fail locally with a clear message and send nothing. Title details, episode lists, `/redirect` ID lookups and `data.simkl.in` files (trending, calendar) stay public and never send a token.

### Change watchlist status or record history

For a status-only change, call `simkl_add_to_watchlist` once with the known Simkl
or external ID. Put `to` on each item under `body.movies`, `body.shows`, or
`body.anime`. An anime status update can use these arguments.

```json
{"body":{"anime":[{"ids":{"simkl":38243},"to":"plantowatch"}]}}
```

Use `simkl_mark_watched` to record a watch event. Simkl also updates the
watchlist as part of that call. Reuse known IDs and episode coordinates so the
update can proceed directly. Report the applied changes, any unmatched items,
and the status Simkl returned. Verify ambiguous outcomes before retrying.

### Find recently watched titles

Use `simkl_get_watchlist` to find recent watches across statuses in your cached library.

```json
{"type":"anime","sort_by":"last_watched_at","watched_only":true,"limit":10}
```

Add `"status":"completed"` to narrow the results to completed titles. The last watch date describes title-level activity and can differ from the date the title was completed. `watched_since` accepts an ISO 8601 date-time with a timezone and includes watches at the cutoff. `watched_only` keeps titles with recorded viewing activity, including unknown-date watches when there is no cutoff.

You can also sort by `added_to_watchlist_at` or `user_rated_at`. Set `sort_order` to `asc` for oldest first or omit it for newest first. Unknown dates sort last in either direction, with ties ordered by media type and Simkl ID. Filters and sorting run before pagination. Omitting `sort_by` preserves the default library order.

Structured items include the three timestamps, with `null` for unavailable dates, and `last_watched` for episodic titles. Simkl's “Very long time ago” placeholder is returned as a null watch timestamp with `last_watched_at_unknown: true`. Compact text displays available dates and labels the placeholder “Very long time ago”. The query uses canonical title-level activity. Separate rewatch sessions and episode-level history are outside its coverage. Sorting and filtering use the existing per-account cache and make no additional Simkl API requests.

### Edit library dates and memos

Both tools require a Simkl AUTH V2 token with `media:write`. Each accepts a batch under `movies`, `shows` and `anime`. Use each title's canonical Simkl ID where available.

- `simkl_edit_watch_dates` changes `added_at`, a completed movie's `watched_at`, or the dates of recorded episodes. Use `rewatch_id` for an existing PRO/VIP session the user selected. Simkl applies its two-day gap rule and caps future dates at the current time.
- `simkl_edit_memos` accepts a string to preserve memo privacy, an object with `text` and `is_private` to set it explicitly, or an empty string to clear the memo. New memos default to public. Simkl trims text and strips HTML tags and emoji. Supply at most 140 characters, five line breaks and two consecutive line breaks.
- `simkl_get_watchlist` with `"memos": "yes"` includes text and privacy. `{}` means Simkl returned no memo. `unavailable` means the cache has yet to fetch the field for that item.

Example arguments for `simkl_edit_watch_dates`:

```json
{"movies":[{"ids":{"simkl":123},"watched_at":"2026-10-03T20:00:00-03:00"}],"anime":[{"ids":{"simkl":456},"use_tvdb_anime_seasons":true,"seasons":[{"number":1,"episodes":[{"number":2,"watched_at":"2026-10-04T01:00:00Z"}]}]}]}
```

Example arguments for `simkl_edit_memos`:

```json
{"movies":[{"ids":{"simkl":123},"memo":{"text":"Watch again with subtitles","is_private":true}}],"shows":[{"ids":{"simkl":789},"memo":""}]}
```

Read `updated`, `not_found` and `errors` independently. One item can appear among both successful edits and refusals. When `cache_reconciliation` is `pending`, Simkl confirmed the edit and the cache will retry reconciliation on a subsequent library read.

### ID lookups (`simkl_search_by_id`)

Simkl blocks a client from **the entire API** once it sends more than 1,000–10,000 `/redirect` requests a day, so ID lookups are for the occasional title only. **Catalog imports and bulk ID mapping are unsupported.** To scrobble, mark watched, rate or add to a list, pass the IMDB/TMDB/TVDB/MAL IDs you already have to the write tools directly; Simkl matches them without a Simkl ID.

- A `simkl` ID with `type` `movie`, `tv` or `anime` fetches the detail record directly, without `/redirect`.
- Successful resolutions are cached in the `SimklIdResolutionGuard` Durable Object (public catalog data only, separate from per-user library storage) for `SIMKL_ID_CACHE_TTL_SECONDS` (default 30 days). Unresolved lookups are not cached.
- Every upstream `/redirect` attempt, retries included, reserves one unit of a shared, application-wide budget of `SIMKL_REDIRECT_DAILY_BUDGET` (default 500, clamped to 999) over a rolling 24-hour window. Once spent, new lookups fail with a non-retryable `SIMKL_ID_RESOLUTION_BUDGET_EXHAUSTED` error; cached lookups keep working. There is no `/search/id` fallback.
- The budget is per Worker deployment. Deployments that share one Simkl `client_id` (e.g. staging and production) each get their own counter, so split the budget between them or use separate client IDs.

### Catalog metadata and account preferences

Title details include Simkl's `users_stats` when available. Counts can be null, movie details omit the Watching and On Hold buckets, and Simkl can cache counts for up to two days. TV and anime details also preserve `status_additional` alongside `status`. Detail records and nested related titles keep the nullable `logo` fragment. A usable fragment produces a direct `simkl.in` AVIF URL, also linked in trending and calendar results when present.

The authenticated catalog and history tools reuse the account settings cache. Settings are read with `GET /users/settings` and upgraded on demand for older entries, and refreshed when `/sync/activities` reports a changed `settings.all`. Default mixed discovery, title suggestions, and watchlist searches respect `hide_anime`. Anime results use the preferred display title when the response contains that language. Catalog responses apply spoiler preferences against the fresh per-account library snapshot. If the snapshot cannot establish progress, the configured episode fields and ratings stay hidden.

`simkl_mark_watched` preserves a supplied `watched_at`. With the `now` preference, Simkl uses the request time. With `unknown`, the server sends Simkl's documented placeholder. With `ask`, supply the user's chosen date. With `released`, the server resolves the movie release date or the air date of each specified episode through the catalog cache. If the date cannot be verified, supply `watched_at`. For a legacy episode entry whose media type is ambiguous, use the typed `shows` or `anime` input. History writes use POST, and library and rating reads use the sync endpoints.

### Custom Lists

Custom Lists need a Simkl PRO or VIP account and an AUTH V2 token; writes also need the `media:write` scope, which this server requests at sign-in. A free account receives an HTTP 200 `premium_only` placeholder on reads; the tools report it as an error and never as list data.

- Before changing a list, the server checks effective permissions in the signed-in user’s owned and collaborative list index. Recommendation lists are read-only. Auto lists reject item changes. Regular lists only accept titles of the configured media type. Use the dedicated favorites tools to change favorite items.
- `simkl_update_custom_list` sends only the fields you pass. `tags`, `private_tags` and `collaborators` **replace the whole set**, so read the list first and send the complete desired set.
- New titles are appended in posted order; existing titles keep their place unless `user_position` or `allow_reorder` is used.
- Item IDs accept Simkl's supported write keys (`simkl`, `imdb`, `tmdb`, `tvdb`, `mal`, …). `slug` is response-only and is rejected.
- Writes for one account run one at a time through the account's Durable Object, and an ambiguous failure is never replayed automatically.
- After a `429 user_limit_exceeded`, Custom List requests for that account pause until `Retry-After` has passed (or the New York midnight reset when no header is sent).
- List bodies are never cached, mirrored or polled. Each call spends the user's shared daily allowance, so call these tools only on explicit request.

### Rewatch sessions

Rewatch tracking requires Simkl PRO or VIP. Start a session only when the user explicitly asks to rewatch an existing title; the MCP checks the account plan before writing. Keep the returned `rewatch_id` and provide it on every `simkl_update_rewatch` call. For shows and anime, Simkl marks a session completed when all aired regular episodes have been recorded; movies can be explicitly closed or completed.

`simkl_delete_rewatch` requires the exact session `rewatch_id` and media IDs. Omit `seasons` to delete that session, or provide season and episode numbers to remove only those episodes from it. This leaves the original watch and library entry intact. Use `simkl_remove_from_history` for canonical history removal; it may also remove the library entry.

`simkl_get_rewatches` keeps canonical and rewatch rows distinguishable and requests full episode progress and watch timestamps. Choose `all` or one media type and a watch status. Supply `date_from` for incremental reads. Set `initial_sync=true` only for the first full read.

To record a player rewatch, call `simkl_stop_watching` with `allow_rewatch=true` only after explicit user intent and progress of at least 80%. Ordinary stops default to no rewatch tracking. The tool returns Simkl's full response; only `rewatch_status` values `active`, `closed`, or `completed` confirm a saved session. `first_watch`, `too_soon`, `not_eligible`, and `pro_required` have distinct meanings. Do not retry an ambiguous write automatically; read sessions before deciding whether a retry is needed. Simkl enforces a two-day gap between repeat watches of an item and a limit of 50 sessions per item.

### Genre discovery

Use `simkl_get_trending_by_genre` for this month’s most watched titles in a genre. It resolves genre slugs from the selected media type’s CDN index and reads the matching `month_500` file. These files contain up to 500 rich title records, are updated daily, and do not support upstream pagination. The tool returns a bounded number of those records and their rich fields without making separate detail requests.

The genre CDN requests include the required app identification and omit `Authorization`. Simkl documents these public data files as requiring no user token and consuming neither daily quota nor per-second limits. The tool covers monthly most-watched rankings only.

Keep the live `simkl_get_shows_by_genre`, `simkl_get_movies_by_genre`, and `simkl_get_anime_by_genre` tools for other sorts and filters such as country, network, year, and type, and for queries the monthly files do not cover. Under AUTH V2, live genre requests require the user's access token and consume that user's shared daily allowance; under AUTH V1 they consume the app's daily allowance. Live requests also count toward the applicable per-second limit (10 GET requests per second). Live pagination caps are 20 pages and 60 items per page.

### API response caching

Public catalog GET responses are cached in the Cloudflare Workers Cache API using the complete request URL, including query parameters. Authorization headers are never part of the cache key. Search (`tv`, `movie`, `anime`, `all`, `id`), best, and genre results are catalog data that does not depend on the caller, so they are cached for **1 hour** even though AUTH V2 requires a user token to request them; the token is checked before the cache is consulted; detail and episode responses for **6 hours**. The trending data index and genre files are cached for at most **1 hour**, in line with Simkl's CDN freshness guidance. Cached trending responses retain the upstream `Last-Modified` header. User-specific endpoints and failed upstream responses are not cached.

## Authentication
- Public requests add `client_id` as a query param; authenticated calls use `Authorization: Bearer <token>`.
- The Worker handles OAuth: `/auth/simkl` redirects to Simkl, `/oauth/callback` exchanges the code and issues MCP credentials.
- Token-free upstream CDN calls do not make this server's `/mcp` or `/sse` endpoints anonymous. MCP clients still authenticate through the Worker OAuth flow.
- AUTH V2 access tokens last 7 days. Refresh tokens last 180 days on a sliding lifetime that renews when used; Simkl returns the same refresh token on refresh. The Worker refreshes access tokens as needed. For local dev, secrets live in `.dev.vars`; production uses Wrangler secrets and KV (`OAUTH_KV`) for state.

## Interactive MCP Apps

In a host that supports the [MCP Apps extension](https://modelcontextprotocol.io/extensions/apps/overview), run
`simkl_search_by_text` to open Discovery or `simkl_get_watchlist` to open Library. The registered
resources also include episode exploration, statistics, calendar, custom-list and rewatch views.
Discovery supports title search, trending, genre browsing and server-provided pagination. Library
supports title, media type and status filters, progress, ratings when visible and manual refresh.
Episode views include season selection, IMDb ratings and votes, progress, multi-episode marking,
and a rating chart; history removal asks for confirmation. Statistics show only metrics present in
Simkl's response. The calendar navigates day, week or month in the host time zone and can filter to
followed titles. Custom lists show privacy and effective permissions and expose permission-aware
list actions. Rewatch sessions can be resumed, updated or deleted with confirmation. Title details
include Simkl links, artwork and contextual library actions. The same tools retain their text
responses in legacy clients.

The iframe uses the official MCP Apps bridge. The host forwards calls through the same
MCP connection and Simkl OAuth session. The app resources are static, with no account
data or credentials. Their CSP allows artwork from `https://simkl.in`. The app requests
no outbound connection origins and sends no direct Simkl API requests. Spoiler settings
apply on the server before the app receives catalog and episode data. Library operations
use the existing account cache, refresh cooldown and write paths. If Simkl asks for an
explicit watch date, use the existing text tool with `watched_at`.

Discovery and Library were manually tested with MCP Apps `AppBridge` 1.7.5 in Chromium
156.0.8078.79, using a fixture account and the repository's MCP tools. Expanded view contracts,
resource discovery and data mapping are covered by the test suite; ChatGPT and Claude were not verified with
live accounts. Hosts must support `text/html;profile=mcp-app` and iframe-to-server
tool calls for interactive controls to work.

## Development

Wrangler runs `bun run build:apps` before local development, dry runs and deployment.
That command packages all seven views as self-contained documents under
`static/mcp-apps/`. The Worker reads them through the ASSETS binding and exposes
them as versioned `ui://` resources. For a test run outside Wrangler, run
`bun run build:apps` before `bun test`.

### Library cache foundation

The `SIMKL_LIBRARY_CACHE` SQLite Durable Object stores one canonical library per
verified Simkl account ID, independently of MCP sessions. New OAuth grants retain
that ID; legacy sessions resolve it through authenticated `/users/settings` before
selecting an object. Random provider fallback IDs never select library caches.

`LibraryService` exposes initialization and item reads for future consumers. The
object coalesces concurrent first reads, fetches activities and then shows, movies,
and anime sequentially without `extended`, and commits separate item rows and the
activities snapshot in a synchronous transaction after every pull succeeds. A
`400 max_items` response splits only that media type into supported status pulls (three for movies, five for shows/anime). Access
tokens are operation arguments and are never stored in the library object.

Successful library pulls have a 16 MiB streamed response cap; unrelated requests
and error responses retain the 2 MiB cap. Pending item JSON is capped at 32 MiB in
total, and each stored item or metadata JSON at 1 MiB. Exceeding a limit fails
initialization without recording completion or truncating data.

The #13 foundation now supports incremental freshness for #14. Watchlist tools
and resources use the same per-user object; existing initialization and stored rows
remain compatible. Queries and filtering beyond type/status remain separate work.
Migration `v2` adds the library object without changing the existing MCP migration.

### Incremental freshness

`SIMKL_LIBRARY_CACHE_TTL_SECONDS` sets the minimum interval between successful
`GET /sync/activities` checks per verified user. It defaults to **300 seconds**.
Use a positive decimal integer string such as `"60"`; missing, undefined, null,
empty, whitespace-only, fractional, non-positive, nonnumeric, exponent, boolean,
and unsafe values fall back to 300. Refresh is lazy: inactive users are not polled.

An unchanged top-level `activities.all` makes no item or ratings calls. Changed
list/status buckets fetch one all-types `/sync/all-items` delta, and changed
`rated_at` fetches `/sync/ratings`, using the previous top-level `all` as
`date_from`. A removal change reconciles current `extended=simkl_ids_only`
membership. Both documented `{}` empty responses and legacy `null` refresh
responses are supported; malformed data or incomplete advertised pagination fails
without advancing the snapshot. Ratings with `user_rating: null` clear the score.

Items and the activity snapshot commit atomically after every required pull
succeeds. A failed forced refresh retains retry intent, including across object
reconstruction once persisted. Successful library writes, including manual
rewatch/history/stop tools, force the next read to check activities. Call
`simkl_refresh_library` to bypass the interval explicitly without discarding data.

`simkl_my_stats` uses the same per-account Durable Object to cache user settings
and statistics. It checks `/sync/activities` on the configured lazy interval,
refreshes settings when `activities.settings.all` changes, and refreshes stats
when top-level `activities.all` changes. Stats reads reuse an already-fresh
library activity snapshot when available and never initialize or advance the
watchlist cache. Profile values and their activity markers persist in the
existing metadata table; Simkl's `null` activity markers are valid and cached
like timestamps. Access tokens remain operation arguments only.

Cached watchlists return the foundation's default rich summary. Type/status
selection is supported; request-specific delta filters and enhanced/reduced
projections (`date_from`, `extended`, `episode_watched_at`, `memos`) are rejected
explicitly rather than returning a mismatched cached view. This change reuses
migration `v2` and requires no additional migration.

Run the fixture-only Worker RPC/persistence smoke test with
`node tests/library-runtime/smoke.mjs`. It uses Wrangler's installed Miniflare and
esbuild dependencies, redirects upstream fetches to fixture data, and makes no live
Simkl requests. Fixtures never become production routes.

```bash
# Download the latest Simkl OpenAPI document into api/simkl-openapi.json
bun run refresh:openapi

# Regenerate tools from the checked-in OpenAPI document
bun run codegen

# Check that generated tools match the checked-in source and configuration
bun run codegen:check

# typecheck
bun run typecheck

# health check
curl http://localhost:8787/health
```

The generator reads the checked-in snapshot at `api/simkl-openapi.json`, so code generation works without network access and produces repeatable output. After refreshing the snapshot, review and commit both it and `generated/tools.ts`. CI runs `bun run codegen:check` to catch generated output drift.

## Acknowledgments

**Special thanks to [Srevin Saju (@srevinsaju)](https://github.com/srevinsaju)** for creating and open-sourcing the original **[simkl-mcp](https://github.com/srevinsaju/simkl-mcp)**. His work was the foundation and inspiration for this project, and it deserves explicit credit.

This repository has evolved into a separate implementation with its own maintenance and architectural decisions. It is **not presented as an official continuation or replacement** of the original project. Please visit the [original repository](https://github.com/srevinsaju/simkl-mcp) to explore or contribute to upstream development.

## License

Licensed under the [MIT License](LICENSE). The original copyright notice for Srevin Saju is preserved in `LICENSE`.

### Public capability catalog

The landing page reads `/capabilities.json`, generated by `bun run capabilities`
using the same registrations as the deployed MCP agent and the SDK's in-memory
`tools/list`, `resources/list` and `resources/templates/list` APIs. No tool calls,
resource reads, Simkl credentials, KV or Durable Objects are used for generation.
The manifest includes tool schemas and public metadata. Counts and search
are rendered from this catalog; `/mcp` is the preferred Streamable HTTP transport,
and `/sse` remains available for legacy clients.

Wrangler's build hook regenerates the catalog for dev and every deployment.
After changing registrations, run `bun run capabilities` and commit the updated
`static/capabilities.json`. CI checks drift against both shared registration and
the actual agent. The page and catalog revalidate on subsequent requests.

CI smoke-tests the public custom domain `https://mcp-simkl.hugojava.dev` by default.
For forks or another deployment, set the repository Actions variable `WORKER_URL`
to override the origin used by CI.
The deployment workflow runs `bun run smoke:capabilities "$WORKER_URL"` after a
successful deployment and compares its public catalog to the local build. The
same command can be run against `http://localhost:8787` during `bun run dev`.

### Landing page and search indexing

Wrangler serves the landing page, catalog and screenshots from the same Worker.
The screenshots published with the page live in `static/screenshots/`. The
watchlist demo shows the real app running with fixture data in the browser harness.
To refresh it, run `bun run build:apps`, then
`WATCHLIST_CAPTURE=watchlist.png node tests/apps-browser.mjs` and convert the
900 × 640 capture to WebP. The original capture remains in `docs/screenshots/`.

The public canonical origin is `https://mcp-simkl.hugojava.dev`. Alternate hosts
serve their own connection URL and send `X-Robots-Tag: noindex` on the landing
page and public assets. To index a self-hosted site, update the canonical host
in `src/index.ts` and the canonical, social, and structured-data URLs in
`static/index.html`, along with `static/robots.txt` and `static/sitemap.xml`.
Configure the Worker custom domain and Simkl OAuth callback for that hostname.

After deploying, add the domain or HTTPS URL-prefix property in Google Search
Console and verify ownership with one of its offered methods. Submit
`/sitemap.xml` in Sitemaps, then use URL Inspection to test the canonical page
and request indexing. Check the Page Indexing and Core Web Vitals reports over
time. Lighthouse or PageSpeed Insights can diagnose mobile performance before
field data is available.
