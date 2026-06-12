'use strict';

// ── IndexedDB helpers ─────────────────────────────────────────────────────

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('screenshot-helper', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('settings');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const req = tx.objectStore('settings').get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    const req = tx.objectStore('settings').put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ── Project folder management ─────────────────────────────────────────────

async function getProjectFolder() {
  return idbGet('projectFolder');
}

async function setProjectFolder(handle) {
  await idbSet('projectFolder', handle);
}

// Returns a verified, writable directory handle.
// Throws if the user cancels the picker or denies permission.
async function getOrRequestProjectFolder() {
  let handle = await getProjectFolder();

  if (!handle) {
    handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await setProjectFolder(handle);
    return handle;
  }

  // Re-verify readwrite permission (lost after browser restart)
  let perm = await handle.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') {
    perm = await handle.requestPermission({ mode: 'readwrite' });
  }
  if (perm !== 'granted') {
    throw new Error('Folder permission denied');
  }

  return handle;
}

// ── notes.md management ───────────────────────────────────────────────────

async function appendToProjectNotes(dirHandle, section) {
  const fileHandle = await dirHandle.getFileHandle('notes.md', { create: true });
  const file = await fileHandle.getFile();
  const existing = await file.text();
  const header = '# Project Notes\n';
  const content = (existing || header) + section;
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

// ── Read notes ────────────────────────────────────────────────────────────

// Returns the full text of notes.md, or null if it doesn't exist yet.
async function readProjectNotes(dirHandle) {
  try {
    const fh   = await dirHandle.getFileHandle('notes.md');
    const file = await fh.getFile();
    const text = await file.text();
    return text || null;
  } catch { return null; }
}

// ── Timestamp helpers ─────────────────────────────────────────────────────

// For filenames: "2024-06-12-10-23-45"
function fileTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

// For display in markdown headings: "2024-06-12 10:23:45"
function displayTimestamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}
