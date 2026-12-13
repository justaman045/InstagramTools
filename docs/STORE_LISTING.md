# Chrome Web Store listing — Instagram Tools

**Target version:** 0.6.0 · **Extension type:** Chrome side panel (MV3)
**Status:** copy prepared; publication blocked on the owner's Google developer
account (see "Blockers" at the bottom).

---

## 1. Short description (132 characters max — the hard store limit)

The manifest `description` is already 126 characters and CI enforces the limit:

> Manage your Instagram follow graph: non-followers, mutuals, whitelists, safe bulk unfollows and exports - all in a side panel.

## 2. Detailed description (16,000 characters max)

> **Instagram Tools** is a free, private follow-graph manager that lives in your
> browser's side panel. It uses your own logged-in Instagram session — there is
> no account to create, no server, and no paid API.
>
> ### What it does
>
> * **Follower and following lists** — see who follows you, who you follow,
>   your mutuals, and the accounts you follow that don't follow back.
> * **Segments** — one click to isolate ghosts (no picture, no posts), inactive
>   accounts, private accounts, followers you don't follow back, new followers,
>   and accounts that have churned since yesterday.
> * **Churn timeline** — a dated history of who unfollowed you and who joined,
>   built automatically from daily snapshots, plus a 7-day summary.
> * **Safe bulk actions** — follow, unfollow, block, restrict, unblock and
>   unrestrict, always with a preview of exactly who will be affected before
>   anything happens.
> * **Whitelist and blocklist** — protected accounts are never unfollowed or
>   auto-targeted, and blocklisted accounts are never followed.
> * **Undo** — every bulk run is kept for 24 hours and can be reversed in one
>   click.
> * **Schedules** — let the extension record a daily snapshot or run a cleanup
>   action at a time and on the days you choose.
> * **Import and export** — bring in a whitelist from JSON, CSV or a plain list;
>   export any list, your selection, or your whole history.
> * **Diagnostics** — one button tells you whether the Instagram endpoints the
>   extension relies on still respond.
>
> ### Safety first
>
> * A hard cap (50 actions per run by default, configurable up to 100) means a
>   run can never go further than you allowed.
> * Runs stop immediately on a rate limit (HTTP 429) or a refusal (HTTP 403),
>   and after three consecutive failures — so a blocked session is never
>   hammered.
> * The delay between actions is configurable and randomised.
> * Mutations only ever run from an explicit button press or from a schedule
>   you configured yourself.
> * Nothing is uploaded. Your graph, whitelist, snapshots and settings stay in
>   your browser's local extension storage.
>
> ### Privacy
>
> The extension's only host permission is `https://www.instagram.com/*`. It
> never reads, stores or transmits your password, cookies or CSRF token, and
> it contains no analytics, no advertising and no tracking code. List rows show
> each account's real Instagram profile picture, which your browser loads
> directly from Instagram's own image CDN — no data is sent with it and
> nothing is stored. Optional settings sync copies only your preferences to
> your own Google account — never your follow graph.
>
> ### Requirements
>
> * Chrome or Edge 116 or newer (the Side Panel API).
> * You must be logged in to instagram.com in the same browser.
>
> ### Support
>
> This is an independent, open project. Issues and questions are welcome in the
> project's repository.

## 3. Privacy practices questionnaire (answers to prepare)

| Question | Answer |
|---|---|
| Does your extension collect or transmit user data? | **No.** Data is read from `instagram.com` in the user's own browser and stored only in `chrome.storage.local`. The only network requests go to `https://www.instagram.com` and to Instagram's own image CDN, which serves the profile pictures the extension displays. |
| Is data encrypted in transit? | N/A — there is no first-party server; requests use the user's existing HTTPS session to Instagram. |
| Do you sell or transfer user data? | **No.** There is no data transfer and no third-party recipient. |
| Is the data used for ads or creditworthiness? | **No.** No advertising, no analytics SDK, no tracking code of any kind. |
| Do you collect the user's authentication credentials? | **No.** Cookies, CSRF tokens and action tokens are read inside the Instagram page at call time and never persisted or sent anywhere. |
| Why does the extension request `scripting` and host access to Instagram? | To read and mutate the follow relationship using the page's own session, which is what lets the extension work without a backend or a paid API. |
| Why does the extension request `alarms` and `notifications`? | For user-configured scheduled actions and the daily snapshot, plus a notification when a scheduled run finishes. |
| Why `storage` and `sidePanel`? | `storage` persists the whitelist, blocklist, snapshots and settings locally; `sidePanel` provides the UI surface. |
| Is the extension a single-purpose extension? | **Yes** — managing the user's own Instagram follow graph. |
| Does the extension use remote code? | **No.** All code is packaged in the extension; no remote scripts are executed. |
| Does the extension use userScripts / the `userScripts` permission? | **No.** The permission was evaluated and deliberately not adopted; it requires Chrome 120+ plus explicit user opt-in and is unnecessary here. |
| Data deletion instructions | Settings → Data → "Clear all stored data" removes everything; uninstalling the extension also removes its storage. |

> **Profile pictures (v0.6.0).** List rows show each account's real Instagram
> profile picture. The image is requested by the browser straight from the CDN
> URL Instagram returns in its own API response, and nothing is stored or sent
> by the extension. No extra host permission is required. The wording above
> reflects this accurately.

## 4. Category and listing metadata

| Field | Value |
|---|---|
| Category | Social & Communication |
| Language | English (United States) |
| Type | Extension |
| Item ID | assigned on first upload |
| Support URL | the repository's issue tracker |
| Homepage / privacy policy URL | the repository's `docs/PRIVACY.md` (raw URL) |
| Official site | the repository URL |
| Contains ads | No |
| In-app purchases | No |
| User data collection | No |
| User data sharing | No |
| Promotional content | No |
| Extensions (tab) / Single purpose | Single purpose |
| Manifest V3 | Yes |
| Minimum Chrome version | 116 |

## 5. Screenshot checklist

Required: 1280×800 or 640×400, PNG, no more than 5 per locale.

The v0.6.0 UI has **four** views (Home, Lists, Tools, Settings) behind a left
icon rail. Capture the side panel at its natural width, scaled up.

1. **Home → Overview** — the icon rail, the four stat tiles (followers,
   following, mutuals, non-followers), the 7-day churn chips, the follower-growth
   chart with its legend and the 7d/30d/90d range switch, and the non-follower
   list with real profile pictures.
2. **Lists** — the single "view" picker open (Everyone, Followers, Following,
   Mutuals, Non-followers, Ghosts, Inactive, New followers, Churned, Whitelist,
   Blocklist) with the search box, the sort control and rows showing avatars.
3. **The preview modal** — the confirmation card listing the exact accounts a
   bulk action will touch, with the "N skipped (hard cap 50)" / "N protected by
   whitelist" summary. *This is the single most important screenshot — it is
   the safety story.*
4. **Lists with a selection** — the floating selection bar at the bottom
   (All / None / Invert / Export / Whitelist / Blocklist / Follow / Unfollow)
   over the account rows.
5. **Tools** — the seven tool tiles, one opened, showing the undo-centre run
   history with per-item failures.

Optional extras (if more slots are allowed): the profile inspector drawer, the
diagnostics panel, the schedule centre with the weekday picker, and the
dark-theme variant of the Home view.

All screenshots must use fake accounts — the preview harness
(`scripts/preview.js`) generates a synthetic 500-account graph for exactly
this purpose.

## 6. Release checklist before the first upload

- [ ] Bump `version` in `manifest.json` (versions must increase monotonically).
- [ ] Run `bash tests/run.sh` — syntax, HTML validation and the unit tests.
- [ ] Run `./scripts/package.sh /tmp/dist` and upload
      `instagramtools-<version>.zip`; **manifest.json must be at the zip root**
      (the packaging script guarantees this). The same archive is published
      automatically as `instagramtools.zip` on every green push to `master`,
      so it can be downloaded from the GitHub release instead of built.
- [ ] Verify the description is ≤ 132 characters (CI checks this).
- [ ] Confirm all five screenshots are current and show no real usernames.
- [ ] Confirm the privacy policy URL is publicly reachable.
- [ ] Answer the privacy practices questionnaire using the table in section 3.
- [ ] Install the packaged zip as an unpacked extension and smoke-test the
      panel, one list, one preview and one mutation with a hard cap of 1.
- [ ] After upload, record the assigned item ID in the repository README.

## 7. Blockers and notes

- **No Google developer account yet.** Chrome Web Store registration requires a
  Google account and a one-time developer registration fee. The developer
  contact email becomes **immutable** after registration, so use a dedicated
  address rather than a personal one. This is the only thing preventing
  publication — all store-readiness work above is done.
- **GitHub Releases is the current distribution channel.** Until the Store
  account exists, builds are published automatically on every green push to
  `master` at
  <https://github.com/justaman045/InstagramTools/releases/latest/download/instagramtools.zip>.
  A user downloads the zip, unpacks it and loads it with **Load unpacked**.
  The repository is public (MIT), so the source is auditable.
- **Branch protection is now enabled.** It was unavailable while the
  repository was private; making it public restored it. The `test` check must
  pass before a pull request merges, and the local `.githooks/pre-push` guard
  still covers direct pushes by the owner. See `CHANGELOG.md` and `AGENTS.md`.
- **Live verification is still outstanding** for multi-ID unfollow/follow,
  block/restrict, scheduled runs, 429 abort and undo — those need an
  authenticated Instagram session and cannot be exercised in CI.
