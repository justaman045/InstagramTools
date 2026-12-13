# Privacy Policy — Instagram Tools

**Last updated: 14 December 2026 · Version 0.6.0**

Instagram Tools is a free Chrome/Edge extension (Manifest V3) that helps you
manage your own Instagram follow graph. It is developed and maintained by a
single individual and has no backend, no third-party API and no paid service.

The extension's source code is **open and public** (MIT licence) at
<https://github.com/justaman045/InstagramTools>, and every green build of
`master` is published there as a downloadable zip. Making the code public
changes nothing about your data: the extension still runs entirely in your
browser, talks only to Instagram, and stores nothing outside your browser
profile.

## What the extension does with your data

| Data | Where it goes | Stored? |
|---|---|---|
| Your Instagram session (cookies, `fb_dtsg` action token) | Stays inside the Instagram page your browser is already logged in to | **Never stored, never read by the extension outside the page, never transmitted** |
| Your follower / following lists | Read from `instagram.com` in your browser and rendered in the side panel | Yes — locally, in your browser's extension storage |
| Profile pictures (`profile_pic_url`) | Requested directly by your browser from Instagram's own image CDN (`*.cdninstagram.com`) so avatars can be shown in list rows | No — the image is displayed, never cached or stored by the extension |
| Whitelist, blocklist, snapshots, run history, settings | Stored locally in your browser's extension storage | Yes — locally only |
| Any of the above | Any third-party server | **Never.** The extension makes no requests other than to `https://www.instagram.com` and Instagram's own image CDN |

The extension's only host permission is `https://www.instagram.com/*`.

### About the profile-picture requests

As of v0.6.0 the list rows show the real Instagram profile picture of each
account. That image is loaded by the browser directly from the CDN URL that
Instagram itself returns inside the follow-list API response. The extension:

- sends **no data of your own** to the CDN — the request carries only the
  image URL that Instagram supplied, plus the ordinary browser headers for
  that host;
- stores **nothing** — no avatar is written to `chrome.storage`, the cache or
  any other persistent store;
- contacts **no other host** — if the image cannot be loaded, the row falls
  back to a generated gradient avatar with the account's initials.

Loading the pictures does mean the CDN sees the request in the same way it
sees any request for an Instagram-hosted image in your browser. The image
hostnames are covered by Instagram's own privacy policy.

## Local storage

Everything the extension remembers (follow graph, whitelist, blocklist,
snapshots, undo history, settings) lives in `chrome.storage.local` inside your
browser profile. If you enable **Sync settings**, only the settings object is
copied to `chrome.storage.sync` so it can follow you to another browser — your
graph, whitelist and snapshots are never synced.

## Removing your data

* **Settings → Data → Clear all stored data** removes every stored item
  immediately.
* Uninstalling the extension removes the extension's storage as well.
* Your Instagram session remains under Instagram's control — the extension
  never copies it.

## Permissions and why they are needed

| Permission | Why |
|---|---|
| `storage` | Save the whitelist, snapshots, settings and undo history locally |
| `activeTab` | Act on the Instagram tab you opened the panel from |
| `scripting` | Run the read/mutation requests inside that page, using your own session |
| `sidePanel` | Show the interface in Chrome's side panel |
| `alarms` | Run scheduled actions and the daily snapshot |
| `notifications` | Tell you when a scheduled action finished |
| `https://www.instagram.com/*` | The only site the extension talks to |

Profile pictures are ordinary image requests made by the page, so they need no
additional host permission.

## Analytics and tracking

There is none. The extension contains no telemetry, no tracking, no analytics
SDK and no advertising.

## Contact

Questions or concerns: open an issue in the project's repository.
