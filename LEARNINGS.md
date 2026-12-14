# Learnings: Instagram Tools Extension (v0.6.0)

## Project Context
- Free, dependency-free Manifest V3 Chrome extension for Instagram follow-graph management
- Opens in Chrome Side Panel (persists while browsing profiles in new tabs)
- Uses only user's own logged-in web session — no paid/third-party API
- Extension ID: `ccoapdmoomjlfmoapkopgefmkodhbdjn` (installed unpacked)
- Version 0.6.0 — public MIT repository, distributed as a build-numbered
  GitHub Release on every green `master` push (see §12)

---

## 1. Architecture Lessons

### Main-world injection is mandatory for writes
- `window.fb_dtsg` (Instagram's action token) only exists in the page's MAIN world, not in isolated content-script worlds
- All Instagram calls (reads + mutations) must run via `chrome.scripting.executeScript({ world: "MAIN", func: ..., args: [...] })`
- Content scripts cannot read `window.fb_dtsg` and previously caused HTML/non-JSON responses

### Side panel stays mounted
- Because the UI is in the side panel (`side_panel.default_path`), opening profile links (`target="_blank"`) does NOT unload the panel or force re-fetching the follow graph
- This was a key user requirement — verified working

### Service worker is stateless
- `src/background.js` runs as a service worker — no persistent DOM, no `window`/`document`
- It can call `chrome.scripting.executeScript` but functions must be self-contained (no closures over panel state)
- ~~Duplicated `pageGetLists`/`pageUnfollow` in background.js — kept in sync manually (drift risk)~~ — **Fixed in v0.5.0.** There is now exactly one copy of every injected helper, in `src/page-world.js`, loaded by the panel via a `<script>` tag and by the service worker via `importScripts("page-world.js")`. A static test fails the suite if the panel or the worker re-defines one, because the copies had already drifted once (different return fields, timeouts, error contracts).

---

## 2. Endpoint Discoveries (captured live via WebBridge)

### Working REST endpoints
| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/v1/friendships/{ds_user_id}/following/` | GET | Paginated following list |
| `/api/v1/friendships/{ds_user_id}/followers/` | GET | Paginated followers list |
| `/api/v1/friendships/destroy/{id}/` | POST | Unfollow (needs `user_id` + `fb_dtsg`) |
| `/api/v1/friendships/create/{id}/` | POST | Follow (needs `user_id` + `fb_dtsg`) |
| `/api/v1/friendships/show/{id}/` | GET | Relationship status (blocking, restricted, following, etc.) |

### Gone/404 legacy REST endpoints (do not use)
- `/api/v1/users/web_profile_info/` → 404
- `/api/v1/feed/user/{id}/` → 404
- `/api/v1/web/search/topsearch/` → 404
- `/api/v1/blocked/` → 404
- `/api/v1/restricted/` → 404
- `/api/v1/friendships/besties/` → 400 (useragent mismatch)
- `/api/v1/friendships/set_besties/` → 404
- `/api/v1/users/{id}/info/` → 429 (rate limited)

### Working GraphQL mutations (captured via fetch hook + UI drive)
| Mutation | doc_id | Variables |
|----------|--------|-----------|
| `usePolarisBlockManyMutation` | `39536170752648758` | `{"target_user_ids":[id]}` |
| `usePolarisUnblockMutation` | `28470365199292368` | `{"target_user_id":id}` |
| `usePolarisRestrictMutation` | `28678135555209082` | `{"target_user_ids":[id]}` |
| `usePolarisUnrestrictMutation` | `29456204210646604` | `{"target_user_id":id}` |

### Working GraphQL queries (captured via fetch hook + profile navigation)
| Query | doc_id | Variables | Purpose |
|-------|--------|-----------|---------|
| `PolarisProfilePageContentQuery` | `40158838120366999` | `{"enable_integrity_filters":true,"id":<numeric_id>}` | Profile meta (id, username, is_private, media_count, follower_count, following_count) |
| `PolarisProfilePostsQuery` | `29381932311430176` | `{"data":{...},"username":<username>}` | Last post timestamp |

**Key insight:** `PolarisProfilePageContentQuery` requires a **numeric `id`**, not a username. Passing a username as `id` returns `field_exception`. Must resolve username→id first (see section 4).

### Headers required for GraphQL
```
content-type: application/x-www-form-urlencoded
x-ig-app-id: 936619743392459
x-asbd-id: 359341
x-fb-friendly-name: <query/mutation name>
x-fb-lsd: <lsd from cookie>
x-requested-with: XMLHttpRequest
x-csrftoken: <csrftoken from cookie> (in body as fb_dtsg, not header)
```
Body: `fb_dtsg=<token>&doc_id=<id>&variables=<json>`

---

## 3. Bugs Found and Fixed

### Critical bugs (broken functionality)
1. **Lists tab subtabs did nothing** — no click handlers on `.subtab` buttons. Fixed by adding `initListSubtabs()`.
2. **Panels stayed blank** — `showPanel()` set `style.display = ""` which kept CSS `.panel { display: none; }` active. Fixed to `style.display = "block"`.
3. **Growth chart labels cut off** — canvas height 110px but labels drawn at y=112. Fixed to y=118.
4. **`renderList` cloned `<template>` element instead of content** — `tmpl.cloneNode(true)` returned null children. Fixed to `tmpl.content.firstElementChild.cloneNode(true)`.

### Dead code removed
- `$el()` helper — never called
- `growthChart` variable — declared but unused
- `accountIndex` in STORAGE_KEYS — never read/written
- Duplicate `csvField()` in popup.js — moved to util.js
- Duplicate `renderOverviewList` logic — consolidated with `renderList` via `filterUsers`

### Logic inconsistencies fixed
- `pageGraphqlMutation` used `window.lsd.token` instead of cookie-based lsd (inconsistent with `pageGetProfileMeta`)
- Background scheduled unfollow ignored whitelist (panel unfollow respected it)
- Background `pageGetLists` missing `isPrivate`/`pic` fields

---

## 4. Key Implementation Patterns

### Username → ID resolution
Instagram's GraphQL `PolarisProfilePageContentQuery` needs a numeric `id`. To resolve a username:
```
GET /{username}/ (HTML page)
→ regex match "profilePage_(\\d+)" → numeric id
→ fallback: "userId":"(\\d+)"
```

### LSD token source
`window.lsd.token` is unreliable (often undefined). Always read `lsd` from `document.cookie`:
```
document.cookie.match(/(?:^|;\s*)lsd=([^;]+)/)
```

### Hard cap enforcement
- Default `HARD_CAP = 50`, configurable up to 100 in Settings
- Enforced in panel (unfollow, mass follow, follow-back all) AND background (scheduled actions)
- Whitelist filtering happens BEFORE cap application

### Rate limiting
- 1.2–2.0s randomized delay between mutations (now configurable: `delayMs` setting, jitter = value → value × 1.4)
- Stop on 3 consecutive failures or any 429/403 — **implemented in v0.5.0**
- Progress bar + toast notifications during bulk operations
- Bulk runs execute in chunks of 10 so progress and cancellation are real

---

## 5. Testing Strategy (no dependencies)

### `node:test` (built-in, no npm packages)
- Pure utility functions: `tests/util.test.js` (63 tests)
- Page-world functions with mocked `fetch`/`document.cookie`/`window.fb_dtsg`: `tests/page.test.js` (17 tests)
- UI structure guards: `tests/ui.test.js` (14 tests) — id/class parity between
  HTML and JS, icon-symbol resolution, orphan-CSS detection, and a check that
  no raw hex colour escapes the design-token block
- **94 tests total**, run by `bash tests/run.sh` (syntax + HTML validation +
  the whole suite)
- Functions extracted from `src/page-world.js` source via brace-matching + `AsyncFunction` constructor
- Globals installed per-test, cleaned up after
- **Static self-containment test**: every injected helper is parsed and checked
  for free identifiers — a helper that closes over panel state fails the suite
  before it can fail in production

### CI/CD
- `.github/workflows/ci.yml` — GitHub Actions on push/PR to `master`, **two
  jobs**: `test` and `release` (`needs: test`)
- `test` steps: syntax checks (`node --check`, now including `src/page-world.js`),
  manifest validation, HTML structure check (`scripts/check_html.py`, a real
  stack-based parser — the old inline regex checker reported valid HTML as
  unclosed), test suite, icon verification, manifest-description length check
- `release` steps: stamp `github.run_number` into the shipped manifest version
  → `scripts/package.sh` → verify the zip (manifest at the root, no
  `scripts/`/`tests/`/`docs/`/`.github/` leakage, version matches) → upload
  the artifact → publish the GitHub Release
- The `release` job alone holds `permissions: contents: write`; `test` keeps
  `contents: read`
- **Third-party actions are pinned to full commit SHAs** (version in a
  trailing comment) and kept current by `.github/dependabot.yml`
- **`master` is branch-protected** — the `test` check must pass before a pull
  request merges. Admins are exempt, so direct pushes still work and the
  local `.githooks/pre-push` guard remains the real check on that path.
  (Protection was unavailable while the repo was private; it became free once
  the repository was made public.)
- Local runner: `tests/run.sh`
- Release packaging: `scripts/package.sh` (manifest.json at the zip root, as
  the Chrome Web Store requires) — it is also the release job's build step

### Selftest hooks
- `?selftest=<tool>` on panel URL reports `{ok, ...}` in `document.title`
- Checkable via `list_browser_tabs` / CDP without scripting the panel
- Existing: `panel`, `unfollow`

---

## 6. WebBridge / CDP Notes (for live testing)

### WebBridge daemon at `http://127.0.0.1:10086`
- Session name must be consistent across calls (e.g., `ig-qa`)
- Always send JSON as file body (`--data-binary @file`), never inline with `curl -d` (shell quoting corrupts JSON)
- `evaluate` runs in the page's main world — good for testing page-world functions
- `network start/list/detail` captures requests and responses
- `snapshot` returns accessibility tree with `@e` refs for clickable elements
- `cdp Target.createTarget` can open extension URLs (`chrome-extension://<id>/...`) as tabs
- `cdp Target.closeTarget` is BLOCKED for extension pages

### Testing flow for live session
1. Navigate to Instagram profile via WebBridge `navigate`
2. Start network capture
3. Trigger action via `snapshot` + `click` on `@e` refs
4. Stop capture, `network detail` to read request body/headers
5. Replay from main world via `evaluate` before wiring into UI

---

## 7. Manifest Requirements (v0.4.0)
```json
{
  "manifest_version": 3,
  "permissions": ["storage", "activeTab", "scripting", "sidePanel", "alarms", "notifications"],
  "host_permissions": ["https://www.instagram.com/*"],
  "background": { "service_worker": "src/background.js" },
  "side_panel": { "default_path": "src/popup.html" },
  "action": { "default_title": "Instagram Tools", "default_icon": {...} }
}
```
- Must reload extension from `chrome://extensions` after manifest changes
- Chrome 116+ required for Side Panel API

---

## 8. Styling System (rewritten in v0.6.0)
The CSS was rewritten from scratch in v0.6.0 — the two conflicting CSS eras
(v0.4.0 and the v0.5.0 append) are gone. Every colour now lives in a single
token block delimited by `TOKENS:BEGIN` / `TOKENS:END`; everything else uses
`var(--token)`.
```
Typography   --font-2xs…--font-2xl / --leading-tight / --leading-normal / --font-sans / --font-mono
Spacing      --space-1…--space-6 (4 → 32px)
Radii        --radius-xs / --radius-sm / --radius-md / --radius-lg / --radius-full
Surfaces     --surface-canvas / --surface-1 / --surface-2 / --surface-3 / --surface-raised
             --surface-overlay / --surface-scrim / --surface-hover
Ink          --ink-900 / --ink-700 / --ink-500 / --ink-400 / --ink-300
Lines        --line-1 / --line-2
Accent       --accent / --accent-strong / --accent-ink / --accent-soft / --accent-faint
             --ig-gradient (135deg, #f9ce34 → #ee2a7b → #6228d7)
Status       --success / --danger / --warn / --info  (+ a *-soft variant each)
Shadows      --shadow-1 / --shadow-2 / --shadow-3
Motion       --dur-fast (120ms) / --dur-base (180ms) / --ease
Layout       --rail-w (56px) / --bar-h (48px) / --body-size / --row-* / --avatar-size / --control-h
```
- **Theme** — `data-theme` is set on `<html>` by `applyAppearance()` from the
  stored setting (`system | light | dark`). The dark palette is a parallel set
  of `--d-*` tokens applied either by `@media (prefers-color-scheme: dark)` +
  `:root:not([data-theme="light"])` (the *system* case) or by
  `:root[data-theme="dark"]` (the explicit case). One `var()` call site works
  in all three modes.
- **Density** — `data-density` (`comfortable | compact`) overrides
  `--body-size`, `--row-pad-*`, `--row-gap` and `--avatar-size` under
  `:root[data-density="compact"]`.
- Reduced motion via `prefers-reduced-motion: reduce`
- The Instagram gradient is **reserved** for the logo, progress, primary CTA
  and focus rings; the rest of the UI stays neutral.
- Toast notifications, skeleton loading, progress bars, count-up cards

---

## 9. Remaining Risks / Known Limitations

| Issue | Mitigation |
|-------|------------|
| Background vs popup code duplication | **Fixed in v0.5.0** — shared `src/page-world.js`, loaded by the panel (`<script>`) and the worker (`importScripts`); a test blocks re-duplication |
| `fb_dtsg` token rotation | Always read fresh from `window.fb_dtsg` at call time |
| GraphQL doc_ids may change | Re-capture if mutations start failing; the Diagnostics panel surfaces which endpoints still answer |
| Rate limits (429) | Abort the run, surface the reason; stop after 3 consecutive failures |
| No backend — all state in `chrome.storage.local` | Data cleared on extension uninstall |
| `lsd` from cookie may be absent | Fall back to `window.lsd.token` |
| Blocked/Restricted account lists | The old REST endpoints are 404; viewing these lists needs a fresh GraphQL capture (open research spike) |
| Instagram private API churn | Every endpoint assumption is isolated in `src/page-world.js`; the Diagnostics panel checks them on demand |

---

## 10. Update — 2026-12-12 (v0.5.0)

**Architecture change.** Page-world helpers moved from `popup.js` to
`src/page-world.js` and are shared verbatim with the service worker via
`importScripts`. The panel and the worker had drifted (the worker's copy of
`pageGetLists` returned no `mutuals` and no `username`), and — worse — the
panel's copies closed over panel-side constants, so they failed when actually
injected.

**The serialization lesson (hard-won).** `chrome.scripting.executeScript`
serializes the function *source*. Anything the body closes over must exist in
the page. `DELAY_MIN`/`DELAY_MAX` did not, so every multi-ID run threw a
`ReferenceError`; `pageBlock()` and friends called `pageGraphqlMutation` by
free name, so they threw immediately. The mocked tests hid both because they
installed the missing globals. The fix is now enforced by a static test.

**New capabilities.** Segments (ghosts / inactive / private / churn), daily
churn timeline from follower ID sets (30-day retention), preview + confirm
before every bulk action, cancellation, an undo centre, a blocklist, persistent
selection, import/export, a profile inspector, a diagnostics panel, settings
sync, and a schedule centre with five actions.

**New safety behaviour.** 429/403 abort, 3-consecutive-failure stop, the
`delayMs` setting actually consumed, chunked execution so progress and
cancellation are real, and every bulk action previewed before it runs.

---

## 11. Update — 2026-12-13 (v0.6.0 UI redesign)

**Architecture change.** The panel was rebuilt around a 56 px **left icon rail**
+ a 48 px sticky app bar + one scrolling column, and the information
architecture was consolidated from six tabs to four: **Home** (Overview +
Activity as inner tabs) · **Lists** · **Tools** · **Settings** (Export/Import,
Privacy and Data folded in). All seven pre-existing capabilities stayed
reachable. `src/popup.css` was rewritten from scratch — the two conflicting CSS
eras are gone, along with the dead `main {}` rule and the magic `top: 42px` tab
offset.

### One view picker, not two overlapping ones
The old Lists screen had `state.segment` (11 entries) **and**
`state.activeList` (6 entries) describing overlapping account sets, with two
controls that could disagree. v0.6.0 replaced both with a **single grouped
`<select id="segmentSelect">`** over 13 entries defined in `SEGMENTS`
(`src/util.js`). `state.segment` is the single source of truth and
`state.activeList` is now only a derived mirror. **Adding a view means adding
to `SEGMENTS` and teaching `applySegment()` to resolve it** — no second
registry to keep in sync.

### Structural tests are the safety net for a full rewrite
With no DOM in the test environment, a CSS+HTML+JS rewrite is guarded by
`tests/ui.test.js` (14 guards) reading the three files **as text**:
id/class parity between HTML and JS, icon-symbol resolution, orphan-CSS
detection, a broken class contract, and a check that **no raw hex colour
escapes the `TOKENS:BEGIN`/`TOKENS:END` block**. These caught the class of
mistake that a visual review misses entirely.

### The class contract is the API
`.tab` (the four rail views), `.panel` (the view containers), `.subtab` (the
inner tabs inside Home), `.row` / `.rowCheck` / `.rowInfo` / `.rowMeta` /
`.profileLink` (list rows) are read by the JS and by the tests. **Do not
rename them** — even when the IA changes, even when a name stops being
accurate. `.subtab` was repurposed for Home's inner tabs precisely to keep the
contract intact.

### Small traps that cost real time
- `showPanel()` must set `style.display = "block"`. Clearing the inline
  display leaves the panel hidden by `.panel { display: none; }`.
- Clone list rows from `template.content.firstElementChild`, **not** the
  `<template>` element itself.
- Selection lives in `state.selection` (a `Set` of user ids), never in DOM
  state, so it survives every re-render.
- The render order is **filter → sort → render-limit slice**. `sortItems()`
  must run before the slice, or the limit truncates the wrong rows.
- `escapeHtml()` builds its entity strings from `String.fromCharCode` — keep
  it that way, or use the DOM API. Pasting raw entity literals into that file
  breaks it.
- New UI strings use `textContent` (or DOM nodes), never `innerHTML`, unless
  the string has been through `escapeHtml()`.

### External SVG sprites are blocked by the extension CSP
Icons live in **one inline `<svg class="sprite">`** at the top of
`src/popup.html`, with `<symbol id="i-*">` definitions. A separate
`sprite.svg` file cannot be referenced from an extension page. A symbol and
its reference must be added in the same change — the icon test resolves both
directions.

### Real avatars need a fallback and a privacy note
Rows show the actual Instagram profile picture (`user.pic` /
`profile_pic_url`) via `avatarEl()`, with a deterministic gradient + initials
fallback (`avatarInitials` / `avatarHue` in `src/util.js`) on error. This is
the **only** feature that loads an image from an external CDN, so the privacy
and store docs had to be corrected: the browser requests Instagram's own image
CDN directly, and the extension never caches or stores the image.

### A preview harness without adding a dependency
`node scripts/preview.js` renders the panel in a real Chromium with a stubbed
`chrome.*` API and a synthetic 500-account graph, writing screenshots for every
theme × density combination. **Playwright is deliberately not a project
dependency** — the extension ships zero dependencies and the suite uses
Node's built-in runner. Point the script at an existing install with
`IG_PREVIEW_PLAYWRIGHT=/path/to/playwright`, or set `IG_PREVIEW_CHROME` to a
locally installed browser.

### Keyboard shortcuts
`Alt`+`1..4` switches the four rail views and `Alt`+`[` / `Alt`+`]` cycles
them. Both are **suppressed while an `INPUT` / `TEXTAREA` / `SELECT` has
focus** — keep that guard, or typing a number in a filter box will change the
view.

---

## 12. Update — 2026-12-14 (public release pipeline)

**The goal.** The extension was finished but only installable by cloning a **private** repository. The owner wanted anyone to be able to install it. This section records what actually had to be true for that to work.

### A release on a private repository is still private
The fact that decides the whole design: a GitHub Release inside a private repository is visible only to collaborators. So "add a release job" does **not** create a public install path — the repository itself had to become public (MIT), which was also the option that unlocked free branch protection.

### Audit the whole history before making a repository public
Turning a repo public publishes every commit permanently, so the audit must cover history, not just the working tree:

- `git grep -IE '<secret/token/key patterns>' -- .` for the working tree
- the same grep against **every** commit (`git log --all --oneline | while read sha …; do git grep … $sha; done`)
- `git log --all --pretty=format: --name-only | sort -u` for any `.env` / `.pem` / `.key` / `.p12` ever committed
- check tracked files for absolute local paths and internal URLs
- check whether the commit-author email is already public elsewhere — if it is, publishing adds no new exposure

Here the only personal datum was the commit email, already visible in five of the owner's other public repositories, so the flip added nothing new.

### Workflow concurrency will silently drop releases
GitHub Actions concurrency semantics, verified against the current docs:

| Config | Behaviour |
|---|---|
| default (`queue: single`) | at most **one** pending run; a newly queued run **cancels** the pending one |
| `queue: max` | up to **100** pending runs wait; roughly FIFO |
| `cancel-in-progress: true` | cancels the **running** run when a new one arrives |
| `queue: max` + `cancel-in-progress: true` | **workflow validation error** — the two are mutually exclusive |

The old CI used `cancel-in-progress: true`, so a second push to `master` cancelled the first push's run — and therefore its release. For "release on every push", **nothing on the push path may cancel anything**: use `queue: max` and delete `cancel-in-progress` entirely.

### `needs:` does not cross workflow files — and `workflow_run` has a SHA trap
- `needs:` only orders jobs **inside one workflow file**. A second workflow cannot depend on the first.
- `workflow_run` can trigger a second workflow, but its `GITHUB_SHA` is the **default-branch head**, not the commit that was tested — so the zip could be built from a *different* commit than the one that passed CI. It also fires for PR runs, needing an extra branch gate.
- Putting the release job in the same file as the test job, with `needs: test`, yields the exact tested commit for free.

### `gh release create <tag> <files>` is not atomic
With assets attached it creates a **draft**, uploads, then publishes — three steps that are not a single atomic operation. If the upload dies you are left with a *published* release page whose download 404s. Do it explicitly:

```
gh release create "$TAG" --draft --target "$GITHUB_SHA" --title … --notes-file …
gh release upload "$TAG" instagramtools.zip --clobber
gh release edit "$TAG" --draft=false --latest
```

A failure now leaves an invisible draft, and a re-run repairs it. `gh release upload --clobber` deletes and re-uploads a same-named asset, which is what makes the whole job idempotent.

### Build numbers: use `github.run_number`, not a count of tags
`github.run_number` is monotonic per workflow file and **identical across re-runs of the same run** — so a re-run reuses the same tag and the job stays idempotent. Counting existing tags (`git tag --list | wc -l`) races when two runs overlap and breaks outright if tags are deleted.

### A four-part Chrome version is legal, and useful
The manifest `version` accepts **1–4 dot-separated integers**, each `0–65535`, no leading zeros, and not all zero — so `0.6.0.42` is valid. The shipped manifest can therefore carry a build number while the **committed** manifest stays at the plain release version:

```
BASE=$(jq -r .version manifest.json)          # 0.6.0
FULL="${BASE}.${GITHUB_RUN_NUMBER}"            # 0.6.0.42
```

The stamp is applied in the CI workspace only and never committed. It gives every published build a unique, strictly increasing identity — and it is already legal for a future Chrome Web Store upload, which requires versions to increase monotonically.

### `zip` can rewrite a file inside an existing archive
`zip archive.zip manifest.json` from a staging directory updates that entry in place, so the version can be stamped **after** packaging as well as before. Verified locally with `unzip -Z1`.

### Branch protection is free once a repository is public
Private repositories on a personal account need GitHub Pro; the API answers `403 — Upgrade to GitHub Pro or make this repository public to enable this feature`. Making the repo public removes the block immediately.

`enforce_admins: false` keeps **direct pushes working** while still requiring the status check on pull requests — so the existing `.githooks/pre-push` guard stays the real check on the direct-push path instead of being replaced by it.

### Action versions and supply chain
- The Node 20 action majors are deprecated and are **forced onto Node 24** with a warning annotation on the run. The Node 24 majors are `actions/checkout@v7`, `actions/setup-node@v7`, `actions/setup-python@v7`, `actions/upload-artifact@v7`, `actions/download-artifact@v8` — each declares `using: node24`.
- Resolve a tag to a commit SHA for pinning with `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` (a lightweight tag resolves straight to the commit SHA).
- Pin to the **SHA** (version kept in a trailing comment) whenever a job holds a write token, and add `.github/dependabot.yml` with `package-ecosystem: "github-actions"` — otherwise the pins silently rot.

### The stable download URL, and its brief propagation lag
A constant asset name plus the `Latest` flag gives one permanent URL:

```
https://github.com/<owner>/<repo>/releases/latest/download/instagramtools.zip
```

Right after publishing, the **API** reported the new release as `latest` while the **web redirect** still pointed at the previous one for roughly a minute. That is propagation, not a bug — re-check before concluding the `--latest` flag failed.

### Chrome cannot install a `.zip`
Chrome installs an unpacked *folder*. The documented flow is **download → extract → Load unpacked → select the folder**; to update, extract over the same folder and press **Reload**. The version on the extension card is the only way for a user to tell which build they have — another reason to stamp the build number into the manifest.

### Notion write mechanics worth remembering
- `notion-fetch` returns one string: `<page>` → `<properties>` (a JSON blob for database rows) → `<content>` (the body). Parse the two parts separately.
- Body edits are **exact string matches**. `notion-update-page` with `command: "update_content"` and a `content_updates` array of `{ old_str, new_str }` applies them all in one call; operations that match nothing come back in `warnings`, and the call fails only if *no* operation matched. That makes the response a ready-made verification signal.
- Fetch the page first, copy the strings **including** the `<code>` / `<b>` tags, and re-fetch afterwards to confirm each replacement landed.
- Database rows are edited with `command: "update_properties"`; a `title` property on a standalone page is just `{"title": "…"}`.
- Date properties are set as `date:<Property>:start` (plus `date:<Property>:is_datetime`).

---

*Documented: Sat Nov 07 2026 · Updated: Mon Dec 14 2026*
