/**
 * Instagram Tools — popup logic (tabbed side panel).
 *
 * All Instagram calls run in the page's MAIN world via chrome.scripting so we
 * can use the logged-in session and the page's own `fb_dtsg` action token.
 * Reads use the same REST endpoints the Instagram web app uses; mutations use
 * the same requests the web app sends (captured live).
 */

const HARD_CAP = 50;
const IG_URL_PATTERN = "https://www.instagram.com/*";
const DELAY_MIN = 1200;
const DELAY_MAX = 2000;

const selftest = new URLSearchParams(location.search).get("selftest");
let state = {
  data: null,
  tabId: null,
  activeTab: "overview",
  activeList: "nonFollowers",
  filter: "",
  whitelist: [],
  lastUnfollowRun: null,
};

function selftestTitle(payload) {
  if (!selftest) return;
  try { document.title = "IGTEST " + JSON.stringify(payload).slice(0, 600); } catch (e) {}
}

function byId(id) { return document.getElementById(id); }
// $el removed — unused helper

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
  // trigger reflow for animation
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

async function findInstagramTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && isInstagramUrl(active.url)) return active;
  const igTabs = await chrome.tabs.query({ url: IG_URL_PATTERN });
  if (!igTabs.length) return null;
  return igTabs.find((t) => t.active) || igTabs[0];
}

async function runInPage(tabId, func, args) {
  const results = await chrome.scripting.executeScript({
    target: { tabId }, world: "MAIN", func: func, args: args || [],
  });
  const first = results && results[0];
  return first ? first.result : undefined;
}

/* ------------------------------------------------------------------ */
/* Storage                                                            */
/* ------------------------------------------------------------------ */

const STORAGE_KEYS = ["whitelist", "lastUnfollowRun", "snapshots", "followerSnapshot", "settings", "accountIndex"];

async function storageGet(keys) {
  const stored = await chrome.storage.local.get(keys || STORAGE_KEYS);
  return stored;
}
async function storageSet(obj) {
  await chrome.storage.local.set(obj);
}

async function loadState() {
  const stored = await storageGet();
  state.whitelist = stored.whitelist || [];
  state.lastUnfollowRun = stored.lastUnfollowRun || null;
  if (stored.settings) state.settings = stored.settings;
  if (stored.snapshots) state.snapshots = stored.snapshots;
  if (stored.followerSnapshot) state.followerSnapshot = stored.followerSnapshot;
  const activeTab = await new Promise((res) => chrome.storage.session.get("activeTab", (v) => res(v.activeTab || "overview")));
  state.activeTab = activeTab;
}

async function saveState(partial) {
  Object.assign(state, partial);
  const toSave = {};
  for (const k of ["whitelist", "lastUnfollowRun", "snapshots", "followerSnapshot", "settings"]) {
    if (state[k] !== undefined) toSave[k] = state[k];
  }
  await storageSet(toSave);
}

/* ------------------------------------------------------------------ */
/* Page-world helpers (run in MAIN world of the Instagram tab)        */
/* ------------------------------------------------------------------ */

/**
 * Reads following + followers and computes non-followers / mutuals.
 */
async function pageGetLists() {
  const APP_ID = "936619743392459";
  const PAGE_SIZE = 50;
  const MAX_PAGES = 100;
  const TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const cookie = (name) => {
    const match = document.cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
    return match ? decodeURIComponent(match[1]) : null;
  };

  const userId = cookie("ds_user_id");
  if (!userId) throw new Error("Not logged in to Instagram in this tab.");

  const fetchPage = async (kind, maxId) => {
    const params = new URLSearchParams({ count: String(PAGE_SIZE) });
    if (maxId) params.set("max_id", maxId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(`/api/v1/friendships/${userId}/${kind}/?${params.toString()}`, {
        method: "GET", headers: { "x-ig-app-id": APP_ID }, credentials: "include", signal: controller.signal,
      });
    } finally { clearTimeout(timer); }
    const text = await res.text();
    if (!res.ok) throw new Error(`Instagram ${kind} request failed (HTTP ${res.status}).`);
    let json;
    try { json = JSON.parse(text); } catch (e) {
      throw new Error("Instagram returned a non-JSON response. Reload the Instagram tab and make sure you are still logged in.");
    }
    return json;
  };

  const fetchAll = async (kind) => {
    const users = []; let maxId = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const json = await fetchPage(kind, maxId);
      for (const user of json.users || []) {
        const id = String(user.pk || user.id || "");
        if (!id) continue;
        users.push({ id, username: user.username || id, fullName: user.full_name || "", isPrivate: !!user.is_private, pic: user.profile_pic_url || "" });
      }
      const next = json.next_max_id;
      if (!json.has_more || !next) break;
      maxId = next;
      await sleep(300);
    }
    return users;
  };

  const [following, followers] = await Promise.all([fetchAll("following"), fetchAll("followers")]);
  const followerIds = new Set(followers.map((u) => u.id));
  const nonFollowers = following.filter((u) => !followerIds.has(u.id));
  const mutuals = following.filter((u) => followerIds.has(u.id));

  let username = null;
  try {
    const img = document.querySelector('img[alt$="profile picture"]');
    const link = img && img.closest('a[href]');
    if (link) username = (link.getAttribute("href") || "").split("/").filter(Boolean)[0] || null;
  } catch (e) {}

  return {
    userId, username, followers, following, nonFollowers, mutuals,
    mutualCount: mutuals.length,
  };
}

/**
 * GraphQL profile metadata: id, privacy, post count, last post timestamp.
 * Replays the live-captured PolarisProfilePostsQuery / PolarisProfilePageContentQuery.
 */
async function pageGetProfileMeta(usernameOrId) {
  const APP_ID = "936619743392459";
  const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  if (!csrf) throw new Error("Missing CSRF cookie.");
  const lsdM = document.cookie.match(/(?:^|;\s*)lsd=([^;]+)/);
  const lsdVal = lsdM ? decodeURIComponent(lsdM[1]) : ((window.lsd && window.lsd.token) || "");
  const headers = {
    "content-type": "application/x-www-form-urlencoded",
    "x-ig-app-id": APP_ID,
    "x-asbd-id": "359341",
    "x-fb-friendly-name": "PolarisProfilePageContentQuery",
    "x-fb-lsd": lsdVal,
    "x-requested-with": "XMLHttpRequest",
  };
  const fullVars = {
    enable_integrity_filters: true,
    id: String(usernameOrId),
    "__relay_internal__pv__PolarisCannesGuardianExperienceEnabledrelayprovider": true,
    "__relay_internal__pv__PolarisCASB976ProfileEnabledrelayprovider": false,
    "__relay_internal__pv__PolarisProfileInformTreatmentBannerEnabledrelayprovider": false,
    "__relay_internal__pv__PolarisWebSchoolsEnabledrelayprovider": false,
    "__relay_internal__pv__PolarisProfileRingsGradientEnabledrelayprovider": true,
    "__relay_internal__pv__PolarisRepostsConsumptionEnabledrelayprovider": true,
    "__relay_internal__pv__PolarisShortDramaEnabledrelayprovider": true,
  };
  const postBody = new URLSearchParams({
    fb_dtsg: window.fb_dtsg,
    doc_id: "40158838120366999",
    variables: JSON.stringify(fullVars),
  });
  const resp = await fetch("/api/graphql", { method: "POST", headers, body: postBody.toString(), credentials: "include" });
  const text = await resp.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { throw new Error("Profile metadata returned non-JSON."); }
  if (j && j.errors) throw new Error("Profile metadata error: " + JSON.stringify(j.errors).slice(0, 200));
  const u = j && j.data && j.data.user;
  if (!u) throw new Error("Profile not found.");

  const out = {
    id: String(u.pk || u.id), username: u.username, fullName: u.full_name || "",
    isPrivate: !!u.is_private, isVerified: !!u.is_verified,
    postCount: u.media_count || 0, followerCount: u.follower_count || 0, followingCount: u.following_count || 0,
    lastPostAt: null, lastPostText: null, profilePicUrl: u.profile_pic_url || "",
  };

  // last post timestamp via PolarisProfilePostsQuery
  try {
    const vars = { data: { count: 1, include_reel_media_seen_timestamp: true, include_relationship_info: true, latest_besties_reel_media: true, latest_reel_media: true }, username: u.username };
    const pBody = new URLSearchParams({ fb_dtsg: window.fb_dtsg, doc_id: "29381932311430176", variables: JSON.stringify(vars) });
    const pHeaders = { ...headers, "x-fb-friendly-name": "PolarisProfilePostsQuery" };
    const presp = await fetch("/api/graphql", { method: "POST", headers: pHeaders, body: pBody.toString(), credentials: "include" });
    const ptext = await presp.text();
    let pj = null;
    try { pj = JSON.parse(ptext); } catch (e) {}
    const conn = pj && pj.data && pj.data.xdt_api__v1__feed__user_timeline_graphql_connection;
    if (conn && conn.edges && conn.edges[0]) {
      const node = conn.edges[0].node;
      out.lastPostAt = node.taken_at || null;
      const cap = node.caption || {};
      const edges = cap.edges || [];
      out.lastPostText = edges[0] ? (edges[0].node && edges[0].node.text || "") : "";
    }
  } catch (e) { /* last post is optional */ }

  return out;
}

/**
 * Unfollow a list of ids (hard-capped by caller), with randomized delay.
 */
async function pageUnfollow(userIds) {
  const APP_ID = "936619743392459";
  const TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const actionToken = window.fb_dtsg;
  if (!actionToken) throw new Error("Could not read Instagram's action token. Reload the Instagram tab.");
  const csrfMatch = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  if (!csrfMatch) throw new Error("Missing Instagram CSRF cookie. Log in again.");
  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    "X-CSRFToken": decodeURIComponent(csrfMatch[1]),
    "X-IG-App-ID": APP_ID,
    "X-ASBD-ID": "359341",
    "X-Requested-With": "XMLHttpRequest",
  };
  const results = [];
  for (let i = 0; i < userIds.length; i++) {
    const id = String(userIds[i]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const body = new URLSearchParams({ user_id: id, fb_dtsg: actionToken }).toString();
      const res = await fetch(`/api/v1/friendships/destroy/${encodeURIComponent(id)}/`, { method: "POST", headers, body, credentials: "include", signal: controller.signal });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) {}
      const st = json && json.friendship_status;
      results.push({ userId: id, ok: !!(res.ok && st && st.following === false), error: st ? null : (json ? "Instagram did not confirm the unfollow" : "Instagram returned a non-JSON response") });
    } catch (e) {
      results.push({ userId: id, ok: false, error: String((e && e.message) || e) });
    } finally { clearTimeout(timer); }
    if (i < userIds.length - 1) await sleep(DELAY_MIN + Math.floor(Math.random() * (DELAY_MAX - DELAY_MIN)));
  }
  return { attempted: userIds.length, succeeded: results.filter((r) => r.ok).length, results };
}

/**
 * Follow a list of ids.
 */
async function pageFollow(userIds) {
  const APP_ID = "936619743392459";
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const actionToken = window.fb_dtsg;
  if (!actionToken) throw new Error("Could not read Instagram's action token.");
  const csrfMatch = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  if (!csrfMatch) throw new Error("Missing Instagram CSRF cookie.");
  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    "X-CSRFToken": decodeURIComponent(csrfMatch[1]),
    "X-IG-App-ID": APP_ID,
    "X-ASBD-ID": "359341",
    "X-Requested-With": "XMLHttpRequest",
  };
  const results = [];
  for (let i = 0; i < userIds.length; i++) {
    const id = String(userIds[i]);
    try {
      const body = new URLSearchParams({ user_id: id, fb_dtsg: actionToken }).toString();
      const res = await fetch(`/api/v1/friendships/create/${encodeURIComponent(id)}/`, { method: "POST", headers, body, credentials: "include" });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) {}
      const st = json && json.friendship_status;
      results.push({ userId: id, ok: !!(res.ok && st && st.following === true) });
    } catch (e) {
      results.push({ userId: id, ok: false, error: String((e && e.message) || e) });
    }
    if (i < userIds.length - 1) await sleep(DELAY_MIN + Math.floor(Math.random() * (DELAY_MAX - DELAY_MIN)));
  }
  return { attempted: userIds.length, succeeded: results.filter((r) => r.ok).length, results };
}

/**
 * Block / unblock via captured GraphQL mutations.
 */
async function pageBlock(userIds) { return pageGraphqlMutation("usePolarisBlockManyMutation", "39536170752648758", userIds, (id) => ({ target_user_ids: [id] })); }
async function pageUnblock(userIds) { return pageGraphqlMutation("usePolarisUnblockMutation", "28470365199292368", userIds, (id) => ({ target_user_id: id })); }
async function pageRestrict(userIds) { return pageGraphqlMutation("usePolarisRestrictMutation", "28678135555209082", userIds, (id) => ({ target_user_ids: [id] })); }
async function pageUnrestrict(userIds) { return pageGraphqlMutation("usePolarisUnrestrictMutation", "29456204210646604", userIds, (id) => ({ target_user_id: id })); }

async function pageGraphqlMutation(friendlyName, docId, userIds, varsFn) {
  const APP_ID = "936619743392459";
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const actionToken = window.fb_dtsg;
  if (!actionToken) throw new Error("Could not read Instagram's action token.");
  const csrfMatch = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  if (!csrfMatch) throw new Error("Missing Instagram CSRF cookie.");
  const lsdM = document.cookie.match(/(?:^|;\s*)lsd=([^;]+)/);
  const lsd = lsdM ? decodeURIComponent(lsdM[1]) : ((window.lsd && window.lsd.token) || "");
  const baseHeaders = {
    "content-type": "application/x-www-form-urlencoded",
    "x-ig-app-id": APP_ID,
    "x-asbd-id": "359341",
    "x-fb-friendly-name": friendlyName,
    "x-fb-lsd": lsd,
    "x-requested-with": "XMLHttpRequest",
  };
  const results = [];
  for (let i = 0; i < userIds.length; i++) {
    const id = String(userIds[i]);
    try {
      const body = new URLSearchParams({ fb_dtsg: actionToken, doc_id: docId, variables: JSON.stringify(varsFn(id)) }).toString();
      const res = await fetch("/api/graphql", { method: "POST", headers: baseHeaders, body, credentials: "include" });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) {}
      const ok = res.ok && json && !json.errors;
      results.push({ userId: id, ok });
    } catch (e) {
      results.push({ userId: id, ok: false, error: String((e && e.message) || e) });
    }
    if (i < userIds.length - 1) await sleep(DELAY_MIN + Math.floor(Math.random() * (DELAY_MAX - DELAY_MIN)));
  }
  return { attempted: userIds.length, succeeded: results.filter((r) => r.ok).length, results };
}
/**
 * Resolve a username to a numeric user id by fetching the profile page HTML
 * and reading the embedded `profilePage_<id>` marker. Runs in page MAIN world
 * so cookies/session apply. Best-effort; returns null if not found.
 */
async function pageResolveUsername(username) {
  const u = String(username).replace(/^@/, "").replace(/\/$/, "");
  try {
    const res = await fetch("/" + encodeURIComponent(u) + "/", { credentials: "include" });
    const text = await res.text();
    const m = text.match(/"profilePage_(\d+)"/);
    if (m) return m[1];
    const m2 = text.match(/"userId":"(\d+)"/);
    if (m2) return m2[1];
  } catch (e) {}
  return null;
}

/* ------------------------------------------------------------------ */
/* Navigation                                                         */
/* ------------------------------------------------------------------ */

function showPanel(name) {
  document.querySelectorAll(".panel").forEach((p) => { p.style.display = "none"; });
  document.querySelectorAll(".tab").forEach((t) => { t.setAttribute("aria-pressed", t.dataset.tab === name ? "true" : "false"); });
  const panel = byId("panel-" + name);
  if (panel) panel.style.display = "block";
  state.activeTab = name;
  chrome.storage.session.set({ activeTab: name }).catch(() => {});
  setStatus("");
}

function initNav() {
  document.querySelectorAll(".tab").forEach((t) => {
    t.onclick = () => showPanel(t.dataset.tab);
  });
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
      renderList(state.activeList);
    };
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

/* ------------------------------------------------------------------ */
/* Rendering                                                          */
/* ------------------------------------------------------------------ */

function renderCounts(data) {
  byId("countFollowers").textContent = (data.followers || []).length;
  byId("countFollowing").textContent = (data.following || []).length;
  byId("countMutual").textContent = data.mutualCount || 0;
  byId("countNonFollowers").textContent = (data.nonFollowers || []).length;
  const help = byId("listHelp");
  if (help) help.textContent = data.username ? "Accounts @" + data.username + " follows that don't follow back." : "Accounts you follow that have not followed back.";
}

function renderList(kind) {
  const list = byId("list2");
  const tmpl = byId("rowTmpl");
  list.innerHTML = "";
  let rawItems = [];
  if (kind === "followers") rawItems = (state.data && state.data.followers) || [];
  else if (kind === "following") rawItems = (state.data && state.data.following) || [];
  else if (kind === "mutuals") rawItems = (state.data && state.data.mutuals) || [];
  else if (kind === "nonFollowers") rawItems = (state.data && state.data.nonFollowers) || [];
  else if (kind === "whitelist") rawItems = (state.whitelist || []).map((id) => {
    const u = (state.data && (state.data.following || [])).find((x) => x.id === id);
    return u || { id, username: id, fullName: "" };
  });

  const items = filterUsers(rawItems, state.filter || "");

  byId("listCount").textContent = items.length;

  for (const user of items) {
    const li = tmpl.content.firstElementChild.cloneNode(true);
    const cb = li.querySelector(".rowCheck");
    cb.checked = kind === "whitelist" ? state.whitelist.includes(user.id) : false;
    cb.dataset.userId = user.id;
    const link = li.querySelector(".profileLink");
    link.href = "https://www.instagram.com/" + encodeURIComponent(user.username || user.id) + "/";
    link.textContent = user.username || user.id;
    const meta = li.querySelector(".rowMeta");
    if (kind === "whitelist") meta.textContent = "whitelisted";
    else if (user.isPrivate) meta.textContent = "private";
    li.onclick = (ev) => {
      if (ev.target === cb || ev.target === link) return;
      cb.checked = !cb.checked;
    };
    list.appendChild(li);
  }
}

function renderAll() {
  if (!state.data) return;
  renderCounts(state.data);
  renderList(state.activeList);
}

/* ------------------------------------------------------------------ */
/* Overview: non-follower list + unfollow                             */
/* ------------------------------------------------------------------ */

function initOverview() {
  const toggle = byId("toggleAll");
  const btn = byId("unfollowBtn");

  if (toggle) {
    toggle.onchange = () => {
      document.querySelectorAll(".nonFollowerCheck").forEach((cb) => { if (!cb.disabled) cb.checked = toggle.checked; });
    };
  }
  if (btn) {
    btn.onclick = async () => {
      let ids = [];
      document.querySelectorAll(".nonFollowerCheck").forEach((cb) => {
        if (cb.checked && !cb.disabled) ids.push(cb.dataset.userId);
      });
      if (toggle && toggle.checked) {
        ids = (state.data && state.data.nonFollowers || []).map((u) => u.id).filter((id) => !state.whitelist.includes(id));
      }
      ids = ids.filter(Boolean);
      if (!ids.length) { setField("unfollowStatus", "Select at least one account first.", "err"); return; }

      const capResult = applyHardCap(ids, state.settings && state.settings.hardCap ? Math.min(state.settings.hardCap, 100) : HARD_CAP);
      const capped = capResult.ids;
      const skipped = capResult.skipped;

      btn.disabled = true;
      const progressWrap = byId("progressWrap");
      const progressBar = byId("progressBar");
      const progressText = byId("progressText");
      const progressCount = byId("progressCount");
      if (progressWrap) {
        progressWrap.style.display = "block";
        if (progressBar) progressBar.style.width = "0%";
        if (progressText) progressText.textContent = "0%";
        if (progressCount) progressCount.textContent = "0/" + capped.length;
      }
      setField("unfollowStatus", "Unfollowing " + capped.length + " account(s)… this can take a while.", "");
      try {
        const result = await runInPage(state.tabId, pageUnfollow, [capped]);
        const succeeded = (result && result.succeeded) || 0;
        const attempted = (result && result.attempted) || capped.length;
        const failed = attempted - succeeded;
        let message = "Unfollowed " + succeeded + " of " + attempted + ".";
        if (failed > 0) message += " " + failed + " failed.";
        if (skipped > 0) message += " " + skipped + " skipped (hard cap).";

        if (progressWrap) progressWrap.style.display = "none";
        if (progressBar) progressBar.style.width = "100%";

        const usernames = {};
        (state.data && state.data.nonFollowers || []).forEach((u) => { usernames[u.id] = u.username; });
        await saveState({ lastUnfollowRun: { ids: capped, usernames, at: Date.now() } });

        setField("unfollowStatus", message, succeeded > 0 ? "ok" : "err");
        showToast(succeeded > 0 ? message : "Unfollow failed: " + (failed > 0 ? failed + " account(s) failed." : "Unknown error."), succeeded > 0 ? "ok" : "err");
        const fresh = await runInPage(state.tabId, pageGetLists, []);
        state.data = fresh;
        renderCounts(fresh);
        renderOverviewList();
        renderList("nonFollowers");
        selftestTitle({ ok: true, action: "unfollow", attempted, succeeded, failed, skipped, following: (fresh.following || []).length, nonFollowers: (fresh.nonFollowers || []).length });
      } catch (e) {
        if (progressWrap) progressWrap.style.display = "none";
        const message = String((e && e.message) || e);
        setField("unfollowStatus", "Unfollow failed: " + message, "err");
        showToast("Unfollow failed: " + message, "err");
        selftestTitle({ ok: false, action: "unfollow", error: message });
        btn.disabled = false;
      }
    };
  }
  renderOverviewList();
}
/* ------------------------------------------------------------------ */
/* Export                                                             */
/* ------------------------------------------------------------------ */

function initExport() {
  const lists = {
    followers: "Followers",
    following: "Following",
    mutuals: "Mutuals",
    nonFollowers: "Non-followers",
  };
  for (const [kind, label] of Object.entries(lists)) {
    const btn = byId("exp" + kind.charAt(0).toUpperCase() + kind.slice(1));
    if (btn) btn.onclick = () => exportList(kind, label + ".csv");
  }
  const btnAll = byId("expAll");
  if (btnAll) btnAll.onclick = () => exportAll();
}

function exportList(kind, filename) {
  const items = {
    followers: state.data && state.data.followers,
    following: state.data && state.data.following,
    mutuals: state.data && state.data.mutuals,
    nonFollowers: state.data && state.data.nonFollowers,
  }[kind] || [];
  const csv = "username,full_name,id,is_private\n" + items.map((u) => csvField(u.username) + "," + csvField(u.fullName) + "," + u.id + "," + (u.isPrivate ? "1" : "0")).join("\n");
  downloadBlob(csv, "text/csv", filename);
  setField("exportStatus", "Exported " + items.length + " " + kind + ".", "ok");
}

function exportAll() {
  if (!state.data) { setField("exportStatus", "No data loaded.", "err"); return; }
  const payload = {
    exportedAt: new Date().toISOString(),
    username: state.data.username,
    userId: state.data.userId,
    followers: state.data.followers,
    following: state.data.following,
    mutuals: state.data.mutuals,
    nonFollowers: state.data.nonFollowers,
    whitelist: state.whitelist,
  };
  downloadBlob(JSON.stringify(payload, null, 2), "application/json", "instagram_tools_export.json");
  setField("exportStatus", "Exported all data to JSON.", "ok");
}

function downloadBlob(text, mime, filename) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ------------------------------------------------------------------ */
/* Overview list renderer (module-level so initWhitelist/initSearch   */
/* can re-render after filter or whitelist changes.)                  */
/* ------------------------------------------------------------------ */

function renderOverviewList() {
  const list = byId("list");
  if (!list || !state.data) return;
  list.innerHTML = "";
  const rawItems = (state.data.nonFollowers) || [];
  const items = filterUsers(rawItems, state.filter || "");
  for (const user of items) {
    const li = document.createElement("li");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.className = "nonFollowerCheck"; cb.dataset.userId = user.id;
    cb.setAttribute("aria-label", "Select " + (user.username || user.id));
    if (state.whitelist.includes(user.id)) { cb.disabled = true; }
    li.appendChild(cb);
    const link = document.createElement("a");
    link.className = "profileLink";
    link.href = "https://www.instagram.com/" + encodeURIComponent(user.username || user.id) + "/";
    link.target = "_blank"; link.rel = "noopener noreferrer";
    link.textContent = user.username || user.id;
    li.appendChild(link);
    if (state.whitelist.includes(user.id)) {
      const span = document.createElement("span");
      span.className = "rowMeta"; span.textContent = "whitelisted";
      li.appendChild(span);
    } else if (user.isPrivate) {
      const span = document.createElement("span");
      span.className = "rowMeta"; span.textContent = "private";
      li.appendChild(span);
    }
    list.appendChild(li);
  }
}

/* ------------------------------------------------------------------ */
/* Whitelist                                                          */
/* ------------------------------------------------------------------ */

function initWhitelist() {
  const addBtn = byId("whitelistAddBtn");
  const removeBtn = byId("whitelistRemoveBtn");
  const list = byId("list2");

  function selectedIds() {
    return Array.from(list.querySelectorAll(".rowCheck:checked")).map((cb) => cb.dataset.userId);
  }

  if (addBtn) {
    addBtn.onclick = async () => {
      const ids = selectedIds();
      if (!ids.length) { setField("whitelistStatus", "Select accounts first.", "err"); return; }
      const set = new Set(state.whitelist);
      ids.forEach((id) => set.add(id));
      await saveState({ whitelist: Array.from(set) });
      renderList("whitelist");
      renderList(state.activeList);
      renderOverviewList();
      setField("whitelistStatus", "Added " + ids.length + " account(s) to whitelist.", "ok");
    };
  }
  if (removeBtn) {
    removeBtn.onclick = async () => {
      const ids = selectedIds();
      if (!ids.length) { setField("whitelistStatus", "Select accounts first.", "err"); return; }
      const set = new Set(state.whitelist);
      ids.forEach((id) => set.delete(id));
      await saveState({ whitelist: Array.from(set) });
      renderList("whitelist");
      renderOverviewList();
      setField("whitelistStatus", "Removed " + ids.length + " account(s) from whitelist.", "ok");
    };
  }
}

/* ------------------------------------------------------------------ */
/* Undo last unfollow run                                             */
/* ------------------------------------------------------------------ */

function initUndo() {
  const btn = byId("btnUndo");
  const res = byId("undoResult");
  if (!btn) return;
  btn.onclick = async () => {
    const run = state.lastUnfollowRun;
    if (!run || !run.ids.length) { setField("undoResult", "No unfollow run to undo.", "err"); return; }
    if (!isRunUndoable(run)) { setField("undoResult", "Run is older than 24h — skipping for safety.", "err"); return; }
    btn.disabled = true;
    try {
      const result = await runInPage(state.tabId, pageFollow, [run.ids]);
      const succeeded = (result && result.succeeded) || 0;
      const attempted = (result && result.attempted) || run.ids.length;
      setField("undoResult", "Refollowed " + succeeded + " of " + attempted + ".", succeeded > 0 ? "ok" : "err");
      await saveState({ lastUnfollowRun: null });
      selftestTitle({ ok: true, action: "undo", attempted, succeeded });
    } catch (e) {
      setField("undoResult", "Undo failed: " + String((e && e.message) || e), "err");
      btn.disabled = false;
    }
  };
}

/* ------------------------------------------------------------------ */
/* Who unfollowed me                                                  */
/* ------------------------------------------------------------------ */

function initWhoUnfollowed() {
  const btn = byId("btnWhoUnfollowed");
  const saveBtn = byId("btnSaveBaseline");
  const res = byId("whoUnfollowedResult");
  if (!btn) return;
  btn.onclick = async () => {
    if (!state.tabId) { setField("whoUnfollowedResult", "Open an Instagram tab first.", "err"); return; }
    const data = await runInPage(state.tabId, pageGetLists, []);
    const currentIds = new Set((data.followers || []).map((u) => u.id));
    const baseline = state.followerSnapshot && state.followerSnapshot.ids ? new Set(state.followerSnapshot.ids) : null;
    let html = "";
    if (!baseline) {
      html = "No baseline saved yet. Click “Save baseline now” to record your current followers as the starting point.";
      setField("whoUnfollowedResult", html, "");
      return;
    }
    const diff = computeWhoUnfollowed(state.followerSnapshot.ids || [], (data.followers || []).map((u) => u.id));
    const unfollowed = diff.unfollowed.map((id) => {
      const u = (state.data && state.data.followers || []).find((x) => x.id === id);
      return { id, username: u ? u.username : id };
    });
    const followedBack = diff.newFollowers.map((id) => {
      const u = (data.followers || []).find((x) => x.id === id);
      return u ? u.username : id;
    });
    html = "Unfollowed you: " + unfollowed.length + " | New followers: " + followedBack.length + ".<br>" +
      (unfollowed.map((u) => "&#10007; " + u.username).join(" ")) + "<br>" +
      (followedBack.map((u) => "&#10003; " + u.username).join(" "));
    setField("whoUnfollowedResult", html, "");
    selftestTitle({ ok: true, action: "whoUnfollowed", unfollowed: unfollowed.length, newFollowers: followedBack.length });
  };
  if (saveBtn) {
    saveBtn.onclick = async () => {
      if (!state.tabId) { setField("whoUnfollowedResult", "Open an Instagram tab first.", "err"); return; }
      const data = await runInPage(state.tabId, pageGetLists, []);
      await saveState({ followerSnapshot: { ids: (data.followers || []).map((u) => u.id), at: Date.now() } });
      setField("whoUnfollowedResult", "Baseline saved: " + (data.followers || []).length + " followers.", "ok");
    };
  }
}

/* ------------------------------------------------------------------ */
/* Growth chart + snapshot                                            */
/* ------------------------------------------------------------------ */

function initGrowth() {
  const btn = byId("snapshotNowBtn");
  const canvas = byId("growthChart");
  const wrap = byId("chartWrap");
  if (!wrap) return;
  const snaps = capSnapshots(state.snapshots || {});
  const keys = Object.keys(snaps).sort();
  if (keys.length) {
    wrap.style.display = "block";
    drawGrowthChart(keys, snaps, canvas);
  }
  if (btn) {
    btn.onclick = async () => {
      if (!state.tabId) { setStatus("Open an Instagram tab first.", "err"); return; }
      const data = await runInPage(state.tabId, pageGetLists, []);
      const today = isoDate(Date.now());
      const snaps = { ...(state.snapshots || {}) };
      snaps[today] = { followers: data.followers.length, following: data.following.length, at: Date.now() };
      const capped = capSnapshots(snaps);
      await saveState({ snapshots: capped });
      state.snapshots = capped;
      drawGrowthChart(Object.keys(capped), capped, canvas);
      wrap.style.display = "block";
      setStatus("Snapshot recorded for " + today, "ok");
    };
  }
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
/* Search / filter                                                    */
/* ------------------------------------------------------------------ */

function initSearch() {
  const input = byId("listFilter");
  if (!input) return;
  let timer = null;
  input.oninput = () => {
    state.filter = input.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      renderList(state.activeList || "nonFollowers");
      if (state.activeTab === "overview") renderOverviewList();
    }, 150);
  };
}
/* ------------------------------------------------------------------ */
/* Inactive-account finder                                            */
/* ------------------------------------------------------------------ */

const inactiveCache = {}; // id -> { at, meta }

async function initInactive() {
  const btn = byId("btnFindInactive");
  const res = byId("inactiveResult");
  const list = byId("inactiveList");
  if (!btn) return;
  btn.onclick = async () => {
    if (!state.tabId) { setField("inactiveResult", "Open an Instagram tab first.", "err"); return; }
    const days = parseInt(byId("inactiveDays").value || "180", 10) || 180;
    const following = (state.data && state.data.following) || [];
    if (!following.length) { setField("inactiveResult", "No following data loaded.", "err"); return; }
    list.innerHTML = "";
    setField("inactiveResult", "Checking " + following.length + " profiles (throttled)…", "");
    const cutoff = Date.now() - days * 86400000;
    const inactive = [];
    const maxCheck = 60; // safety cap for the finder
    for (let i = 0; i < Math.min(following.length, maxCheck); i++) {
      const u = following[i];
      let meta;
      const cached = inactiveCache[u.id];
      if (cached && Date.now() - cached.at < 86400000) {
        meta = cached.meta;
      } else {
        try {
          meta = await runInPage(state.tabId, pageGetProfileMeta, [u.id]);
          inactiveCache[u.id] = { at: Date.now(), meta };
        } catch (e) {
          continue;
        }
        await new Promise((r) => setTimeout(r, 600));
      }
      const last = meta.lastPostAt ? new Date(meta.lastPostAt * 1000).getTime() : 0;
      if (!meta.postCount || last < cutoff) {
        inactive.push({ ...u, meta, lastPostAt: meta.lastPostAt });
      }
    }
    list.innerHTML = "";
    for (const u of inactive) {
      const li = document.createElement("li");
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.className = "rowCheck"; cb.dataset.userId = u.id;
      li.appendChild(cb);
      const link = document.createElement("a");
      link.className = "profileLink";
      link.href = "https://www.instagram.com/" + encodeURIComponent(u.username || u.id) + "/";
      link.target = "_blank"; link.rel = "noopener noreferrer";
      link.textContent = u.username || u.id;
      li.appendChild(link);
      const when = u.meta.lastPostAt ? new Date(u.meta.lastPostAt * 1000).toDateString() : "no posts";
      const meta = document.createElement("span");
      meta.className = "rowMeta";
      meta.textContent = (u.meta.isPrivate ? "private · " : "") + when + " · " + u.meta.postCount + " posts";
      li.appendChild(meta);
      list.appendChild(li);
    }
    setField("inactiveResult", "Found " + inactive.length + " inactive account(s) (checked " + Math.min(following.length, maxCheck) + ").", "ok");
  };
}

/* ------------------------------------------------------------------ */
/* Follow-back assistant                                              */
/* ------------------------------------------------------------------ */

function initFollowBack() {
  const btnShow = byId("btnFollowBackList");
  const btnAll = byId("btnFollowBackAll");
  const res = byId("followBackResult");
  const list = byId("followBackList");
  if (!btnShow) return;
  btnShow.onclick = async () => {
    if (!state.tabId) { setField("followBackResult", "Open an Instagram tab first.", "err"); return; }
    const data = await runInPage(state.tabId, pageGetLists, []);
    state.data = data;
    renderCounts(data);
    const followingIds = new Set((data.following || []).map((u) => u.id));
    const candidates = (data.followers || []).filter((u) => !followingIds.has(u.id) && !state.whitelist.includes(u.id));
    list.innerHTML = "";
    for (const u of candidates) {
      const li = document.createElement("li");
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.className = "rowCheck"; cb.dataset.userId = u.id;
      li.appendChild(cb);
      const link = document.createElement("a");
      link.className = "profileLink";
      link.href = "https://www.instagram.com/" + encodeURIComponent(u.username || u.id) + "/";
      link.target = "_blank"; link.rel = "noopener noreferrer";
      link.textContent = u.username || u.id;
      li.appendChild(link);
      list.appendChild(li);
    }
    setField("followBackResult", candidates.length + " follow-back candidate(s).", "ok");
  };
  if (btnAll) {
    btnAll.onclick = async () => {
      const listEl = byId("followBackList");
      const ids = Array.from(listEl.querySelectorAll(".rowCheck:checked")).map((cb) => cb.dataset.userId);
      if (!ids.length) { setField("followBackResult", "Select accounts first.", "err"); return; }
      const cap = Math.min(state.settings && state.settings.hardCap ? Math.min(state.settings.hardCap, 100) : HARD_CAP, ids.length);
      const result = await runInPage(state.tabId, pageFollow, [ids.slice(0, cap)]);
      setField("followBackResult", "Followed " + (result.succeeded || 0) + " of " + (result.attempted || ids.length) + ".", (result.succeeded || 0) > 0 ? "ok" : "err");
    };
  }
}

/* ------------------------------------------------------------------ */
/* Mass follow from pasted usernames                                  */
/* ------------------------------------------------------------------ */

function initMassFollow() {
  const btn = byId("btnMassFollow");
  const res = byId("massFollowResult");
  if (!btn) return;
  btn.onclick = async () => {
    if (!state.tabId) { setField("massFollowResult", "Open an Instagram tab first.", "err"); return; }
    const textarea = byId("massFollowUsernames");
    const raw = parseUsernameInput(textarea.value || "");
    if (!raw.length) { setField("massFollowResult", "Paste usernames first.", "err"); return; }
    const capResult = applyHardCap(raw, state.settings && state.settings.hardCap ? Math.min(state.settings.hardCap, 100) : HARD_CAP);
    const usernames = capResult.ids;
    const capSkipped = capResult.skipped;
    const results = [];
    for (const username of usernames) {
      let id = null;
      try {
        id = await runInPage(state.tabId, pageResolveUsername, [username]);
      } catch (e) {
        results.push({ username, ok: false, error: "resolve failed: " + String((e && e.message) || e) });
        continue;
      }
      if (!id) { results.push({ username, ok: false, error: "could not resolve id" }); continue; }
      try {
        const r = await runInPage(state.tabId, pageFollow, [[id]]);
        results.push({ username, id, ok: (r && r.succeeded) > 0 });
      } catch (e) {
        results.push({ username, id, ok: false, error: String((e && e.message) || e) });
      }
      await new Promise((r) => setTimeout(r, 1200 + Math.floor(Math.random() * 800)));
    }
    const ok = results.filter((r) => r.ok).length;
    let msg = "Followed " + ok + " of " + results.length + ".";
    if (capSkipped > 0) msg += " " + capSkipped + " skipped (hard cap).";
    const fails = results.filter((r) => !r.ok && r.error).map((r) => r.username + ": " + r.error).slice(0, 5);
    if (fails.length) msg += "\n" + fails.join("\n");
    setField("massFollowResult", msg, ok > 0 ? "ok" : "err");
  };
}

/* ------------------------------------------------------------------ */
/* Block / Restrict tool                                              */
/* ------------------------------------------------------------------ */

function initBlockRestrict() {
  const input = byId("blockUserInput");
  const bBlock = byId("btnBlockUser");
  const bRestrict = byId("btnRestrictUser");
  const bUnblock = byId("btnUnblockUser");
  const bUnrestrict = byId("btnUnrestrictUser");
  const res = byId("blockResult");
  if (!bBlock) return;
  async function mutate(kind) {
    const username = (input.value || "").trim().replace(/^@/, "");
    if (!username) { setField("blockResult", "Enter a username.", "err"); return; }
    if (!state.tabId) { setField("blockResult", "Open an Instagram tab first.", "err"); return; }
    let id;
    try {
      id = await runInPage(state.tabId, pageResolveUsername, [username]);
    } catch (e) {
      setField("blockResult", "Could not resolve " + username + ": " + String((e && e.message) || e), "err");
      return;
    }
    let fn;
    if (kind === "block") fn = pageBlock;
    else if (kind === "unblock") fn = pageUnblock;
    else if (kind === "restrict") fn = pageRestrict;
    else fn = pageUnrestrict;
    let result;
    try {
      result = await runInPage(state.tabId, fn, [id]);
    } catch (e) {
      setField("blockResult", kind + " failed: " + String((e && e.message) || e), "err");
      return;
    }
    setField("blockResult", kind + "ed " + (result.succeeded || 0) + " of " + (result.attempted || 1) + ".", (result.succeeded || 0) > 0 ? "ok" : "err");
  }
  bBlock.onclick = () => mutate("block");
  bUnblock.onclick = () => mutate("unblock");
  bRestrict.onclick = () => mutate("restrict");
  bUnrestrict.onclick = () => mutate("unrestrict");
}

/* ------------------------------------------------------------------ */
/* Settings + alarms                                                  */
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

  const s = state.settings || { hardCap: 50, delayMs: 1200, inactiveDays: 180, schedule: { enabled: false, action: "unfollow-non-followers", when: null } };
  hardCap.value = s.hardCap || 50; hardCapVal.textContent = s.hardCap || 50;
  delay.value = s.delayMs || 1200; delayVal.textContent = (s.delayMs || 1200) + " ms";
  settingsInactive.value = s.inactiveDays || 180;
  if (schedEnabled) schedEnabled.checked = !!(s.schedule && s.schedule.enabled);
  if (schedAction) schedAction.value = (s.schedule && s.schedule.action) || "unfollow-non-followers";
  if (schedTime && s.schedule && s.schedule.when) schedTime.value = s.schedule.when;

  if (hardCap) hardCap.oninput = () => { hardCapVal.textContent = hardCap.value; };
  if (delay) delay.oninput = () => { delayVal.textContent = delay.value + " ms"; };

  if (btnSave) {
    btnSave.onclick = async () => {
      const settings = {
        hardCap: parseInt(hardCap.value, 10) || 50,
        delayMs: parseInt(delay.value, 10) || 1200,
        inactiveDays: parseInt(settingsInactive.value, 10) || 180,
        schedule: {
          enabled: schedEnabled.checked,
          action: schedAction.value,
          when: schedTime.value || null,
        },
      };
      await saveState({ settings });
      state.settings = settings;
      if (settings.schedule && settings.schedule.enabled && settings.schedule.when) {
        await scheduleAlarm(settings.schedule.when);
        setField("scheduleStatus", "Scheduled: " + settings.schedule.action + " at " + settings.schedule.when, "ok");
      } else {
        try { await chrome.alarms.clear("ig-scheduled"); } catch (e) {}
        setField("scheduleStatus", "Scheduled actions disabled.", "");
      }
    };
  }

  if (btnClear) {
    btnClear.onclick = async () => {
      if (!confirm("Clear all stored data (whitelist, snapshots, baselines, settings)? This cannot be undone.")) return;
      await chrome.storage.local.clear();
      state.whitelist = [];
      state.lastUnfollowRun = null;
      state.snapshots = {};
      state.followerSnapshot = null;
      state.settings = null;
      setField("clearStatus", "All stored data cleared.", "ok");
    };
  }
}

async function scheduleAlarm(hhmm) {
  try { await chrome.alarms.clear("ig-scheduled"); } catch (e) {}
  const now = new Date();
  const [hh, mm] = hhmm.split(":").map(Number);
  const runAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
  if (runAt <= now) runAt.setDate(runAt.getDate() + 1);
  await chrome.alarms.create("ig-scheduled", { when: runAt.getTime(), periodInMinutes: 1440 });
  // also ensure daily snapshot alarm
  await chrome.alarms.create("ig-snapshot", { delayInMinutes: 1, periodInMinutes: 1440 });
}

/* ------------------------------------------------------------------ */
/* Main init                                                          */
/* ------------------------------------------------------------------ */

async function loadLists() {
  setStatus("Loading…");
  try {
    const tab = await findInstagramTab();
    if (!tab || !tab.id) {
      setStatus("Open an instagram.com tab while logged in, then reopen this popup.", "err");
      selftestTitle({ ok: false, error: "no instagram tab" });
      return;
    }
    state.tabId = tab.id;
    const data = await runInPage(tab.id, pageGetLists, []);
    if (!data) throw new Error("Instagram did not return any data.");
    state.data = data;
    renderCounts(data);
    renderOverviewList();
    renderList(state.activeList || "nonFollowers");
    initGrowth();
    setStatus("");
    selftestTitle({ ok: true, username: data.username, followers: data.followers.length, following: data.following.length, mutual: data.mutualCount, nonFollowers: data.nonFollowers.length });
  } catch (e) {
    const message = String((e && e.message) || e);
    setStatus("Error: " + message, "err");
    selftestTitle({ ok: false, error: message });
  }
}

async function init() {
  const refreshBtn = byId("refreshBtn");
  if (refreshBtn) refreshBtn.onclick = loadLists;
  try {
    await loadState();
  } catch (e) {}
  // defaults
  if (state.filter === undefined) state.filter = "";
  if (state.snapshots === undefined) state.snapshots = {};
  if (state.followerSnapshot === undefined) state.followerSnapshot = null;
  initNav();
  initListSubtabs();
  initOverview();
  initExport();
  initWhitelist();
  initUndo();
  initWhoUnfollowed();
  initGrowth();
  initSearch();
  initInactive();
  initFollowBack();
  initMassFollow();
  initBlockRestrict();
  initSettings();
  initAccount();
  if (!(await ensureReady())) return;
  showPanel(state.activeTab || "overview");
  loadLists();
  selftestTitle({ ok: true, panel: "loaded" });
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

init();
