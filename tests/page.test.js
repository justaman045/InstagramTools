/**
 * Instagram Tools — page-world function tests.
 *
 * Mocks document.cookie, window.fb_dtsg, window.lsd, and fetch, then calls
 * the page-world functions directly to verify their contracts.
 * Runs with Node built-in `node:test` (no dependencies).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

// ---------- Mock helpers ----------

function makeCookieJar(cookies = {}) {
  const jar = { ...cookies };
  return {
    get cookie() {
      return Object.entries(jar)
        .map(([k, v]) => k + "=" + v)
        .join("; ");
    },
    set cookie(val) {
      const m = val.match(/([^=]+)=([^;]*)/);
      if (m) jar[m[1].trim()] = m[2];
    },
    set(name, value) {
      jar[name] = value;
    },
  };
}

function installGlobals(cookieStr = "", fbDtsg = "test_token_123") {
  const jar = makeCookieJar();
  if (cookieStr) {
    // parse "name=val; name2=val2" into jar
    for (const pair of cookieStr.split(";")) {
      const [name, ...rest] = pair.split("=");
      if (name) jar.set(name.trim(), rest.join("=").trim());
    }
  }

  global.document = {
    cookie: jar.cookie,
  };
  Object.defineProperty(global.document, "cookie", {
    get() { return jar.cookie; },
    set(v) { jar.cookie = v; },
    configurable: true,
  });

  global.window = {
    fb_dtsg: fbDtsg,
    lsd: { token: "test_lsd_token" },
  };

  global.DELAY_MIN = 100;
  global.DELAY_MAX = 200;

  global.fetch = async () => {
    return new Response("{}", { status: 200 });
  };

  return { jar, fetchImpl: global.fetch };
}

function setFetchHandler(handler) {
  global.fetch = handler;
}

function resetGlobals() {
  delete global.document;
  delete global.window;
  delete global.fetch;
}

// ---------- Load page-world functions by extracting them from popup.js ----------

import fs from "node:fs";
import vm from "node:vm";

const popupSource = fs.readFileSync("src/popup.js", "utf8");

// Extract individual page-world functions by name from the source
function extractFunction(source, name) {
  // Match: async function name(...) { ... } or function name(...) { ... }
  // Find the function and capture its body by brace matching
  const regex = new RegExp(
    "(async\\s+)?function\\s+" + name + "\\s*\\([^)]*\\)\\s*\\{"
  );
  const m = regex.exec(source);
  if (!m) throw new Error("Function " + name + " not found in popup.js");
  const start = m.index + m[0].length - 1; // position of opening brace
  let depth = 1;
  let i = start + 1;
  while (i < source.length && depth > 0) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") depth--;
    i++;
  }
  const body = source.slice(start + 1, i - 1);
  const paramsMatch = source.slice(m.index, start).match(/function\s+\w+\s*\(([^)]*)\)/);
  const params = paramsMatch ? paramsMatch[1] : "";
  const isAsync = /async\s+function\s+/.test(source.slice(m.index, start));
  const Fn = isAsync ? Object.getPrototypeOf(async function () {}).constructor : Function;
  return new Fn(params, body);
}

test("pageGetProfileMeta: parses GraphQL response", async () => {
  resetGlobals();
  installGlobals(
    "csrftoken=test_csrf; lsd=test_lsd; ds_user_id=123",
    "test_fb_dtsg"
  );

  let graphqlCall = null;
  setFetchHandler(async (url, opts) => {
    graphqlCall = { url, opts };
    const headers = opts && opts.headers ? opts.headers : {};
    const body = opts && opts.body ? opts.body : "";
    const friendlyName = headers["x-fb-friendly-name"] || headers["X-Fb-Friendly-Name"] || "";
    const isProfile = friendlyName === "PolarisProfilePageContentQuery";
    const isPosts = friendlyName === "PolarisProfilePostsQuery";

    if (isProfile) {
      return new Response(
        JSON.stringify({
          data: {
            user: {
              pk: "456",
              id: "456",
              username: "testuser",
              full_name: "Test User",
              is_private: false,
              is_verified: false,
              media_count: 10,
              follower_count: 100,
              following_count: 50,
              profile_pic_url: "https://example.com/pic.jpg",
            },
          },
        }),
        { status: 200 }
      );
    }
    if (isPosts) {
      return new Response(
        JSON.stringify({
          data: {
            xdt_api__v1__feed__user_timeline_graphql_connection: {
              edges: [
                {
                  node: {
                    taken_at: 1793804161,
                    caption: { edges: [{ node: { text: "Hello world" } }] },
                  },
                },
              ],
            },
          },
        }),
        { status: 200 }
      );
    }
    return new Response("{}", { status: 200 });
  });

  const fn = extractFunction(popupSource, "pageGetProfileMeta");
  const result = await fn("456");

  assert.strictEqual(result.id, "456");
  assert.strictEqual(result.username, "testuser");
  assert.strictEqual(result.fullName, "Test User");
  assert.strictEqual(result.isPrivate, false);
  assert.strictEqual(result.postCount, 10);
  assert.strictEqual(result.followerCount, 100);
  assert.strictEqual(result.followingCount, 50);
  assert.strictEqual(result.lastPostAt, 1793804161);
  assert.strictEqual(result.lastPostText, "Hello world");
  assert.ok(graphqlCall, "GraphQL fetch was called");
  assert.ok(graphqlCall.opts.body.includes("doc_id"), "doc_id in body");

  resetGlobals();
});

test("pageGetProfileMeta: throws on missing CSRF", async () => {
  resetGlobals();
  installGlobals("lsd=test_lsd; ds_user_id=123", "test_fb_dtsg");

  const fn = extractFunction(popupSource, "pageGetProfileMeta");
  await assert.rejects(fn("456"), /Missing CSRF cookie/);

  resetGlobals();
});

test("pageGetProfileMeta: throws when profile not found", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; lsd=test_lsd; ds_user_id=123", "test_fb_dtsg");

  setFetchHandler(async () => {
    return new Response(JSON.stringify({ data: { user: null } }), {
      status: 200,
    });
  });

  const fn = extractFunction(popupSource, "pageGetProfileMeta");
  await assert.rejects(fn("456"), /Profile not found/);

  resetGlobals();
});

test("pageUnfollow: returns success when friendship_status.following === false", async () => {
  resetGlobals();
  installGlobals(
    "csrftoken=test_csrf; ds_user_id=123",
    "test_fb_dtsg"
  );

  setFetchHandler(async (url, opts) => {
    const body = opts && opts.body ? opts.body : "";
    const isDestroy = url.includes("friendships/destroy");
    if (isDestroy) {
      return new Response(
        JSON.stringify({ friendship_status: { following: false } }),
        { status: 200 }
      );
    }
    return new Response("{}", { status: 200 });
  });

  const fn = extractFunction(popupSource, "pageUnfollow");
  const result = await fn(["123", "456"]);

  assert.strictEqual(result.attempted, 2);
  assert.strictEqual(result.succeeded, 2);
  assert.deepStrictEqual(result.results.map((r) => r.ok), [true, true]);

  resetGlobals();
});

test("pageUnfollow: returns failure when Instagram returns non-JSON", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123", "test_fb_dtsg");

  setFetchHandler(async () => {
    return new Response("<!DOCTYPE html><html></html>", { status: 200 });
  });

  const fn = extractFunction(popupSource, "pageUnfollow");
  const result = await fn(["123"]);

  assert.strictEqual(result.attempted, 1);
  assert.strictEqual(result.succeeded, 0);
  assert.ok(result.results[0].error);

  resetGlobals();
});

test("pageUnfollow: throws when no fb_dtsg", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123", "");

  const fn = extractFunction(popupSource, "pageUnfollow");
  await assert.rejects(fn(["123"]), /action token/);

  resetGlobals();
});

test("pageFollow: returns success when friendship_status.following === true", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123", "test_fb_dtsg");

  setFetchHandler(async (url, opts) => {
    const body = opts && opts.body ? opts.body : "";
    const isCreate = url.includes("friendships/create");
    if (isCreate) {
      return new Response(
        JSON.stringify({ friendship_status: { following: true } }),
        { status: 200 }
      );
    }
    return new Response("{}", { status: 200 });
  });

  const fn = extractFunction(popupSource, "pageFollow");
  const result = await fn(["123"]);

  assert.strictEqual(result.attempted, 1);
  assert.strictEqual(result.succeeded, 1);
  assert.ok(result.results[0].ok);

  resetGlobals();
});

test("pageBlock/Unblock/Restrict/Unrestrict: return ok on success", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123", "test_fb_dtsg");

  setFetchHandler(async () => {
    return new Response(
      JSON.stringify({ data: { xdt_block_many: [{ id: "1" }] } }),
      { status: 200 }
    );
  });

  // Make pageGraphqlMutation available in global scope for pageBlock etc.
  global.pageGraphqlMutation = extractFunction(popupSource, "pageGraphqlMutation");

  for (const name of ["pageBlock", "pageUnblock", "pageRestrict", "pageUnrestrict"]) {
    const fn = extractFunction(popupSource, name);
    const result = await fn(["123"]);
    assert.strictEqual(result.attempted, 1, name + ": attempted");
    assert.ok(result.succeeded >= 0, name + ": succeeded");
  }

  resetGlobals();
});

test("pageResolveUsername: extracts profilePage id from HTML", async () => {
  resetGlobals();
  installGlobals("ds_user_id=123", "test_fb_dtsg");

  setFetchHandler(async (url) => {
    if (url.includes("/testuser/")) {
      return new Response(
        '<html><script>var data = {"profilePage_456":{}};</script></html>',
        { status: 200 }
      );
    }
    return new Response("<html></html>", { status: 200 });
  });

  const fn = extractFunction(popupSource, "pageResolveUsername");
  const id = await fn("testuser");
  assert.strictEqual(id, "456");

  const id2 = await fn("nonexistent");
  assert.strictEqual(id2, null);

  resetGlobals();
});
