# Instagram Tools

[![CI](https://github.com/justaman045/InstagramTools/actions/workflows/ci.yml/badge.svg)](https://github.com/justaman045/InstagramTools/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/justaman045/InstagramTools?label=release&color=success)](https://github.com/justaman045/InstagramTools/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A free browser extension (Chrome/Edge, Manifest V3) that helps you manage your
Instagram follow graph using your own logged-in session.

The whole UI opens in Chrome's **side panel**, so it stays open while you browse
profiles in separate tabs — your data is not lost and is not fetched again.

## Install

### From a release (recommended)

1. Download the latest build:
   [`instagramtools.zip`](https://github.com/justaman045/InstagramTools/releases/latest/download/instagramtools.zip)
   — one stable URL that always resolves to the newest release.
2. Unzip it into a folder of its own, e.g. `~/instagramtools`.
3. Open `chrome://extensions`, turn on **Developer mode**, then **Load
   unpacked** → pick that folder.
4. Open instagram.com and click the extension icon to open the side panel.

Chrome cannot install a `.zip` directly — it has to be unpacked first.

### Updating

Download the new zip, extract it **over the same folder** (overwriting the old
files), then press **Reload** on the extension's card in `chrome://extensions`.
The version shown on that card (`0.6.0.<build>`) tells you which build you
have.

### From source

Clone the repository and select the repository folder in **Load unpacked** —
the extension then runs straight from the working tree.

Keep Chrome 116 or newer (for the Side Panel API).

## Releases

Every push to `master` publishes a release automatically, provided CI is green.

| | |
|---|---|
| Tag | `v<manifest-version>-build.<n>` — e.g. `v0.6.0-build.42` |
| Asset | `instagramtools.zip` (constant name) |
| Stable URL | [`/releases/latest/download/instagramtools.zip`](https://github.com/justaman045/InstagramTools/releases/latest/download/instagramtools.zip) |
| Extension version | `<manifest-version>.<n>` — e.g. `0.6.0.42` |

The build number is the workflow run number: it increases monotonically and
stays the same across re-runs of the same run. The extension version is
stamped into the shipped `manifest.json` only — the committed manifest keeps
the plain `0.6.0`.

`.github/workflows/ci.yml` runs the whole test suite first and publishes only
if it passes. The zip is also kept as a workflow artifact for 30 days.

## Tools (v0.6.0)

The panel has a **left icon rail** with four views and a token-driven design
system (light / dark themes, comfortable / compact density).

- **Home** — two inner tabs:
  - *Overview* — four stat tiles (followers, following, mutuals,
    non-followers), the 7-day churn summary (new / lost / net), the
    follower-growth chart (gridlines, gradient fill, legend, hover tooltip and
    a 7 / 30 / 90-day range switch), "Record snapshot now", and the
    non-follower list with checkboxes.
  - *Activity* — scheduled-run history, snapshot history and the churn
    timeline.
- **Lists** — **one view picker** over every account set: Everyone, Followers,
  Following, Mutuals, Non-followers, Followers you don't follow, Private,
  Ghosts, Inactive, New followers, Churned, Whitelist and Blocklist.
  Searchable, sortable (username A–Z / Z–A / private first) and the selection
  survives view switches and re-renders. A floating selection bar appears at
  the bottom whenever something is selected.
- **Tools** — seven tiles: automatic *who unfollowed me* (dated, from daily
  snapshots), inactive-account finder, follow-back assistant, mass follow,
  block / restrict / unblock / unrestrict by username, an **undo centre**
  (every run is undoable for 24 h; the history lists each failed account and
  why a run stopped) and **diagnostics** that checks whether Instagram's
  endpoints still answer.
- **Settings** — appearance (theme + density), hard cap, delay between
  actions, inactive threshold, scheduled actions (with weekday selection and
  "run now"), optional settings sync, export / import, a privacy summary and
  clear-all-stored-data.

Every account row shows the **real Instagram profile picture**; if the image
cannot be loaded the row falls back to a generated gradient avatar with the
account's initials.

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Alt` + `1`…`4` | Jump to Home / Lists / Tools / Settings |
| `Alt` + `]` / `Alt` + `[` | Next / previous view |

Shortcuts are ignored while a text field has focus.

Clicking a username opens that profile in a new tab; the side panel stays open
and keeps its data. Clicking the ⓘ button opens an in-panel inspector with the
account's post count, follower count and last-post date.

### Safety

- **Hard cap:** 50 mutations per run (configurable up to 100). Anything beyond
  that is skipped and reported.
- **Preview first:** every bulk action shows exactly who will be affected,
  how many were skipped, and which accounts the whitelist or blocklist
  excluded, before anything is executed.
- **Stop on danger:** runs abort on HTTP 429/403 and after 3 consecutive
  failures, and can be cancelled at any time.
- **Undo:** the last 24 hours of runs can be undone.
- **Whitelist and blocklist** protect accounts from being unfollowed or
  followed.
- Mutations only ever run from an explicit button press or from a schedule you
  configured yourself.
- No passwords, cookies, or session data are stored or sent anywhere.

### No paid API

Everything runs in the page you are already logged in to:

- Reads use the same `/api/v1/friendships/...` endpoints the Instagram web app
  uses.
- Mutations send the same requests the web app sends, using the page's own
  `fb_dtsg` action token.

There is no backend, no third-party API, and no paid service.

### Architecture

- `manifest.json` — MV3; permissions `storage`, `activeTab`, `scripting`,
  `sidePanel`, `alarms`, `notifications`; host access `https://www.instagram.com/*`;
  `side_panel.default_path = src/popup.html`; background service worker
  `src/background.js`; no `action.default_popup`.
- `src/popup.html` / `src/popup.css` / `src/popup.js` — the side-panel UI
  (icon rail + app bar + scroll column) and all logic.
- `src/page-world.js` — the page-world helpers injected into the Instagram tab.
  **Shared verbatim** between the panel and the service worker (the panel loads
  it with a `<script>` tag, the worker with `importScripts`). Every injected
  function must be self-contained, because `executeScript` serializes it as
  source — a test enforces this.
- `src/util.js` — pure helpers shared by the panel and the test suite.
- `src/background.js` — service worker that opens the side panel on icon
  click, runs the scheduled actions and the daily snapshot.
- `chrome.scripting.executeScript({ world: "MAIN" })` runs the Instagram calls
  in the page's main world, so the logged-in session and `fb_dtsg` are used.
- No content script is required.

### Design system

`src/popup.css` starts with a single **token block** (delimited by
`TOKENS:BEGIN` / `TOKENS:END`): a type scale, a 4→32 px spacing scale,
radii, three surface elevations, an ink ramp, the Instagram accent gradient,
semantic colours, motion tokens and layout metrics. Every other rule uses
`var(--token)` — `tests/ui.test.js` fails if a raw hex colour appears outside
the token block, and also fails if a class selector is never used.

Themes are `System` / `Light` / `Dark` (`data-theme` on `<html>`) and density
is `Comfortable` / `Compact` (`data-density`). Both are saved with the other
settings and sync with them.

### Building the zip locally

A distributable zip can be built with `scripts/package.sh` — `manifest.json`
sits at the root of the archive, as the Chrome Web Store requires. The zip
contains **only** `manifest.json`, `src/` and `icons/`; the tests, scripts and
docs never ship with the extension.

### Permissions

- `sidePanel` — show the UI in Chrome's side panel.
- `scripting` — run the read/mutation calls in the Instagram page.
- `activeTab` — act on the tab you invoked the panel from.
- `alarms` — run scheduled actions and daily growth snapshots.
- `notifications` — notify when a scheduled action finishes.
- `storage` — persist whitelist, blocklist, snapshots and settings.
- Host access to `https://www.instagram.com/*`.

### Privacy

See [docs/PRIVACY.md](docs/PRIVACY.md). Short version: nothing leaves your
browser except requests to `instagram.com` (and Instagram's own image CDN for
the profile pictures shown in list rows); no session credential is ever
stored.

### Chrome Web Store readiness

[docs/STORE_LISTING.md](docs/STORE_LISTING.md) holds the store copy, the
detailed description, prepared answers for the privacy-practices questionnaire,
the screenshot checklist and the pre-upload release checklist. Publication is
blocked only on the owner's Google developer account (see the Blockers section
of that document).

### Selftest

Append `?selftest=<tool>` to the panel URL; results report in `document.title`.
Existing: `selftest=panel`, `selftest=unfollow`.

### Testing & CI

- `bash tests/run.sh` — syntax checks + HTML validation + **94 unit tests**
- `node --test tests/util.test.js` — pure helpers
- `node --test tests/page.test.js` — page-world helpers with mocked
  fetch/cookies, plus the static self-containment check
- `node --test tests/ui.test.js` — UI structure guards (id parity, class
  parity, icon resolution, orphan CSS, token discipline)
- `.github/workflows/ci.yml` — GitHub Actions CI on every push/PR to `master`;
  a green run on `master` publishes the release (see [Releases](#releases))
- Tests never contact Instagram and provide no DOM, storage, service-worker or
  real-injection coverage.

### UI preview harness (development only)

`scripts/preview.js` renders the panel in a real Chromium with a stubbed
`chrome.*` API and a synthetic 500-account graph, then writes screenshots for
every theme × density combination. It is not shipped with the extension.

```bash
npm i playwright                       # anywhere on the machine
node scripts/preview.js --out /tmp/ig  # 20 PNGs: 4 views × light/dark × comfortable/compact
```

Playwright is intentionally not a project dependency — the extension ships
zero dependencies and the test suite uses Node's built-in runner. Point the
script at an existing install with `IG_PREVIEW_PLAYWRIGHT=/path/to/playwright`,
or set `IG_PREVIEW_CHROME=/usr/bin/google-chrome` to use a locally installed
browser instead of Playwright's bundled one.

## License

[MIT](LICENSE) — free to use, copy, modify and redistribute, including
commercially. The extension itself is also published under the same terms.
