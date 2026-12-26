// Clicking the toolbar icon does two jobs: it opens the panel, and it gives the
// extension permission to read that one tab ("activeTab"). We listen for the click
// ourselves because Chrome's automatic open-on-click option skips the second job.
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});
