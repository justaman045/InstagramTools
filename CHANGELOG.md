# Changelog

All notable changes to Instagram Tools are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic-ish versioning (`major.minor.patch`).

## [0.5.0] — 2026-12-12

### Fixed

- **Multi-ID unfollow and follow now work in the live page.** The injected helpers
  closed over panel-side `DELAY_MIN`/`DELAY_MAX` constants, which do not exist
  in the Instagram page; every run with more than one account failed. Delays are
  now passed through `executeScript` arguments.
- **Block / restrict / unblock / unrestrict now work.** The four helpers called
  `pageGraphqlMutation` by free name, which also does not exist in the page.
  A single parameterised `pageGraphqlMutate` helper now covers all four.
- **Scheduled actions report the truth.** The scheduler stored the raw
  `executeScript` result array instead of `results[0].result`, so summaries and
  notifications were empty/garbage.
- **The Settings "delay between actions" value is now honoured** instead of
  being silently ignored.
- **Runs abort on HTTP 429/403 and after 3 consecutive failures** instead of
  hammering a blocked session.
- **CI no longer fails on valid HTML.** The tag-balance check was rewritten as
  `scripts/check_html.py` using the stdlib HTML parser.

### Changed

- Page-world helpers moved to **`src/page-world.js`**, shared verbatim between
  the side panel and the service worker — the duplicated copies had drifted
  (different return fields, timeouts and error contracts).
- Bulk mutations are executed in chunks of 10, so progress and cancellation
  are real rather than decorative.
- Daily snapshots now store follower **ID sets** (30-day retention) alongside
  the counts (90-day retention).
- Manifest description shortened to fit the Chrome Web Store's 132-character
  limit; `minimum_chrome_version` set to 116.

### Added

- **Segments** — ghosts, inactive, private, mutuals, non-followers, followers
  you don't follow, new followers and churned accounts, usable as a list view,
  a bulk-action target and an export.
- **Churn tracking** — automatic, dated "who unfollowed me" from daily
  snapshots, plus a 7-day summary on the Overview tab.
- **Preview + confirmation before every bulk mutation**, with whitelist and
  blocklist exclusions and hard-cap skips itemised.
- **Cancellation** for bulk runs and for the inactive-account finder.
- **Undo centre** — every run is kept for 24 hours and can be undone; the run
  history lists each failed account and the reason a run stopped.
- **Blocklist** alongside the whitelist (never follow, never auto-target).
- **Persistent selection** that survives tab switches, searches and re-renders,
  with select-all / none / invert.
- **Sortable lists** — username A–Z, username Z–A or private accounts first.
- **Keyboard shortcuts** — `Alt`+`1`…`6` jump between tabs, `Alt`+`[`/`]`
  cycle; ignored while typing in a text field.
- **Bulk actions from every list**, not just the Overview tab.
- **Schedule centre** — run history, "run now", weekday selection and two new
  scheduled actions (snapshot-only, unfollow inactive, mutual cleanup).
- **Profile inspector drawer** reusing the existing GraphQL profile metadata.
- **Diagnostics panel** that checks whether the Instagram endpoints the
  extension depends on still answer.
- **Import** from JSON/CSV/plain lists into the whitelist, blocklist or the
  mass-follow box.
- **Export** that respects the active filter and segment, plus selection,
  whitelist and snapshot exports.
- **Settings sync** across browsers via `chrome.storage.sync` (settings only —
  graph data always stays local).
- **In-app privacy panel**, a privacy policy page and an endpoint-health report.
- **Self-containment regression test** that fails if an injected helper ever
  references an identifier that will not exist in the page.
- **Release packaging** (`scripts/package.sh`) and a CI check for the store's
  manifest-description limit.
- **Store-readiness documentation** — `docs/STORE_LISTING.md` (listing copy,
  detailed description, privacy-practices answers, screenshot checklist,
  pre-upload release checklist) and `docs/PRIVACY.md`.

## [0.4.0] — 2026-11-07

- Initial complete release: Overview, Lists, Export, Tools and Settings tabs;
  unfollow, follow, block/restrict, mass follow, follow-back assistant,
  inactive-account finder, undo, whitelist, CSV/JSON export, scheduled
  actions, daily snapshots and follower-growth chart.
