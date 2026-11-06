# Instagram Tools

A free browser extension (Chrome/Edge, Manifest V3) that helps you manage your
Instagram follow graph using your own logged-in session.

The whole UI opens in Chrome's **side panel**, so it stays open while you browse
profiles in separate tabs — your data is not lost and is not fetched again.

## Current tool: Unfollow non-followers

Lists the accounts **you follow that don't follow you back**, then lets you
unfollow them after an explicit confirmation step.

### How it works

1. Log in to [instagram.com](https://www.instagram.com/) in the browser.
2. Click the **Instagram Tools** toolbar icon — the side panel opens.
3. The panel reads your following + followers lists once and shows:
   - Followers
   - Following
   - Mutual
   - Non-followers (with a checkbox list)
4. Click any username to open that profile in a new tab. **The panel stays open**
   and keeps its data.
5. Tick **Unfollow all** (or select individual accounts) and press **Unfollow**.
6. After unfollowing, the counts refresh automatically.

### Safety

- **Hard cap:** 50 unfollows per run. Anything beyond that is skipped and
  reported. This prevents runaway mass-unfollow actions.
- Unfollowing is only triggered by an explicit button press.
- There is a short randomized delay between unfollow requests.
- No passwords, cookies, or session data are stored or sent anywhere.

### No paid API

Everything runs in the page you are already logged in to:

- Reads use the same `/api/v1/friendships/...` endpoints the Instagram web app
  uses.
- Unfollows send the same `friendships/destroy` request the web app sends,
  using the page's own `fb_dtsg` action token.

There is no backend, no third-party API, and no paid service.

### Architecture

- `src/popup.html` / `src/popup.css` / `src/popup.js` — the side panel UI and all logic.
- `src/background.js` — service worker that makes the toolbar icon open the side panel.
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

### Permissions

- `sidePanel` — show the UI in Chrome's side panel.
- `scripting` — run the read/unfollow calls in the Instagram page.
- `activeTab` — act on the tab you invoked the panel from.
- `storage` — one-time flag used to finish applying an extension update.
- Host access to `https://www.instagram.com/*`.
