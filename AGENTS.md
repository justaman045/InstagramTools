# InstagramTools — AGENTS.md

Free, dependency-free Manifest V3 browser extension that opens in Chrome's
**side panel** and manages an Instagram follow graph using the user's own
logged-in web session (no paid API).

## Layout

- `manifest.json` — MV3; permissions `storage`, `activeTab`, `scripting`,
  `sidePanel`; host access `https://www.instagram.com/*`;
  `side_panel.default_path = src/popup.html`; background service worker
  `src/background.js`; no `action.default_popup`.
- `src/popup.html`, `src/popup.css`, `src/popup.js` — side panel UI + all logic.
- `src/background.js` — calls
  `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` so the
  toolbar icon opens the panel.
- `icons/icon{16,32,48,128}.png`.
- No content script, no build step, no dependencies.

## How it talks to Instagram

- Reads: `GET /api/v1/friendships/{ds_user_id}/{following|followers}/?count=50&max_id=…`
  (paginate via `next_max_id`, `x-ig-app-id: 936619743392459`).
- Unfollows: `POST /api/v1/friendships/destroy/{userId}/` with
  `user_id` + `fb_dtsg`, headers `X-CSRFToken`, `X-IG-App-ID`, `X-ASBD-ID`,
  `X-Requested-With`.
- `fb_dtsg` only exists in the page's main world, so calls are injected with
  `chrome.scripting.executeScript({ world: "MAIN" })` from the panel.
- The content-script approach cannot read `window.fb_dtsg` (isolated world) and
  previously caused HTML/non-JSON responses. Do not reintroduce it for writes.

## UI behavior

- Usernames in the list are `<a target="_blank">` links to
  `https://www.instagram.com/<username>/`; the checkbox is a separate sibling so
  clicking the name does not toggle selection.
- Because the UI lives in the side panel, opening those profile tabs does not
  unload the panel or re-fetch the follow graph.

## Safety rules

- `HARD_CAP = 50` unfollows per run; enforced in panel and page function.
- Unfollow only on explicit button press; randomized delay between requests.

## Checks

- `node --check src/popup.js`
- `node --check src/background.js`
- `python3 -c "import json;json.load(open('manifest.json'))"`

## Verified behavior (live session)

- Read flow returns followers/following/non-followers correctly.
- Unfollow flow returns `friendship_status.following === false` and refreshes
  counts.
- `chrome.sidePanel.getOptions({})` → `{enabled: true, path: "src/popup.html"}`;
  `getPanelBehavior()` → `{openPanelOnActionClick: true}`.
- If `manifest.json` changed while the extension is loaded, it must be reloaded
  once from `chrome://extensions` (the panel self-reloads once when it detects
  the new `scripting`/`sidePanel` capability is missing).
