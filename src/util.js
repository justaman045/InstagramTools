/**
 * Instagram Tools — pure utility functions.
 *
 * These functions have no dependencies on Chrome APIs, the DOM, or network.
 * They are shared between the side panel (via <script src>) and the test suite
 * (via require).
 */

"use strict";

/**
 * Escape a value for CSV output.
 */
function csvField(v) {
  const s = String(v == null ? "" : v);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/**
 * Check if a URL is an Instagram URL.
 */
function isInstagramUrl(url) {
  return typeof url === "string" && url.startsWith("https://www.instagram.com/");
}

/**
 * Filter users by a substring match on username or full name (case-insensitive).
 */
function filterUsers(items, query) {
  const f = (query || "").toLowerCase();
  if (!f) return items.slice();
  return items.filter((u) =>
    (u.username || "").toLowerCase().includes(f) ||
    (u.fullName || "").toLowerCase().includes(f)
  );
}

/**
 * Apply a hard cap to a list of IDs. Returns { ids, skipped }.
 */
function applyHardCap(ids, cap) {
  cap = Math.max(0, Math.min(cap || 0, 100));
  const capped = ids.slice(0, cap);
  const skipped = ids.length - capped.length;
  return { ids: capped, skipped: Math.max(0, skipped) };
}

/**
 * Filter IDs by removing whitelisted ones.
 */
function filterByWhitelist(ids, whitelist) {
  const wl = new Set(whitelist || []);
  return ids.filter((id) => !wl.has(id));
}

/**
 * Compute non-followers: following minus followers.
 */
function computeNonFollowers(following, followers) {
  const followerIds = new Set((followers || []).map((u) => u.id));
  return (following || []).filter((u) => !followerIds.has(u.id));
}

/**
 * Compute mutuals: intersection of following and followers.
 */
function computeMutuals(following, followers) {
  const followerIds = new Set((followers || []).map((u) => u.id));
  return (following || []).filter((u) => followerIds.has(u.id));
}

/**
 * Compute who unfollowed: baseline IDs minus current IDs (unfollowed),
 * and current IDs minus baseline IDs (new followers).
 */
function computeWhoUnfollowed(baselineIds, currentIds) {
  const baseline = new Set(baselineIds || []);
  const current = new Set(currentIds || []);
  const unfollowed = [...baseline].filter((id) => !current.has(id));
  const newFollowers = [...current].filter((id) => !baseline.has(id));
  return { unfollowed, newFollowers };
}

/**
 * Cap snapshots to the last N days.
 */
function capSnapshots(snapshots, maxDays = 90) {
  const keys = Object.keys(snapshots || {}).sort();
  const capped = {};
  for (const k of keys.slice(-maxDays)) {
    capped[k] = snapshots[k];
  }
  return capped;
}

/**
 * Check if an unfollow run is within the undo window (24h).
 */
function isRunUndoable(run, now = Date.now()) {
  if (!run || !run.at) return false;
  return (now - run.at) / 3600000 <= 24;
}

/**
 * Parse a pasted username list: split lines, trim, dedupe, remove empties.
 */
function parseUsernameInput(text) {
  const seen = new Set();
  const result = [];
  for (const line of String(text || "").split("\n")) {
    const u = line.trim().replace(/^@/, "");
    if (!u || seen.has(u)) continue;
    seen.add(u);
    result.push(u);
  }
  return result;
}

/**
 * Format a date as ISO YYYY-MM-DD.
 */
function isoDate(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Extract a numeric user ID from Instagram profile HTML.
 */
function extractIdFromProfileHtml(html) {
  if (typeof html !== "string") return null;
  const m = html.match(/"profilePage_(\d+)"/);
  if (m) return m[1];
  const m2 = html.match(/"userId":"(\d+)"/);
  if (m2) return m2[1];
  return null;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    csvField,
    isInstagramUrl,
    filterUsers,
    applyHardCap,
    filterByWhitelist,
    computeNonFollowers,
    computeMutuals,
    computeWhoUnfollowed,
    capSnapshots,
    isRunUndoable,
    parseUsernameInput,
    isoDate,
    extractIdFromProfileHtml,
  };
}
