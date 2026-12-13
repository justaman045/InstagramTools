/**
 * Instagram Tools — UI structure tests (v0.6.0).
 *
 * These are *static* guards: they read the HTML, CSS and JS as text and assert
 * the contracts that the redesign must not break. They run with Node's
 * built-in runner and need no DOM.
 *
 * Guards:
 *   1. ID parity          — every id the JS reads exists exactly once in the HTML
 *   2. Class parity       — the `.tab` / `.panel` / `.subtab` / `.row*` contract
 *   3. Icon resolution    — every `<use href="#i-…">` resolves to a `<symbol>`
 *   4. Orphan CSS         — every class selector is used in the HTML or the JS
 *   5. Token discipline   — no raw hex colour outside the design-token region
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const HTML = read("src/popup.html");
const CSS = read("src/popup.css");
const JS = read("src/popup.js");

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function htmlIds() {
  return [...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/* ------------------------------------------------------------------ */
/* 1. ID parity                                                        */
/* ------------------------------------------------------------------ */

test("ui: every id the JS reads exists exactly once in the HTML", () => {
  const patterns = [
    /byId\(\s*["']([^"']+)["']\s*\)/g,
    /setField\(\s*["']([^"']+)["']/g,
    /setFieldBusy\(\s*["']([^"']+)["']/g,
    /getElementById\(\s*["']([^"']+)["']\s*\)/g,
  ];
  const referenced = new Set();
  for (const pattern of patterns) {
    for (const match of JS.matchAll(pattern)) referenced.add(match[1]);
  }
  assert.ok(referenced.size > 50, "expected the JS to reference a substantial number of ids");

  const ids = htmlIds();
  const missing = [...referenced].filter((id) => !ids.includes(id));
  assert.deepEqual(missing, [], "ids referenced by src/popup.js but absent from src/popup.html: " + missing.join(", "));
});

test("ui: the HTML has no duplicate id attributes", () => {
  const ids = htmlIds();
  const seen = new Set();
  const duplicates = [];
  for (const id of ids) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  assert.deepEqual(duplicates, [], "duplicate ids in src/popup.html: " + duplicates.join(", "));
});

test("ui: the four rail views and their panels exist", () => {
  const ids = htmlIds();
  for (const view of ["home", "lists", "tools", "settings"]) {
    assert.ok(ids.includes("panel-" + view), `missing #panel-${view}`);
  }
  const tabs = [...HTML.matchAll(/class="[^"]*\btab\b[^"]*"\s+type="button"\s+data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ["home", "lists", "tools", "settings"]);
});

/* ------------------------------------------------------------------ */
/* 2. Class parity                                                     */
/* ------------------------------------------------------------------ */

test("ui: the .tab / .panel / .subtab contract is intact", () => {
  assert.match(HTML, /class="[^"]*\btab\b[^"]*"/, "no .tab element in the HTML");
  assert.match(HTML, /class="[^"]*\bpanel\b[^"]*"/, "no .panel element in the HTML");
  assert.match(HTML, /class="[^"]*\bsubtab\b[^"]*"/, "no .subtab element in the HTML");
  assert.match(JS, /querySelectorAll\("\.tab"\)/, "the JS no longer queries .tab");
  assert.match(JS, /querySelectorAll\("\.panel"\)/, "the JS no longer queries .panel");
  assert.match(JS, /querySelectorAll\("\.subtab"\)/, "the JS no longer queries .subtab");
});

test("ui: the .row* contract lives in the row template and the JS", () => {
  const template = HTML.match(/<template id="rowTmpl">([\s\S]*?)<\/template>/);
  assert.ok(template, "template#rowTmpl is missing");
  for (const cls of ["row", "rowCheck", "rowInfo", "rowMeta", "profileLink"]) {
    assert.match(template[1], new RegExp(`class="[^"]*\\b${cls}\\b`), `#rowTmpl is missing .${cls}`);
  }
  for (const cls of ["rowCheck", "rowInfo", "rowMeta", "profileLink", "nonFollowerCheck"]) {
    assert.ok(JS.includes(cls), `the JS no longer writes .${cls}`);
  }
});

test("ui: showPanel() still reveals a panel with style.display = 'block'", () => {
  const showPanel = JS.match(/function showPanel\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(showPanel, "showPanel() is missing");
  assert.match(showPanel[1], /style\.display\s*=\s*"block"/, "showPanel() must set style.display = \"block\"");
});

test("ui: rows are cloned from template#rowTmpl, never from the template element", () => {
  assert.match(JS, /byId\("rowTmpl"\)\.content\.firstElementChild\.cloneNode\(true\)/);
  assert.ok(!/byId\("rowTmpl"\)\s*\.?(?!\.content)/.test(JS.replace(/byId\("rowTmpl"\)\.content\.firstElementChild\.cloneNode\(true\)/g, "")),
    "the JS appears to use template#rowTmpl without cloning its content");
});

test("ui: the day picker keeps its .dayChk contract", () => {
  assert.match(HTML, /class="dayChk"/);
  assert.match(JS, /querySelectorAll\("\.dayChk"\)/);
});

/* ------------------------------------------------------------------ */
/* 3. Icon resolution                                                  */
/* ------------------------------------------------------------------ */

test("ui: every <use> resolves to an inline <symbol>", () => {
  const symbols = new Set([...HTML.matchAll(/<symbol\s+id="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(symbols.size >= 20, "expected the sprite to define at least 20 symbols");

  const uses = [...HTML.matchAll(/<use\s+href="#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(uses.length >= 10, "expected the UI to reference icons");
  const unresolved = [...new Set(uses)].filter((id) => !symbols.has(id));
  assert.deepEqual(unresolved, [], "<use> references without a matching <symbol>: " + unresolved.join(", "));
});

test("ui: the sprite is inline — no external SVG file is referenced", () => {
  assert.ok(!/<use[^>]+href="[^"]+\.svg#/.test(HTML), "external SVG sprite references are blocked by the extension CSP");
  assert.match(HTML, /<svg class="sprite"/);
});

/* ------------------------------------------------------------------ */
/* 4. Orphan CSS                                                       */
/* ------------------------------------------------------------------ */

test("ui: no class selector in the CSS is orphaned", () => {
  const css = stripCssComments(CSS);
  const classes = new Set();
  for (const match of css.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)/g)) classes.add(match[1]);

  const usage = HTML + "\n" + JS;
  const orphans = [...classes].filter((cls) => !new RegExp(`\\b${cls}\\b`).test(usage));
  assert.deepEqual(orphans, [], "classes styled in src/popup.css but never used: " + orphans.join(", "));
});

/* ------------------------------------------------------------------ */
/* 5. Token discipline                                                 */
/* ------------------------------------------------------------------ */

test("ui: raw hex colours only appear inside the design-token region", () => {
  const begin = CSS.indexOf("TOKENS:BEGIN");
  const end = CSS.indexOf("TOKENS:END");
  assert.ok(begin !== -1 && end !== -1, "the CSS must delimit its token region with TOKENS:BEGIN / TOKENS:END");
  assert.ok(end > begin, "TOKENS:END must come after TOKENS:BEGIN");

  const before = CSS.slice(0, begin);
  const after = CSS.slice(end);
  const hex = /#[0-9a-fA-F]{3,8}\b/g;
  const outside = [...before.matchAll(hex), ...after.matchAll(hex)].map((m) => m[0]);
  assert.deepEqual(outside, [], "raw hex colours outside the token block: " + outside.join(", "));
});

test("ui: the token block declares the core design primitives", () => {
  const begin = CSS.indexOf("TOKENS:BEGIN");
  const end = CSS.indexOf("TOKENS:END");
  const tokens = CSS.slice(begin, end);
  for (const token of ["--surface-canvas", "--ink-900", "--accent", "--ig-gradient", "--radius-sm", "--dur-fast", "--ease", "--rail-w", "--bar-h"]) {
    assert.ok(tokens.includes(token), `the token block is missing ${token}`);
  }
  assert.match(tokens, /--font-2xs/, "the type scale is missing");
  assert.match(tokens, /--space-1/, "the spacing scale is missing");
});

test("ui: the theme and density preferences are wired", () => {
  assert.match(HTML, /id="themeSelect"/);
  assert.match(HTML, /id="densitySelect"/);
  assert.match(CSS, /data-theme="dark"/, "no dark theme override");
  assert.match(CSS, /data-density="compact"/, "no compact density override");
  assert.match(JS, /applyAppearance\(\)/, "the JS never applies the appearance settings");
});
