'use strict';

// Open side panel when extension icon is clicked
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

// Keyboard shortcut: Alt+Shift+S
chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'take-screenshot') {
    await captureAndOpenEditor();
  }
});

// Messages from side panel
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'START_SCREENSHOT') {
    captureAndOpenEditor()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});

async function captureAndOpenEditor() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('No active tab');

  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });

  // Store screenshot for the editor tab to pick up
  await chrome.storage.session.set({ pendingScreenshot: dataUrl });

  await chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });
}
