/**
 * Instagram Tools — utility function tests.
 * Runs with Node built-in `node:test` (no dependencies).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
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
} from "../src/util.js";

test("csvField: plain value passes through", () => {
  assert.strictEqual(csvField("hello"), "hello");
});

test("csvField: value with comma is quoted", () => {
  assert.strictEqual(csvField("a, b"), '"a, b"');
});

test("csvField: value with quotes is escaped", () => {
  assert.strictEqual(csvField('say "hi"'), '"say ""hi"""');
});

test("csvField: value with newline is quoted", () => {
  assert.strictEqual(csvField("a\nb"), '"a\nb"');
});

test("csvField: null/undefined becomes empty string", () => {
  assert.strictEqual(csvField(null), "");
  assert.strictEqual(csvField(undefined), "");
});

test("isInstagramUrl: valid instagram URL", () => {
  assert.ok(isInstagramUrl("https://www.instagram.com/"));
  assert.ok(isInstagramUrl("https://www.instagram.com/username/"));
});

test("isInstagramUrl: non-instagram URL rejected", () => {
  assert.ok(!isInstagramUrl("https://example.com/"));
  assert.ok(!isInstagramUrl("http://www.instagram.com/"));
  assert.ok(!isInstagramUrl(""));
  assert.ok(!isInstagramUrl(null));
});

test("filterUsers: empty query returns all", () => {
  const items = [
    { username: "alice", fullName: "Alice" },
    { username: "bob", fullName: "Bob" },
  ];
  assert.deepStrictEqual(filterUsers(items, ""), items);
  assert.deepStrictEqual(filterUsers(items, null), items);
});

test("filterUsers: matches username case-insensitively", () => {
  const items = [
    { username: "AliceSmith", fullName: "Alice" },
    { username: "bob", fullName: "Bob" },
  ];
  const res = filterUsers(items, "alice");
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].username, "AliceSmith");
});

test("filterUsers: matches fullName case-insensitively", () => {
  const items = [
    { username: "a1", fullName: "Alice Smith" },
    { username: "b2", fullName: "Bob Jones" },
  ];
  const res = filterUsers(items, "smith");
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].username, "a1");
});

test("filterUsers: no match returns empty", () => {
  const items = [{ username: "alice", fullName: "Alice" }];
  assert.deepStrictEqual(filterUsers(items, "zzz"), []);
});

test("applyHardCap: under cap returns all", () => {
  const { ids, skipped } = applyHardCap([1, 2, 3], 10);
  assert.deepStrictEqual(ids, [1, 2, 3]);
  assert.strictEqual(skipped, 0);
});

test("applyHardCap: over cap truncates", () => {
  const { ids, skipped } = applyHardCap([1, 2, 3, 4, 5], 3);
  assert.deepStrictEqual(ids, [1, 2, 3]);
  assert.strictEqual(skipped, 2);
});

test("applyHardCap: cap of 0 returns empty", () => {
  const { ids, skipped } = applyHardCap([1, 2, 3], 0);
  assert.deepStrictEqual(ids, []);
  assert.strictEqual(skipped, 3);
});

test("applyHardCap: cap max is 100", () => {
  const { ids } = applyHardCap([1, 2, 3], 999);
  assert.deepStrictEqual(ids, [1, 2, 3]);
});

test("filterByWhitelist: removes whitelisted IDs", () => {
  const res = filterByWhitelist(["a", "b", "c"], ["b"]);
  assert.deepStrictEqual(res, ["a", "c"]);
});

test("filterByWhitelist: empty whitelist passes through", () => {
  const res = filterByWhitelist(["a", "b"], []);
  assert.deepStrictEqual(res, ["a", "b"]);
});

test("computeNonFollowers: following minus followers", () => {
  const following = [
    { id: "1", username: "a" },
    { id: "2", username: "b" },
    { id: "3", username: "c" },
  ];
  const followers = [{ id: "2", username: "b" }];
  const res = computeNonFollowers(following, followers);
  assert.strictEqual(res.length, 2);
  assert.deepStrictEqual(res.map((u) => u.id), ["1", "3"]);
});

test("computeMutuals: intersection", () => {
  const following = [
    { id: "1", username: "a" },
    { id: "2", username: "b" },
  ];
  const followers = [{ id: "2", username: "b" }, { id: "3", username: "c" }];
  const res = computeMutuals(following, followers);
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].id, "2");
});

test("computeWhoUnfollowed: diff between baseline and current", () => {
  const res = computeWhoUnfollowed(["a", "b", "c"], ["b", "c", "d"]);
  assert.deepStrictEqual(res.unfollowed, ["a"]);
  assert.deepStrictEqual(res.newFollowers, ["d"]);
});

test("computeWhoUnfollowed: empty baseline", () => {
  const res = computeWhoUnfollowed([], ["a", "b"]);
  assert.deepStrictEqual(res.unfollowed, []);
  assert.deepStrictEqual(res.newFollowers, ["a", "b"]);
});

test("capSnapshots: keeps last N days", () => {
  const snaps = {
    "2026-01-01": { followers: 1 },
    "2026-01-02": { followers: 2 },
    "2026-01-03": { followers: 3 },
    "2026-01-04": { followers: 4 },
  };
  const capped = capSnapshots(snaps, 2);
  assert.deepStrictEqual(Object.keys(capped), ["2026-01-03", "2026-01-04"]);
});

test("capSnapshots: default max 90 days", () => {
  const snaps = {};
  for (let i = 0; i < 100; i++) {
    const d = new Date(2026, 0, i + 1).toISOString().slice(0, 10);
    snaps[d] = { followers: i };
  }
  const capped = capSnapshots(snaps);
  assert.strictEqual(Object.keys(capped).length, 90);
});

test("isRunUndoable: within 24h", () => {
  const now = Date.now();
  assert.ok(isRunUndoable({ at: now - 10000 }, now));
});

test("isRunUndoable: older than 24h", () => {
  const now = Date.now();
  assert.ok(!isRunUndoable({ at: now - 25 * 3600000 }, now));
});

test("isRunUndoable: null run", () => {
  assert.ok(!isRunUndoable(null));
  assert.ok(!isRunUndoable(undefined));
});

test("parseUsernameInput: splits, trims, dedupes", () => {
  const res = parseUsernameInput(" alice\n@bob\n  \nalice\ncharlie ");
  assert.deepStrictEqual(res, ["alice", "bob", "charlie"]);
});

test("parseUsernameInput: empty input", () => {
  assert.deepStrictEqual(parseUsernameInput(""), []);
  assert.deepStrictEqual(parseUsernameInput("\n\n"), []);
});

test("isoDate: formats YYYY-MM-DD", () => {
  const d = new Date("2026-11-07T12:00:00Z");
  assert.strictEqual(isoDate(d.getTime()), "2026-11-07");
});

test("extractIdFromProfileHtml: finds profilePage id", () => {
  const html = '<div data-id="profilePage_123456789"></div>';
  assert.strictEqual(extractIdFromProfileHtml(html), "123456789");
});

test("extractIdFromProfileHtml: finds userId fallback", () => {
  const html = '{"userId":"987654321","username":"test"}';
  assert.strictEqual(extractIdFromProfileHtml(html), "987654321");
});

test("extractIdFromProfileHtml: no match returns null", () => {
  assert.strictEqual(extractIdFromProfileHtml("<html></html>"), null);
  assert.strictEqual(extractIdFromProfileHtml(null), null);
});

/* ---------- Safety lists ---------- */

test("filterByBlocklist: removes blocked IDs", () => {
  assert.deepStrictEqual(filterByBlocklist(["1", "2", "3"], ["2"]), ["1", "3"]);
});

test("filterByBlocklist: empty blocklist passes everything through", () => {
  assert.deepStrictEqual(filterByBlocklist(["1", "2"], []), ["1", "2"]);
});

test("filterIds: whitelist protects first, blocklist removes second", () => {
  assert.deepStrictEqual(filterIds(["1", "2", "3", "4"], ["2"], ["3"]), ["1", "4"]);
});

/* ---------- Usernames ---------- */

test("isValidUsername: accepts normal usernames", () => {
  assert.ok(isValidUsername("justaman045"));
  assert.ok(isValidUsername("@justaman045"));
  assert.ok(isValidUsername("a.b_c"));
});

test("isValidUsername: rejects invalid usernames", () => {
  assert.ok(!isValidUsername(""));
  assert.ok(!isValidUsername("has space"));
  assert.ok(!isValidUsername("bad/char"));
  assert.ok(!isValidUsername("x".repeat(31)));
});

/* ---------- Churn ---------- */

test("diffIdSets: reports who left and who joined", () => {
  const diff = diffIdSets(["1", "2", "3"], ["2", "3", "4"]);
  assert.deepStrictEqual(diff.unfollowed, ["1"]);
  assert.deepStrictEqual(diff.newFollowers, ["4"]);
});

test("diffIdSets: empty previous set reports everyone as new", () => {
  const diff = diffIdSets([], ["1", "2"]);
  assert.deepStrictEqual(diff.unfollowed, []);
  assert.deepStrictEqual(diff.newFollowers, ["1", "2"]);
});

test("capIdSnapshots: keeps only the most recent days", () => {
  const snaps = { "2026-01-01": "1", "2026-01-02": "2", "2026-01-03": "3" };
  assert.deepStrictEqual(Object.keys(capIdSnapshots(snaps, 2)), ["2026-01-02", "2026-01-03"]);
});

test("computeAnalytics: derives daily deltas and the 7-day summary", () => {
  const snaps = {
    "2026-01-01": { followers: 100, following: 90 },
    "2026-01-02": { followers: 105, following: 92 },
    "2026-01-03": { followers: 103, following: 92 },
  };
  const analytics = computeAnalytics(snaps);
  assert.strictEqual(analytics.days.length, 3);
  assert.strictEqual(analytics.days[1].followerDelta, 5);
  assert.strictEqual(analytics.days[2].followerDelta, -2);
  assert.strictEqual(analytics.newFollowers7, 5);
  assert.strictEqual(analytics.lostFollowers7, 2);
  assert.strictEqual(analytics.latest.followers, 103);
});

/* ---------- Segments ---------- */

const GRAPH = {
  followers: [
    { id: "1", username: "alice", isPrivate: false, pic: "" },
    { id: "2", username: "bob", isPrivate: true, pic: "p" },
  ],
  following: [
    { id: "2", username: "bob", isPrivate: true, pic: "p" },
    { id: "3", username: "carol", isPrivate: false, pic: "p" },
  ],
  mutuals: [{ id: "2", username: "bob", isPrivate: true, pic: "p" }],
  nonFollowers: [{ id: "3", username: "carol", isPrivate: false, pic: "p" }],
};

test("applySegment: nonFollowers segment", () => {
  const items = applySegment({ data: GRAPH }, "nonFollowers");
  assert.deepStrictEqual(items.map((u) => u.id), ["3"]);
});

test("applySegment: notFollowingBack segment", () => {
  const items = applySegment({ data: GRAPH }, "notFollowingBack");
  assert.deepStrictEqual(items.map((u) => u.id), ["1"]);
});

test("applySegment: ghosts segment flags followers with no picture or no posts", () => {
  // alice has no profile picture -> ghost even though the metadata is unknown
  const items = applySegment({ data: GRAPH, metaById: {} }, "ghosts");
  assert.deepStrictEqual(items.map((u) => u.id), ["1"]);

  const withPic = { ...GRAPH, followers: [{ id: "4", username: "dan", isPrivate: false, pic: "p" }] };
  // has a picture but never posted -> still a ghost
  assert.deepStrictEqual(
    applySegment({ data: withPic, metaById: { 4: { postCount: 0 } } }, "ghosts").map((u) => u.id),
    ["4"]
  );
  // has a picture and posts -> not a ghost
  assert.deepStrictEqual(
    applySegment({ data: withPic, metaById: { 4: { postCount: 9 } } }, "ghosts"),
    []
  );
});

test("applySegment: inactive segment uses the metadata cache and threshold", () => {
  const old = Math.floor(Date.now() / 1000) - 400 * 86400;
  const items = applySegment({ data: GRAPH, metaById: { 3: { postCount: 5, lastPostAt: old } }, inactiveDays: 180 }, "inactive");
  assert.deepStrictEqual(items.map((u) => u.id), ["3"]);
});

test("applySegment: churn segments compare consecutive snapshots", () => {
  const ctx = { data: GRAPH, prevFollowerIds: ["1", "2"], currFollowerIds: ["2"] };
  assert.deepStrictEqual(applySegment(ctx, "churned").map((u) => u.id), ["1"]);
  assert.deepStrictEqual(applySegment(ctx, "newFollowers").map((u) => u.id), []);
});

test("SEGMENTS: every segment has a label and description", () => {
  assert.ok(SEGMENTS.length > 5);
  for (const seg of SEGMENTS) {
    assert.ok(seg.id && seg.label && seg.desc);
  }
});

test("SEGMENTS: the safety lists are selectable views", () => {
  const ids = SEGMENTS.map((s) => s.id);
  assert.ok(ids.includes("whitelist"));
  assert.ok(ids.includes("blocklist"));
  const safety = SEGMENTS.filter((s) => s.group === "safety");
  assert.strictEqual(safety.length, 2);
});

test("SEGMENTS: every segment id is unique", () => {
  const ids = SEGMENTS.map((s) => s.id);
  assert.strictEqual(new Set(ids).size, ids.length);
});

test("applySegment: whitelist view resolves ids to known accounts", () => {
  const items = applySegment({ data: GRAPH, whitelist: ["1", "99"] }, "whitelist");
  assert.deepStrictEqual(items.map((u) => u.id), ["1", "99"]);
  assert.strictEqual(items[0].username, "alice");
  // Unknown ids still produce a usable placeholder row.
  assert.strictEqual(items[1].username, "99");
  assert.strictEqual(items[1].fullName, "");
});

test("applySegment: blocklist view resolves ids to known accounts", () => {
  const items = applySegment({ data: GRAPH, blocklist: ["3"] }, "blocklist");
  assert.deepStrictEqual(items.map((u) => u.id), ["3"]);
  assert.strictEqual(items[0].username, "carol");
});

/* ---------- Avatar helpers ---------- */

test("avatarInitials: takes the first two characters of a username", () => {
  assert.strictEqual(avatarInitials("instagram"), "IN");
  assert.strictEqual(avatarInitials("@insta"), "IN");
});

test("avatarInitials: uses both words of a full name", () => {
  assert.strictEqual(avatarInitials("Ada Lovelace"), "AL");
});

test("avatarInitials: empty input is safe", () => {
  assert.strictEqual(avatarInitials(""), "?");
  assert.strictEqual(avatarInitials(null), "?");
});

test("avatarHue: deterministic and in range", () => {
  const hue = avatarHue("instagram");
  assert.strictEqual(hue, avatarHue("instagram"));
  assert.ok(hue >= 0 && hue < 360);
  assert.ok(Number.isInteger(hue));
});

test("avatarHue: different names usually get different hues", () => {
  const hues = new Set(["a", "b", "c", "d", "e", "f"].map(avatarHue));
  assert.ok(hues.size > 1);
});

/* ---------- CSV + import ---------- */

test("toCsv: writes a header and quoted values", () => {
  const csv = toCsv([{ username: "a", note: "x,y" }], ["username", "note"]);
  assert.strictEqual(csv, "username,note\na,\"x,y\"");
});

test("parseImportText: parses a plain username list", () => {
  const result = parseImportText("alice\n@bob\n\ncarol");
  assert.deepStrictEqual(result.usernames, ["alice", "bob", "carol"]);
});

test("parseImportText: parses a JSON array", () => {
  const result = parseImportText(JSON.stringify(["alice", { username: "bob" }]));
  assert.deepStrictEqual(result.usernames, ["alice", "bob"]);
  assert.strictEqual(result.format, "json");
});

test("parseImportText: parses CSV rows and counts skipped lines", () => {
  const result = parseImportText("alice,extra\nbob,extra\nnot a username!");
  assert.deepStrictEqual(result.usernames, ["alice", "bob"]);
  assert.strictEqual(result.skipped, 1);
});

test("parseImportText: empty input is safe", () => {
  assert.deepStrictEqual(parseImportText("").usernames, []);
});

/* ---------- Formatting ---------- */

test("formatTimestamp: returns a dash for missing timestamps", () => {
  assert.strictEqual(formatTimestamp(null), "—");
  assert.ok(formatTimestamp(Date.now()).length > 0);
});

test("summarizeResult: describes success, failure and aborts", () => {
  assert.strictEqual(summarizeResult({ attempted: 2, succeeded: 2, failed: 0 }).message, "2 of 2 succeeded");
  const aborted = summarizeResult({ attempted: 3, succeeded: 1, failed: 2, aborted: true, abortedReason: "429" });
  assert.match(aborted.message, /stopped: 429/);
  assert.strictEqual(aborted.ok, false);
});
