# Instagram Tools

A free browser extension (Chrome/Edge, Manifest V3) that helps you manage your
Instagram follow graph using your own logged-in session.

The whole UI opens in Chrome's **side panel**, so it stays open while you browse
profiles in separate tabs — your data is not lost and is not fetched again.

## Tools (v0.5.0)

- **Overview** — follower/following counts, mutual count, 7-day churn summary
  (new / lost / net), non-follower list with checkboxes, a growth chart, and
  "Record snapshot now".
- **Lists** — Followers, Following, Mutuals, Non-followers, Whitelist and
  Blocklist, plus **segments**: ghosts, inactive, private, followers you don't
  follow, new followers and churned accounts. Searchable, sortable
  (username A–Z / Z–A / private first) and the selection survives tab switches
  and re-renders.
- **Export / Import** — any list or the current view to CSV, everything to
  JSON, plus snapshot and selection exports. Import JSON/CSV/plain username
  lists into the whitelist, the blocklist or the mass-follow box.
- **Tools** — automatic *who unfollowed me* (dated, from daily snapshots),
  inactive-account finder, follow-back assistant, mass follow, block / restrict
  / unblock / unrestrict by username, an **undo centre** (every run is undoable
  for 24 h; the history lists each failed account and why a run stopped) and a
  **diagnostics** panel that checks whether Instagram's endpoints still answer.
- **Activity** — scheduled-run history, snapshot history and a churn timeline.
- **Settings** — hard cap, delay between actions, inactive threshold, scheduled
  actions (with weekday selection and "run now"), optional settings sync, a
  privacy summary and clear-all-stored-data.

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Alt` + `1`…`6` | Jump to Overview / Lists / Export / Tools / Activity / Settings |
| `Alt` + `]` / `Alt` + `[` | Next / previous tab |

Shortcuts are ignored while a text field has focus.

Clicking a username opens that profile in a new tab; the side panel stays open
and keeps its data. Clicking **i** opens an in-panel inspector with the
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
- `src/popup.html` / `src/popup.css` / `src/popup.js` — tabbed side panel UI
  and all logic.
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

### Install

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. **Load unpacked** → select this repository folder.
4. Open instagram.com and click the extension icon to open the side panel.

If the extension was already loaded before a manifest change, click **Reload**
on its card in `chrome://extensions` once. Keep Chrome 116 or newer (for the
Side Panel API).

A distributable zip can be built with `scripts/package.sh` — `manifest.json`
sits at the root of the archive, as the Chrome Web Store requires.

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
browser except requests to `instagram.com`, and no session credential is ever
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

- `bash tests/run.sh` — syntax checks + HTML validation + **71 unit tests**
- `node --test tests/util.test.js` — pure helpers
- `node --test tests/page.test.js` — page-world helpers with mocked
  fetch/cookies, plus the static self-containment check
- `.github/workflows/ci.yml` — GitHub Actions CI on every push/PR to `master`
- Tests never contact Instagram and provide no DOM, storage, service-worker or
  real-injection coverage.
