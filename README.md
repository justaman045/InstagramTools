# Instagram Tools

A free browser extension (Chrome/Edge, Manifest V3) that helps you manage your
Instagram follow graph using your own logged-in session.

The whole UI opens in Chrome's **side panel**, so it stays open while you browse
profiles in separate tabs — your data is not lost and is not fetched again.

## Tools (v0.4.0)

- **Overview** — follower/following counts, mutual count, non-follower list with
  checkboxes, "Unfollow all" toggle and explicit **Unfollow** button (hard-capped
  at 50 per run), plus a small follower-growth chart and "Record snapshot now".
- **Lists** — Followers, Following, Mutuals, Non-followers and Whitelist views,
  each searchable/filterable. Add or remove accounts from the whitelist.
- **Export** — download any list as CSV, or all data as JSON.
- **Tools** — Who unfollowed me (diff vs. saved baseline), inactive-account finder
  (no post in N days), follow-back assistant, mass follow from a pasted username
  list, block/restrict/unblock/unrestrict by username, undo last unfollow run.
- **Settings** — hard cap, delay between actions, inactive threshold, scheduled
  actions (chrome.alarms), clear all stored data.

Clicking a username opens that profile in a new tab; the side panel stays open
and keeps its data.

### Safety

- **Hard cap:** 50 mutations per run (configurable up to 100). Anything beyond
  that is skipped and reported.
- Mutations run only on an explicit button press, with a short randomized delay
  between requests.
- Whitelist protects accounts from being unfollowed.
- No passwords, cookies, or session data are stored or sent anywhere.

### No paid API

Everything runs in the page you are already logged in to:

- Reads use the same `/api/v1/friendships/...` endpoints the Instagram web app uses.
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
- `src/background.js` — service worker that makes the toolbar icon open the side
  panel and handles scheduled alarms.
- `chrome.scripting.executeScript({ world: "MAIN" })` runs the Instagram calls in
  the page's main world, so the logged-in session and `fb_dtsg` are used.
- No content script is required.

### Install

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. **Load unpacked** → select this repository folder.
4. Open instagram.com and click the extension icon to open the side panel.

If the extension was already loaded before a manifest change, click **Reload**
on its card in `chrome://extensions` once. Keep Chrome 116 or newer (for the
Side Panel API).

### Permissions

- `sidePanel` — show the UI in Chrome's side panel.
- `scripting` — run the read/mutation calls in the Instagram page.
- `activeTab` — act on the tab you invoked the panel from.
- `alarms` — run scheduled actions and daily growth snapshots.
- `notifications` — notify when a scheduled action finishes.
- `storage` — persist whitelist, baselines, snapshots and settings.
- Host access to `https://www.instagram.com/*`.

### Selftest

Append `?selftest=<tool>` to the panel URL; results report in `document.title`
(readable via `list_browser_tabs`). Existing: `selftest=panel`, `selftest=unfollow`.

### Testing & CI

- `bash tests/run.sh` — runs syntax checks (`node --check`) + 41 unit tests
- `.github/workflows/ci.yml` — GitHub Actions CI on every push/PR
- Tests cover pure utilities (`tests/util.test.js`) and page-world functions
  with mocked fetch/cookies (`tests/page.test.js`)
