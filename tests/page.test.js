/**
 * Instagram Tools — page-world function tests.
 *
 * Mocks document.cookie, window.fb_dtsg, window.lsd, and fetch, then calls
 * the page-world functions directly to verify their contracts.
 *
 * It also enforces the architectural rule that makes this extension work:
 * every function injected with chrome.scripting.executeScript is serialized
 * as source, so its body may only reference page globals, its own parameters
 * and names declared INSIDE the function. A free identifier means the function
 * closes over panel/service-worker state and WILL fail when injected.
 *
 * Runs with Node's built-in `node:test` (no dependencies).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/* ---------- Mock helpers ---------- */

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
    for (const pair of cookieStr.split(";")) {
      const [name, ...rest] = pair.split("=");
      if (name) jar.set(name.trim(), rest.join("=").trim());
    }
  }

  global.document = { cookie: jar.cookie };
  Object.defineProperty(global.document, "cookie", {
    get() { return jar.cookie; },
    set(v) { jar.cookie = v; },
    configurable: true,
  });

  global.window = {
    fb_dtsg: fbDtsg,
    lsd: { token: "test_lsd_token" },
  };

  global.fetch = async () => new Response("{}", { status: 200 });

  return { jar };
}

function setFetchHandler(handler) {
  global.fetch = handler;
}

function resetGlobals() {
  delete global.document;
  delete global.window;
  delete global.fetch;
}

/* ---------- Load page-world functions from source ---------- */

const SRC_DIR = path.join(import.meta.dirname, "..", "src");
const pageWorldSource = fs.readFileSync(path.join(SRC_DIR, "page-world.js"), "utf8");
const popupSource = fs.readFileSync(path.join(SRC_DIR, "popup.js"), "utf8");

/** Every function that gets injected into the Instagram page. */
const INJECTED_FUNCTIONS = [
  "pageGetLists",
  "pageGetSnapshot",
  "pageUnfollow",
  "pageFollow",
  "pageGraphqlMutate",
  "pageGetProfileMeta",
  "pageResolveUsername",
  "pageSetCancel",
  "pageDiagnostics",
];

/**
 * Extract a function by name using brace matching.
 */
function extractFunction(source, name) {
  const regex = new RegExp(
    "(async\\s+)?function\\s+" + name + "\\s*\\([^)]*\\)\\s*\\{"
  );
  const m = regex.exec(source);
  if (!m) throw new Error("Function " + name + " not found");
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
  return { fn: new Fn(params, body), body, params: params.split(",").map((p) => p.trim()).filter(Boolean) };
}

/* ---------- Static self-containment analysis ---------- */

const ALLOWED_GLOBALS = new Set([
  "document", "window", "fetch", "console", "setTimeout", "clearTimeout", "setInterval",
  "clearInterval", "AbortController", "URLSearchParams", "JSON", "Date", "Math", "Number",
  "String", "Boolean", "Array", "Object", "Error", "Promise", "RegExp", "parseInt", "parseFloat",
  "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "Response", "Symbol", "Map",
  "Set", "WeakMap", "WeakSet", "Infinity", "NaN", "undefined", "globalThis",
  // keywords
  "return", "new", "typeof", "delete", "in", "of", "instanceof", "void", "await", "async", "if",
  "else", "for", "while", "do", "switch", "case", "default", "break", "continue", "try", "catch",
  "finally", "throw", "const", "let", "var", "function", "class", "extends", "this", "null",
  "true", "false", "arguments",
]);

function stripLiterals(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/`(?:\\.|[^`\\])*`/g, " ")
    .replace(/"(?:\\.|[^"\\])*"/g, " ")
    .replace(/'(?:\\.|[^'\\])*'/g, " ")
    // regex literals (comments and strings are already gone)
    .replace(/\/(?![/*])(?:\\.|\[[^\]]*\]|[^/\\\n])+\/[gimsuy]*/g, " ");
}

function declaredNames(body) {
  const names = new Set();
  let m;
  const decl = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = decl.exec(body))) names.add(m[1]);
  const fn = /\bfunction\s+([A-Za-z_$][\w$]*)/g;
  while ((m = fn.exec(body))) names.add(m[1]);
  const arrow = /([A-Za-z_$][\w$]*)\s*=>\s*\{/g;
  while ((m = arrow.exec(body))) names.add(m[1]);
  // arrow function parameter lists: (a, b) => ... and a => ...
  const arrowParams = /\(([^()]*)\)\s*=>/g;
  while ((m = arrowParams.exec(body))) {
    for (const part of m[1].split(",")) {
      const name = part.trim().replace(/^\.\.\./, "").split("=")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  const singleArrowParam = /([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = singleArrowParam.exec(body))) names.add(m[1]);
  const catchParam = /\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g;
  while ((m = catchParam.exec(body))) names.add(m[1]);
  const destruct = /\b(?:const|let|var)\s*\{([^}]*)\}/g;
  while ((m = destruct.exec(body))) {
    for (const part of m[1].split(",")) {
      const name = part.split(":").pop().trim().replace(/^\.\.\./, "");
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  const arrayPattern = /\b(?:const|let|var)\s*\[([^\]]*)\]/g;
  while ((m = arrayPattern.exec(body))) {
    for (const part of m[1].split(",")) {
      const name = part.trim().replace(/^\.\.\./, "");
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  return names;
}

/**
 * Return identifiers referenced by the function body that are neither
 * declared inside it nor known browser globals.
 */
function findFreeIdentifiers(body, params) {
  let src = stripLiterals(body);
  src = src.replace(/\.\s*([A-Za-z_$][\w$]*)/g, " ");  // property access
  src = src.replace(/([A-Za-z_$][\w$]*)\s*:/g, " ");     // object literal keys
  const ids = src.match(/[A-Za-z_$][\w$]*/g) || [];
  const declared = declaredNames(body);
  for (const p of params) declared.add(p);
  const free = new Set();
  for (const id of ids) {
    if (declared.has(id)) continue;
    if (ALLOWED_GLOBALS.has(id)) continue;
    free.add(id);
  }
  return [...free];
}

test("injected page functions are self-contained (no closed-over identifiers)", () => {
  for (const name of INJECTED_FUNCTIONS) {
    const { body, params } = extractFunction(pageWorldSource, name);
    const free = findFreeIdentifiers(body, params);
    assert.deepStrictEqual(
      free,
      [],
      name + " references identifiers that will NOT exist in the injected page: " + free.join(", ")
    );
  }
});

test("panel code does not redefine the shared page-world helpers", () => {
  for (const name of INJECTED_FUNCTIONS) {
    assert.ok(
      !new RegExp("function\\s+" + name + "\\s*\\(").test(popupSource),
      name + " must live in page-world.js only — duplicated copies drift"
    );
  }
});

/* ---------- Behavioural tests ---------- */

test("pageGetLists: returns followers, following, mutuals and non-followers", async () => {
  resetGlobals();
  installGlobals("ds_user_id=123");

  setFetchHandler(async (url) => {
    if (url.includes("/following/")) {
      return new Response(JSON.stringify({
        users: [
          { pk: 1, username: "alice", full_name: "Alice", is_private: false },
          { pk: 2, username: "bob", full_name: "Bob", is_private: true },
        ],
        has_more: false,
      }), { status: 200 });
    }
    if (url.includes("/followers/")) {
      return new Response(JSON.stringify({
        users: [{ pk: 2, username: "bob", full_name: "Bob" }],
        has_more: false,
      }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });

  const { fn } = extractFunction(pageWorldSource, "pageGetLists");
  const result = await fn();

  assert.strictEqual(result.userId, "123");
  assert.strictEqual(result.following.length, 2);
  assert.strictEqual(result.followers.length, 1);
  assert.strictEqual(result.mutuals.length, 1);
  assert.strictEqual(result.nonFollowers.length, 1);
  assert.strictEqual(result.nonFollowers[0].username, "alice");
  assert.strictEqual(result.mutualCount, 1);

  resetGlobals();
});

test("pageGetLists: throws when not logged in", async () => {
  resetGlobals();
  installGlobals("");

  const { fn } = extractFunction(pageWorldSource, "pageGetLists");
  await assert.rejects(fn(), /Not logged in/);

  resetGlobals();
});

test("pageUnfollow: succeeds only when friendship_status.following === false", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123");

  setFetchHandler(async (url) => {
    if (url.includes("friendships/destroy")) {
      return new Response(JSON.stringify({ friendship_status: { following: false } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });

  const { fn } = extractFunction(pageWorldSource, "pageUnfollow");
  const result = await fn(["123", "456"], { delayMin: 1, delayMax: 2 });

  assert.strictEqual(result.attempted, 2);
  assert.strictEqual(result.succeeded, 2);
  assert.strictEqual(result.failed, 0);
  assert.deepStrictEqual(result.results.map((r) => r.ok), [true, true]);

  resetGlobals();
});

test("pageUnfollow: reports a non-JSON response as a failure", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123");

  setFetchHandler(async () => new Response("<!DOCTYPE html><html></html>", { status: 200 }));

  const { fn } = extractFunction(pageWorldSource, "pageUnfollow");
  const result = await fn(["123"], { delayMin: 1, delayMax: 2 });

  assert.strictEqual(result.attempted, 1);
  assert.strictEqual(result.succeeded, 0);
  assert.ok(result.results[0].error);

  resetGlobals();
});

test("pageUnfollow: throws when no fb_dtsg token is available", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123", "");

  const { fn } = extractFunction(pageWorldSource, "pageUnfollow");
  await assert.rejects(fn(["123"], {}), /action token/);

  resetGlobals();
});

test("pageUnfollow: stops after N consecutive failures", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123");

  setFetchHandler(async () => new Response("<html>blocked</html>", { status: 200 }));

  const { fn } = extractFunction(pageWorldSource, "pageUnfollow");
  const result = await fn(["1", "2", "3", "4", "5"], { delayMin: 1, delayMax: 2, maxFailures: 2 });

  assert.strictEqual(result.aborted, true);
  assert.strictEqual(result.attempted, 2);
  assert.ok(result.abortedReason);

  resetGlobals();
});

test("pageUnfollow: aborts immediately on HTTP 429", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123");

  setFetchHandler(async () => new Response("{}", { status: 429 }));

  const { fn } = extractFunction(pageWorldSource, "pageUnfollow");
  const result = await fn(["1", "2", "3"], { delayMin: 1, delayMax: 2 });

  assert.strictEqual(result.aborted, true);
  assert.strictEqual(result.attempted, 1);
  assert.match(result.abortedReason, /429/);

  resetGlobals();
});

test("pageFollow: succeeds only when friendship_status.following === true", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; ds_user_id=123");

  setFetchHandler(async (url) => {
    if (url.includes("friendships/create")) {
      return new Response(JSON.stringify({ friendship_status: { following: true } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });

  const { fn } = extractFunction(pageWorldSource, "pageFollow");
  const result = await fn(["123"], { delayMin: 1, delayMax: 2 });

  assert.strictEqual(result.attempted, 1);
  assert.strictEqual(result.succeeded, 1);
  assert.ok(result.results[0].ok);

  resetGlobals();
});

test("pageGraphqlMutate: builds the right variables for both mutation shapes", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; lsd=test_lsd; ds_user_id=123");

  const bodies = [];
  setFetchHandler(async (url, opts) => {
    bodies.push(opts.body);
    return new Response(JSON.stringify({ data: { xdt_block_many: [{ id: "1" }] } }), { status: 200 });
  });

  const { fn } = extractFunction(pageWorldSource, "pageGraphqlMutate");

  const many = await fn({
    friendlyName: "usePolarisBlockManyMutation",
    docId: "39536170752648758",
    varsMode: "target_user_ids",
    ids: ["123"],
    delayMin: 1, delayMax: 2,
  });
  assert.strictEqual(many.succeeded, 1);
  assert.match(bodies[0], /target_user_ids/);

  const single = await fn({
    friendlyName: "usePolarisUnblockMutation",
    docId: "28470365199292368",
    varsMode: "target_user_id",
    ids: ["456"],
    delayMin: 1, delayMax: 2,
  });
  assert.strictEqual(single.succeeded, 1);
  assert.match(bodies[1], /target_user_id/);
  assert.ok(!/target_user_ids/.test(bodies[1]));

  resetGlobals();
});

test("pageGetProfileMeta: parses the GraphQL response", async () => {
  resetGlobals();
  installGlobals("csrftoken=test_csrf; lsd=test_lsd; ds_user_id=123", "test_fb_dtsg");

  let graphqlCall = null;
  setFetchHandler(async (url, opts) => {
    graphqlCall = { url, opts };
    const headers = (opts && opts.headers) || {};
    const friendlyName = headers["x-fb-friendly-name"] || "";
    if (friendlyName === "PolarisProfilePageContentQuery") {
      return new Response(JSON.stringify({
        data: {
          user: {
            pk: "456", id: "456", username: "testuser", full_name: "Test User",
            is_private: false, is_verified: false, media_count: 10,
            follower_count: 100, following_count: 50, profile_pic_url: "https://example.com/pic.jpg",
          },
        },
      }), { status: 200 });
    }
    if (friendlyName === "PolarisProfilePostsQuery") {
      return new Response(JSON.stringify({
        data: {
          xdt_api__v1__feed__user_timeline_graphql_connection: {
            edges: [{ node: { taken_at: 1793804161, caption: { edges: [{ node: { text: "Hello world" } }] } } }],
          },
        },
      }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });

  const { fn } = extractFunction(pageWorldSource, "pageGetProfileMeta");
  const result = await fn("456");

  assert.strictEqual(result.id, "456");
  assert.strictEqual(result.username, "testuser");
  assert.strictEqual(result.postCount, 10);
  assert.strictEqual(result.lastPostAt, 1793804161);
  assert.ok(graphqlCall.opts.body.includes("doc_id"));

  resetGlobals();
});

test("pageGetProfileMeta: throws on missing CSRF", async () => {
  resetGlobals();
  installGlobals("lsd=test_lsd; ds_user_id=123");

  const { fn } = extractFunction(pageWorldSource, "pageGetProfileMeta");
  await assert.rejects(fn("456"), /Missing CSRF cookie/);

  resetGlobals();
});

test("pageResolveUsername: extracts the numeric id from profile HTML", async () => {
  resetGlobals();
  installGlobals("ds_user_id=123");

  setFetchHandler(async (url) => {
    if (url.includes("/testuser/")) {
      return new Response('<html><script>var data = {"profilePage_456":{}};</script></html>', { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  });

  const { fn } = extractFunction(pageWorldSource, "pageResolveUsername");
  assert.strictEqual(await fn("testuser"), "456");
  assert.strictEqual(await fn("nonexistent"), null);

  resetGlobals();
});

test("pageGetSnapshot: returns follower and following id lists", async () => {
  resetGlobals();
  installGlobals("ds_user_id=123");

  setFetchHandler(async (url) => {
    if (url.includes("/followers/")) {
      return new Response(JSON.stringify({ users: [{ pk: 1 }, { pk: 2 }], has_more: false }), { status: 200 });
    }
    if (url.includes("/following/")) {
      return new Response(JSON.stringify({ users: [{ pk: 2 }, { pk: 3 }], has_more: false }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });

  const { fn } = extractFunction(pageWorldSource, "pageGetSnapshot");
  const result = await fn();

  assert.deepStrictEqual(result.followers, ["1", "2"]);
  assert.deepStrictEqual(result.following, ["2", "3"]);

  resetGlobals();
});

test("pageSetCancel: sets the page-world cancel flag", async () => {
  resetGlobals();
  installGlobals("ds_user_id=123");

  const { fn } = extractFunction(pageWorldSource, "pageSetCancel");
  await fn(true);
  assert.strictEqual(global.window.__IGTOOLS_CANCEL__, true);
  await fn(false);
  assert.strictEqual(global.window.__IGTOOLS_CANCEL__, false);

  resetGlobals();
});

test("pageDiagnostics: reports the endpoint health", async () => {
  resetGlobals();
  installGlobals("ds_user_id=123; csrftoken=test_csrf");

  setFetchHandler(async () => new Response("{}", { status: 200 }));

  const { fn } = extractFunction(pageWorldSource, "pageDiagnostics");
  const result = await fn();

  assert.ok(Array.isArray(result.checks));
  assert.ok(result.checks.length >= 4);
  assert.ok(result.checks.every((c) => typeof c.name === "string" && typeof c.ok === "boolean"));

  resetGlobals();
});
