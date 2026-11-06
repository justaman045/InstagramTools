/**
 * Instagram Tools — popup logic.
 *
 * All Instagram calls run in the page's MAIN world via chrome.scripting so we
 * can use the logged-in session and the page's own `fb_dtsg` action token.
 * Reads use the same REST endpoints the Instagram web app uses; unfollow uses
 * the same mutation request the web app sends.
 */

const HARD_CAP = 50;
const IG_URL_PATTERN = "https://www.instagram.com/*";

const selftest = new URLSearchParams(location.search).get("selftest");

let state = { data: null, tabId: null };

function selftestTitle(payload) {
  if (!selftest) return;
  try {
    document.title = "IGTEST " + JSON.stringify(payload).slice(0, 600);
  } catch (e) {}
}

/**
 * When the manifest changed but the extension hasn't been reloaded yet,
 * `chrome.scripting` is unavailable. Reload once automatically, and fall back
 * to an actionable message if that doesn't take effect.
 */
async function ensureReady() {
  if (typeof chrome !== "undefined" && chrome.scripting && chrome.sidePanel) return true;
  try {
    const stored = await chrome.storage.local.get("lastReloadAt");
    const last = (stored && stored.lastReloadAt) || 0;
    if (Date.now() - last > 10000) {
      await chrome.storage.local.set({ lastReloadAt: Date.now() });
      chrome.runtime.reload();
      return false;
    }
  } catch (e) {}
  const message = "Extension update pending — open chrome://extensions, click Reload on Instagram Tools, then reopen this popup.";
  setStatus(message);
  selftestTitle({ ok: false, error: message });
  return false;
}

function byId(id) {
  return document.getElementById(id);
}

function setStatus(text) {
  const el = byId("status");
  if (el) el.textContent = text;
}

function setUnfollowStatus(text) {
  const el = byId("unfollowStatus");
  if (el) el.textContent = text;
}

function isInstagramUrl(url) {
  return typeof url === "string" && url.startsWith("https://www.instagram.com/");
}

async function findInstagramTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && isInstagramUrl(active.url)) return active;

  const igTabs = await chrome.tabs.query({ url: IG_URL_PATTERN });
  if (!igTabs.length) return null;

  const visible = igTabs.find((t) => t.active);
  return visible || igTabs[0];
}

async function runInPage(tabId, func, args) {
  const results = await chrome.scripting.executeScript({
    target: { tabId: tabId },
    world: "MAIN",
    func: func,
    args: args || [],
  });
  const first = results && results[0];
  return first ? first.result : undefined;
}

/**
 * Runs in the page's main world. Reads the logged-in user's following and
 * followers lists and computes accounts that don't follow back.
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
        method: "GET",
        headers: { "x-ig-app-id": APP_ID },
        credentials: "include",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    if (!res.ok) throw new Error(`Instagram ${kind} request failed (HTTP ${res.status}).`);

    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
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
        users.push({ id, username: user.username || id, fullName: user.full_name || "" });
      }
      const next = json.next_max_id;
      if (!json.has_more || !next) break;
      maxId = next;
      await sleep(300);
    }
    return users;
  };

  const following = await fetchAll("following");
  const followers = await fetchAll("followers");

  const followerIds = new Set(followers.map((user) => user.id));
  const nonFollowers = following.filter((user) => !followerIds.has(user.id));

  let username = null;
  try {
    const img = document.querySelector('img[alt$="profile picture"]');
    const link = img && img.closest('a[href]');
    if (link) username = (link.getAttribute("href") || "").split("/").filter(Boolean)[0] || null;
  } catch (e) {}

  return {
    userId,
    username,
    followers,
    following,
    nonFollowers,
    mutualCount: following.length - nonFollowers.length,
  };
}

/**
 * Runs in the page's main world. Sends the exact unfollow request the
 * Instagram web app sends for each account id (hard-capped by the caller).
 */
async function pageUnfollow(userIds) {
  const APP_ID = "936619743392459";
  const TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const actionToken = window.fb_dtsg;
  if (!actionToken) {
    throw new Error("Could not read Instagram's action token. Reload the Instagram tab and try again.");
  }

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
      const res = await fetch(`/api/v1/friendships/destroy/${encodeURIComponent(id)}/`, {
        method: "POST",
        headers: headers,
        body: body,
        credentials: "include",
        signal: controller.signal,
      });
      const text = await res.text();

      let json = null;
      try {
        json = JSON.parse(text);
      } catch (e) {}

      const status = json && json.friendship_status;
      if (res.ok && status && status.following === false) {
        results.push({ userId: id, ok: true });
      } else if (!json) {
        results.push({ userId: id, ok: false, error: "Instagram returned a non-JSON response" });
      } else {
        results.push({ userId: id, ok: false, error: "Instagram did not confirm the unfollow" });
      }
    } catch (e) {
      results.push({ userId: id, ok: false, error: String((e && e.message) || e) });
    } finally {
      clearTimeout(timer);
    }

    if (i < userIds.length - 1) await sleep(1200 + Math.floor(Math.random() * 800));
  }

  return {
    attempted: userIds.length,
    succeeded: results.filter((r) => r.ok).length,
    results: results,
  };
}

function render(data) {
  state.data = data;

  byId("countFollowers").textContent = (data.followers || []).length;
  byId("countFollowing").textContent = (data.following || []).length;
  byId("countMutual").textContent = data.mutualCount || 0;
  byId("countNonFollowers").textContent = (data.nonFollowers || []).length;

  const heading = byId("listHelp");
  if (heading) {
    heading.textContent = data.username
      ? `Accounts @${data.username} follows that don't follow back.`
      : "Accounts you follow that have not followed back.";
  }

  const list = byId("list");
  list.innerHTML = "";
  const nonFollowers = data.nonFollowers || [];
  for (const user of nonFollowers) {
    const li = document.createElement("li");

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "nonFollowerCheck";
    cb.dataset.userId = user.id;
    cb.setAttribute("aria-label", "Select " + (user.username || user.id));
    li.appendChild(cb);

    const link = document.createElement("a");
    link.className = "profileLink";
    link.href = "https://www.instagram.com/" + encodeURIComponent(user.username || user.id) + "/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = user.username || user.id;
    li.appendChild(link);

    list.appendChild(li);
  }

  const toggleAll = byId("toggleAll");
  if (toggleAll) {
    toggleAll.checked = false;
    toggleAll.onchange = () => {
      document.querySelectorAll(".nonFollowerCheck").forEach((cb) => {
        cb.checked = toggleAll.checked;
      });
    };
  }

  const btn = byId("unfollowBtn");
  if (btn) {
    btn.disabled = !nonFollowers.length;
    btn.onclick = async () => {
      const toggle = byId("toggleAll");
      let ids = [];
      document.querySelectorAll(".nonFollowerCheck").forEach((cb) => {
        if (cb.checked) ids.push(cb.dataset.userId);
      });
      if (toggle && toggle.checked) {
        ids = nonFollowers.map((user) => user.id).filter(Boolean);
      }
      ids = ids.filter(Boolean);
      if (!ids.length) {
        setUnfollowStatus("Select at least one account first.");
        return;
      }

      const capped = ids.slice(0, HARD_CAP);
      const skipped = ids.length - capped.length;

      btn.disabled = true;
      setUnfollowStatus(`Unfollowing ${capped.length} account(s)… this can take a while.`);
      try {
        const result = await runInPage(state.tabId, pageUnfollow, [capped]);
        const succeeded = (result && result.succeeded) || 0;
        const attempted = (result && result.attempted) || capped.length;
        const failed = attempted - succeeded;
        let message = `Unfollowed ${succeeded} of ${attempted}.`;
        if (failed > 0) message += ` ${failed} failed.`;
        if (skipped > 0) message += ` ${skipped} skipped (hard cap of ${HARD_CAP}).`;
        setUnfollowStatus(message);

        const fresh = await runInPage(state.tabId, pageGetLists, []);
        render(fresh);
        setUnfollowStatus(message);
        selftestTitle({
          ok: true,
          action: "unfollow",
          attempted: attempted,
          succeeded: succeeded,
          failed: failed,
          skipped: skipped,
          following: (fresh.following || []).length,
          nonFollowers: (fresh.nonFollowers || []).length,
        });
      } catch (e) {
        const message = String((e && e.message) || e);
        setUnfollowStatus("Unfollow failed: " + message);
        selftestTitle({ ok: false, action: "unfollow", error: message });
        btn.disabled = false;
      }
    };
  }
}

async function loadLists() {
  setStatus("Loading…");
  setUnfollowStatus("");
  try {
    const tab = await findInstagramTab();
    if (!tab || !tab.id) {
      const message = "Open an instagram.com tab while logged in, then reopen this popup.";
      setStatus(message);
      selftestTitle({ ok: false, error: message });
      return;
    }
    state.tabId = tab.id;
    const data = await runInPage(tab.id, pageGetLists, []);
    if (!data) throw new Error("Instagram did not return any data.");
    setStatus("");
    render(data);
    if (!data.following.length) {
      setStatus("This account isn't following anyone yet.");
    }
    selftestTitle({
      ok: true,
      username: data.username,
      followers: (data.followers || []).length,
      following: (data.following || []).length,
      mutual: data.mutualCount,
      nonFollowers: (data.nonFollowers || []).length,
      sample: (data.nonFollowers || []).slice(0, 5).map((u) => u.username),
    });
  } catch (e) {
    const message = String((e && e.message) || e);
    setStatus("Error: " + message);
    selftestTitle({ ok: false, error: message });
  }
}

async function init() {
  const refreshBtn = byId("refreshBtn");
  if (refreshBtn) refreshBtn.onclick = loadLists;
  if (!(await ensureReady())) return;
  loadLists();
}

init();
