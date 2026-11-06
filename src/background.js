/**
 * Instagram Tools — background service worker.
 *
 * Makes the toolbar icon open the extension UI in Chrome's side panel instead
 * of a popup. The panel stays mounted while the user opens profiles in new
 * tabs, so the fetched follow graph is not lost or re-fetched.
 */

function enableSidePanelOnActionClick() {
  if (!chrome.sidePanel || !chrome.sidePanel.setPanelBehavior) return;
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

enableSidePanelOnActionClick();

chrome.runtime.onInstalled.addListener(enableSidePanelOnActionClick);
chrome.runtime.onStartup.addListener(enableSidePanelOnActionClick);
