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

/* ------------------------------------------------------------------ */
/* Segments, safety and analytics                                      */
/* ------------------------------------------------------------------ */

/**
 * Remove IDs on the blocklist (never follow, never auto-target).
 */
function filterByBlocklist(ids, blocklist) {
  const bl = new Set(blocklist || []);
  return (ids || []).filter((id) => !bl.has(id));
}

/**
 * Apply both safety lists: whitelist first (protect), then blocklist.
 */
function filterIds(ids, whitelist, blocklist) {
  const wl = new Set(whitelist || []);
  const bl = new Set(blocklist || []);
  return (ids || []).filter((id) => !wl.has(id) && !bl.has(id));
}

/**
 * Instagram usernames: letters, digits, underscore, dot; 1-30 chars.
 */
function isValidUsername(u) {
  if (typeof u !== "string") return false;
  const s = u.trim().replace(/^@/, "");
  if (!s || s.length > 30) return false;
  return /^[a-zA-Z0-9._]+$/.test(s);
}

/**
 * Diff two ID sets: who disappeared and who appeared.
 */
function diffIdSets(prevIds, currIds) {
  const prev = new Set(prevIds || []);
  const curr = new Set(currIds || []);
  const unfollowed = [...prev].filter((id) => !curr.has(id));
  const newFollowers = [...curr].filter((id) => !prev.has(id));
  return { unfollowed, newFollowers };
}

/**
 * Keep ID snapshots for a bounded number of days (counts are kept separately
 * for the full retention window).
 */
function capIdSnapshots(snapshots, maxDays = 30) {
  const keys = Object.keys(snapshots || {}).sort();
  const capped = {};
  for (const k of keys.slice(-maxDays)) {
    capped[k] = snapshots[k];
  }
  return capped;
}

/**
 * Turn daily count snapshots into an analytics series.
 */
function computeAnalytics(snapshots) {
  const keys = Object.keys(snapshots || {}).sort();
  const days = [];
  for (let i = 0; i < keys.length; i++) {
    const entry = snapshots[keys[i]] || {};
    const prev = i > 0 ? snapshots[keys[i - 1]] || {} : null;
    const followers = entry.followers || 0;
    const following = entry.following || 0;
    days.push({
      date: keys[i],
      followers,
      following,
      followerDelta: prev ? followers - (prev.followers || 0) : 0,
      followingDelta: prev ? following - (prev.following || 0) : 0,
      net: prev ? (followers - (prev.followers || 0)) - (following - (prev.following || 0)) : 0,
    });
  }
  const last7 = days.slice(-7);
  return {
    days,
    latest: days.length ? days[days.length - 1] : null,
    newFollowers7: last7.reduce((sum, d) => sum + Math.max(0, d.followerDelta), 0),
    lostFollowers7: last7.reduce((sum, d) => sum + Math.max(0, -d.followerDelta), 0),
    net7: last7.reduce((sum, d) => sum + d.net, 0),
    mutualPct: null,
  };
}

/**
 * Every selectable view. The Lists screen uses ONE picker over this list —
 * the old split between "segment" and "list kind" is gone, so a view is
 * always exactly one of these ids.
 *
 * `group` groups the options in the picker; `requires` documents the extra
 * context a view needs so the UI can explain why it is empty.
 */
const SEGMENTS = [
  { id: "all", label: "Everyone", group: "graph", desc: "Every account in the graph" },
  { id: "followers", label: "Followers", group: "graph", desc: "Accounts that follow you" },
  { id: "following", label: "Following", group: "graph", desc: "Accounts you follow" },
  { id: "mutuals", label: "Mutuals", group: "graph", desc: "Follow each other" },
  { id: "nonFollowers", label: "Non-followers", group: "graph", desc: "You follow, they don't follow back" },
  { id: "notFollowingBack", label: "Followers you don't follow", group: "graph", desc: "They follow you, you don't follow them" },
  { id: "private", label: "Private accounts", group: "graph", desc: "Private profile" },
  { id: "ghosts", label: "Ghosts", group: "insight", desc: "Followers with no picture or no posts", requires: "meta" },
  { id: "inactive", label: "Inactive", group: "insight", desc: "No post for N days", requires: "meta" },
  { id: "newFollowers", label: "New followers", group: "churn", desc: "Joined since the previous snapshot", requires: "prevSnapshot" },
  { id: "churned", label: "Churned", group: "churn", desc: "Left since the previous snapshot", requires: "prevSnapshot" },
  { id: "whitelist", label: "Whitelist", group: "safety", desc: "Protected accounts — never unfollowed or auto-targeted" },
  { id: "blocklist", label: "Blocklist", group: "safety", desc: "Blocked accounts — never followed or auto-targeted" },
];

/**
 * Resolve a segment id to the list of accounts it contains.
 *
 * ctx = { data, metaById, inactiveDays, prevFollowerIds, currFollowerIds,
 *         whitelist, blocklist }
 */
function applySegment(ctx, segmentId) {
  const data = (ctx && ctx.data) || {};
  const followers = data.followers || [];
  const following = data.following || [];
  const mutuals = data.mutuals || [];
  const nonFollowers = data.nonFollowers || [];
  const metaById = (ctx && ctx.metaById) || {};
  const inactiveDays = Number((ctx && ctx.inactiveDays) || 180);
  const cutoff = Date.now() - inactiveDays * 86400000;

  const followerIds = new Set(followers.map((u) => u.id));
  const followingIds = new Set(following.map((u) => u.id));

  /** Turn a list of stored account ids into account records. */
  const byIds = (ids) => {
    const known = new Map(followers.concat(following).map((u) => [u.id, u]));
    return (ids || []).map((id) => known.get(id) || { id, username: id, fullName: "" });
  };

  switch (segmentId) {
    case "followers": return followers.slice();
    case "following": return following.slice();
    case "mutuals": return mutuals.slice();
    case "nonFollowers": return nonFollowers.slice();
    case "notFollowingBack": return followers.filter((u) => !followingIds.has(u.id));
    case "private": return followers.concat(following).filter((u) => u.isPrivate);
    case "ghosts": {
      return followers.filter((u) => {
        const meta = metaById[u.id];
        const noPic = !u.pic;
        const noPosts = meta ? !meta.postCount : false;
        return noPic || noPosts;
      });
    }
    case "inactive": {
      return following.filter((u) => {
        const meta = metaById[u.id];
        if (!meta) return false;
        if (!meta.postCount) return true;
        const last = meta.lastPostAt ? meta.lastPostAt * 1000 : 0;
        return last < cutoff;
      });
    }
    case "newFollowers": {
      const prev = new Set((ctx && ctx.prevFollowerIds) || []);
      if (!prev.size) return [];
      return followers.filter((u) => !prev.has(u.id));
    }
    case "churned": {
      const prev = new Set((ctx && ctx.prevFollowerIds) || []);
      const curr = new Set((ctx && ctx.currFollowerIds) || followerIds);
      if (!prev.size) return [];
      const byId = new Map(followers.map((u) => [u.id, u]));
      return [...prev].filter((id) => !curr.has(id)).map((id) => byId.get(id) || { id, username: id, fullName: "" });
    }
    case "whitelist": return byIds(ctx && ctx.whitelist);
    case "blocklist": return byIds(ctx && ctx.blocklist);
    case "all":
    default:
      return followers.concat(following).filter((u, i, arr) => arr.findIndex((x) => x.id === u.id) === i);
  }
}

/**
 * Two-letter initials for an avatar fallback ("instagram" -> "IN").
 */
function avatarInitials(name) {
  const s = String(name == null ? "" : name).trim().replace(/^@/, "");
  if (!s) return "?";
  const cleaned = s.replace(/[._-]+/g, " ");
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return s.slice(0, 2).toUpperCase();
}

/**
 * Deterministic hue (0-359) for an avatar fallback so the same account always
 * gets the same colour.
 */
function avatarHue(name) {
  const s = String(name == null ? "" : name);
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 31 + s.charCodeAt(i)) % 360000;
  }
  return hash % 360;
}

/**
 * Build a CSV from row objects.
 */
function toCsv(rows, columns) {
  const cols = columns || (rows && rows.length ? Object.keys(rows[0]) : []);
  const head = cols.join(",");
  const body = (rows || []).map((row) => cols.map((c) => csvField(row[c])).join(",")).join("\n");
  return head + (body ? "\n" + body : "");
}

/**
 * Parse an imported file (JSON or CSV/plain list) into usernames.
 * Returns { usernames: [], format, skipped }.
 */
function parseImportText(text) {
  const raw = String(text || "").trim();
  if (!raw) return { usernames: [], format: "empty", skipped: 0 };

  if (raw.startsWith("[") || raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed.users || parsed.usernames || parsed.items || []);
      const out = [];
      let skipped = 0;
      for (const item of list) {
        const value = typeof item === "string" ? item : (item && (item.username || item.user || item.name));
        const clean = String(value || "").trim().replace(/^@/, "");
        if (isValidUsername(clean)) out.push(clean);
        else skipped++;
      }
      return { usernames: [...new Set(out)], format: "json", skipped };
    } catch (e) {
      /* fall through to text parsing */
    }
  }

  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  let skipped = 0;
  for (const line of lines) {
    const first = line.split(",")[0].trim().replace(/^@/, "");
    if (isValidUsername(first)) out.push(first);
    else skipped++;
  }
  return { usernames: [...new Set(out)], format: out.length === lines.length ? "list" : "csv", skipped };
}

/**
 * Human-readable timestamp for activity/history rows.
 */
function formatTimestamp(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

/**
 * One-line summary of a mutation result.
 */
function summarizeResult(result) {
  if (!result) return { ok: false, message: "No result returned." };
  const attempted = result.attempted || 0;
  const succeeded = result.succeeded || 0;
  const failed = result.failed != null ? result.failed : attempted - succeeded;
  let message = `${succeeded} of ${attempted} succeeded`;
  if (failed) message += `, ${failed} failed`;
  if (result.aborted) message += ` — stopped: ${result.abortedReason || "aborted"}`;
  return { ok: succeeded > 0 && !result.aborted, message, succeeded, attempted, failed };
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
    filterByBlocklist,
    filterIds,
    isValidUsername,
    diffIdSets,
    capIdSnapshots,
    computeAnalytics,
    SEGMENTS,
    applySegment,
    avatarInitials,
    avatarHue,
    toCsv,
    parseImportText,
    formatTimestamp,
    summarizeResult,
  };
}
