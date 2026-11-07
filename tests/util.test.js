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
