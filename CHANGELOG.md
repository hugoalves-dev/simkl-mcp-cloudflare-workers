# Changelog

## Unreleased

- Expand standard MCP Apps into episode explorer, statistics dashboard, calendar, custom-list manager and rewatch timeline, while keeping Discovery and Library and preserving text responses for legacy clients.

- Add `simkl_edit_watch_dates` for dates on existing movies, episodes, and rewatch sessions.
- Accept `"unknown"` as `watched_at`/`added_at` in `simkl_edit_watch_dates`, sent as Simkl's "Very long time ago" placeholder (`1970-01-01T00:00:01Z`); any 1970-01-01/02 UTC instant normalizes to it.
- Add `simkl_edit_memos` for setting or clearing library memos with optional privacy, and memo display in `simkl_get_watchlist`.
- Reconcile successful edits with the per-account library cache using Simkl activity checkpoints and incremental reads.
- Validate Custom List changes against effective permissions, list type and media type before writing.
- Apply cached Simkl spoiler and watched-date preferences, preserving explicitly supplied dates.
- Preserve title list counts and additional TV/anime status, and surface direct AVIF logo links in catalog and calendar responses.
- Upgrade legacy settings caches on demand, resolve release-date preferences through the catalog, and apply spoiler filtering using cached watch progress.
- Allow collaborators with reorder-only permission to move verified existing titles.
