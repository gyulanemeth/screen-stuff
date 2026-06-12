'use strict';

// ── Elements ──────────────────────────────────────────────────────────────
const folderBtn       = document.getElementById('folderBtn');
const folderNameEl    = document.getElementById('folderName');
const highlightToggle = document.getElementById('highlightToggle');
const tabMd           = document.getElementById('tabMd');
const tabPreview      = document.getElementById('tabPreview');
const refreshBtn      = document.getElementById('refreshBtn');
const mdView          = document.getElementById('mdView');
const htmlView        = document.getElementById('htmlView');
const previewStatus   = document.getElementById('previewStatus');

// ── Helpers ───────────────────────────────────────────────────────────────
function setPreviewStatus(text, type = '') {
  previewStatus.textContent = text;
  previewStatus.className = 'status' + (type ? ' ' + type : '');
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch { /* already injected */ }
}

// ── Project folder ────────────────────────────────────────────────────────
async function refreshFolderDisplay() {
  const handle = await getProjectFolder();
  if (handle) {
    folderNameEl.textContent = handle.name;
    folderNameEl.className = 'folder-name set';
    folderBtn.textContent = 'Change…';
    loadPreview();
  } else {
    folderNameEl.textContent = 'No folder selected';
    folderNameEl.className = 'folder-name';
    folderBtn.textContent = 'Choose…';
  }
}

folderBtn.addEventListener('click', async () => {
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await setProjectFolder(handle);
    await refreshFolderDisplay();
  } catch (err) {
    if (err.name !== 'AbortError') console.error('Folder picker error:', err);
  }
});

refreshFolderDisplay();

// ── Highlight mode ────────────────────────────────────────────────────────
highlightToggle.addEventListener('change', async () => {
  const enabled = highlightToggle.checked;
  const tabId = await getActiveTabId();
  if (!tabId) return;
  await ensureContentScript(tabId);
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'SET_HIGHLIGHT', enabled });
  } catch (err) {
    console.warn('sendMessage failed:', err.message);
  }
});

// ── Notes preview ─────────────────────────────────────────────────────────
let currentTab = 'md';   // 'md' | 'preview'
let previewBlobUrls = [];

function revokeBlobs() {
  previewBlobUrls.forEach(URL.revokeObjectURL);
  previewBlobUrls = [];
}

function escHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

async function getFileBlobUrl(dirHandle, filename) {
  try {
    const fh   = await dirHandle.getFileHandle(filename.trim());
    const file = await fh.getFile();
    const url  = URL.createObjectURL(file);
    previewBlobUrls.push(url);
    return url;
  } catch { return null; }
}

// Minimal markdown → HTML renderer
async function renderMarkdown(md, dirHandle) {
  const lines = md.split('\n');
  let html = '';
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trim();
    i++;

    if (line.startsWith('### ')) {
      html += `<h3>${escHtml(line.slice(4))}</h3>`;
    } else if (line.startsWith('## ')) {
      html += `<h2>${escHtml(line.slice(3))}</h2>`;
    } else if (line.startsWith('# ')) {
      html += `<h1>${escHtml(line.slice(2))}</h1>`;
    } else if (line === '---') {
      html += '<hr>';
    } else if (line === '') {
      // skip blank lines
    } else {
      // Try image: ![alt](src)
      const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgMatch) {
        const [, alt, src] = imgMatch;
        const url = dirHandle ? await getFileBlobUrl(dirHandle, src) : null;
        html += `<img src="${url || escHtml(src)}" alt="${escHtml(alt)}">`;
        continue;
      }

      // Try audio: *Audio: [name](src)*
      const audioMatch = line.match(/^\*Audio:\s*\[([^\]]+)\]\(([^)]+)\)\*$/);
      if (audioMatch) {
        const [, , src] = audioMatch;
        const url = dirHandle ? await getFileBlobUrl(dirHandle, src) : null;
        if (url) {
          html += `<audio controls src="${url}"></audio>`;
        } else {
          html += `<p><em>Audio: ${escHtml(src)}</em></p>`;
        }
        continue;
      }

      // Inline formatting
      let formatted = escHtml(line);
      formatted = formatted.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      formatted = formatted.replace(/\*(.+?)\*/g, '<em>$1</em>');
      formatted = formatted.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
      html += `<p>${formatted}</p>`;
    }
  }

  return html;
}

async function loadPreview() {
  revokeBlobs();
  setPreviewStatus('');

  const handle = await getProjectFolder();
  if (!handle) {
    mdView.innerHTML = '<em class="placeholder">No project folder selected.</em>';
    htmlView.innerHTML = '';
    return;
  }

  // Verify read permission
  let perm = await handle.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') {
    perm = await handle.requestPermission({ mode: 'readwrite' });
  }
  if (perm !== 'granted') {
    setPreviewStatus('Permission denied for folder.', 'err');
    return;
  }

  const md = await readProjectNotes(handle);

  if (!md) {
    mdView.innerHTML = '<em class="placeholder">notes.md is empty — take a screenshot or record a note to start.</em>';
    htmlView.innerHTML = '';
    return;
  }

  // Raw markdown
  mdView.textContent = md;
  mdView.className = 'notes-view md-raw' + (currentTab === 'preview' ? ' hidden' : '');

  // Rendered preview
  if (currentTab === 'preview') {
    setPreviewStatus('Rendering…', 'busy');
    htmlView.innerHTML = await renderMarkdown(md, handle);
    htmlView.className = 'notes-view md-html';
    setPreviewStatus('');
  } else {
    htmlView.innerHTML = '';
    htmlView.className = 'notes-view md-html hidden';
  }

  // Always scroll the active view to the bottom
  scrollToBottom();
}

function scrollToBottom() {
  // First pass — fires after current paint, works for pure-text (markdown tab)
  requestAnimationFrame(() => {
    mdView.scrollTop   = mdView.scrollHeight;
    htmlView.scrollTop = htmlView.scrollHeight;
  });

  // Second pass — blob-URL images are decoded asynchronously; wait for layout
  // to settle before measuring the final scrollHeight.
  setTimeout(() => {
    mdView.scrollTop   = mdView.scrollHeight;
    htmlView.scrollTop = htmlView.scrollHeight;
    // Belt-and-suspenders: re-scroll after each image that isn't loaded yet
    htmlView.querySelectorAll('img').forEach((img) => {
      if (!img.complete) {
        img.addEventListener('load', () => { htmlView.scrollTop = htmlView.scrollHeight; }, { once: true });
      }
    });
  }, 300);
}

function switchTab(tab) {
  currentTab = tab;
  tabMd.classList.toggle('active', tab === 'md');
  tabPreview.classList.toggle('active', tab === 'preview');
  loadPreview();
}

tabMd.addEventListener('click', () => switchTab('md'));
tabPreview.addEventListener('click', () => switchTab('preview'));
refreshBtn.addEventListener('click', () => loadPreview());

// Refresh preview when the editor saves a new entry
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'NOTES_UPDATED') loadPreview();
});
