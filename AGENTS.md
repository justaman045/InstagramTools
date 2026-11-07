# InstagramTools — AGENTS.md

Free, dependency-free Manifest V3 browser extension that opens in Chrome's
**side panel** and manages an Instagram follow graph using the user's own
logged-in web session (no paid API).

## Layout

- `manifest.json` — MV3 v0.4.0; permissions `storage`, `activeTab`,
  `scripting`, `sidePanel`, `alarms`, `notifications`; host access
  `https://www.instagram.com/*`; `side_panel.default_path = src/popup.html`;
  background service worker `src/background.js`; no `action.default_popup`.
- `src/popup.html`, `src/popup.css`, `src/popup.js` — tabbed side panel UI +
  all logic. Tabs: Overview, Lists, Export, Tools, Settings.
- `src/background.js` — sets `openPanelOnActionClick`; handles `chrome.alarms`
  for growth snapshots and scheduled actions.
- `icons/icon{16,32,48,128}.png`.
- No content script, no build step, no dependencies.

## How it talks to Instagram

All Instagram calls run in the page's MAIN world via
`chrome.scripting.executeScript({ world: "MAIN" })` so they can use the
logged-in session and the page's own `fb_dtsg` action token.

- Reads: `GET /api/v1/friendships/{ds_user_id}/{following|followers}/?count=50&max_id=…`
  (paginate via `next_max_id`, header `x-ig-app-id: 936619743392459`).
- Unfollows: `POST /api/v1/friendships/destroy/{userId}/` with `user_id` +
  `fb_dtsg`, headers `X-CSRFToken`, `X-IG-App-ID`, `X-ASBD-ID`,
  `X-Requested-With`.
- Follows: `POST /api/v1/friendships/create/{userId}/` (same headers as
  unfollow).
- Block/Unblock/Restrict/Unrestrict: GraphQL `POST /api/graphql` with
  `doc_id` + `fb_dtsg` (captured live):
  - block   → `usePolarisBlockManyMutation` doc_id `39536170752648758`,
    vars `{"target_user_ids":[id]}`
  - unblock → `usePolarisUnblockMutation` doc_id `28470365199292368`,
    vars `{"target_user_id":id}`
  - restrict→ `usePolarisRestrictMutation` doc_id `28678135555209082`,
    vars `{"target_user_ids":[id]}`
  - unrestrict→ `usePolarisUnrestrictMutation` doc_id `29456204210646604`,
    vars `{"target_user_id":id}`
- Profile metadata: GraphQL `PolarisProfilePageContentQuery` doc_id
  `40158838120366999` (numeric `id`) + `PolarisProfilePostsQuery` doc_id
  `29381932311430176` (`username`) for last-post timestamp.
- Username→id: fetch `/{username}/` and read embedded `profilePage_<id>`.

`fb_dtsg` only exists in the page's main world, so calls are injected with
`chrome.scripting.executeScript({ world: "MAIN" })` from the panel.
The content-script approach cannot read `window.fb_dtsg` (isolated world) and
previously caused HTML/non-JSON responses. Do not reintroduce it for writes.

## UI behavior

- Usernames in the list are `<a target="_blank">` links to
  `https://www.instagram.com/<username>/`; the checkbox is a separate sibling so
  clicking the name does not toggle selection.
- Because the UI lives in the side panel, opening those profile tabs does
  not unload the panel or re-fetch the follow graph.

## Safety rules

- `HARD_CAP = 50` unfollows per run; configurable in Settings (max 100);
  enforced in panel and page function.
- Unfollow only on explicit button press; randomized 1.2–2.0s delay between
  requests; stop on first 3 consecutive failures.
- Whitelist protects accounts from being unfollowed.
- Confirmation dialog before clearing stored data.

## Checks

- `node --check src/popup.js`
- `node --check src/background.js`
- `node --check src/util.js`
- `python3 -c "import json;json.load(open('manifest.json'))"`
- `bash tests/run.sh` (runs all syntax checks + 41 unit tests)
- CI: `.github/workflows/ci.yml` runs on every push/PR

## Verified behavior (live session)

- Read flow returns followers/following/non-followers correctly.
- Unfollow flow returns `friendship_status.following === false` and refreshes
  counts.
- Block → `friendship_status.blocking === true`; Unblock → `blocking === false`
  (captured & replayed live).
- Restrict → `is_restricted === true`; Unrestrict → `is_restricted === false`
  (captured & replayed live).
- Profile metadata via GraphQL returns id, is_private, post counts, last-post
  timestamp (captured & replayed live).
- `chrome.sidePanel.getOptions({})` → `{enabled: true, path: "src/popup.html"}`;
  `getPanelBehavior()` → `{openPanelOnActionClick: true}`.
- If `manifest.json` changed while the extension is loaded, it must be reloaded
  once from `chrome://extensions`.

## Implemented tools (v0.4.0)

Overview tab: counts + non-follower list + Unfollow (hard-capped) + growth
chart + "record snapshot now".
Lists tab: Followers / Following / Mutuals / Non-followers / Whitelist, with
search/filter and add/remove-from-whitelist.
Export tab: per-list CSV + "Export all → JSON".
Tools tab: Who-unfollowed-me diff, Inactive-account finder, Follow-back
assistant, Mass follow from pasted usernames, Block/Restrict/Unblock/Unrestrict,
Undo last unfollow run.
Settings tab: hard cap, delay, inactive threshold, scheduled actions
(alarms), clear data.

## Selftest

Append `?selftest=<tool>` to the panel URL; results report in `document.title`
(readable via `list_browser_tabs` / CDP). Existing: `selftest=panel`,
`selftest=unfollow`.
