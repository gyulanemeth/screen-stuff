'use strict';

// Guard: only initialise once even if script is re-injected
if (!window.__screenshotHelperInit) {
  window.__screenshotHelperInit = true;

  let highlightEnabled = false;
  let highlightedEl = null;

  function onMouseOver(e) {
    if (!highlightEnabled) return;
    if (highlightedEl && highlightedEl !== e.target) {
      highlightedEl.style.outline = '';
      highlightedEl.style.outlineOffset = '';
    }
    highlightedEl = e.target;
    highlightedEl.style.outline = '2px solid red';
    highlightedEl.style.outlineOffset = '-2px';
  }

  function onMouseOut(e) {
    if (!highlightEnabled) return;
    if (e.target === highlightedEl) {
      highlightedEl.style.outline = '';
      highlightedEl.style.outlineOffset = '';
      highlightedEl = null;
    }
  }

  function setHighlight(enabled) {
    highlightEnabled = enabled;
    if (!enabled) {
      // Remove outline from any element that may have been highlighted,
      // regardless of whether highlightedEl tracked it correctly.
      document.querySelectorAll('[style*="2px solid red"]').forEach((el) => {
        el.style.outline = '';
        el.style.outlineOffset = '';
      });
      highlightedEl = null;
    }
  }

  document.addEventListener('mouseover', onMouseOver, true);
  document.addEventListener('mouseout', onMouseOut, true);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'SET_HIGHLIGHT') {
      setHighlight(msg.enabled);
      sendResponse({ ok: true });
    }
  });
}
