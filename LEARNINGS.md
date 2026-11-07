# Learnings: Instagram Tools Extension (v0.4.0)

## Project Context
- Free, dependency-free Manifest V3 Chrome extension for Instagram follow-graph management
- Opens in Chrome Side Panel (persists while browsing profiles in new tabs)
- Uses only user's own logged-in web session — no paid/third-party API
- Extension ID: `ccoapdmoomjlfmoapkopgefmkodhbdjn` (installed unpacked)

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
- Duplicated `pageGetLists`/`pageUnfollow` in background.js — kept in sync manually (drift risk)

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
- 1.2–2.0s randomized delay between mutations
- Stop on first 3 consecutive failures or any 429/403
- Progress bar + toast notifications during bulk operations

---

## 5. Testing Strategy (no dependencies)

### `node:test` (built-in, no npm packages)
- Pure utility functions: `tests/util.test.js` (32 tests)
- Page-world functions with mocked `fetch`/`document.cookie`/`window.fb_dtsg`: `tests/page.test.js` (9 tests)
- Functions extracted from `popup.js` source via brace-matching + `AsyncFunction` constructor
- Globals installed per-test, cleaned up after

### CI/CD
- `.github/workflows/ci.yml` — GitHub Actions on push/PR
- Steps: syntax checks (`node --check`), manifest validation, HTML structure check, test suite, icon verification
- Local runner: `tests/run.sh`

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

## 8. Styling System (CSS variables)
```
--ig-gradient: linear-gradient(45deg, #f09433, #e6683c, #dc2743, #cc2366, #bc1888)
--bg / --surface / --border / --text / --text-secondary
--primary (#0095f6) / --danger (#e1306c) / --success (#2a9d4f) / --warn (#f5a623)
--radius (8px) / --shadow / --transition (150ms ease)
```
- Dark mode via `prefers-color-scheme`
- Reduced motion via `prefers-reduced-motion`
- Toast notifications, skeleton loading, progress bars, count-up cards

---

## 9. Remaining Risks / Known Limitations

| Issue | Mitigation |
|-------|------------|
| Background vs popup code duplication | Keep `pageGetLists`/`pageUnfollow` in sync manually |
| `fb_dtsg` token rotation | Always read fresh from `window.fb_dtsg` at call time |
| GraphQL doc_ids may change | Re-capture if mutations start failing |
| Rate limits (429) | Stop on first 429, surface message to user |
| No backend — all state in `chrome.storage.local` | Data cleared on extension uninstall |
| `lsd` from cookie may be absent | Fall back to `window.lsd.token` |

---

*Documented: Sat Nov 07 2026*
