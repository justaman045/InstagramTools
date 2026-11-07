/**
 * Instagram Tools — background service worker.
 *
 * - Makes the toolbar icon open the extension UI in Chrome's side panel.
 * - Handles chrome.alarms for scheduled actions (growth snapshots, scheduled
 *   follow/unfollow). Alarms run a small read-only or mutation script in the
 *   active Instagram tab and write results to storage.
 */

const IG_URL_PATTERN = "https://www.instagram.com/*";

function enableSidePanelOnActionClick() {
  if (!chrome.sidePanel || !chrome.sidePanel.setPanelBehavior) return;
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

enableSidePanelOnActionClick();
chrome.runtime.onInstalled.addListener(enableSidePanelOnActionClick);
chrome.runtime.onStartup.addListener(enableSidePanelOnActionClick);

/* ------------------------------------------------------------------ */
/* Alarm registry                                                     */
/* ------------------------------------------------------------------ */

const ALARM_SNAPSHOT = "ig-snapshot";   // daily follower/following snapshot
const ALARM_SCHEDULED = "ig-scheduled"; // user-scheduled action

async function findInstagramTab() {
  const tabs = await chrome.tabs.query({ url: IG_URL_PATTERN });
  if (!tabs.length) return null;
  const active = tabs.find((t) => t.active);
  return active || tabs[0];
}

/* Run a tiny read-only script that returns follower/following counts. */
async function getCountsViaPage(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: async () => {
      const cookie = (name) => {
        const m = document.cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
        return m ? decodeURIComponent(m[1]) : null;
      };
      const userId = cookie("ds_user_id");
      if (!userId) return null;
      const APP_ID = "936619743392459";
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const fetchPage = async (kind, maxId) => {
        const params = new URLSearchParams({ count: "50" });
        if (maxId) params.set("max_id", maxId);
        const res = await fetch(`/api/v1/friendships/${userId}/${kind}/?${params}`, {
          headers: { "x-ig-app-id": APP_ID }, credentials: "include",
        });
        return res.json();
      };
      const fetchAll = async (kind) => {
        const users = []; let maxId = null;
        for (let p = 0; p < 5; p++) {
          const j = await fetchPage(kind, maxId);
          for (const u of j.users || []) users.push(String(u.pk || u.id));
          if (!j.has_more || !j.next_max_id) break;
          maxId = j.next_max_id;
          await sleep(250);
        }
        return users;
      };
      const [followers, following] = await Promise.all([fetchAll("followers"), fetchAll("following")]);
      return { followers: followers.length, following: following.length };
    },
  });
  const first = results && results[0];
  return first ? first.result : null;
}

/* ------------------------------------------------------------------ */
/* Alarm handler                                                      */
/* ------------------------------------------------------------------ */

chrome.alarms.onAlarm.addListener(async (alarm) => {
  try {
    if (alarm.name === ALARM_SNAPSHOT) {
      await runSnapshotAlarm();
    } else if (alarm.name === ALARM_SCHEDULED) {
      await runScheduledAlarm();
    }
  } catch (e) {
    console.error("Instagram Tools alarm error:", e);
  }
});

async function runSnapshotAlarm() {
  const tab = await findInstagramTab();
  if (!tab || !tab.id) return; // no IG tab — skip, reschedule next day
  const counts = await getCountsViaPage(tab.id);
  if (!counts) return;
  const today = new Date().toISOString().slice(0, 10);
  const stored = await chrome.storage.local.get("snapshots");
  const snapshots = stored.snapshots || {};
  snapshots[today] = { followers: counts.followers, following: counts.following, at: Date.now() };
  // cap to last 90 days
  const keys = Object.keys(snapshots).sort().slice(-90);
  const capped = {};
  for (const k of keys) capped[k] = snapshots[k];
  await chrome.storage.local.set({ snapshots: capped });
}

async function runScheduledAlarm() {
  const stored = await chrome.storage.local.get("settings");
  const settings = stored.settings || {};
  const schedule = settings.schedule || {};
  if (!schedule.enabled) return;
  const tab = await findInstagramTab();
  if (!tab || !tab.id) return;
  const action = schedule.action; // "unfollow-non-followers" | "follow-back"
  let result = { ok: false, message: "no action" };
  if (action === "unfollow-non-followers") {
    const data = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: "MAIN", func: pageGetLists,
    });
    const d = data[0].result;
    const cap = Math.min((settings.hardCap || 50), 100);
    const whitelist = new Set((stored.whitelist || []));
    const ids = (d.nonFollowers || [])
      .filter((u) => !whitelist.has(u.id))
      .slice(0, cap)
      .map((u) => u.id);
    if (ids.length) {
      result = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: "MAIN", func: pageUnfollow, args: [ids],
      });
    } else {
      result = { ok: true, message: "no non-followers" };
    }
  } else if (action === "follow-back") {
    const data = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: "MAIN", func: pageGetLists,
    });
    const d = data[0].result;
    const followingIds = new Set((d.following || []).map((u) => u.id));
    const toFollow = (d.followers || []).filter((u) => !followingIds.has(u.id));
    const cap = Math.min((settings.hardCap || 50), 100);
    const ids = toFollow.slice(0, cap).map((u) => u.id);
    if (ids.length) {
      result = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: "MAIN", func: pageFollowMany, args: [ids],
      });
    } else {
      result = { ok: true, message: "no one to follow back" };
    }
  }
  // write result summary to storage
  const key = "lastScheduledResult";
  const prev = (await chrome.storage.local.get(key))[key] || [];
  prev.unshift({ at: Date.now(), action, ...result });
  prev.splice(20);
  await chrome.storage.local.set({ [key]: prev });
  try {
    chrome.notifications.create("ig-scheduled", {
      type: "basic",
      iconUrl: "icons/icon48.png",
      title: "Instagram Tools — scheduled action",
      message: `${action}: ${result.message || (result.succeeded !== undefined ? result.succeeded + " ok" : "")}`,
    });
  } catch (e) {}
}

/* ------------------------------------------------------------------ */
/* Page-world mutation helpers (background can't read window.fb_dtsg   */
/* directly, so these run in the page MAIN world.)                    */
/* ------------------------------------------------------------------ */

function pageFollowMany(userIds) {
  const APP_ID = "936619743392459";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return (async () => {
    const actionToken = window.fb_dtsg;
    if (!actionToken) return { error: "no fb_dtsg" };
    const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    if (!csrf) return { error: "no csrf" };
    const headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-CSRFToken": decodeURIComponent(csrf[1]),
      "X-IG-App-ID": APP_ID,
      "X-ASBD-ID": "359341",
      "X-Requested-With": "XMLHttpRequest",
    };
    const results = [];
    for (let i = 0; i < userIds.length; i++) {
      const id = String(userIds[i]);
      try {
        const body = new URLSearchParams({ user_id: id, fb_dtsg: actionToken }).toString();
        const res = await fetch(`/api/v1/friendships/create/${encodeURIComponent(id)}/`, {
          method: "POST", headers, body, credentials: "include",
        });
        const text = await res.text(); let j = null;
        try { j = JSON.parse(text); } catch (e) {}
        const st = j && j.friendship_status;
        results.push({ userId: id, ok: !!(res.ok && st && st.following === true) });
      } catch (e) {
        results.push({ userId: id, ok: false, error: String(e) });
      }
      if (i < userIds.length - 1) await sleep(1200 + Math.floor(Math.random() * 800));
    }
    return { attempted: userIds.length, succeeded: results.filter(r => r.ok).length, results };
  })();
}

/* Expose pageGetLists & pageUnfollow for use by alarm handler via
   executeScript func reference — they are defined in popup.js but the
   background can reference its own copies. We duplicate minimal versions
   here so the service worker is self-contained. */
async function pageGetLists() {
  const APP_ID = "936619743392459";
  const cookie = (name) => {
    const m = document.cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
    return m ? decodeURIComponent(m[1]) : null;
  };
  const userId = cookie("ds_user_id");
  if (!userId) throw new Error("Not logged in");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fetchPage = async (kind, maxId) => {
    const params = new URLSearchParams({ count: "50" });
    if (maxId) params.set("max_id", maxId);
    const res = await fetch(`/api/v1/friendships/${userId}/${kind}/?${params}`, {
      headers: { "x-ig-app-id": APP_ID }, credentials: "include",
    });
    return res.json();
  };
  const fetchAll = async (kind) => {
    const users = []; let maxId = null;
    for (let p = 0; p < 100; p++) {
      const j = await fetchPage(kind, maxId);
      for (const u of j.users || []) {
        const id = String(u.pk || u.id); if (!id) continue;
        users.push({ id, username: u.username || id, fullName: u.full_name || "", isPrivate: !!u.is_private, pic: u.profile_pic_url || "" });
      }
      if (!j.has_more || !j.next_max_id) break;
      maxId = j.next_max_id; await sleep(300);
    }
    return users;
  };
  const [following, followers] = await Promise.all([fetchAll("following"), fetchAll("followers")]);
  const followerIds = new Set(followers.map(u => u.id));
  return { userId, followers, following, nonFollowers: following.filter(u => !followerIds.has(u.id)), mutualCount: following.length - (following.filter(u => !followerIds.has(u.id))).length };
}

function pageUnfollow(userIds) {
  const APP_ID = "936619743392459";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return (async () => {
    const actionToken = window.fb_dtsg;
    if (!actionToken) return { error: "no fb_dtsg" };
    const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    if (!csrf) return { error: "no csrf" };
    const headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-CSRFToken": decodeURIComponent(csrf[1]),
      "X-IG-App-ID": APP_ID,
      "X-ASBD-ID": "359341",
      "X-Requested-With": "XMLHttpRequest",
    };
    const results = [];
    for (let i = 0; i < userIds.length; i++) {
      const id = String(userIds[i]);
      try {
        const body = new URLSearchParams({ user_id: id, fb_dtsg: actionToken }).toString();
        const res = await fetch(`/api/v1/friendships/destroy/${encodeURIComponent(id)}/`, {
          method: "POST", headers, body, credentials: "include",
        });
        const text = await res.text(); let j = null;
        try { j = JSON.parse(text); } catch (e) {}
        const st = j && j.friendship_status;
        results.push({ userId: id, ok: !!(res.ok && st && st.following === false) });
      } catch (e) {
        results.push({ userId: id, ok: false, error: String(e) });
      }
      if (i < userIds.length - 1) await sleep(1200 + Math.floor(Math.random() * 800));
    }
    return { attempted: userIds.length, succeeded: results.filter(r => r.ok).length, results };
  })();
}
