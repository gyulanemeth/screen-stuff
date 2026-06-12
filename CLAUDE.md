# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Loading the extension

There is no build step. Load unpacked in Chrome:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select this folder

After any code change, click the **⟳** refresh button on the extension card in `chrome://extensions`. Changes to the side panel or editor pages take effect on next open; changes to `background.js` require the service worker to restart (click "Service Worker" link → "Terminate", then re-trigger it).

## Architecture

**Manifest V3** Chrome extension. No bundler, no framework — plain JS files loaded directly by Chrome.

### Contexts and their roles

| File | Context | Role |
|---|---|---|
| `background.js` | Service worker | Captures the visible tab (`captureVisibleTab`), stores the PNG data URL in `chrome.storage.session`, opens `editor.html` as a new tab. Also handles the `Alt+Shift+S` keyboard command. |
| `content.js` | Injected into web pages | Highlight mode only — adds/removes a red CSS outline on hovered elements. Injected on demand via `chrome.scripting.executeScript`. |
| `sidepanel.html/js` | Extension side panel | Project folder picker, highlight toggle, shortcut display, and a live markdown preview of `notes.md` with Markdown/Preview tab toggle. |
| `editor.html/js` | Full extension tab | Canvas-based screenshot editor: crop with resize handles and rule-of-thirds guides, notes textarea, audio recording with Web Speech API transcription. Saves PNG + appends to `notes.md`. |
| `storage.js` | Shared library | Loaded by both `sidepanel.html` and `editor.html`. Exposes global functions for IndexedDB (project folder handle), File System Access API reads/writes, and `notes.md` management. No module syntax — plain `<script>` tag, globals only. |

### Data flow for a screenshot

1. `sidepanel.js` sends `{type: 'START_SCREENSHOT'}` → `background.js` receives it
2. Background calls `captureVisibleTab` → stores data URL in `chrome.storage.session` under key `"pendingScreenshot"`
3. Background opens `editor.html` as a new tab
4. `editor.js` reads `"pendingScreenshot"` from session storage on load, then deletes it
5. User crops/annotates/records → clicks Save
6. Editor writes PNG and audio files to the project folder via File System Access API, appends a section to `notes.md`, sends `{type: 'NOTES_UPDATED'}` to runtime
7. `sidepanel.js` receives `NOTES_UPDATED` → re-runs `loadPreview()`

### Project folder persistence

`FileSystemDirectoryHandle` is stored in IndexedDB (DB: `"screenshot-helper"`, store: `"settings"`, key: `"projectFolder"`). The handle survives page reloads but loses `readwrite` permission after a browser restart — `getOrRequestProjectFolder()` in `storage.js` always calls `queryPermission` and `requestPermission` before returning the handle. This call requires a user gesture.

### `notes.md` format

Each save appends a section:
```markdown
## YYYY-MM-DD HH:MM:SS

![screenshot](screenshot-YYYY-MM-DD-HH-MM-SS.png)

[notes / transcript text]

*Audio: [note-YYYY-MM-DD-HH-MM-SS.webm](note-YYYY-MM-DD-HH-MM-SS.webm)*

---
```

All files (PNG, WebM, `notes.md`) live flat in the project folder — no subfolders.

### Audio recording notes

- `MediaRecorder` and `SpeechRecognition` run in parallel in the editor tab
- Tracks are stopped **inside** `mediaRecorder.onstop` (not before) to avoid losing the final `ondataavailable` chunk
- `recognition.onend` is awaited before reading `recFinal` to capture the last speech results
- Audio blobs are held in `pendingAudio[]` and written to disk only when the user clicks **Save to Project**
- `SpeechRecognition` errors surface in the editor status bar (not just `console.warn`)

### Cross-context messaging

All runtime messages use `chrome.runtime.sendMessage` / `chrome.runtime.onMessage`. The background service worker does not forward messages between the side panel and editor — both communicate directly with the background or with each other via runtime broadcast.
