/**
 * Instagram Tools — shared page-world helpers.
 *
 * Loaded three ways:
 *   - `src/popup.html`  -> <script src="page-world.js">  (side panel)
 *   - `src/background.js` -> importScripts("page-world.js") (service worker)
 *   - `tests/*.test.js` -> require(...)                  (Node test suite)
 *
 * ---------------------------------------------------------------------------
 * HARD RULE — self-contained injections
 * ---------------------------------------------------------------------------
 * Every function below that is injected with `chrome.scripting.executeScript`
 * is serialized as source and evaluated in the Instagram page. Its body may
 * reference ONLY page globals (window, document, fetch, ...) or values passed
 * through `args`. It must NOT close over panel/service-worker variables and
 * must NOT call a sibling helper by free name.
 *
 * `tests/page.test.js` enforces this statically: it extracts every injected
 * function and fails if the body references a name that is not declared inside
 * it, not a parameter, and not a known browser global.
 *
 * Keep all constants (APP_ID, delays, headers) LOCAL to each injected body.
 * ---------------------------------------------------------------------------
 */

/**
 * Read following + followers and compute non-followers / mutuals.
 * Self-contained. Returns the canonical graph contract used by every caller.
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
    const users = [];
    let maxId = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const json = await fetchPage(kind, maxId);
      for (const user of json.users || []) {
        const id = String(user.pk || user.id || "");
        if (!id) continue;
        users.push({
          id,
          username: user.username || id,
          fullName: user.full_name || "",
          isPrivate: !!user.is_private,
          pic: user.profile_pic_url || "",
        });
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
  } catch (e) { /* profile picture is optional */ }

  return {
    userId, username, followers, following, nonFollowers, mutuals,
    mutualCount: mutuals.length,
    fetchedAt: Date.now(),
  };
}

/**
 * Lightweight read used by the daily snapshot alarm and the "record snapshot"
 * button: counts plus the raw follower/following ID lists (needed for the
 * churn timeline). Self-contained.
 */
async function pageGetSnapshot() {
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

  const fetchIds = async (kind) => {
    const ids = [];
    let maxId = null;
    for (let page = 0; page < MAX_PAGES; page++) {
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
        throw new Error("Instagram returned a non-JSON response.");
      }
      for (const user of json.users || []) {
        const id = String(user.pk || user.id || "");
        if (id) ids.push(id);
      }
      if (!json.has_more || !json.next_max_id) break;
      maxId = json.next_max_id;
      await sleep(300);
    }
    return ids;
  };

  const [followers, following] = await Promise.all([fetchIds("followers"), fetchIds("following")]);
  return { userId, followers, following, fetchedAt: Date.now() };
}

/**
 * Unfollow a list of ids. Hard-capped by the CALLER.
 *
 * opts = { delayMin, delayMax, maxFailures }
 * Self-contained: delay bounds arrive via args, never via a closure.
 */
async function pageUnfollow(userIds, opts) {
  const APP_ID = "936619743392459";
  const TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const options = opts || {};
  const delayMin = Number(options.delayMin) || 1200;
  const delayMax = Number(options.delayMax) || 2000;
  const maxFailures = Number(options.maxFailures) || 3;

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
  let consecutiveFailures = 0;
  let aborted = false;
  let abortedReason = null;

  for (let i = 0; i < userIds.length; i++) {
    if (window.__IGTOOLS_CANCEL__) { aborted = true; abortedReason = "Cancelled by user."; break; }
    const id = String(userIds[i]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const body = new URLSearchParams({ user_id: id, fb_dtsg: actionToken }).toString();
      const res = await fetch(`/api/v1/friendships/destroy/${encodeURIComponent(id)}/`, {
        method: "POST", headers, body, credentials: "include", signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* non-JSON handled below */ }
      const st = json && json.friendship_status;
      const ok = !!(res.ok && st && st.following === false);
      let error = null;
      if (!ok) {
        if (res.status === 429) error = "Rate limited by Instagram (HTTP 429).";
        else if (res.status === 403) error = "Instagram refused the request (HTTP 403).";
        else if (st) error = "Instagram did not confirm the unfollow.";
        else error = "Instagram returned a non-JSON response.";
      }
      results.push({ userId: id, ok, error });
      if (ok) consecutiveFailures = 0;
      else consecutiveFailures++;
      if (res.status === 429 || res.status === 403) {
        aborted = true;
        abortedReason = error;
        break;
      }
      if (consecutiveFailures >= maxFailures) {
        aborted = true;
        abortedReason = `${consecutiveFailures} consecutive failures — stopping to protect the account.`;
        break;
      }
    } catch (e) {
      results.push({ userId: id, ok: false, error: String((e && e.message) || e) });
      consecutiveFailures++;
      if (consecutiveFailures >= maxFailures) {
        aborted = true;
        abortedReason = `${consecutiveFailures} consecutive failures — stopping to protect the account.`;
        break;
      }
    } finally { clearTimeout(timer); }
    if (i < userIds.length - 1) {
      await sleep(delayMin + Math.floor(Math.random() * Math.max(0, delayMax - delayMin)));
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    attempted: results.length,
    succeeded,
    failed: results.length - succeeded,
    aborted,
    abortedReason,
    results,
  };
}

/**
 * Follow a list of ids. Hard-capped by the CALLER.
 *
 * opts = { delayMin, delayMax, maxFailures }
 * Self-contained.
 */
async function pageFollow(userIds, opts) {
  const APP_ID = "936619743392459";
  const TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const options = opts || {};
  const delayMin = Number(options.delayMin) || 1200;
  const delayMax = Number(options.delayMax) || 2000;
  const maxFailures = Number(options.maxFailures) || 3;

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
  let consecutiveFailures = 0;
  let aborted = false;
  let abortedReason = null;

  for (let i = 0; i < userIds.length; i++) {
    if (window.__IGTOOLS_CANCEL__) { aborted = true; abortedReason = "Cancelled by user."; break; }
    const id = String(userIds[i]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const body = new URLSearchParams({ user_id: id, fb_dtsg: actionToken }).toString();
      const res = await fetch(`/api/v1/friendships/create/${encodeURIComponent(id)}/`, {
        method: "POST", headers, body, credentials: "include", signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* non-JSON handled below */ }
      const st = json && json.friendship_status;
      const ok = !!(res.ok && st && st.following === true);
      let error = null;
      if (!ok) {
        if (res.status === 429) error = "Rate limited by Instagram (HTTP 429).";
        else if (res.status === 403) error = "Instagram refused the request (HTTP 403).";
        else if (st) error = "Instagram did not confirm the follow.";
        else error = "Instagram returned a non-JSON response.";
      }
      results.push({ userId: id, ok, error });
      if (ok) consecutiveFailures = 0;
      else consecutiveFailures++;
      if (res.status === 429 || res.status === 403) {
        aborted = true;
        abortedReason = error;
        break;
      }
      if (consecutiveFailures >= maxFailures) {
        aborted = true;
        abortedReason = `${consecutiveFailures} consecutive failures — stopping to protect the account.`;
        break;
      }
    } catch (e) {
      results.push({ userId: id, ok: false, error: String((e && e.message) || e) });
      consecutiveFailures++;
      if (consecutiveFailures >= maxFailures) {
        aborted = true;
        abortedReason = `${consecutiveFailures} consecutive failures — stopping to protect the account.`;
        break;
      }
    } finally { clearTimeout(timer); }
    if (i < userIds.length - 1) {
      await sleep(delayMin + Math.floor(Math.random() * Math.max(0, delayMax - delayMin)));
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    attempted: results.length,
    succeeded,
    failed: results.length - succeeded,
    aborted,
    abortedReason,
    results,
  };
}

/**
 * Run one of Instagram's captured Polaris GraphQL mutations.
 *
 * req = {
 *   friendlyName, docId,
 *   varsMode: "target_user_ids" | "target_user_id",
 *   ids: [id, ...],
 *   delayMin, delayMax, maxFailures
 * }
 * Self-contained: one implementation covers block / unblock / restrict /
 * unrestrict so no injected function calls a sibling by free name.
 */
async function pageGraphqlMutate(req) {
  const APP_ID = "936619743392459";
  const TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const request = req || {};
  const ids = request.ids || [];
  const delayMin = Number(request.delayMin) || 1200;
  const delayMax = Number(request.delayMax) || 2000;
  const maxFailures = Number(request.maxFailures) || 3;
  const varsMode = request.varsMode === "target_user_id" ? "target_user_id" : "target_user_ids";

  const actionToken = window.fb_dtsg;
  if (!actionToken) throw new Error("Could not read Instagram's action token.");
  const csrfMatch = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  if (!csrfMatch) throw new Error("Missing Instagram CSRF cookie.");
  const lsdM = document.cookie.match(/(?:^|;\\s*)lsd=([^;]+)/);
  const lsd = lsdM ? decodeURIComponent(lsdM[1]) : ((window.lsd && window.lsd.token) || "");

  const baseHeaders = {
    "content-type": "application/x-www-form-urlencoded",
    "x-ig-app-id": APP_ID,
    "x-asbd-id": "359341",
    "x-fb-friendly-name": request.friendlyName || "",
    "x-fb-lsd": lsd,
    "x-requested-with": "XMLHttpRequest",
  };

  const results = [];
  let consecutiveFailures = 0;
  let aborted = false;
  let abortedReason = null;

  for (let i = 0; i < ids.length; i++) {
    if (window.__IGTOOLS_CANCEL__) { aborted = true; abortedReason = "Cancelled by user."; break; }
    const id = String(ids[i]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const variables = varsMode === "target_user_id"
        ? { target_user_id: id }
        : { target_user_ids: [id] };
      const body = new URLSearchParams({
        fb_dtsg: actionToken,
        doc_id: String(request.docId || ""),
        variables: JSON.stringify(variables),
      }).toString();
      const res = await fetch("/api/graphql", {
        method: "POST", headers: baseHeaders, body, credentials: "include", signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* non-JSON handled below */ }
      const ok = !!(res.ok && json && !json.errors);
      let error = null;
      if (!ok) {
        if (res.status === 429) error = "Rate limited by Instagram (HTTP 429).";
        else if (res.status === 403) error = "Instagram refused the request (HTTP 403).";
        else if (json && json.errors) error = "Instagram returned a GraphQL error.";
        else error = "Instagram returned a non-JSON response.";
      }
      results.push({ userId: id, ok, error });
      if (ok) consecutiveFailures = 0;
      else consecutiveFailures++;
      if (res.status === 429 || res.status === 403) {
        aborted = true;
        abortedReason = error;
        break;
      }
      if (consecutiveFailures >= maxFailures) {
        aborted = true;
        abortedReason = `${consecutiveFailures} consecutive failures — stopping to protect the account.`;
        break;
      }
    } catch (e) {
      results.push({ userId: id, ok: false, error: String((e && e.message) || e) });
      consecutiveFailures++;
      if (consecutiveFailures >= maxFailures) {
        aborted = true;
        abortedReason = `${consecutiveFailures} consecutive failures — stopping to protect the account.`;
        break;
      }
    } finally { clearTimeout(timer); }
    if (i < ids.length - 1) {
      await sleep(delayMin + Math.floor(Math.random() * Math.max(0, delayMax - delayMin)));
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    attempted: results.length,
    succeeded,
    failed: results.length - succeeded,
    aborted,
    abortedReason,
    results,
  };
}

/**
 * GraphQL profile metadata: id, privacy, post count, last post timestamp.
 * Requires a NUMERIC user id (usernames must be resolved first).
 * Self-contained.
 */
async function pageGetProfileMeta(usernameOrId) {
  const APP_ID = "936619743392459";
  const TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  if (!csrf) { clearTimeout(timer); throw new Error("Missing CSRF cookie."); }
  const lsdM = document.cookie.match(/(?:^|;\\s*)lsd=([^;]+)/);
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

  let resp;
  try {
    const postBody = new URLSearchParams({
      fb_dtsg: window.fb_dtsg,
      doc_id: "40158838120366999",
      variables: JSON.stringify(fullVars),
    });
    resp = await fetch("/api/graphql", {
      method: "POST", headers, body: postBody.toString(), credentials: "include", signal: controller.signal,
    });
  } finally { clearTimeout(timer); }

  const text = await resp.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { throw new Error("Profile metadata returned non-JSON."); }
  if (j && j.errors) throw new Error("Profile metadata error: " + JSON.stringify(j.errors).slice(0, 200));
  const u = j && j.data && j.data.user;
  if (!u) throw new Error("Profile not found.");

  const out = {
    id: String(u.pk || u.id),
    username: u.username,
    fullName: u.full_name || "",
    isPrivate: !!u.is_private,
    isVerified: !!u.is_verified,
    postCount: u.media_count || 0,
    followerCount: u.follower_count || 0,
    followingCount: u.following_count || 0,
    lastPostAt: null,
    lastPostText: null,
    profilePicUrl: u.profile_pic_url || "",
  };

  try {
    const vars = {
      data: { count: 1, include_reel_media_seen_timestamp: true, include_relationship_info: true, latest_besties_reel_media: true, latest_reel_media: true },
      username: u.username,
    };
    const pBody = new URLSearchParams({ fb_dtsg: window.fb_dtsg, doc_id: "29381932311430176", variables: JSON.stringify(vars) });
    const pHeaders = { ...headers, "x-fb-friendly-name": "PolarisProfilePostsQuery" };
    const presp = await fetch("/api/graphql", { method: "POST", headers: pHeaders, body: pBody.toString(), credentials: "include" });
    const ptext = await presp.text();
    let pj = null;
    try { pj = JSON.parse(ptext); } catch (e) { /* last post is optional */ }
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
 * Resolve a username to a numeric user id by fetching the profile page HTML.
 * Self-contained.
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
  } catch (e) { /* resolution is best-effort */ }
  return null;
}

/**
 * Toggle the page-world cancel flag so a running injected mutation can stop.
 * Self-contained (only touches a page global).
 */
async function pageSetCancel(flag) {
  window.__IGTOOLS_CANCEL__ = !!flag;
  return true;
}

/**
 * Health probe used by the diagnostics panel: checks the read endpoints and
 * reports which GraphQL shapes still answer. Self-contained.
 */
async function pageDiagnostics() {
  const APP_ID = "936619743392459";
  const out = { checks: [], ok: true };

  const cookie = (name) => {
    const match = document.cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
    return match ? decodeURIComponent(match[1]) : null;
  };
  const userId = cookie("ds_user_id");
  out.checks.push({ name: "Logged in (ds_user_id cookie)", ok: !!userId, detail: userId ? "present" : "missing — log in to instagram.com" });

  try {
    const res = await fetch(`/api/v1/friendships/${userId || "0"}/followers/?count=1`, {
      headers: { "x-ig-app-id": APP_ID }, credentials: "include",
    });
    out.checks.push({ name: "REST followers endpoint", ok: res.ok, detail: "HTTP " + res.status });
    if (!res.ok) out.ok = false;
  } catch (e) {
    out.checks.push({ name: "REST followers endpoint", ok: false, detail: String((e && e.message) || e) });
    out.ok = false;
  }

  const hasToken = !!window.fb_dtsg;
  out.checks.push({ name: "fb_dtsg action token", ok: hasToken, detail: hasToken ? "present" : "missing — reload the Instagram tab" });
  if (!hasToken) out.ok = false;

  const hasCsrf = !!cookie("csrftoken");
  out.checks.push({ name: "csrftoken cookie", ok: hasCsrf, detail: hasCsrf ? "present" : "missing" });
  if (!hasCsrf) out.ok = false;

  return out;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    pageGetLists,
    pageGetSnapshot,
    pageUnfollow,
    pageFollow,
    pageGraphqlMutate,
    pageGetProfileMeta,
    pageResolveUsername,
    pageSetCancel,
    pageDiagnostics,
  };
}
