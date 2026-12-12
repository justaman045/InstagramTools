/**
 * Instagram Tools — side panel logic.
 *
 * All Instagram calls run in the page's MAIN world via chrome.scripting so we
 * can use the logged-in session and the page's own `fb_dtsg` action token.
 *
 * The page-world helpers live in `page-world.js` and are shared verbatim with
 * the service worker. Every helper injected with executeScript must be
 * self-contained — see the rule at the top of page-world.js and the static
 * enforcement test in tests/page.test.js.
 */

const HARD_CAP = 50;
const IG_URL_PATTERN = "https://www.instagram.com/*";
const DELAY_MIN_DEFAULT = 1200;
const DELAY_MAX_DEFAULT = 2000;
const MAX_FAILURES = 3;
const CHUNK_SIZE = 10;
const RENDER_LIMIT = 300;
const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

const STORAGE_KEYS = [
  "whitelist", "blocklist", "lastUnfollowRun", "runs", "snapshots", "idSnapshots",
  "followerSnapshot", "settings", "metaCache", "lastScheduledResult", "accountIndex",
];

const selftest = new URLSearchParams(location.search).get("selftest");

let state = {
  data: null,
  tabId: null,
  activeTab: "overview",
  activeList: "nonFollowers",
  segment: "all",
  filter: "",
  sortBy: "username",
  whitelist: [],
  blocklist: [],
  runs: [],
  settings: null,
  snapshots: {},
  idSnapshots: {},
  followerSnapshot: null,
  metaCache: {},
  scheduledRuns: [],
  selection: new Set(),
  inactiveIds: [],
  cancelRequested: false,
  drawerUser: null,
  renderLimit: RENDER_LIMIT,
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function byId(id) { return document.getElementById(id); }

function selftestTitle(payload) {
  if (!selftest) return;
  try { document.title = "IGTEST " + JSON.stringify(payload).slice(0, 600); } catch (e) { /* ignore */ }
}

function setStatus(text, cls) {
  const el = byId("status");
  if (el) { el.textContent = text; el.className = "status" + (cls ? " " + cls : ""); }
}

function setField(id, text, cls) {
  const el = byId(id);
  if (el) { el.textContent = text; if (cls) el.className = cls; else el.className = ""; }
}

let toastTimer = null;

function showToast(text, type = "info", duration = 3000) {
  const container = byId("toastContainer");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "toast " + type;
  toast.innerHTML = '<span class="spinner" style="width:14px;height:14px;border-width:2px;display:none"></span>' + text;
  container.appendChild(toast);
  toast.offsetHeight;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("toast-exit");
    setTimeout(() => toast.remove(), 200);
  }, duration);
}

function isInstagramUrl(url) {
  return typeof url === "string" && url.startsWith("https://www.instagram.com/");
}

function getLsd() {
  const m = document.cookie.match(/(?:^|;\s*)lsd=([^;]+)/);
  if (m) return decodeURIComponent(m[1]);
  return (window.lsd && window.lsd.token) || "";
}

const HTML_AMP = String.fromCharCode(38);
const HTML_LT = String.fromCharCode(60);
const HTML_GT = String.fromCharCode(62);
const HTML_QUOT = String.fromCharCode(34);
const HTML_APOS = String.fromCharCode(39);

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, HTML_AMP + "amp;")
    .replace(/</g, HTML_LT + "lt;")
    .replace(/>/g, HTML_GT + "gt;")
    .replace(/"/g, HTML_QUOT + "quot;")
    .replace(/'/g, HTML_APOS + "#39;");
}

async function findInstagramTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && isInstagramUrl(active.url)) return active;
  const igTabs = await chrome.tabs.query({ url: IG_URL_PATTERN });
  if (!igTabs.length) return null;
  return igTabs.find((t) => t.active) || igTabs[0];
}

/**
 * Run a page-world helper in the Instagram tab and return its resolved value.
 */
async function runInPage(tabId, func, args) {
  const results = await chrome.scripting.executeScript({
    target: { tabId }, world: "MAIN", func: func, args: args || [],
  });
  const first = results && results[0];
  return first ? first.result : undefined;
}

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

async function storageGet(keys) {
  return chrome.storage.local.get(keys || STORAGE_KEYS);
}

async function storageSet(obj) {
  return chrome.storage.local.set(obj);
}

async function loadState() {
  const stored = await storageGet();
  state.whitelist = stored.whitelist || [];
  state.blocklist = stored.blocklist || [];
  state.runs = stored.runs || [];
  state.snapshots = stored.snapshots || {};
  state.idSnapshots = stored.idSnapshots || {};
  state.metaCache = stored.metaCache || {};
  state.scheduledRuns = stored.lastScheduledResult || [];
  state.followerSnapshot = stored.followerSnapshot || null;
  if (stored.settings) state.settings = stored.settings;
  const activeTab = await new Promise((res) => chrome.storage.session.get("activeTab", (v) => res(v.activeTab || "overview")));
  state.activeTab = activeTab;
  await maybeSyncSettings();
}

async function saveState(partial) {
  Object.assign(state, partial);
  const toSave = {};
  for (const k of ["whitelist", "blocklist", "runs", "snapshots", "idSnapshots", "followerSnapshot", "settings", "metaCache", "lastScheduledResult"]) {
    if (state[k] !== undefined) toSave[k] = state[k];
  }
  await storageSet(toSave);
  if (state.settings && state.settings.syncEnabled) await pushSettingsToSync(state.settings);
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function currentSettings() {
  const s = state.settings || {};
  return {
    hardCap: Math.max(1, Math.min(100, parseInt(s.hardCap, 10) || HARD_CAP)),
    delayMs: Math.max(500, Math.min(5000, parseInt(s.delayMs, 10) || DELAY_MIN_DEFAULT)),
    inactiveDays: Math.max(1, parseInt(s.inactiveDays, 10) || 180),
    syncEnabled: !!s.syncEnabled,
    schedule: s.schedule || { enabled: false, action: "unfollow-non-followers", when: null, days: [0, 1, 2, 3, 4, 5, 6] },
  };
}

/**
 * Delay options handed to the injected mutation helpers.
 * The user value is the *minimum*; jitter adds up to +40%.
 */
function delayOptions() {
  const s = currentSettings();
  return {
    delayMin: s.delayMs,
    delayMax: Math.round(s.delayMs * 1.4),
    maxFailures: MAX_FAILURES,
  };
}

function effectiveCap() {
  return currentSettings().hardCap;
}

/* ------------------------------------------------------------------ */
/* Sync (settings only)                                                */
/* ------------------------------------------------------------------ */

async function pushSettingsToSync(settings) {
  try {
    await chrome.storage.sync.set({ igSettings: { ...settings, updatedAt: Date.now() } });
    return true;
  } catch (e) {
    setField("syncStatus", "Sync failed: " + String((e && e.message) || e), "err");
    return false;
  }
}

async function maybeSyncSettings() {
  const s = currentSettings();
  if (!s.syncEnabled) return;
  try {
    const got = await chrome.storage.sync.get("igSettings");
    const remote = got && got.igSettings;
    if (!remote) { await pushSettingsToSync(s); return; }
    const localAt = (state.settings && state.settings.updatedAt) || 0;
    if ((remote.updatedAt || 0) > localAt) {
      state.settings = { ...state.settings, ...remote };
      await storageSet({ settings: state.settings });
      setField("syncStatus", "Settings synced from another browser.", "ok");
    } else {
      await pushSettingsToSync(state.settings || s);
    }
  } catch (e) {
    setField("syncStatus", "Sync unavailable: " + String((e && e.message) || e), "err");
  }
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

function selectedUsers() {
  if (!state.data) return [];
  const all = (state.data.followers || []).concat(state.data.following || []);
  const byId = new Map(all.map((u) => [u.id, u]));
  return [...state.selection].map((id) => byId.get(id)).filter(Boolean);
}

function updateSelectionUi() {
  const count = state.selection.size;
  const badge = byId("selCount");
  if (badge) badge.textContent = count + " selected";
  const list = byId("list2");
  if (list) {
    list.querySelectorAll(".rowCheck").forEach((cb) => {
      cb.checked = state.selection.has(cb.dataset.userId);
    });
  }
  const overview = byId("list");
  if (overview) {
    overview.querySelectorAll(".nonFollowerCheck").forEach((cb) => {
      cb.checked = state.selection.has(cb.dataset.userId);
    });
  }
  for (const id of ["selFollowBtn", "selUnfollowBtn", "selWhitelistBtn", "selBlocklistBtn", "selExportBtn", "whitelistOverviewBtn"]) {
    const btn = byId(id);
    if (btn) btn.disabled = count === 0;
  }
}

function setSelection(ids) {
  state.selection = new Set(ids);
  updateSelectionUi();
}

/* ------------------------------------------------------------------ */
/* Segments                                                            */
/* ------------------------------------------------------------------ */

function previousFollowerIds() {
  const keys = Object.keys(state.idSnapshots || {}).sort();
  if (keys.length < 2) return [];
  const prev = state.idSnapshots[keys[keys.length - 2]];
  return typeof prev === "string" ? prev.split(",").filter(Boolean) : (prev && prev.followers) || [];
}

function currentFollowerIds() {
  if (state.data) return (state.data.followers || []).map((u) => u.id);
  const keys = Object.keys(state.idSnapshots || {}).sort();
  if (!keys.length) return [];
  const latest = state.idSnapshots[keys[keys.length - 1]];
  return typeof latest === "string" ? latest.split(",").filter(Boolean) : (latest && latest.followers) || [];
}

function segmentContext() {
  return {
    data: state.data || {},
    metaById: state.metaCache,
    inactiveDays: currentSettings().inactiveDays,
    prevFollowerIds: previousFollowerIds(),
    currFollowerIds: currentFollowerIds(),
  };
}

function segmentItems() {
  if (state.segment === "all") return applySegment(segmentContext(), "all");
  return applySegment(segmentContext(), state.segment);
}

/* ------------------------------------------------------------------ */
/* Rendering — counts, churn, chart                                    */
/* ------------------------------------------------------------------ */

function renderCounts(data) {
  byId("countFollowers").textContent = (data.followers || []).length;
  byId("countFollowing").textContent = (data.following || []).length;
  byId("countMutual").textContent = data.mutualCount || 0;
  byId("countNonFollowers").textContent = (data.nonFollowers || []).length;
  const help = byId("listHelp");
  if (help) help.textContent = data.username ? `Accounts @${data.username} follows that don't follow back.` : "Accounts you follow that have not followed back.";
}

function renderChurnSummary() {
  const analytics = computeAnalytics(state.snapshots || {});
  const set = (id, value) => { const el = byId(id); if (el) el.textContent = value; };
  set("churnNew7", analytics.newFollowers7);
  set("churnLost7", analytics.lostFollowers7);
  set("churnNet7", analytics.net7 > 0 ? "+" + analytics.net7 : analytics.net7);
}

function renderOverviewList() {
  const list = byId("list");
  if (!list || !state.data) return;
  list.innerHTML = "";
  const rawItems = (state.data.nonFollowers) || [];
  const items = filterUsers(rawItems, state.filter || "");
  const visible = items.slice(0, state.renderLimit);

  for (const user of visible) {
    const li = document.createElement("li");
    li.className = "row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "nonFollowerCheck";
    cb.dataset.userId = user.id;
    cb.setAttribute("aria-label", "Select " + (user.username || user.id));
    cb.checked = state.selection.has(user.id);
    if (state.whitelist.includes(user.id)) cb.disabled = true;
    cb.onchange = () => {
      if (cb.checked) state.selection.add(user.id); else state.selection.delete(user.id);
      updateSelectionUi();
    };
    li.appendChild(cb);
    const link = document.createElement("a");
    link.className = "profileLink";
    link.href = "https://www.instagram.com/" + encodeURIComponent(user.username || user.id) + "/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = user.username || user.id;
    li.appendChild(link);
    const meta = document.createElement("span");
    meta.className = "rowMeta";
    if (state.whitelist.includes(user.id)) meta.textContent = "whitelisted";
    else if (state.blocklist.includes(user.id)) meta.textContent = "blocked";
    else if (user.isPrivate) meta.textContent = "private";
    li.appendChild(meta);
    const info = document.createElement("button");
    info.type = "button";
    info.className = "rowInfo";
    info.title = "Inspect account";
    info.textContent = "i";
    info.onclick = () => inspectUser(user.id);
    li.appendChild(info);
    list.appendChild(li);
  }

  if (items.length > visible.length) list.appendChild(loadMoreRow(() => { state.renderLimit += RENDER_LIMIT; renderOverviewList(); }, items.length - visible.length));
  const toggle = byId("toggleAll");
  if (toggle) toggle.checked = visible.length > 0 && visible.every((u) => state.selection.has(u.id));
  updateSelectionUi();
}

function loadMoreRow(onClick, remaining) {
  const li = document.createElement("li");
  li.className = "row";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = `Load ${Math.min(remaining, RENDER_LIMIT)} more (${remaining} hidden)`;
  btn.onclick = onClick;
  li.appendChild(btn);
  return li;
}

/**
 * Lists tab rendering — segment + subtab + filter + sort aware.
 */
function sortItems(items) {
  const mode = state.sortBy || "username";
  const copy = items.slice();
  if (mode === "username-desc") {
    copy.sort((a, b) => String(b.username || "").localeCompare(String(a.username || "")));
  } else if (mode === "private") {
    copy.sort((a, b) => Number(!!b.isPrivate) - Number(!!a.isPrivate) || String(a.username || "").localeCompare(String(b.username || "")));
  } else {
    copy.sort((a, b) => String(a.username || "").localeCompare(String(b.username || "")));
  }
  return copy;
}

function renderList(kind) {
  const list = byId("list2");
  if (!list) return;
  list.innerHTML = "";
  let rawItems = [];

  if (state.segment !== "all") {
    rawItems = segmentItems();
  } else if (kind === "whitelist") {
    rawItems = (state.whitelist || []).map((id) => {
      const u = (state.data && (state.data.following || []).find((x) => x.id === id));
      return u || { id, username: id, fullName: "" };
    });
  } else if (kind === "blocklist") {
    rawItems = (state.blocklist || []).map((id) => {
      const u = (state.data && (state.data.following || []).find((x) => x.id === id));
      return u || { id, username: id, fullName: "" };
    });
  } else if (kind === "followers") rawItems = (state.data && state.data.followers) || [];
  else if (kind === "following") rawItems = (state.data && state.data.following) || [];
  else if (kind === "mutuals") rawItems = (state.data && state.data.mutuals) || [];
  else if (kind === "nonFollowers") rawItems = (state.data && state.data.nonFollowers) || [];

  const items = sortItems(filterUsers(rawItems, state.filter || ""));
  const visible = items.slice(0, state.renderLimit);

  byId("listCount").textContent = items.length;

  for (const user of visible) {
    const li = byId("rowTmpl").content.firstElementChild.cloneNode(true);
    const cb = li.querySelector(".rowCheck");
    cb.checked = state.selection.has(user.id);
    cb.dataset.userId = user.id;
    cb.setAttribute("aria-label", "Select " + (user.username || user.id));
    cb.onchange = () => {
      if (cb.checked) state.selection.add(user.id); else state.selection.delete(user.id);
      updateSelectionUi();
    };
    const link = li.querySelector(".profileLink");
    link.href = "https://www.instagram.com/" + encodeURIComponent(user.username || user.id) + "/";
    link.textContent = user.username || user.id;
    const meta = li.querySelector(".rowMeta");
    if (kind === "whitelist") meta.textContent = "whitelisted";
    else if (kind === "blocklist") meta.textContent = "blocked";
    else if (state.whitelist.includes(user.id)) meta.textContent = "whitelisted";
    else if (user.isPrivate) meta.textContent = "private";
    const info = li.querySelector(".rowInfo");
    if (info) info.onclick = () => inspectUser(user.id);
    li.onclick = (ev) => {
      if (ev.target === cb || ev.target === link || (info && ev.target === info)) return;
      cb.checked = !cb.checked;
      cb.onchange();
    };
    list.appendChild(li);
  }

  if (items.length > visible.length) list.appendChild(loadMoreRow(() => { state.renderLimit += RENDER_LIMIT; renderList(kind); }, items.length - visible.length));
  updateSelectionUi();
}

function renderAll() {
  if (!state.data) return;
  renderCounts(state.data);
  renderChurnSummary();
  renderOverviewList();
  renderList(state.activeList);
}

function drawGrowthChart(keys, snaps, canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.parentElement.clientWidth || 260;
  canvas.width = w * dpr;
  canvas.height = 110 * dpr;
  ctx.scale(dpr, dpr);
  canvas.style.width = w + "px";
  canvas.style.height = "110px";
  ctx.clearRect(0, 0, w, 110);
  if (!keys.length) return;
  const follow = keys.map((k) => snaps[k].followers);
  const following = keys.map((k) => snaps[k].following);
  const max = Math.max(...follow, ...following) || 1;
  const pad = 30;
  ctx.font = "10px sans-serif";
  ctx.fillStyle = "#8e8e8e";
  ctx.fillText(String(max), 2, 12);
  ctx.fillText("0", 2, 102);
  const series = [
    { color: "#0095f6", data: follow, label: "Followers" },
    { color: "#e1306c", data: following, label: "Following" },
  ];
  for (const s of series) {
    ctx.beginPath();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    for (let i = 0; i < keys.length; i++) {
      const x = pad + (i / Math.max(keys.length - 1, 1)) * (w - pad - 30);
      const y = 102 - (s.data[i] / max) * 80;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.fillStyle = "#8e8e8e";
  ctx.fillText(keys[0], pad, 118);
  ctx.fillText(keys[keys.length - 1], w - 40 - 8 * keys[keys.length - 1].length, 118);
}

/* ------------------------------------------------------------------ */
/* Preview modal                                                       */
/* ------------------------------------------------------------------ */

let previewConfirmHandler = null;

function openPreview(options) {
  const modal = byId("previewModal");
  if (!modal) return Promise.resolve(false);
  byId("previewTitle").textContent = options.title || "Preview";
  byId("previewSummary").textContent = options.summary || "";
  const body = byId("previewBody");
  body.innerHTML = "";
  for (const item of options.items || []) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = item.label;
    li.appendChild(name);
    if (item.why) {
      const why = document.createElement("span");
      why.className = "why";
      why.textContent = item.why;
      li.appendChild(why);
    }
    body.appendChild(li);
  }
  const confirmBtn = byId("previewConfirmBtn");
  confirmBtn.textContent = options.confirmLabel || "Confirm";
  confirmBtn.className = options.danger ? "dangerBtn" : "";
  modal.style.display = "flex";
  previewConfirmHandler = options.onConfirm || null;
  return new Promise((resolve) => {
    modal._resolve = resolve;
  });
}

function closePreview(result) {
  const modal = byId("previewModal");
  if (modal) modal.style.display = "none";
  const resolve = modal && modal._resolve;
  modal && (modal._resolve = null);
  if (resolve) resolve(!!result);
}

function initPreview() {
  const confirmBtn = byId("previewConfirmBtn");
  const cancelBtn = byId("previewCancelBtn");
  if (confirmBtn) confirmBtn.onclick = async () => {
    const handler = previewConfirmHandler;
    previewConfirmHandler = null;
    closePreview(true);
    if (handler) await handler();
  };
  if (cancelBtn) cancelBtn.onclick = () => { previewConfirmHandler = null; closePreview(false); };
}

/* ------------------------------------------------------------------ */
/* Bulk mutation runner                                                */
/* ------------------------------------------------------------------ */

/**
 * Run a bulk mutation in chunks so progress and cancellation are real.
 * The caller is responsible for previewing + applying the hard cap.
 */
async function runBulkMutation(kind, ids, options) {
  const opts = options || {};
  if (!ids.length) return null;
  if (!state.tabId) { setStatus("Open an Instagram tab first.", "err"); return null; }

  const label = opts.label || (kind === "unfollow" ? "Unfollow" : "Follow");
  const delay = delayOptions();
  const results = [];
  let aborted = false;
  let abortedReason = null;
  state.cancelRequested = false;

  const wrap = byId("progressWrap");
  const bar = byId("progressBar");
  const text = byId("progressText");
  const count = byId("progressCount");
  if (wrap) wrap.style.display = "block";
  const cancelBtn = byId("cancelRunBtn");
  if (cancelBtn) cancelBtn.style.display = "inline-block";

  await runInPage(state.tabId, pageSetCancel, [false]);

  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    if (state.cancelRequested) { aborted = true; abortedReason = "Cancelled by user."; break; }
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    let chunkResult;
    try {
      if (kind === "unfollow") chunkResult = await runInPage(state.tabId, pageUnfollow, [chunk, delay]);
      else chunkResult = await runInPage(state.tabId, pageFollow, [chunk, delay]);
    } catch (e) {
      chunkResult = {
        attempted: chunk.length,
        succeeded: 0,
        failed: chunk.length,
        aborted: true,
        abortedReason: String((e && e.message) || e),
        results: chunk.map((id) => ({ userId: id, ok: false, error: String((e && e.message) || e) })),
      };
    }
    results.push(...(chunkResult.results || []));
    const done = Math.min(i + CHUNK_SIZE, ids.length);
    if (bar) bar.style.width = Math.round((done / ids.length) * 100) + "%";
    if (text) text.textContent = Math.round((done / ids.length) * 100) + "%";
    if (count) count.textContent = done + "/" + ids.length;
    if (chunkResult.aborted) {
      aborted = true;
      abortedReason = chunkResult.abortedReason || "Stopped.";
      break;
    }
  }

  await runInPage(state.tabId, pageSetCancel, [false]);
  if (wrap) wrap.style.display = "none";
  if (cancelBtn) cancelBtn.style.display = "none";

  const succeededIds = results.filter((r) => r.ok).map((r) => r.userId);
  const failedIds = results.filter((r) => !r.ok).map((r) => r.userId);
  const summary = summarizeResult({ attempted: results.length, succeeded: succeededIds.length, failed: failedIds.length, aborted, abortedReason });

  const run = {
    id: "run-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
    action: kind,
    label: opts.reason || label,
    at: Date.now(),
    ids,
    usernames: usernamesFor(ids),
    succeededIds,
    failedIds,
    aborted,
    abortedReason,
  };
  state.runs = [run, ...(state.runs || [])].slice(0, 20);
  await saveState({ runs: state.runs });
  if (kind === "unfollow") await saveState({ lastUnfollowRun: { ids: succeededIds, usernames: usernamesFor(succeededIds), at: Date.now() } });
  renderRuns();

  return { ...summary, run, results };
}

function usernamesFor(ids) {
  const map = {};
  if (!state.data) return map;
  for (const u of (state.data.followers || []).concat(state.data.following || [])) {
    if (ids.includes(u.id)) map[u.id] = u.username;
  }
  return map;
}

/**
 * Apply safety lists + hard cap, then preview and run.
 */
async function bulkAction(kind, ids, reason) {
  const whitelist = new Set(state.whitelist || []);
  const blocklist = new Set(state.blocklist || []);
  const protectedIds = ids.filter((id) => whitelist.has(id));
  const blockedIds = ids.filter((id) => blocklist.has(id));
  const eligible = ids.filter((id) => !whitelist.has(id) && !blocklist.has(id));
  const cap = effectiveCap();
  const capped = eligible.slice(0, cap);
  const skippedByCap = eligible.length - capped.length;

  if (!capped.length) {
    setStatus("Nothing to do — every selected account is whitelisted or blocked.", "err");
    return null;
  }

  const summaryBits = [
    `${capped.length} account(s) selected`,
    skippedByCap ? `${skippedByCap} skipped (hard cap ${cap})` : null,
    protectedIds.length ? `${protectedIds.length} protected by whitelist` : null,
    blockedIds.length ? `${blockedIds.length} on the blocklist` : null,
  ].filter(Boolean).join(" · ");

  const confirmed = await openPreview({
    title: (kind === "unfollow" ? "Unfollow" : "Follow") + " " + capped.length + " account(s)?",
    summary: summaryBits,
    items: capped.map((id) => ({ label: "@" + (usernamesFor([id])[id] || id), why: reason || "" })),
    confirmLabel: kind === "unfollow" ? "Unfollow" : "Follow",
    danger: kind === "unfollow",
  });
  if (!confirmed) { setStatus("Cancelled."); return null; }

  const result = await runBulkMutation(kind, capped, { reason, label: kind === "unfollow" ? "Unfollow" : "Follow" });
  if (!result) return null;

  if (result.succeeded) {
    const msg = `${kind === "unfollow" ? "Unfollowed" : "Followed"} ${result.succeeded} of ${result.attempted}.`;
    setStatus(msg + (result.failed ? ` ${result.failed} failed.` : ""), result.failed ? "err" : "ok");
    showToast(msg, result.failed ? "err" : "ok");
  }
  selftestTitle({ ok: true, action: kind, attempted: result.attempted, succeeded: result.succeeded, failed: result.failed });
  await refreshGraph();
  return result;
}

/* ------------------------------------------------------------------ */
/* Overview actions                                                    */
/* ------------------------------------------------------------------ */

function initOverview() {
  const toggle = byId("toggleAll");
  const btn = byId("unfollowBtn");
  const wlBtn = byId("whitelistOverviewBtn");

  if (toggle) {
    toggle.onchange = () => {
      const ids = (state.data && state.data.nonFollowers || [])
        .map((u) => u.id)
        .filter((id) => !state.whitelist.includes(id) && !state.blocklist.includes(id));
      setSelection(toggle.checked ? ids : []);
    };
  }
  if (btn) {
    btn.onclick = async () => {
      const ids = [...state.selection];
      if (!ids.length) { setField("unfollowStatus", "Select at least one account first.", "err"); return; }
      setField("unfollowStatus", "Preparing…");
      const result = await bulkAction("unfollow", ids, "Selected from the non-follower list");
      if (result) setField("unfollowStatus", result.message, result.ok ? "ok" : "err");
    };
  }
  if (wlBtn) {
    wlBtn.onclick = async () => {
      const ids = [...state.selection];
      if (!ids.length) return;
      const merged = [...new Set((state.whitelist || []).concat(ids))];
      await saveState({ whitelist: merged });
      renderAll();
      setField("unfollowStatus", merged.length + " accounts whitelisted.", "ok");
    };
  }
  const cancelBtn = byId("cancelRunBtn");
  if (cancelBtn) {
    cancelBtn.onclick = async () => {
      state.cancelRequested = true;
      try { await runInPage(state.tabId, pageSetCancel, [true]); } catch (e) { /* the tab may be gone */ }
      setStatus("Cancelling…");
    };
  }
}

/* ------------------------------------------------------------------ */
/* Lists tab                                                           */
/* ------------------------------------------------------------------ */

function initLists() {
  const segmentSelect = byId("segmentSelect");
  if (segmentSelect) {
    segmentSelect.innerHTML = "";
    for (const seg of SEGMENTS) {
      const opt = document.createElement("option");
      opt.value = seg.id;
      opt.textContent = seg.label;
      segmentSelect.appendChild(opt);
    }
    segmentSelect.value = state.segment;
    segmentSelect.onchange = () => {
      state.segment = segmentSelect.value;
      state.renderLimit = RENDER_LIMIT;
      const seg = SEGMENTS.find((s) => s.id === state.segment);
      setField("segmentDesc", seg ? seg.desc : "");
      renderList(state.activeList);
    };
  }

  initListSubtabs();

  const filter = byId("listFilter");
  if (filter) {
    let timer = null;
    filter.oninput = () => {
      state.filter = filter.value;
      clearTimeout(timer);
      timer = setTimeout(() => {
        state.renderLimit = RENDER_LIMIT;
        renderList(state.activeList);
        renderOverviewList();
      }, 150);
    };
  }

  const sortSelect = byId("sortSelect");
  if (sortSelect) {
    sortSelect.value = state.sortBy || "username";
    sortSelect.onchange = () => {
      state.sortBy = sortSelect.value;
      state.renderLimit = RENDER_LIMIT;
      renderList(state.activeList);
    };
  }

  const allBtn = byId("selAllBtn");
  const noneBtn = byId("selNoneBtn");
  const invertBtn = byId("selInvertBtn");
  if (allBtn) allBtn.onclick = () => {
    const items = state.segment !== "all" ? segmentItems() : currentListItems();
    setSelection(filterUsers(items, state.filter || "").map((u) => u.id));
  };
  if (noneBtn) noneBtn.onclick = () => setSelection([]);
  if (invertBtn) invertBtn.onclick = () => {
    const items = state.segment !== "all" ? segmentItems() : currentListItems();
    const visible = filterUsers(items, state.filter || "").map((u) => u.id);
    const next = visible.filter((id) => !state.selection.has(id));
    setSelection(next);
  };

  const wlBtn = byId("selWhitelistBtn");
  const blBtn = byId("selBlocklistBtn");
  const followBtn = byId("selFollowBtn");
  const unfollowBtn = byId("selUnfollowBtn");
  if (wlBtn) wlBtn.onclick = () => updateSafetyList("whitelist");
  if (blBtn) blBtn.onclick = () => updateSafetyList("blocklist");
  if (followBtn) followBtn.onclick = () => bulkAction("follow", [...state.selection], "Selected from the Lists tab");
  if (unfollowBtn) unfollowBtn.onclick = () => bulkAction("unfollow", [...state.selection], "Selected from the Lists tab");
}

function currentListItems() {
  const kind = state.activeList;
  if (!state.data) return [];
  if (kind === "whitelist") return (state.whitelist || []).map((id) => ({ id, username: id, fullName: "" }));
  if (kind === "blocklist") return (state.blocklist || []).map((id) => ({ id, username: id, fullName: "" }));
  if (kind === "followers") return state.data.followers || [];
  if (kind === "following") return state.data.following || [];
  if (kind === "mutuals") return state.data.mutuals || [];
  return state.data.nonFollowers || [];
}

async function updateSafetyList(which) {
  const ids = [...state.selection];
  if (!ids.length) return;
  const key = which === "whitelist" ? "whitelist" : "blocklist";
  const other = which === "whitelist" ? "blocklist" : "whitelist";
  const merged = [...new Set((state[key] || []).concat(ids))];
  const removed = [...new Set((state[other] || []).filter((id) => !ids.includes(id)))];
  await saveState({ [key]: merged, [other]: removed });
  renderAll();
  showToast(`${ids.length} account(s) updated (${which}).`, "ok");
}

function initListSubtabs() {
  document.querySelectorAll(".subtab").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".subtab").forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-pressed", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-pressed", "true");
      state.activeList = btn.dataset.list;
      state.segment = "all";
      const segmentSelect = byId("segmentSelect");
      if (segmentSelect) segmentSelect.value = "all";
      state.renderLimit = RENDER_LIMIT;
      renderList(state.activeList);
    };
  });
  const active = document.querySelector('.subtab[data-list="' + state.activeList + '"]');
  if (active) active.classList.add("active");
}

/* ------------------------------------------------------------------ */
/* Export / import                                                     */
/* ------------------------------------------------------------------ */

function downloadBlob(text, mime, filename) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function userCsvRows(users) {
  return users.map((u) => ({
    username: u.username || "",
    full_name: u.fullName || "",
    id: u.id || "",
    is_private: u.isPrivate ? 1 : 0,
    profile_pic: u.pic || "",
  }));
}

function exportList(kind, filename) {
  const items = {
    followers: state.data && state.data.followers,
    following: state.data && state.data.following,
    mutuals: state.data && state.data.mutuals,
    nonFollowers: state.data && state.data.nonFollowers,
  }[kind] || [];
  downloadBlob(toCsv(userCsvRows(items)), "text/csv", filename);
  setField("exportStatus", `Exported ${items.length} ${kind}.`, "ok");
}

function initExport() {
  const buttons = {
    expFollowers: () => exportList("followers", "Followers.csv"),
    expFollowing: () => exportList("following", "Following.csv"),
    expMutuals: () => exportList("mutuals", "Mutuals.csv"),
    expNonFollowers: () => exportList("nonFollowers", "Non-followers.csv"),
  };
  for (const [id, fn] of Object.entries(buttons)) {
    const btn = byId(id);
    if (btn) btn.onclick = fn;
  }

  const wl = byId("expWhitelist");
  if (wl) wl.onclick = () => {
    const rows = (state.whitelist || []).map((id) => ({ username: id }));
    downloadBlob(toCsv(rows), "text/csv", "Whitelist.csv");
    setField("exportStatus", `Exported ${rows.length} whitelisted accounts.`, "ok");
  };

  const seg = byId("expSegment");
  if (seg) seg.onclick = () => {
    const items = filterUsers(state.segment !== "all" ? segmentItems() : currentListItems(), state.filter || "");
    downloadBlob(toCsv(userCsvRows(items)), "text/csv", "Current-view.csv");
    setField("exportStatus", `Exported ${items.length} rows from the current view.`, "ok");
  };

  const sel = byId("expSelection");
  if (sel) sel.onclick = () => {
    const items = selectedUsers();
    if (!items.length) { setField("exportStatus", "Nothing selected.", "err"); return; }
    downloadBlob(toCsv(userCsvRows(items)), "text/csv", "Selection.csv");
    setField("exportStatus", `Exported ${items.length} selected accounts.`, "ok");
  };

  const snaps = byId("expSnapshots");
  if (snaps) snaps.onclick = () => {
    const analytics = computeAnalytics(state.snapshots || {});
    downloadBlob(toCsv(analytics.days), "text/csv", "Snapshots.csv");
    setField("exportStatus", `Exported ${analytics.days.length} snapshot rows.`, "ok");
  };

  const all = byId("expAll");
  if (all) all.onclick = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      username: state.data && state.data.username,
      userId: state.data && state.data.userId,
      followers: state.data && state.data.followers,
      following: state.data && state.data.following,
      mutuals: state.data && state.data.mutuals,
      nonFollowers: state.data && state.data.nonFollowers,
      whitelist: state.whitelist,
      blocklist: state.blocklist,
      snapshots: state.snapshots,
      runs: state.runs,
      settings: state.settings,
    };
    downloadBlob(JSON.stringify(payload, null, 2), "application/json", "instagram_tools_export.json");
    setField("exportStatus", "Exported all data to JSON.", "ok");
  };

  initImport();
}

function initImport() {
  const fileInput = byId("importFile");
  const textArea = byId("importText");
  const target = byId("importTarget");
  const applyBtn = byId("importApplyBtn");

  if (fileInput) {
    fileInput.onchange = async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const text = await file.text();
      if (textArea) textArea.value = text;
      setField("importStatus", `Loaded ${file.name} (${text.length} chars).`, "ok");
    };
  }

  if (!applyBtn) return;
  applyBtn.onclick = async () => {
    const parsed = parseImportText((textArea && textArea.value) || "");
    if (!parsed.usernames.length) {
      setField("importStatus", "Nothing importable found.", "err");
      return;
    }
    const mode = (target && target.value) || "whitelist";
    if (mode === "followlist") {
      if (textArea) textArea.value = parsed.usernames.join("\n");
      const mf = byId("massFollowUsernames");
      if (mf) mf.value = parsed.usernames.join("\n");
      setField("importStatus", `${parsed.usernames.length} usernames loaded into the mass-follow box.`, "ok");
      return;
    }
    const key = mode === "blocklist" ? "blocklist" : "whitelist";
    const other = mode === "blocklist" ? "whitelist" : "blocklist";
    const ids = parsed.usernames;
    const merged = [...new Set((state[key] || []).concat(ids))];
    const removed = (state[other] || []).filter((id) => !ids.includes(id));
    await saveState({ [key]: merged, [other]: removed });
    renderAll();
    setField("importStatus", `${ids.length} account(s) imported to the ${mode}${parsed.skipped ? `, ${parsed.skipped} line(s) skipped` : ""}.`, "ok");
  };
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

function initWhoUnfollowed() {
  const btn = byId("btnWhoUnfollowed");
  const saveBtn = byId("btnSaveBaseline");
  if (btn) {
    btn.onclick = async () => {
      if (!state.tabId) { setField("whoUnfollowedResult", "Open an Instagram tab first.", "err"); return; }
      const data = await runInPage(state.tabId, pageGetLists, []);
      const currentIds = (data.followers || []).map((u) => u.id);
      const prev = previousFollowerIds();
      if (!prev.length) {
        setField("whoUnfollowedResult", "No previous snapshot yet. Record one daily, or press “Save baseline now”.", "err");
        return;
      }
      const diff = diffIdSets(prev, currentIds);
      const byIdMap = new Map((data.followers || []).map((u) => [u.id, u.username]));
      const unfollowed = diff.unfollowed.map((id) => "@" + (byIdMap.get(id) || id));
      const followedBack = diff.newFollowers.map((id) => "@" + (byIdMap.get(id) || id));
      const html = `Unfollowed you: <b>${diff.unfollowed.length}</b> | New followers: <b>${diff.newFollowers.length}</b>.`
        + (unfollowed.length ? `<br>Lost: ${escapeHtml(unfollowed.slice(0, 50).join(", "))}` : "")
        + (followedBack.length ? `<br>Joined: ${escapeHtml(followedBack.slice(0, 50).join(", "))}` : "");
      setField("whoUnfollowedResult", html, "");
      selftestTitle({ ok: true, action: "whoUnfollowed", unfollowed: diff.unfollowed.length, newFollowers: diff.newFollowers.length });
    };
  }
  if (saveBtn) {
    saveBtn.onclick = async () => {
      if (!state.tabId) { setField("whoUnfollowedResult", "Open an Instagram tab first.", "err"); return; }
      const data = await runInPage(state.tabId, pageGetLists, []);
      await saveState({ followerSnapshot: { ids: (data.followers || []).map((u) => u.id), at: Date.now() } });
      setField("whoUnfollowedResult", `Baseline saved: ${data.followers.length} followers.`, "ok");
    };
  }
}

async function metaFor(id, force) {
  const cached = state.metaCache[id];
  if (!force && cached && Date.now() - cached.at < 86400000) return cached.meta;
  const meta = await runInPage(state.tabId, pageGetProfileMeta, [id]);
  state.metaCache[id] = { at: Date.now(), meta };
  return meta;
}

function initInactive() {
  const btn = byId("btnFindInactive");
  const cancelBtn = byId("cancelInactiveBtn");
  const list = byId("inactiveList");
  const unfollowBtn = byId("inactiveUnfollowBtn");
  if (!btn) return;

  const run = async () => {
    if (!state.tabId) { setField("inactiveResult", "Open an Instagram tab first.", "err"); return; }
    const days = parseInt(byId("inactiveDays").value || "180", 10) || 180;
    const following = (state.data && state.data.following) || [];
    if (!following.length) { setField("inactiveResult", "No following data loaded.", "err"); return; }
    state.cancelRequested = false;
    list.innerHTML = "";
    if (cancelBtn) cancelBtn.style.display = "inline-block";
    const cutoff = Date.now() - days * 86400000;
    const inactive = [];
    const maxCheck = Math.min(following.length, 500);
    for (let i = 0; i < maxCheck; i++) {
      if (state.cancelRequested) break;
      const u = following[i];
      let meta;
      try {
        meta = await metaFor(u.id, false);
      } catch (e) {
        continue;
      }
      const last = meta.lastPostAt ? meta.lastPostAt * 1000 : 0;
      if (!meta.postCount || last < cutoff) {
        inactive.push({ ...u, meta, lastPostAt: meta.lastPostAt });
      }
      if (i % 5 === 0) setField("inactiveResult", `Checked ${i + 1}/${maxCheck} — ${inactive.length} inactive so far…`, "");
      if (i % 10 === 9) await new Promise((r) => setTimeout(r, 600));
    }
    await saveState({ metaCache: state.metaCache });

    list.innerHTML = "";
    for (const u of inactive) {
      const li = document.createElement("li");
      li.className = "row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "rowCheck";
      cb.dataset.userId = u.id;
      cb.checked = state.selection.has(u.id);
      cb.onchange = () => {
        if (cb.checked) state.selection.add(u.id); else state.selection.delete(u.id);
        updateSelectionUi();
      };
      li.appendChild(cb);
      const link = document.createElement("a");
      link.className = "profileLink";
      link.href = "https://www.instagram.com/" + encodeURIComponent(u.username || u.id) + "/";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = u.username || u.id;
      li.appendChild(link);
      const meta = document.createElement("span");
      meta.className = "rowMeta";
      meta.textContent = (u.meta.isPrivate ? "private · " : "") + (u.meta.lastPostAt ? new Date(u.meta.lastPostAt * 1000).toDateString() : "no posts") + " · " + u.meta.postCount + " posts";
      li.appendChild(meta);
      const info = document.createElement("button");
      info.type = "button";
      info.className = "rowInfo";
      info.textContent = "i";
      info.title = "Inspect account";
      info.onclick = () => inspectUser(u.id);
      li.appendChild(info);
      list.appendChild(li);
    }
    state.inactiveIds = inactive.map((u) => u.id);
    setField("inactiveResult", `Found ${inactive.length} inactive account(s) (checked ${Math.min(maxCheck, following.length)}).`, "ok");
    if (cancelBtn) cancelBtn.style.display = "none";
    if (unfollowBtn) unfollowBtn.style.display = inactive.length ? "inline-block" : "none";
  };

  btn.onclick = run;
  if (cancelBtn) cancelBtn.onclick = () => { state.cancelRequested = true; setField("inactiveResult", "Cancelling…", ""); };
  if (unfollowBtn) unfollowBtn.onclick = () => bulkAction("unfollow", state.inactiveIds, "Inactive accounts");
}

function initFollowBack() {
  const btnShow = byId("btnFollowBackList");
  const btnAll = byId("btnFollowBackAll");
  const list = byId("followBackList");
  if (!btnShow) return;
  btnShow.onclick = async () => {
    if (!state.tabId) { setField("followBackResult", "Open an Instagram tab first.", "err"); return; }
    const data = await runInPage(state.tabId, pageGetLists, []);
    state.data = data;
    renderCounts(data);
    const followingIds = new Set((data.following || []).map((u) => u.id));
    const candidates = (data.followers || []).filter((u) => !followingIds.has(u.id) && !state.whitelist.includes(u.id) && !state.blocklist.includes(u.id));
    list.innerHTML = "";
    for (const u of candidates) {
      const li = document.createElement("li");
      li.className = "row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "rowCheck";
      cb.dataset.userId = u.id;
      cb.checked = state.selection.has(u.id);
      cb.onchange = () => {
        if (cb.checked) state.selection.add(u.id); else state.selection.delete(u.id);
        updateSelectionUi();
      };
      li.appendChild(cb);
      const link = document.createElement("a");
      link.className = "profileLink";
      link.href = "https://www.instagram.com/" + encodeURIComponent(u.username || u.id) + "/";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = u.username || u.id;
      li.appendChild(link);
      list.appendChild(li);
    }
    setField("followBackResult", candidates.length + " follow-back candidate(s).", "ok");
  };
  btnAll.onclick = () => {
    const ids = [...state.selection];
    if (!ids.length) { setField("followBackResult", "Select accounts first.", "err"); return; }
    bulkAction("follow", ids, "Follow-back candidates");
  };
}

function initMassFollow() {
  const btn = byId("btnMassFollow");
  if (!btn) return;
  btn.onclick = async () => {
    if (!state.tabId) { setField("massFollowResult", "Open an Instagram tab first.", "err"); return; }
    const textarea = byId("massFollowUsernames");
    const raw = parseUsernameInput((textarea && textarea.value) || "");
    if (!raw.length) { setField("massFollowResult", "Paste usernames first.", "err"); return; }
    const cap = effectiveCap();
    const usernames = raw.slice(0, cap);
    const capSkipped = raw.length - usernames.length;
    const results = [];
    for (const username of usernames) {
      if (state.cancelRequested) break;
      let id = null;
      try {
        id = await runInPage(state.tabId, pageResolveUsername, [username]);
      } catch (e) {
        results.push({ username, ok: false, error: "resolve failed: " + String((e && e.message) || e) });
        continue;
      }
      if (!id) { results.push({ username, ok: false, error: "could not resolve id" }); continue; }
      try {
        const r = await runInPage(state.tabId, pageFollow, [[id], delayOptions()]);
        results.push({ username, id, ok: (r && r.succeeded) > 0, error: r && r.abortedReason });
      } catch (e) {
        results.push({ username, id, ok: false, error: String((e && e.message) || e) });
      }
      await new Promise((r) => setTimeout(r, 600));
    }
    const ok = results.filter((r) => r.ok).length;
    let msg = `Followed ${ok} of ${results.length}.`;
    if (capSkipped > 0) msg += ` ${capSkipped} skipped (hard cap ${cap}).`;
    const fails = results.filter((r) => !r.ok && r.error).map((r) => r.username + ": " + r.error).slice(0, 5);
    if (fails.length) msg += "\n" + fails.join("\n");
    setField("massFollowResult", msg, ok > 0 ? "ok" : "err");
  };
}

function initBlockRestrict() {
  const input = byId("blockUserInput");
  const bBlock = byId("btnBlockUser");
  const bRestrict = byId("btnRestrictUser");
  const bUnblock = byId("btnUnblockUser");
  const bUnrestrict = byId("btnUnrestrictUser");
  if (!bBlock) return;

  const mutate = async (kind) => {
    const username = ((input && input.value) || "").trim().replace(/^@/, "");
    if (!username) { setField("blockResult", "Enter a username.", "err"); return; }
    if (!state.tabId) { setField("blockResult", "Open an Instagram tab first.", "err"); return; }
    let id;
    try {
      id = await runInPage(state.tabId, pageResolveUsername, [username]);
    } catch (e) {
      setField("blockResult", "Could not resolve " + username + ": " + String((e && e.message) || e), "err");
      return;
    }
    if (!id) { setField("blockResult", "Could not resolve a numeric id for " + username + ".", "err"); return; }

    const config = {
      block: { friendlyName: "usePolarisBlockManyMutation", docId: "39536170752648758", varsMode: "target_user_ids" },
      unblock: { friendlyName: "usePolarisUnblockMutation", docId: "28470365199292368", varsMode: "target_user_id" },
      restrict: { friendlyName: "usePolarisRestrictMutation", docId: "28678135555209082", varsMode: "target_user_ids" },
      unrestrict: { friendlyName: "usePolarisUnrestrictMutation", docId: "29456204210646604", varsMode: "target_user_id" },
    }[kind];

    setField("blockResult", `${kind}ing…`, "");
    try {
      const result = await runInPage(state.tabId, pageGraphqlMutate, [{
        ...config, ids: [id], ...delayOptions(),
      }]);
      const ok = result && result.succeeded > 0;
      setField("blockResult", `${kind}ed ${(result && result.succeeded) || 0} of ${(result && result.attempted) || 1}.`, ok ? "ok" : "err");
      selftestTitle({ ok, action: kind, result });
    } catch (e) {
      setField("blockResult", kind + " failed: " + String((e && e.message) || e), "err");
    }
  };

  bBlock.onclick = () => mutate("block");
  bUnblock.onclick = () => mutate("unblock");
  bRestrict.onclick = () => mutate("restrict");
  bUnrestrict.onclick = () => mutate("unrestrict");
}

function renderRuns() {
  const list = byId("runsList");
  if (!list) return;
  list.innerHTML = "";
  const runs = state.runs || [];
  if (!runs.length) {
    list.innerHTML = '<li class="historyMeta">No bulk runs yet.</li>';
    return;
  }
  for (const run of runs) {
    const li = document.createElement("li");
    const age = Date.now() - run.at;
    const undoable = age <= UNDO_WINDOW_MS;
    const succeededIds = run.succeededIds || [];
    const failedIds = run.failedIds || [];
    const usernames = run.usernames || {};

    const title = document.createElement("div");
    title.innerHTML = `<b>${escapeHtml(run.action === "unfollow" ? "Unfollow" : "Follow")}</b> — ${succeededIds.length} ok, ${failedIds.length} failed`
      + (run.aborted ? ` <span class="historyBad">stopped</span>` : "");
    li.appendChild(title);

    const meta = document.createElement("div");
    meta.className = "historyMeta";
    meta.textContent = formatTimestamp(run.at) + (undoable ? " · undo available" : " · undo expired (24h)");
    li.appendChild(meta);

    if (run.aborted && run.abortedReason) {
      const reason = document.createElement("div");
      reason.className = "historyBad";
      reason.textContent = "Stopped: " + run.abortedReason;
      li.appendChild(reason);
    }

    // Per-item failures: show which accounts did not go through.
    if (failedIds.length) {
      const names = failedIds.map((id) => "@" + (usernames[id] || id));
      const shown = names.slice(0, 10);
      const failures = document.createElement("div");
      failures.className = "historyBad";
      failures.textContent = "Failed: " + shown.join(", ") + (names.length > shown.length ? ` (+${names.length - shown.length} more)` : "");
      li.appendChild(failures);
    }

    if (undoable && succeededIds.length) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = run.action === "unfollow" ? "Refollow these" : "Unfollow these again";
      btn.onclick = () => undoRun(run);
      li.appendChild(btn);
    }
    list.appendChild(li);
  }
}

async function undoRun(run) {
  const ids = run.action === "unfollow" ? run.succeededIds : run.succeededIds;
  if (!ids.length) { setField("undoResult", "Nothing to undo in that run.", "err"); return; }
  const confirmed = await openPreview({
    title: run.action === "unfollow" ? `Refollow ${ids.length} account(s)?` : `Unfollow ${ids.length} account(s) again?`,
    summary: "Undo of the run from " + formatTimestamp(run.at),
    items: ids.map((id) => ({ label: "@" + (run.usernames && run.usernames[id] || id) })),
    confirmLabel: "Undo",
    danger: run.action !== "unfollow",
  });
  if (!confirmed) return;
  const kind = run.action === "unfollow" ? "follow" : "unfollow";
  const result = await runBulkMutation(kind, ids, { reason: "Undo", label: kind === "follow" ? "Refollow" : "Unfollow" });
  if (result) setField("undoResult", result.message, result.ok ? "ok" : "err");
}

function initUndo() {
  const btn = byId("btnUndo");
  if (btn) btn.onclick = () => {
    const run = (state.runs || [])[0];
    if (!run) { setField("undoResult", "No bulk run to undo.", "err"); return; }
    undoRun(run);
  };
  renderRuns();
}

function initDiagnostics() {
  const btn = byId("btnDiagnostics");
  if (!btn) return;
  btn.onclick = async () => {
    if (!state.tabId) { setField("diagnosticsResult", "Open an Instagram tab first.", "err"); return; }
    setField("diagnosticsResult", "Running…", "");
    try {
      const result = await runInPage(state.tabId, pageDiagnostics, []);
      const html = (result.checks || []).map((c) => `<span class="${c.ok ? "diagOk" : "diagBad"}">${c.ok ? "✓" : "✗"}</span> ${escapeHtml(c.name)} — ${escapeHtml(c.detail || "")}`).join("<br>");
      setField("diagnosticsResult", html, result.ok ? "ok" : "err");
    } catch (e) {
      setField("diagnosticsResult", "Diagnostics failed: " + String((e && e.message) || e), "err");
    }
  };
}

/* ------------------------------------------------------------------ */
/* Profile drawer                                                      */
/* ------------------------------------------------------------------ */

async function inspectUser(id) {
  if (!state.tabId) { showToast("Open an Instagram tab first.", "err"); return; }
  state.drawerUser = { id, username: (usernamesFor([id])[id]) || id, meta: null };
  const drawer = byId("profileDrawer");
  if (drawer) drawer.style.display = "block";
  byId("drawerTitle").textContent = "@" + state.drawerUser.username;
  byId("drawerBody").innerHTML = '<p class="hint">Loading profile metadata…</p>';
  try {
    const meta = await metaFor(id, false);
    state.drawerUser.meta = meta;
    byId("drawerTitle").textContent = "@" + (meta.username || state.drawerUser.username);
    byId("drawerBody").innerHTML = `
      <dl>
        <dt>Name</dt><dd>${escapeHtml(meta.fullName || "—")}</dd>
        <dt>Posts</dt><dd>${meta.postCount}</dd>
        <dt>Followers</dt><dd>${meta.followerCount}</dd>
        <dt>Following</dt><dd>${meta.followingCount}</dd>
        <dt>Last post</dt><dd>${meta.lastPostAt ? new Date(meta.lastPostAt * 1000).toDateString() : "—"}</dd>
        <dt>Private</dt><dd>${meta.isPrivate ? "yes" : "no"}</dd>
        <dt>Verified</dt><dd>${meta.isVerified ? "yes" : "no"}</dd>
      </dl>`;
  } catch (e) {
    byId("drawerBody").innerHTML = '<p class="historyBad">Could not load metadata: ' + escapeHtml(String((e && e.message) || e)) + "</p>";
  }
}

function initDrawer() {
  const close = byId("drawerCloseBtn");
  if (close) close.onclick = () => { byId("profileDrawer").style.display = "none"; state.drawerUser = null; };
  const wl = byId("drawerWhitelistBtn");
  const bl = byId("drawerBlocklistBtn");
  const copy = byId("drawerCopyBtn");
  if (wl) wl.onclick = async () => {
    if (!state.drawerUser) return;
    await saveState({ whitelist: [...new Set((state.whitelist || []).concat([state.drawerUser.id]))] });
    renderAll();
    showToast("Added to whitelist.", "ok");
  };
  if (bl) bl.onclick = async () => {
    if (!state.drawerUser) return;
    await saveState({ blocklist: [...new Set((state.blocklist || []).concat([state.drawerUser.id]))] });
    renderAll();
    showToast("Added to blocklist.", "ok");
  };
  if (copy) copy.onclick = async () => {
    if (!state.drawerUser) return;
    const name = state.drawerUser.username || state.drawerUser.id;
    try {
      await navigator.clipboard.writeText(name);
      showToast("Copied @" + name, "ok");
    } catch (e) {
      showToast("Could not copy to clipboard.", "err");
    }
  };
}

/* ------------------------------------------------------------------ */
/* Activity                                                            */
/* ------------------------------------------------------------------ */

function initActivity() {
  const scheduled = byId("scheduledRuns");
  if (scheduled) {
    scheduled.innerHTML = "";
    const runs = state.scheduledRuns || [];
    if (!runs.length) scheduled.innerHTML = '<li class="historyMeta">No scheduled runs recorded yet.</li>';
    for (const run of runs) {
      const li = document.createElement("li");
      li.innerHTML = `<b>${escapeHtml(run.action || "run")}</b> — ${run.ok ? '<span class="historyOk">ok</span>' : '<span class="historyBad">failed</span>'}`
        + `<div class="historyMeta">${escapeHtml(formatTimestamp(run.at))} · ${escapeHtml(run.message || "")}</div>`;
      scheduled.appendChild(li);
    }
  }

  const snaps = byId("snapshotHistory");
  if (snaps) {
    snaps.innerHTML = "";
    const analytics = computeAnalytics(state.snapshots || {});
    const rows = analytics.days.slice().reverse();
    if (!rows.length) snaps.innerHTML = '<li class="historyMeta">No snapshots recorded yet.</li>';
    for (const day of rows) {
      const li = document.createElement("li");
      li.innerHTML = `<b>${escapeHtml(day.date)}</b> — ${day.followers} followers, ${day.following} following`
        + `<div class="historyMeta">followers ${day.followerDelta >= 0 ? "+" : ""}${day.followerDelta} · following ${day.followingDelta >= 0 ? "+" : ""}${day.followingDelta}</div>`;
      snaps.appendChild(li);
    }
  }

  const churn = byId("churnHistory");
  if (churn) {
    churn.innerHTML = "";
    const keys = Object.keys(state.idSnapshots || {}).sort();
    const rows = [];
    for (let i = 1; i < keys.length; i++) {
      const prev = String(state.idSnapshots[keys[i - 1]] || "").split(",").filter(Boolean);
      const curr = String(state.idSnapshots[keys[i]] || "").split(",").filter(Boolean);
      const diff = diffIdSets(prev, curr);
      if (diff.unfollowed.length || diff.newFollowers.length) {
        rows.push({ date: keys[i], left: diff.unfollowed.length, joined: diff.newFollowers.length });
      }
    }
    if (!rows.length) churn.innerHTML = '<li class="historyMeta">No churn recorded yet — daily snapshots with ID sets are needed.</li>';
    for (const row of rows.slice().reverse()) {
      const li = document.createElement("li");
      li.innerHTML = `<b>${escapeHtml(row.date)}</b> — <span class="historyBad">${row.left} left</span> · <span class="historyOk">${row.joined} joined</span>`;
      churn.appendChild(li);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Growth + snapshots                                                  */
/* ------------------------------------------------------------------ */

async function recordSnapshot(manual) {
  if (!state.tabId) { setStatus("Open an Instagram tab first.", "err"); return null; }
  const snap = await runInPage(state.tabId, pageGetSnapshot, []);
  const today = isoDate(Date.now());
  const snapshots = { ...(state.snapshots || {}) };
  snapshots[today] = { followers: snap.followers.length, following: snap.following.length, at: Date.now() };
  const idSnapshots = { ...(state.idSnapshots || {}) };
  idSnapshots[today] = snap.followers.join(",");
  await saveState({
    snapshots: capSnapshots(snapshots, 90),
    idSnapshots: capIdSnapshots(idSnapshots, 30),
  });
  renderChurnSummary();
  const snaps = capSnapshots(state.snapshots || {});
  const keys = Object.keys(snaps).sort();
  const wrap = byId("chartWrap");
  if (wrap) wrap.style.display = keys.length ? "block" : "none";
  drawGrowthChart(keys, snaps, byId("growthChart"));
  initActivity();
  if (manual) setStatus("Snapshot recorded for " + today, "ok");
  return snap;
}

function initGrowth() {
  const btn = byId("snapshotNowBtn");
  const snaps = capSnapshots(state.snapshots || {});
  const keys = Object.keys(snaps).sort();
  const wrap = byId("chartWrap");
  if (wrap && keys.length) {
    wrap.style.display = "block";
    drawGrowthChart(keys, snaps, byId("growthChart"));
  }
  if (btn) {
    btn.onclick = async () => {
      try {
        await recordSnapshot(true);
      } catch (e) {
        setStatus("Snapshot failed: " + String((e && e.message) || e), "err");
      }
    };
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function initSettings() {
  const hardCap = byId("hardCap");
  const hardCapVal = byId("hardCapVal");
  const delay = byId("delayMs");
  const delayVal = byId("delayVal");
  const settingsInactive = byId("settingsInactiveDays");
  const schedEnabled = byId("scheduleEnabled");
  const schedAction = byId("scheduleAction");
  const schedTime = byId("scheduleTime");
  const btnSave = byId("btnSaveSchedule");
  const schedStatus = byId("scheduleStatus");
  const btnClear = byId("btnClearStorage");
  const clearStatus = byId("clearStatus");
  const syncEnabled = byId("syncEnabled");
  const btnSyncNow = byId("btnSyncNow");

  const s = currentSettings();
  if (hardCap) hardCap.value = s.hardCap;
  if (hardCapVal) hardCapVal.textContent = s.hardCap;
  if (delay) delay.value = s.delayMs;
  if (delayVal) delayVal.textContent = s.delayMs + " ms";
  if (settingsInactive) settingsInactive.value = s.inactiveDays;
  if (schedEnabled) schedEnabled.checked = !!(s.schedule && s.schedule.enabled);
  if (schedAction) schedAction.value = (s.schedule && s.schedule.action) || "unfollow-non-followers";
  if (schedTime && s.schedule && s.schedule.when) schedTime.value = s.schedule.when;
  const days = (s.schedule && s.schedule.days) || [0, 1, 2, 3, 4, 5, 6];
  document.querySelectorAll(".dayChk").forEach((chk) => { chk.checked = days.includes(parseInt(chk.value, 10)); });
  if (syncEnabled) syncEnabled.checked = !!s.syncEnabled;

  if (hardCap) hardCap.oninput = () => { hardCapVal.textContent = hardCap.value; };
  if (delay) delay.oninput = () => { delayVal.textContent = delay.value + " ms"; };

  if (btnSave) {
    btnSave.onclick = async () => {
      const selectedDays = [...document.querySelectorAll(".dayChk")].filter((c) => c.checked).map((c) => parseInt(c.value, 10));
      const settings = {
        hardCap: parseInt(hardCap.value, 10) || HARD_CAP,
        delayMs: parseInt(delay.value, 10) || DELAY_MIN_DEFAULT,
        inactiveDays: parseInt(settingsInactive.value, 10) || 180,
        syncEnabled: !!(syncEnabled && syncEnabled.checked),
        schedule: {
          enabled: schedEnabled.checked,
          action: schedAction.value,
          when: schedTime.value || null,
          days: selectedDays.length ? selectedDays : [0, 1, 2, 3, 4, 5, 6],
        },
        updatedAt: Date.now(),
      };
      await saveState({ settings });
      state.settings = settings;
      if (settings.schedule.enabled && settings.schedule.when) {
        await chrome.alarms.create("ig-scheduled", { when: nextRunAt(settings.schedule.when).getTime(), periodInMinutes: 1440 });
        await chrome.alarms.create("ig-snapshot", { delayInMinutes: 1, periodInMinutes: 1440 });
        setField("scheduleStatus", "Scheduled: " + settings.schedule.action + " at " + settings.schedule.when, "ok");
      } else {
        try { await chrome.alarms.clear("ig-scheduled"); } catch (e) { /* ignore */ }
        setField("scheduleStatus", "Scheduled actions disabled.", "");
      }
    };
  }

  const runNow = byId("btnRunNow");
  if (runNow) {
    runNow.onclick = async () => {
      setField("scheduleStatus", "Running the scheduled action now…", "");
      try {
        const result = await chrome.runtime.sendMessage({ type: "ig-run-scheduled-now" });
        setField("scheduleStatus", result && result.ok ? "Finished: " + (result.message || "") : "Failed: " + ((result && result.message) || "unknown error"), result && result.ok ? "ok" : "err");
        state.scheduledRuns = (await storageGet(["lastScheduledResult"])).lastScheduledResult || [];
        initActivity();
      } catch (e) {
        setField("scheduleStatus", "Could not reach the background worker: " + String((e && e.message) || e), "err");
      }
    };
  }

  if (btnSyncNow) {
    btnSyncNow.onclick = async () => {
      const ok = await pushSettingsToSync(state.settings || currentSettings());
      setField("syncStatus", ok ? "Settings synced." : "Sync failed — see the message above.", ok ? "ok" : "err");
    };
  }

  if (btnClear) {
    btnClear.onclick = async () => {
      if (!confirm("Clear all stored data (whitelist, blocklist, snapshots, baselines, run history, settings)? This cannot be undone.")) return;
      await chrome.storage.local.clear();
      state.whitelist = [];
      state.blocklist = [];
      state.runs = [];
      state.snapshots = {};
      state.idSnapshots = {};
      state.metaCache = {};
      state.scheduledRuns = [];
      state.followerSnapshot = null;
      state.settings = null;
      state.selection = new Set();
      setSelection([]);
      renderAll();
      setField("clearStatus", "All stored data cleared.", "ok");
    };
  }
}

function nextRunAt(hhmm) {
  const now = new Date();
  const [hh, mm] = String(hhmm).split(":").map(Number);
  const runAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
  if (runAt <= now) runAt.setDate(runAt.getDate() + 1);
  return runAt;
}

/* ------------------------------------------------------------------ */
/* Navigation + init                                                   */
/* ------------------------------------------------------------------ */

function showPanel(name) {
  document.querySelectorAll(".panel").forEach((p) => { p.style.display = "none"; });
  document.querySelectorAll(".tab").forEach((t) => { t.setAttribute("aria-pressed", t.dataset.tab === name ? "true" : "false"); });
  const panel = byId("panel-" + name);
  if (panel) panel.style.display = "block";
  state.activeTab = name;
  chrome.storage.session.set({ activeTab: name }).catch(() => {});
  setStatus("");
  if (name === "activity") initActivity();
  if (name === "tools") renderRuns();
}

/**
 * Keyboard navigation: Alt+1..6 switch tabs, Alt+[/] cycle.
 * Shortcuts are ignored while a text field has focus so typing "alt+1"
 * in the search box does not jump tabs.
 */
function initNav() {
  const tabs = [...document.querySelectorAll(".tab")];
  tabs.forEach((t) => {
    t.onclick = () => showPanel(t.dataset.tab);
  });

  document.addEventListener("keydown", (ev) => {
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const target = ev.target;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;

    const names = tabs.map((t) => t.dataset.tab);
    const digit = Number(ev.key);
    if (digit >= 1 && digit <= names.length) {
      ev.preventDefault();
      showPanel(names[digit - 1]);
      return;
    }
    if (ev.key === "[" || ev.key === "]") {
      ev.preventDefault();
      const current = Math.max(0, names.indexOf(state.activeTab));
      const next = ev.key === "]"
        ? (current + 1) % names.length
        : (current - 1 + names.length) % names.length;
      showPanel(names[next]);
    }
  });
}

function initAccount() {
  const btn = byId("accountBtn");
  if (!btn) return;
  btn.onclick = () => {
    const name = state.data && state.data.username ? state.data.username : "—";
    setStatus("Logged in as @" + name, "");
    setTimeout(() => setStatus(""), 3000);
  };
}

async function refreshGraph() {
  if (!state.tabId) return;
  const data = await runInPage(state.tabId, pageGetLists, []);
  if (!data) return;
  state.data = data;
  renderAll();
  initActivity();
}

async function loadLists() {
  setStatus("Loading…");
  try {
    const tab = await findInstagramTab();
    if (!tab || !tab.id) {
      setStatus("Open an instagram.com tab while logged in, then reopen this panel.", "err");
      selftestTitle({ ok: false, error: "no instagram tab" });
      return;
    }
    state.tabId = tab.id;
    const data = await runInPage(tab.id, pageGetLists, []);
    if (!data) throw new Error("Instagram did not return any data.");
    state.data = data;
    state.renderLimit = RENDER_LIMIT;
    renderCounts(data);
    renderChurnSummary();
    renderOverviewList();
    renderList(state.activeList || "nonFollowers");
    initGrowth();
    initActivity();
    setStatus("");
    selftestTitle({ ok: true, username: data.username, followers: data.followers.length, following: data.following.length, mutual: data.mutualCount, nonFollowers: data.nonFollowers.length });
  } catch (e) {
    const message = String((e && e.message) || e);
    setStatus("Error: " + message, "err");
    selftestTitle({ ok: false, error: message });
  }
}

function ensureReady() {
  return new Promise((resolve) => {
    if (typeof chrome !== "undefined" && chrome.scripting && chrome.sidePanel) { resolve(true); return; }
    chrome.storage.local.get("lastReloadAt", (stored) => {
      const last = (stored && stored.lastReloadAt) || 0;
      if (Date.now() - last > 10000) {
        chrome.storage.local.set({ lastReloadAt: Date.now() });
        chrome.runtime.reload();
        resolve(false);
      } else {
        setStatus("Extension update pending — reload the extension from chrome://extensions and reopen this panel.", "err");
        resolve(false);
      }
    });
  });
}

async function init() {
  const refreshBtn = byId("refreshBtn");
  if (refreshBtn) refreshBtn.onclick = loadLists;
  try {
    await loadState();
  } catch (e) { /* storage may be unavailable on first run */ }

  if (state.filter === undefined) state.filter = "";
  if (!state.sortBy) state.sortBy = "username";
  if (state.snapshots === undefined) state.snapshots = {};
  if (state.idSnapshots === undefined) state.idSnapshots = {};
  if (state.metaCache === undefined) state.metaCache = {};
  if (state.runs === undefined) state.runs = [];
  if (state.whitelist === undefined) state.whitelist = [];
  if (state.blocklist === undefined) state.blocklist = [];

  initNav();
  initPreview();
  initOverview();
  initLists();
  initExport();
  initUndo();
  initWhoUnfollowed();
  initGrowth();
  initInactive();
  initFollowBack();
  initMassFollow();
  initBlockRestrict();
  initDiagnostics();
  initDrawer();
  initSettings();
  initAccount();

  if (!(await ensureReady())) return;
  showPanel(state.activeTab || "overview");
  loadLists();
  selftestTitle({ ok: true, panel: "loaded" });
}

init();
