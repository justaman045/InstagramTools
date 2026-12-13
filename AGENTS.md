# InstagramTools — agent guide

Free Chrome/Edge Manifest V3 extension that opens in Chrome's **side panel** and manages an Instagram follow graph using the user's own logged-in session (no backend, no paid API). Public git remote (MIT), version 0.6.0 — every green push to `master` publishes a GitHub Release.

## Project shape

- Chrome/Edge Manifest V3 extension in vanilla JavaScript. No `package.json`, lockfile, bundler, build step, lint, or typecheck configuration.
- Despite the `popup.*` names, the UI is a **side panel** (`manifest.json` → `side_panel.default_path = src/popup.html`), not an action popup. Clicking the toolbar icon opens the panel; profile links open in new tabs so the panel and its state stay mounted.
- Runtime entrypoints: `src/popup.html` loads `src/util.js`, then `src/page-world.js`, then `src/popup.js`; `src/background.js` is the service worker (it loads the same helpers via `importScripts("page-world.js")`).
- Persistent data uses `chrome.storage.local`; the active panel view uses `chrome.storage.session`; optionally `chrome.storage.sync` mirrors **settings only**.
- There is no content script. `src/popup.js` owns the panel UI; `src/page-world.js` owns the helpers injected into the Instagram tab; `src/background.js` owns alarms and side-panel behaviour.
- `scripts/` holds dev-only tooling (packaging, HTML validation, the Playwright preview harness). `scripts/package.sh` ships **only** `manifest.json`, `src/` and `icons/`, so the preview harness never reaches the store build.

## The UI architecture (v0.6.0)

- **Shell**: a 56 px **left icon rail** (`.rail`, `.railBtn`) + a 48 px sticky app bar (`.appBar`) + one scrolling column (`.scrollArea`). Four top-level views: **Home · Lists · Tools · Settings**.
- **Class contract — do not rename**:
  - `.tab` → the four rail views (`data-tab="home|lists|tools|settings"`).
  - `.panel` → the view containers (`#panel-home`, `#panel-lists`, `#panel-tools`, `#panel-settings`).
  - `.subtab` → the **inner tabs inside Home** (Overview / Activity, `data-section`).
  - `.row`, `.rowCheck`, `.rowInfo`, `.rowMeta`, `.profileLink` → list rows, cloned from `template#rowTmpl`.
  - `.nonFollowerCheck` → the checkbox class used by the Home non-follower list; `.dayChk` → the schedule weekday checkboxes.
- **One view picker**: the Lists screen uses a single grouped `<select id="segmentSelect">` over all 13 entries of `SEGMENTS`. `state.segment` is the source of truth; `state.activeList` is only a derived mirror. When you add a view, add it to `SEGMENTS` in `src/util.js` and teach `applySegment()` to resolve it.
- **Design tokens only**: every colour in `src/popup.css` lives in the token block delimited by `TOKENS:BEGIN` / `TOKENS:END`. Everything else uses `var(--token)`. `tests/ui.test.js` fails on a raw hex outside that block, on an orphaned class selector, on an unresolved `<use href="#i-…">`, on a missing id, and on a broken class contract.
- **Icons**: one inline `<svg class="sprite">` with `<symbol id="i-*">` definitions at the top of `src/popup.html`. External SVG sprite files are blocked by the extension CSP. Add a symbol *and* reference it in the same change — the icon test resolves both directions.
- **Avatars**: rows show the real Instagram profile picture (`user.pic` / `profile_pic_url`) via `avatarEl()`, with a deterministic gradient + initials fallback (`avatarInitials` / `avatarHue` in `src/util.js`). This is the only feature that loads images from Instagram's CDN — see `docs/PRIVACY.md`.
- **Theme + density**: `data-theme` (`system|light|dark`) and `data-density` (`comfortable|compact`) are set on `<html>` by `applyAppearance()` from the stored settings.
- **Chart**: `renderChart()` draws the growth chart from `state.snapshots`; `state.chartRange` selects 7/30/90 days; the hover handler re-draws and positions `#chartTooltip` using `chartState.geometry`.
- **Preview harness**: `node scripts/preview.js` renders the panel in Chromium with a stubbed `chrome.*` API and a synthetic 500-account graph. Playwright is *not* a project dependency — install it anywhere and set `IG_PREVIEW_PLAYWRIGHT`, or set `IG_PREVIEW_CHROME` to a local browser.

## The release pipeline (v0.6.0+)

- `.github/workflows/ci.yml` has **two jobs**: `test` (the existing checks) and `release` (`needs: test`). The release job only runs for `push` to `master` or a manual `workflow_dispatch` on `master` — never for pull requests.
- **Every push to `master` produces a release.** The workflow-level concurrency uses `queue: max` and deliberately has **no `cancel-in-progress`** — the default (`queue: single`) cancels the pending run and would silently drop a release. `queue: max` and `cancel-in-progress: true` are mutually exclusive (workflow validation error), so never add the latter back.
- **Build number = `github.run_number`.** It is monotonic per workflow and identical across re-runs of the same run, which makes the whole job idempotent: a re-run reuses the same tag and `gh release upload --clobber` replaces the asset.
- **Tag** `v<manifest-version>-build.<n>` (e.g. `v0.6.0-build.42`); **asset** `instagramtools.zip` (constant name, so `/releases/latest/download/instagramtools.zip` is a stable URL).
- **The extension version is stamped** to `<manifest-version>.<n>` (e.g. `0.6.0.42`) into the *built* `manifest.json` only — the committed manifest stays `0.6.0`. Chrome allows 1–4 dot-separated integers, each 0–65535, so the 4-part stamp is legal and strictly increasing.
- **Publish order matters**: `gh release create --draft` → `gh release upload --clobber` → `gh release edit --draft=false --latest`. `gh release create <tag> <files>` is *not* atomic (it creates a draft, uploads, then publishes), so never pass the asset to it directly — a failure mid-way would publish a release page with no downloadable asset.
- The release job holds `permissions: contents: write`; the `test` job keeps `contents: read`. Auth is the preinstalled `gh` CLI via `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`.
- Third-party actions are **pinned to full commit SHAs** (the version is in a trailing comment). `.github/dependabot.yml` keeps the pins current — do not un-pin them, and do not delete the dependabot config.
- `scripts/package.sh` ships **only** `manifest.json`, `src/` and `icons/`. The release job asserts that no `scripts/`, `tests/`, `docs/` or `.github/` path leaks into the zip.
- The repo is **public** (MIT). Never commit secrets, tokens, Notion URLs or absolute local paths — the whole history is public.
- `master` is **branch-protected**: the `test` check must pass before a pull request merges. Admins are exempt, so direct pushes still work and `.githooks/pre-push` is the real guard on that path.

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
- View shortcuts live in `initNav()`: `Alt`+`1..4` (the four rail views) and `Alt`+`[`/`]`. They are suppressed while an `INPUT`/`TEXTAREA`/`SELECT` has focus — keep that guard when adding shortcuts.
- `renderRuns()` must keep printing per-item failures (`run.failedIds` + `run.usernames`) and the abort reason — a run that stopped silently is the failure mode users cannot debug.
- `src/util.js` is both a classic browser script and a CommonJS export. Keep top-level named functions and update `module.exports` when adding shared utilities. `src/popup.js` defines its own `isInstagramUrl`, so changing only `util.js` will not affect panel behavior.
- `ensureReady()` (`src/popup.js`) calls `chrome.runtime.reload()` when `chrome.scripting`/`chrome.sidePanel` are missing, throttled by the `lastReloadAt` storage key (10 s). Expect the extension to self-reload once after an update; reopen the panel.
- The inactive-account finder checks at most 500 accounts per run, 600 ms apart, with metadata cached in `chrome.storage.local` for 24 h.
- Undo only refollows an unfollow run younger than 24 h (`isRunUndoable`); scheduled runs are stored in `runs` too, so they are undoable as well.
- `escapeHtml()` in `src/popup.js` builds its entity strings from `String.fromCharCode` — keep it that way or use a DOM API; do not paste raw entity literals into that file.
- Toasts and new UI strings should be set with `textContent` (or DOM nodes), never `innerHTML`, unless the string is escaped by `escapeHtml()`.

## Verification

```bash
# Fast local checks: syntax + HTML validation + all 94 unit tests
bash tests/run.sh

# Focused suites
node --test tests/util.test.js
node --test tests/page.test.js
node --test tests/ui.test.js
node --test --test-name-pattern='pageUnfollow' tests/page.test.js

# Structural checks CI also runs
python3 scripts/check_html.py src/popup.html
python3 -c "import json; json.load(open('manifest.json'))"
./scripts/package.sh /tmp/dist     # release zip with manifest.json at the root

# Simulate the release job locally (stamps the version, builds, renames)
FULL="0.6.0.999"
python3 -c "import json;m=json.load(open('manifest.json'));m['version']='$FULL';json.dump(m,open('manifest.json','w'),indent=2)"
bash scripts/package.sh /tmp/dist
mv "/tmp/dist/instagramtools-$FULL.zip" /tmp/dist/instagramtools.zip
git checkout manifest.json          # the committed manifest stays 0.6.0
unzip -Z1 /tmp/dist/instagramtools.zip

# Dev-only UI preview (needs Playwright installed somewhere)
node scripts/preview.js --out /tmp/opencode/ig-preview
```

- Tests use Node's built-in runner and mocked cookies/`fetch`; they do not contact Instagram and provide no DOM, storage, service-worker, alarm, or real-injection coverage.
- `tests/page.test.js` extracts named functions from `src/page-world.js` by brace matching — keep page helpers as top-level named function declarations, or update the extractor and tests together.
- `tests/ui.test.js` reads `src/popup.html`, `src/popup.css` and `src/popup.js` as text — it does not need a DOM.
- CI uses Node 24 + Python 3 and targets pushes/PRs to `master`. The manifest `description` must stay ≤ 132 characters (Chrome Web Store limit) — CI checks this. CI runs `actions/checkout`, `actions/setup-node`, `actions/setup-python` and `actions/upload-artifact`, all pinned to commit SHAs.
- Live verification requires an authenticated `https://www.instagram.com` tab and Chrome 116+. Reload the unpacked extension from `chrome://extensions` after manifest changes.
- `?selftest=<name>` only enables result reporting in `document.title`; it does not execute the named action. For the unfollow report, press the Unfollow button and then read the title.
