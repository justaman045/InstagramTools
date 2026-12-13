#!/usr/bin/env node
/**
 * Instagram Tools — dev-only UI preview harness.
 *
 * Renders the side panel in a real Chromium with a stubbed `chrome.*` API and
 * a synthetic 500-account follow graph, then writes screenshots for review.
 * It is NOT part of the extension: `scripts/package.sh` only ships
 * `manifest.json`, `src/` and `icons/`.
 *
 * Usage:
 *   node scripts/preview.js [--out DIR] [--width 420] [--height 900]
 *
 * Playwright is deliberately NOT a dependency of this project (the extension
 * ships zero dependencies and the test suite uses Node's built-in runner).
 * Install it anywhere and point this script at it:
 *   npm i playwright                     # anywhere
 *   IG_PREVIEW_PLAYWRIGHT=/path/to/playwright node scripts/preview.js
 */

"use strict";

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/* ------------------------------------------------------------------ */
/* Options                                                             */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const opts = {
    out: process.env.IG_PREVIEW_OUT
      || (fs.existsSync("/tmp/opencode") ? "/tmp/opencode/ig-preview" : path.join(os.tmpdir(), "instagramtools-preview")),
    width: 420,
    height: 900,
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--out") opts.out = path.resolve(argv[++i]);
    else if (argv[i] === "--width") opts.width = parseInt(argv[++i], 10) || opts.width;
    else if (argv[i] === "--height") opts.height = parseInt(argv[++i], 10) || opts.height;
  }
  return opts;
}

/**
 * Resolve Playwright from the environment, the repo, or a scratch install.
 */
function loadPlaywright() {
  const candidates = [
    process.env.IG_PREVIEW_PLAYWRIGHT,
    "playwright",
    "playwright-core",
    path.join(ROOT, "node_modules", "playwright"),
    path.join("/tmp/opencode/ig-preview-tools/node_modules", "playwright"),
  ].filter(Boolean);
  const tried = [];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (err) {
      tried.push(candidate + " (" + (err.code || err.message) + ")");
    }
  }
  throw new Error(
    "Playwright is not available. Install it (npm i playwright) and re-run, or set " +
    "IG_PREVIEW_PLAYWRIGHT to an existing installation.\nTried:\n  - " + tried.join("\n  - ")
  );
}

/* ------------------------------------------------------------------ */
/* Fake data                                                           */
/* ------------------------------------------------------------------ */

const FIRST = ["ada", "brook", "cass", "dara", "eli", "fern", "gale", "hana", "iris", "juno", "kai", "lena", "mira", "nils", "ora", "pax", "quinn", "remy", "sage", "tova"];
const LAST = ["fields", "woods", "harbor", "lane", "park", "ridge", "vale", "brook", "stone", "mere"];
const NICK = ["lumen", "orbit", "pixel", "quartz", "raven", "solar", "tide", "urban", "violet", "wander"];

function avatarDataUri(name, hue) {
  const initials = name.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">' +
    '<rect width="64" height="64" fill="hsl(' + hue + ',58%,52%)"/>' +
    '<text x="32" y="42" font-family="sans-serif" font-size="24" fill="#ffffff" text-anchor="middle">' + initials + "</text></svg>";
  return "data:image/svg+xml;base64," + Buffer.from(svg, "utf8").toString("base64");
}

/**
 * A deterministic 500-account follow graph: 300 followers, 260 following,
 * 60 mutuals -> 500 unique accounts and 200 non-followers.
 */
function buildGraph() {
  const followers = [];
  const following = [];
  const total = 500;
  const followerCount = 300;
  const mutualCount = 60;

  for (let i = 0; i < total; i++) {
    const username = FIRST[i % FIRST.length] + "_" + LAST[(i * 7) % LAST.length] + "_" + String(i + 1).padStart(3, "0");
    const isPrivate = i % 7 === 0;
    const hue = (i * 47) % 360;
    const user = {
      id: String(100000 + i),
      username,
      fullName: i % 3 === 0 ? NICK[(i * 5) % NICK.length] + " " + LAST[(i * 3) % LAST.length] : "",
      isPrivate,
      // ~70% of accounts have a real picture; the rest exercise the
      // gradient + initials fallback.
      pic: i % 10 < 7 ? avatarDataUri(username, hue) : "",
    };
    if (i < followerCount) followers.push(user);
    if (i < followerCount + 260 - mutualCount) following.push(user);
    else if (i < followerCount + 260) following.push(user);
  }

  const followerIds = new Set(followers.map((u) => u.id));
  const mutuals = following.filter((u) => followerIds.has(u.id));
  const nonFollowers = following.filter((u) => !followerIds.has(u.id));

  return {
    username: "preview_user",
    userId: "424242",
    followers,
    following,
    mutuals,
    mutualCount: mutuals.length,
    nonFollowers,
  };
}

/**
 * 30 days of snapshots plus two follower-ID sets so the chart and the churn
 * timeline have something to draw.
 */
function buildSnapshots() {
  const snapshots = {};
  const idSnapshots = {};
  const today = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    snapshots[key] = {
      followers: 300 + Math.round(Math.sin(i / 3) * 9) + (29 - i),
      following: 260 - Math.round(i / 7) + (i % 3),
      at: d.getTime(),
    };
    if (i === 29 || i === 1) {
      idSnapshots[key] = Array.from({ length: 300 }, (_, n) => String(100000 + n)).join(",");
    }
  }
  // Make the most recent ID set differ a little so churn shows up.
  const recent = idSnapshots[Object.keys(idSnapshots).sort().slice(-1)[0]].split(",");
  recent.splice(0, 4);
  recent.push("999001", "999002");
  idSnapshots[Object.keys(idSnapshots).sort().slice(-1)[0]] = recent.join(",");
  return { snapshots, idSnapshots };
}

/* ------------------------------------------------------------------ */
/* Browser stubs (injected before the panel scripts run)               */
/* ------------------------------------------------------------------ */

function browserStub(config) {
  const makeArea = (bag) => ({
    get(keys, callback) {
      let out = {};
      if (keys == null) out = Object.assign({}, bag);
      else if (typeof keys === "string") { if (keys in bag) out[keys] = bag[keys]; }
      else if (Array.isArray(keys)) { for (const key of keys) if (key in bag) out[key] = bag[key]; }
      else if (typeof keys === "object") { for (const key of Object.keys(keys)) out[key] = key in bag ? bag[key] : keys[key]; }
      const promise = Promise.resolve(out);
      if (typeof callback === "function") { promise.then(callback); return undefined; }
      return promise;
    },
    set(items, callback) {
      Object.assign(bag, items);
      const promise = Promise.resolve();
      if (typeof callback === "function") { promise.then(callback); return undefined; }
      return promise;
    },
    remove(keys, callback) {
      for (const key of [].concat(keys)) delete bag[key];
      const promise = Promise.resolve();
      if (typeof callback === "function") { promise.then(callback); return undefined; }
      return promise;
    },
    clear(callback) {
      for (const key of Object.keys(bag)) delete bag[key];
      const promise = Promise.resolve();
      if (typeof callback === "function") { promise.then(callback); return undefined; }
      return promise;
    },
  });

  const localBag = Object.assign({}, config.local);
  const sessionBag = Object.assign({}, config.session);
  const syncBag = Object.assign({}, config.sync);

  globalThis.chrome = {
    runtime: {
      id: "preview",
      reload() {},
      sendMessage: async () => ({ ok: true, message: "preview run finished" }),
      getURL: (p) => p,
      lastError: null,
    },
    storage: {
      local: makeArea(localBag),
      session: makeArea(sessionBag),
      sync: makeArea(syncBag),
    },
    tabs: {
      query: async () => [{ id: 1, url: "https://www.instagram.com/", active: true, title: "Instagram" }],
      sendMessage: async () => ({}),
    },
    scripting: {
      executeScript: async (opts) => {
        const name = opts && opts.func && opts.func.name;
        const graph = config.graph;
        if (name === "pageGetLists") return [{ result: graph }];
        if (name === "pageGetSnapshot") return [{ result: { followers: graph.followers, following: graph.following } }];
        if (name === "pageResolveUsername") return [{ result: "424242" }];
        if (name === "pageGetProfileMeta") {
          return [{ result: { username: "preview_user", fullName: "Preview User", postCount: 42, followerCount: 1234, followingCount: 321, lastPostAt: 1767000000, isPrivate: false, isVerified: true } }];
        }
        if (name === "pageDiagnostics") {
          return [{ result: { ok: true, checks: [{ ok: true, name: "friendships read", detail: "ok" }, { ok: true, name: "profile query", detail: "ok" }] } }];
        }
        if (name === "pageFollow" || name === "pageUnfollow") {
          const ids = (opts.args && opts.args[0]) || [];
          return [{ result: { attempted: ids.length, succeeded: ids.length, failed: 0, aborted: false, results: ids.map((id) => ({ userId: id, ok: true })) } }];
        }
        return [{ result: undefined }];
      },
    },
    sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
    alarms: { create: async () => {}, clear: async () => true, get: async () => ({}) },
    notifications: { create: async () => {}, clear: async () => {} },
  };
}

/* ------------------------------------------------------------------ */
/* Static server                                                       */
/* ------------------------------------------------------------------ */

function startServer() {
  const server = http.createServer((req, res) => {
    const url = (req.url || "/").split("?")[0];
    if (url === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    const name = url === "/" ? "/popup.html" : url;
    const file = path.join(SRC, path.normalize(name).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(SRC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

/**
 * Launch Chromium. Prefers Playwright's bundled build and falls back to a
 * locally installed Chrome/Chromium when the browser download is unavailable.
 */
async function launchChromium(chromium) {
  const fallbacks = [
    process.env.IG_PREVIEW_CHROME,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const args = ["--no-sandbox", "--disable-dev-shm-usage"];
  try {
    return await chromium.launch({ args });
  } catch (err) {
    for (const executablePath of fallbacks) {
      if (!fs.existsSync(executablePath)) continue;
      console.warn("bundled Chromium unavailable, using " + executablePath);
      return chromium.launch({ args, executablePath });
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

const VIEWS = [
  { key: "home", tab: "home" },
  { key: "activity", tab: "home", section: "activity" },
  { key: "lists", tab: "lists" },
  { key: "tools", tab: "tools" },
  { key: "settings", tab: "settings" },
];

const COMBOS = [
  { theme: "light", density: "comfortable" },
  { theme: "dark", density: "comfortable" },
  { theme: "light", density: "compact" },
  { theme: "dark", density: "compact" },
];

async function main() {
  const opts = parseArgs(process.argv);
  const { chromium } = loadPlaywright();
  const graph = buildGraph();
  const { snapshots, idSnapshots } = buildSnapshots();

  fs.mkdirSync(opts.out, { recursive: true });
  const server = await startServer();
  const port = server.address().port;
  const base = "http://127.0.0.1:" + port + "/popup.html";

  const browser = await launchChromium(chromium);
  const written = [];

  try {
    for (const combo of COMBOS) {
      const context = await browser.newContext({
        viewport: { width: opts.width, height: opts.height },
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      page.on("pageerror", (err) => console.error("  [page error]", err.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") console.error("  [console]", msg.text());
      });

      await page.addInitScript(browserStub, {
        graph,
        local: {
          settings: { hardCap: 50, delayMs: 1200, inactiveDays: 180, theme: combo.theme, density: combo.density },
          snapshots,
          idSnapshots,
          whitelist: [String(100000)],
          blocklist: [String(100001)],
          runs: [{
            id: "run-preview",
            action: "unfollow",
            at: Date.now() - 3600000,
            ids: ["100002", "100003"],
            usernames: { 100002: "preview_user_two", 100003: "preview_user_three" },
            succeededIds: ["100002"],
            failedIds: ["100003"],
            aborted: false,
            abortedReason: null,
          }],
          metaCache: {},
        },
        session: { activeTab: "home", homeSection: "overview" },
        sync: {},
      });

      await page.goto(base, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => {
        const el = document.getElementById("countFollowers");
        return el && el.textContent.trim() !== "–";
      }, { timeout: 15000 });
      await page.waitForTimeout(400);

      for (const view of VIEWS) {
        await page.evaluate(({ tab, section }) => {
          const button = document.querySelector('.tab[data-tab="' + tab + '"]');
          if (button) button.click();
          if (section) {
            const sectionButton = document.querySelector('.subtab[data-section="' + section + '"]');
            if (sectionButton) sectionButton.click();
          }
        }, { tab: view.tab, section: view.section });
        await page.waitForTimeout(250);

        if (view.key === "lists") {
          // Select a couple of rows so the floating selection bar is visible.
          const boxes = await page.$$("#list2 .rowCheck");
          for (const box of boxes.slice(0, 3)) {
            await box.click();
          }
          await page.waitForTimeout(200);
        }

        const file = path.join(opts.out, `${COMBOS.indexOf(combo) + 1}-${view.key}-${combo.theme}-${combo.density}.png`);
        await page.screenshot({ path: file });
        written.push(file);
        console.log("wrote", path.relative(process.cwd(), file));
      }

      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log("\n" + written.length + " screenshots in " + opts.out);
}

main().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});
