chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// "Fix it" was clicked on a page: open the panel and hand it the file.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type !== 'fix' || !sender.tab) return;
  // open() must be called straight away, while the click still counts as a user gesture
  chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => {});
  chrome.storage.session.set({ pendingFix: { ...message, tabId: sender.tab.id, windowId: sender.tab.windowId } });
});
