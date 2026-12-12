# InstagramTools — agent guide

Free Chrome/Edge Manifest V3 extension that opens in Chrome's **side panel** and manages an Instagram follow graph using the user's own logged-in session (no backend, no paid API). Local-only, no git remote, version 0.5.0.

## Project shape

- Chrome/Edge Manifest V3 extension in vanilla JavaScript. No `package.json`, lockfile, bundler, build step, lint, or typecheck configuration.
- Despite the `popup.*` names, the UI is a **side panel** (`manifest.json` → `side_panel.default_path = src/popup.html`), not an action popup. Clicking the toolbar icon opens the panel; profile links open in new tabs so the panel and its state stay mounted.
- Runtime entrypoints: `src/popup.html` loads `src/util.js`, then `src/page-world.js`, then `src/popup.js`; `src/background.js` is the service worker (it loads the same helpers via `importScripts("page-world.js")`).
- Persistent data uses `chrome.storage.local`; the active panel tab uses `chrome.storage.session`; optionally `chrome.storage.sync` mirrors **settings only**.
- There is no content script. `src/popup.js` owns the panel UI; `src/page-world.js` owns the helpers injected into the Instagram tab; `src/background.js` owns alarms and side-panel behaviour.

## The self-containment rule (the #1 way to break this project)

- An injected `func` is serialized as source and evaluated in the Instagram page. Its body may use only page globals or values passed through `args` — it **cannot close over panel/service-worker variables and cannot call a sibling helper by free name**.
- `tests/page.test.js` enforces this statically: it extracts every injected helper and fails if the body references an identifier that is not declared inside it, not a parameter, and not a browser global. **Keep all constants (APP_ID, delays, headers) local to each injected body.**
- Page-world helpers live in `src/page-world.js` **only** — the panel and the worker must never grow separate copies. Duplicated copies already drifted once (different return fields, timeouts, error contracts); a test asserts the panel does not redefine them.
- Read `fb_dtsg` and the CSRF cookie at call time. A follow/unfollow succeeds only when Instagram confirms the relationship state (`friendship_status.following === true/false`), not merely when HTTP succeeds.
- `PolarisProfilePageContentQuery` requires a numeric user ID. Resolve usernames from profile HTML (`profilePage_<id>` or `userId`) before using GraphQL queries.
- GraphQL `doc_id`s are hardcoded in `src/page-world.js` / `src/popup.js`; `LEARNINGS.md` is live-captured discovery history, not the live source — GraphQL IDs can rotate, so re-capture if mutations stop working.

## Mutation guardrails

- Default cap is 50 bulk mutations per run, configurable up to 100. The cap is enforced by **callers**, not by the injected helpers — every new bulk-mutation caller must cap before invoking them.
- Filter the whitelist before applying the cap, then the blocklist. Panel bulk mutations require an explicit button press; scheduled mutations run only through a user-configured `chrome.alarms` schedule. Preserve the confirmation prompt before clearing stored data.
- Every bulk path goes through `bulkAction()` in `src/popup.js`: preview → confirm → chunked execution (chunks of 10) → per-item results → run record. Do not bypass it.
- Helpers abort on HTTP **429/403** and after **3 consecutive failures**, and honour a page-world cancel flag (`window.__IGTOOLS_CANCEL__`, set via `pageSetCancel`). The Settings `delayMs` value **is** consumed (delayMin = setting, delayMax = setting × 1.4).
- Never persist authentication/session credentials (cookies, CSRF tokens, or action tokens). Local graph/undo records and settings in `chrome.storage.local` are intentional.
- Daily snapshots store follower **ID sets for 30 days** and counts for **90 days** — do not extend the ID retention without checking `chrome.storage.local` quota.

## UI and code traps

- `showPanel()` must set `style.display = "block"`; clearing inline display leaves panels hidden by `.panel { display: none; }`.
- Clone list rows from `template.content.firstElementChild`, not the `<template>` element itself.
- Selection lives in `state.selection` (a Set of user ids) — checkboxes re-render from it, so selection survives re-renders. Do not keep selection in DOM state.
- List sorting is `state.sortBy` (`username` | `username-desc` | `private`) applied by `sortItems()` **before** the render-limit slice; the filter runs first, then the sort.
- Tab shortcuts live in `initNav()`: `Alt`+`1..6` and `Alt`+`[`/`]`. They are suppressed while an `INPUT`/`TEXTAREA`/`SELECT` has focus — keep that guard when adding shortcuts.
- `renderRuns()` must keep printing per-item failures (`run.failedIds` + `run.usernames`) and the abort reason — a run that stopped silently is the failure mode users cannot debug.
- `src/util.js` is both a classic browser script and a CommonJS export. Keep top-level named functions and update `module.exports` when adding shared utilities. `src/popup.js` defines its own `isInstagramUrl`, so changing only `util.js` will not affect panel behavior.
- `ensureReady()` (`src/popup.js`) calls `chrome.runtime.reload()` when `chrome.scripting`/`chrome.sidePanel` are missing, throttled by the `lastReloadAt` storage key (10 s). Expect the extension to self-reload once after an update; reopen the panel.
- The inactive-account finder checks at most 500 accounts per run, 600 ms apart, with metadata cached in `chrome.storage.local` for 24 h.
- Undo only refollows an unfollow run younger than 24 h (`isRunUndoable`); scheduled runs are stored in `runs` too, so they are undoable as well.
- `escapeHtml()` in `src/popup.js` builds its entity strings from `String.fromCharCode` — keep it that way or use a DOM API; do not paste raw entity literals into that file.

## Verification

```bash
# Fast local checks: syntax + HTML validation + all 71 unit tests
bash tests/run.sh

# Focused suites
node --test tests/util.test.js
node --test tests/page.test.js
node --test --test-name-pattern='pageUnfollow' tests/page.test.js

# Structural checks CI also runs
python3 scripts/check_html.py src/popup.html
python3 -c "import json; json.load(open('manifest.json'))"
./scripts/package.sh /tmp/dist     # release zip with manifest.json at the root
```

- Tests use Node's built-in runner and mocked cookies/`fetch`; they do not contact Instagram and provide no DOM, storage, service-worker, alarm, or real-injection coverage.
- `tests/page.test.js` extracts named functions from `src/page-world.js` by brace matching — keep page helpers as top-level named function declarations, or update the extractor and tests together.
- CI uses Node 24 + Python 3 and targets pushes/PRs to `master`. The manifest `description` must stay ≤ 132 characters (Chrome Web Store limit) — CI checks this.
- Live verification requires an authenticated `https://www.instagram.com` tab and Chrome 116+. Reload the unpacked extension from `chrome://extensions` after manifest changes.
- `?selftest=<name>` only enables result reporting in `document.title`; it does not execute the named action. For the unfollow report, press the Unfollow button and then read the title.
