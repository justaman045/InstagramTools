/**
 * Instagram Tools — background service worker.
 *
 * - Makes the toolbar icon open the extension UI in Chrome's side panel.
 * - Handles chrome.alarms for scheduled actions and daily snapshots.
 *
 * The page-world helpers are SHARED with the side panel via importScripts so
 * both contexts speak exactly the same contract (see src/page-world.js).
 * Every helper injected here must be self-contained — see the rule at the top
 * of page-world.js and the static enforcement test in tests/page.test.js.
 */

importScripts("page-world.js");

const IG_URL_PATTERN = "https://www.instagram.com/*";
const ALARM_SNAPSHOT = "ig-snapshot";
const ALARM_SCHEDULED = "ig-scheduled";
const DEFAULT_HARD_CAP = 50;
const MAX_FAILURES = 3;
const META_CHECK_LIMIT = 25;

/* ------------------------------------------------------------------ */
/* Side panel behaviour                                                */
/* ------------------------------------------------------------------ */

function enableSidePanelOnActionClick() {
  if (!chrome.sidePanel || !chrome.sidePanel.setPanelBehavior) return;
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

enableSidePanelOnActionClick();
chrome.runtime.onInstalled.addListener(enableSidePanelOnActionClick);
chrome.runtime.onStartup.addListener(enableSidePanelOnActionClick);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

async function findInstagramTab() {
  const tabs = await chrome.tabs.query({ url: IG_URL_PATTERN });
  if (!tabs.length) return null;
  const active = tabs.find((t) => t.active);
  return active || tabs[0];
}

async function readSettings() {
  const stored = await chrome.storage.local.get(["settings", "whitelist", "blocklist"]);
  const s = stored.settings || {};
  return {
    hardCap: Math.max(1, Math.min(100, parseInt(s.hardCap, 10) || DEFAULT_HARD_CAP)),
    delayMs: Math.max(500, Math.min(5000, parseInt(s.delayMs, 10) || 1200)),
    inactiveDays: Math.max(1, parseInt(s.inactiveDays, 10) || 180),
    schedule: s.schedule || { enabled: false, action: "unfollow-non-followers", when: null, days: [0, 1, 2, 3, 4, 5, 6] },
    whitelist: stored.whitelist || [],
    blocklist: stored.blocklist || [],
  };
}

function delayOptions(settings) {
  return {
    delayMin: settings.delayMs,
    delayMax: Math.round(settings.delayMs * 1.4),
    maxFailures: MAX_FAILURES,
  };
}

/**
 * Apply whitelist + blocklist, then the hard cap. Whitelist first so a
 * protected account never consumes cap budget.
 */
function selectTargets(ids, settings) {
  const wl = new Set(settings.whitelist);
  const bl = new Set(settings.blocklist);
  const protectedCount = ids.filter((id) => wl.has(id)).length;
  const blockedCount = ids.filter((id) => bl.has(id)).length;
  const eligible = ids.filter((id) => !wl.has(id) && !bl.has(id));
  const capped = eligible.slice(0, settings.hardCap);
  return { ids: capped, protectedCount, blockedCount, skippedByCap: eligible.length - capped.length };
}

async function recordScheduledResult(result) {
  const key = "lastScheduledResult";
  const stored = await chrome.storage.local.get(key);
  const prev = stored[key] || [];
  prev.unshift({ at: Date.now(), ...result });
  prev.splice(20);
  await chrome.storage.local.set({ [key]: prev });
  return prev;
}

async function recordRun(run) {
  const stored = await chrome.storage.local.get("runs");
  const runs = stored.runs || [];
  runs.unshift(run);
  runs.splice(20);
  await chrome.storage.local.set({ runs });
}

async function notify(title, message) {
  try {
    await chrome.notifications.create("ig-scheduled", {
      type: "basic",
      iconUrl: "icons/icon48.png",
      title: title,
      message: message,
    });
  } catch (e) { /* notifications are best-effort */ }
}

/* ------------------------------------------------------------------ */
/* Snapshot                                                            */
/* ------------------------------------------------------------------ */

async function recordSnapshot() {
  const tab = await findInstagramTab();
  if (!tab || !tab.id) return null;
  const raw = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: "MAIN", func: pageGetSnapshot,
  });
  const snap = raw && raw[0] ? raw[0].result : null;
  if (!snap) return null;

  const today = new Date().toISOString().slice(0, 10);
  const stored = await chrome.storage.local.get(["snapshots", "idSnapshots"]);
  const snapshots = stored.snapshots || {};
  const idSnapshots = stored.idSnapshots || {};

  snapshots[today] = { followers: snap.followers.length, following: snap.following.length, at: Date.now() };
  const countKeys = Object.keys(snapshots).sort().slice(-90);
  const cappedCounts = {};
  for (const k of countKeys) cappedCounts[k] = snapshots[k];

  idSnapshots[today] = snap.followers.join(",");
  const idKeys = Object.keys(idSnapshots).sort().slice(-30);
  const cappedIds = {};
  for (const k of idKeys) cappedIds[k] = idSnapshots[k];

  await chrome.storage.local.set({ snapshots: cappedCounts, idSnapshots: cappedIds });
  return { date: today, followers: snap.followers.length, following: snap.following.length };
}

async function runSnapshotAlarm() {
  try {
    await recordSnapshot();
  } catch (e) {
    console.error("Instagram Tools snapshot error:", e);
  }
}

/* ------------------------------------------------------------------ */
/* Scheduled actions                                                   */
/* ------------------------------------------------------------------ */

async function collectInactiveIds(following, settings, tabId) {
  const cutoff = Date.now() - settings.inactiveDays * 86400000;
  const inactive = [];
  const limit = Math.min(following.length, META_CHECK_LIMIT);
  for (let i = 0; i < limit; i++) {
    const u = following[i];
    let meta = null;
    try {
      const raw = await chrome.scripting.executeScript({
        target: { tabId }, world: "MAIN", func: pageGetProfileMeta, args: [u.id],
      });
      meta = raw && raw[0] ? raw[0].result : null;
    } catch (e) {
      continue;
    }
    if (!meta) continue;
    const last = meta.lastPostAt ? meta.lastPostAt * 1000 : 0;
    if (!meta.postCount || last < cutoff) inactive.push(u.id);
    await new Promise((r) => setTimeout(r, 600));
  }
  return inactive;
}

async function collectMutualCleanupIds(data, settings, tabId) {
  const cutoff = Date.now() - settings.inactiveDays * 86400000;
  const stale = [];
  const limit = Math.min(data.mutuals.length, META_CHECK_LIMIT);
  for (let i = 0; i < limit; i++) {
    const u = data.mutuals[i];
    let meta = null;
    try {
      const raw = await chrome.scripting.executeScript({
        target: { tabId }, world: "MAIN", func: pageGetProfileMeta, args: [u.id],
      });
      meta = raw && raw[0] ? raw[0].result : null;
    } catch (e) {
      continue;
    }
    if (!meta) continue;
    const last = meta.lastPostAt ? meta.lastPostAt * 1000 : 0;
    if (!meta.postCount || last < cutoff) stale.push(u.id);
    await new Promise((r) => setTimeout(r, 600));
  }
  return stale;
}

async function runScheduledAction(options) {
  const opts = options || {};
  const settings = await readSettings();
  const action = opts.action || settings.schedule.action;
  const tab = await findInstagramTab();
  if (!tab || !tab.id) {
    return { ok: false, action, message: "No Instagram tab open — skipped." };
  }
  const tabId = tab.id;

  if (action === "snapshot-only") {
    const snap = await recordSnapshot();
    return snap
      ? { ok: true, action, message: `Snapshot recorded (${snap.followers} followers).` }
      : { ok: false, action, message: "Snapshot failed." };
  }

  const raw = await chrome.scripting.executeScript({
    target: { tabId }, world: "MAIN", func: pageGetLists,
  });
  const data = raw && raw[0] ? raw[0].result : null;
  if (!data) return { ok: false, action, message: "Could not read the follow graph." };

  let candidates = [];
  if (action === "unfollow-non-followers") {
    candidates = (data.nonFollowers || []).map((u) => u.id);
  } else if (action === "follow-back") {
    const followingIds = new Set((data.following || []).map((u) => u.id));
    candidates = (data.followers || []).filter((u) => !followingIds.has(u.id)).map((u) => u.id);
  } else if (action === "unfollow-inactive") {
    candidates = await collectInactiveIds(data.following || [], settings, tabId);
  } else if (action === "mutual-cleanup") {
    candidates = await collectMutualCleanupIds(data, settings, tabId);
  } else {
    return { ok: false, action, message: `Unknown scheduled action "${action}".` };
  }

  const selection = selectTargets(candidates, settings);
  if (!selection.ids.length) {
    return {
      ok: true,
      action,
      attempted: 0,
      succeeded: 0,
      failed: 0,
      skipped: selection.skippedByCap,
      message: "Nothing to do.",
    };
  }

  const kind = action === "follow-back" ? "follow" : "unfollow";
  const resultRaw = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: kind === "follow" ? pageFollow : pageUnfollow,
    args: [selection.ids, delayOptions(settings)],
  });
  const result = resultRaw && resultRaw[0] ? resultRaw[0].result : null;
  if (!result) return { ok: false, action, message: "The mutation returned no result." };

  const succeededIds = (result.results || []).filter((r) => r.ok).map((r) => r.userId);
  const failedIds = (result.results || []).filter((r) => !r.ok).map((r) => r.userId);

  if (kind === "unfollow" && succeededIds.length) {
    const usernames = {};
    for (const u of (data.following || []).concat(data.followers || [])) {
      if (succeededIds.includes(u.id)) usernames[u.id] = u.username;
    }
    await recordRun({
      id: "sched-" + Date.now(),
      action: "unfollow",
      label: "Scheduled: " + action,
      at: Date.now(),
      ids: selection.ids,
      usernames,
      succeededIds,
      failedIds,
      aborted: !!result.aborted,
      abortedReason: result.abortedReason || null,
    });
  }

  let message = `${result.succeeded} of ${result.attempted} succeeded`;
  if (result.failed) message += `, ${result.failed} failed`;
  if (selection.skippedByCap) message += `, ${selection.skippedByCap} skipped (cap ${settings.hardCap})`;
  if (result.aborted) message += ` — stopped: ${result.abortedReason || "aborted"}`;

  return {
    ok: result.succeeded > 0,
    action,
    attempted: result.attempted,
    succeeded: result.succeeded,
    failed: result.failed,
    skipped: selection.skippedByCap,
    aborted: !!result.aborted,
    message,
  };
}

async function runScheduledAlarm() {
  const settings = await readSettings();
  const schedule = settings.schedule || {};
  if (!schedule.enabled) return;
  const days = schedule.days || [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(new Date().getDay())) return;

  try {
    const result = await runScheduledAction({ action: schedule.action });
    await recordScheduledResult(result);
    await notify("Instagram Tools — scheduled action", `${result.action}: ${result.message}`);
  } catch (e) {
    console.error("Instagram Tools scheduled action error:", e);
    const failure = { ok: false, action: schedule.action, message: String((e && e.message) || e) };
    await recordScheduledResult(failure);
    await notify("Instagram Tools — scheduled action", `${failure.action}: ${failure.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* Alarm registration                                                  */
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

/**
 * Alarms can be lost when the worker is torn down, so make sure they exist
 * whenever the service worker starts.
 */
async function ensureAlarms() {
  const settings = await readSettings();
  const schedule = settings.schedule || {};
  if (schedule.enabled && schedule.when) {
    const [hh, mm] = String(schedule.when).split(":").map(Number);
    const now = new Date();
    const runAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    if (runAt <= now) runAt.setDate(runAt.getDate() + 1);
    try { await chrome.alarms.create(ALARM_SCHEDULED, { when: runAt.getTime(), periodInMinutes: 1440 }); } catch (e) { /* ignore */ }
  }
  try { await chrome.alarms.create(ALARM_SNAPSHOT, { delayInMinutes: 1, periodInMinutes: 1440 }); } catch (e) { /* ignore */ }
}

chrome.runtime.onInstalled.addListener(() => { ensureAlarms(); });
chrome.runtime.onStartup.addListener(() => { ensureAlarms(); });
ensureAlarms();

/* ------------------------------------------------------------------ */
/* Messages from the panel                                             */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "ig-run-scheduled-now") return false;
  runScheduledAction({ action: message.action })
    .then(async (result) => {
      await recordScheduledResult(result);
      await notify("Instagram Tools — scheduled action", `${result.action}: ${result.message}`);
      sendResponse(result);
    })
    .catch((e) => sendResponse({ ok: false, message: String((e && e.message) || e) }));
  return true; // async response
});
