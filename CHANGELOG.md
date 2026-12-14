# Changelog

All notable changes to Instagram Tools are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic-ish versioning (`major.minor.patch`).

## [Unreleased]

_Nothing yet._

## [0.6.0] — 2026-12-13 → 2026-12-14

The UI redesign shipped on 2026-12-13; public distribution shipped on
2026-12-14. Both are part of the same `0.6.0` line — the extension version in
the published builds is `0.6.0.<build>`.

### Added

- **Automated release pipeline.** Every push to `master` now publishes a
  GitHub Release, provided CI is green. The release job builds the extension
  with `scripts/package.sh`, stamps the build number into the extension
  version and attaches the asset as `instagramtools.zip` — a constant name, so
  `https://github.com/justaman045/InstagramTools/releases/latest/download/instagramtools.zip`
  is a stable URL that always serves the newest build.
- **Build-numbered releases.** Tags are `v<version>-build.<n>` (for example
  `v0.6.0-build.42`) and the shipped extension version is `<version>.<n>`
  (for example `0.6.0.42`), so every build is uniquely and monotonically
  identifiable. The committed `manifest.json` keeps the plain `0.6.0`.
- **MIT license** (`LICENSE`).
- **README badges** for CI status, the latest release and the licence.
- **A documented install path.** Download → unpack → **Load unpacked** in
  `chrome://extensions`. Chrome cannot install a `.zip` directly.

### Changed

- **The repository is now public**, so anyone can download a release build.
  The full source and its history are visible.
- CI actions moved from the deprecated Node 20 majors to the Node 24 ones
  (`checkout` v7, `setup-node` v7, `setup-python` v7, `upload-artifact` v7)
  and are now pinned to full commit SHAs, with Dependabot keeping the pins
  current.
- Workflow concurrency now uses `queue: max` instead of `cancel-in-progress`,
  so a second push to `master` no longer cancels the first one's release.
- `master` is branch-protected: the `test` check must pass before a pull
  request merges. Admins are exempt, so direct pushes still work and the
  local `.githooks/pre-push` guard remains the real check on that path.
- `LEARNINGS.md` was refreshed to match the shipped code: the title moved to
  v0.6.0, the stale duplication risk was struck through, the test counts and
  the CI/CD description were corrected, and two new dated sections were added
  for the v0.6.0 redesign and the release pipeline.

### Changed (UI redesign — 2026-12-13)

- **Complete UI redesign.** The tab strip is gone; the panel now has a **56 px
  left icon rail** with four views, a 48 px sticky app bar and a single
  scrolling column. `src/popup.css` was rewritten from scratch — the two
  conflicting CSS eras (v0.4.0 and the v0.5.0 append) are gone, along with
  the dead `main {}` rule and the magic `top: 42px` tab offset.
- **Information architecture consolidated from six tabs to four.**
  `Home` (Overview + Activity as inner tabs) · `Lists` · `Tools` ·
  `Settings` (Export/Import, Privacy and Data folded in). All seven existing
  capabilities remain reachable.
- **One view picker replaces the overlapping segment + sub-tab pair.** The
  Lists screen uses a single grouped picker over all thirteen account sets
  (graph, insight, churn and safety). `SEGMENTS` in `src/util.js` gained
  `whitelist` and `blocklist`; `applySegment()` resolves them;
  `state.activeList` is now a derived mirror of `state.segment`.
- **Settings gained a theme selector** (System / Light / Dark) and a
  **density toggle** (Comfortable / Compact). Both are saved with the other
  settings and sync with them.
- **Export / Import moved into Settings**, with the current view exportable
  straight from the Lists header.
- The growth chart was rebuilt with gridlines, a gradient area fill, a
  legend, a hover crosshair + tooltip and a 7 / 30 / 90-day range switch.
- List rows now carry the account's **real Instagram profile picture**
  (`profile_pic_url`), falling back to a deterministic gradient avatar with
  initials when the image is missing or fails to load.
- The selection bar is now a floating bar that appears only while something
  is selected, and can export the selection directly.
- Empty states, skeleton loaders, inline SVG icons (36 symbols in one
  inline sprite), tool tiles, switch-style toggles and grouped settings
  sections replace the plain markup of v0.5.0.

### Added (UI redesign — 2026-12-13)

- **`tests/ui.test.js`** — 14 structural guards: id parity between the JS and
  the HTML, the `.tab` / `.panel` / `.subtab` / `.row*` class contract, icon
  `<use>` → `<symbol>` resolution, an orphan-CSS detector and a rule that
  fails if a raw hex colour appears outside the design-token block.
- **Design tokens** — one token block (type scale, spacing scale, radii,
  three surface elevations, ink ramp, accent + semantic colours, motion,
  layout metrics) that every other CSS rule references.
- **`scripts/preview.js`** — dev-only Playwright harness that renders the
  panel with a stubbed `chrome.*` API and a synthetic 500-account graph, and
  writes screenshots for light/dark × comfortable/compact. It is not shipped
  with the extension.

### Fixed (UI redesign — 2026-12-13)

- The account chip in the app bar now shows the logged-in `@username` instead
  of a permanent `@…`.
- The "Save" button now saves **every** preference (limits, appearance,
  schedule, sync) rather than only the schedule, and is labelled accordingly.
- The activity, run-history and list views render proper empty states instead
  of a bare "nothing here" line.

### Privacy (UI redesign — 2026-12-13)

- The privacy policy and the store listing now state accurately that profile
  pictures are requested from **Instagram's own image CDN** by the browser.
  No data is sent with the request, nothing is stored, no additional host
  permission is required, and the old blanket "the only requests go to
  `instagram.com`" claim was corrected.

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
