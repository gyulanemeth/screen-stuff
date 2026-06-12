'use strict';

// ── Elements ──────────────────────────────────────────────────────────────
const cropBtn      = document.getElementById('cropBtn');
const applyCropBtn = document.getElementById('applyCropBtn');
const resetBtn     = document.getElementById('resetBtn');
const recordBtn    = document.getElementById('recordBtn');
const recDot       = document.getElementById('recDot');
const recTimerEl   = document.getElementById('recTimerEl');
const saveBtn      = document.getElementById('saveBtn');
const cancelBtn    = document.getElementById('cancelBtn');
const mainCanvas   = document.getElementById('mainCanvas');
const selCanvas    = document.getElementById('selCanvas');
const loadingMsg   = document.getElementById('loadingMsg');
const notesInput   = document.getElementById('notesInput');
const statusBar    = document.getElementById('statusBar');

const mainCtx = mainCanvas.getContext('2d');
const selCtx  = selCanvas.getContext('2d');

// ── Crop state ────────────────────────────────────────────────────────────
let originalImage = null;
let cropMode = true;
let selection = null;         // {x,y,w,h} in canvas px
let dragAction = null;        // null | 'new' | 'move' | handle-name
let dragStart = null;
let selAtDragStart = null;

const HS = 8; // handle half-size

// ── Recording state ───────────────────────────────────────────────────────
let mediaRecorder = null;
let audioChunks   = [];
let recognition   = null;
let recFinal      = '';
let recInterim    = '';
let timerIv       = null;
let recSecs       = 0;
let isRecording   = false;
// Pending audio blobs to save alongside the screenshot
let pendingAudio  = [];  // [{blob, mimeType, ts}]

// ── Status ────────────────────────────────────────────────────────────────
function setStatus(text, type = '') {
  statusBar.textContent = text;
  statusBar.className = type;
}

// ── Canvas sizing ─────────────────────────────────────────────────────────
function syncOverlay() {
  selCanvas.width  = mainCanvas.width;
  selCanvas.height = mainCanvas.height;
  selCanvas.style.width  = mainCanvas.style.width  || mainCanvas.width  + 'px';
  selCanvas.style.height = mainCanvas.style.height || mainCanvas.height + 'px';
}

function fitCanvas(w, h) {
  const area = document.getElementById('canvas-area');
  const areaW = area.clientWidth  - 32;
  const areaH = area.clientHeight - 32;
  const scale = Math.min(1, areaW / w, areaH / h);
  mainCanvas.style.width  = Math.round(w * scale) + 'px';
  mainCanvas.style.height = Math.round(h * scale) + 'px';
  syncOverlay();
}

// ── Load screenshot ───────────────────────────────────────────────────────
async function loadScreenshot() {
  let dataUrl;
  try {
    const result = await chrome.storage.session.get('pendingScreenshot');
    dataUrl = result.pendingScreenshot;
    await chrome.storage.session.remove('pendingScreenshot');
  } catch (err) {
    setStatus('Failed to load screenshot: ' + err.message, 'err');
    return;
  }
  if (!dataUrl) { setStatus('No screenshot data found.', 'err'); return; }

  const img = new Image();
  img.onload = () => {
    originalImage = img;
    mainCanvas.width  = img.width;
    mainCanvas.height = img.height;
    mainCtx.drawImage(img, 0, 0);
    fitCanvas(img.width, img.height);
    loadingMsg.classList.add('hidden');
    setStatus(`${img.width} × ${img.height} px  ·  drag to select crop area`);
    enterCropMode();
  };
  img.onerror = () => setStatus('Failed to decode screenshot.', 'err');
  img.src = dataUrl;
}

// ── Crop mode toggle ──────────────────────────────────────────────────────
function enterCropMode() {
  cropMode = true;
  cropBtn.classList.add('active');
  selCanvas.style.pointerEvents = 'auto';
}
function exitCropMode() {
  cropMode = false;
  cropBtn.classList.remove('active');
  selCanvas.style.pointerEvents = 'none';
}
cropBtn.addEventListener('click', () => cropMode ? exitCropMode() : enterCropMode());

// ── Handle geometry ───────────────────────────────────────────────────────
function getHandles(sel) {
  const { x, y, w, h } = sel;
  return {
    nw: { x, y },
    n:  { x: x + w / 2, y },
    ne: { x: x + w, y },
    w:  { x, y: y + h / 2 },
    e:  { x: x + w, y: y + h / 2 },
    sw: { x, y: y + h },
    s:  { x: x + w / 2, y: y + h },
    se: { x: x + w, y: y + h },
  };
}

const handleCursors = {
  nw: 'nw-resize', n: 'n-resize', ne: 'ne-resize',
  w: 'w-resize',                   e: 'e-resize',
  sw: 'sw-resize', s: 's-resize', se: 'se-resize',
};

function hitHandle(px, py, sel) {
  for (const [name, pos] of Object.entries(getHandles(sel))) {
    if (Math.abs(px - pos.x) <= HS && Math.abs(py - pos.y) <= HS) return name;
  }
  return null;
}

function hitInside(px, py, { x, y, w, h }) {
  return px > x + HS && px < x + w - HS && py > y + HS && py < y + h - HS;
}

// ── Canvas coord conversion ───────────────────────────────────────────────
function toCanvasCoords(e) {
  const rect = selCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (selCanvas.width  / rect.width),
    y: (e.clientY - rect.top)  * (selCanvas.height / rect.height),
  };
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function normaliseRect(ax, ay, bx, by) {
  return {
    x: Math.round(Math.min(ax, bx)),
    y: Math.round(Math.min(ay, by)),
    w: Math.round(Math.abs(bx - ax)),
    h: Math.round(Math.abs(by - ay)),
  };
}

function resizeSelection(orig, handle, start, cur) {
  let { x, y, w, h } = orig;
  const dx = cur.x - start.x;
  const dy = cur.y - start.y;
  if (handle.includes('e')) w = Math.max(4, orig.w + dx);
  if (handle.includes('s')) h = Math.max(4, orig.h + dy);
  if (handle.includes('w')) { x = orig.x + dx; w = Math.max(4, orig.w - dx); }
  if (handle.includes('n')) { y = orig.y + dy; h = Math.max(4, orig.h - dy); }
  x = clamp(x, 0, mainCanvas.width  - w);
  y = clamp(y, 0, mainCanvas.height - h);
  if (x + w > mainCanvas.width)  w = mainCanvas.width  - x;
  if (y + h > mainCanvas.height) h = mainCanvas.height - y;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

// ── Draw selection with guides and handles ────────────────────────────────
function drawSelection() {
  selCtx.clearRect(0, 0, selCanvas.width, selCanvas.height);
  if (!selection || selection.w < 2 || selection.h < 2) return;

  const { x, y, w, h } = selection;

  // Dim outside
  selCtx.fillStyle = 'rgba(0,0,0,0.45)';
  selCtx.fillRect(0, 0, selCanvas.width, selCanvas.height);
  selCtx.clearRect(x, y, w, h);

  // Rule-of-thirds guide lines inside selection
  selCtx.strokeStyle = 'rgba(255,255,255,0.3)';
  selCtx.lineWidth = 1;
  selCtx.setLineDash([]);
  for (let i = 1; i <= 2; i++) {
    // vertical
    const gx = x + Math.round(w * i / 3) + 0.5;
    selCtx.beginPath(); selCtx.moveTo(gx, y); selCtx.lineTo(gx, y + h); selCtx.stroke();
    // horizontal
    const gy = y + Math.round(h * i / 3) + 0.5;
    selCtx.beginPath(); selCtx.moveTo(x, gy); selCtx.lineTo(x + w, gy); selCtx.stroke();
  }

  // Selection border
  selCtx.strokeStyle = '#fff';
  selCtx.lineWidth = 1.5;
  selCtx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  // Handles
  for (const pos of Object.values(getHandles(selection))) {
    selCtx.fillStyle = '#fff';
    selCtx.fillRect(pos.x - HS / 2, pos.y - HS / 2, HS, HS);
    selCtx.strokeStyle = 'rgba(0,0,0,0.5)';
    selCtx.lineWidth = 1;
    selCtx.strokeRect(pos.x - HS / 2 + 0.5, pos.y - HS / 2 + 0.5, HS - 1, HS - 1);
  }

  // Size label
  const label = `${w} × ${h}`;
  selCtx.font = 'bold 12px system-ui, sans-serif';
  const lw = selCtx.measureText(label).width + 8;
  const ly = y > 22 ? y - 22 : y + h + 4;
  selCtx.fillStyle = 'rgba(0,0,0,0.75)';
  selCtx.fillRect(x, ly, lw, 18);
  selCtx.fillStyle = '#fff';
  selCtx.fillText(label, x + 4, ly + 13);
}

// ── Mouse events for crop ─────────────────────────────────────────────────
selCanvas.addEventListener('mousemove', (e) => {
  const p = toCanvasCoords(e);

  if (dragAction === null) {
    // Update cursor to hint at available actions
    if (selection) {
      const h = hitHandle(p.x, p.y, selection);
      selCanvas.style.cursor = h
        ? handleCursors[h]
        : hitInside(p.x, p.y, selection) ? 'move' : 'crosshair';
    } else {
      selCanvas.style.cursor = 'crosshair';
    }
    return;
  }

  if (dragAction === 'new') {
    selection = normaliseRect(dragStart.x, dragStart.y, p.x, p.y);
  } else if (dragAction === 'move') {
    const dx = p.x - dragStart.x;
    const dy = p.y - dragStart.y;
    selection = {
      x: clamp(selAtDragStart.x + dx, 0, mainCanvas.width  - selAtDragStart.w),
      y: clamp(selAtDragStart.y + dy, 0, mainCanvas.height - selAtDragStart.h),
      w: selAtDragStart.w,
      h: selAtDragStart.h,
    };
  } else {
    selection = resizeSelection(selAtDragStart, dragAction, dragStart, p);
  }
  drawSelection();
});

selCanvas.addEventListener('mousedown', (e) => {
  if (!cropMode) return;
  e.preventDefault();
  const p = toCanvasCoords(e);

  if (selection) {
    const handle = hitHandle(p.x, p.y, selection);
    if (handle) {
      dragAction = handle;
    } else if (hitInside(p.x, p.y, selection)) {
      dragAction = 'move';
    } else {
      dragAction = 'new';
      selection = null;
      applyCropBtn.disabled = true;
    }
  } else {
    dragAction = 'new';
  }

  dragStart = p;
  selAtDragStart = selection ? { ...selection } : null;
});

selCanvas.addEventListener('mouseup', (e) => {
  if (!dragAction) return;
  const p = toCanvasCoords(e);

  if (dragAction === 'new') {
    const r = normaliseRect(dragStart.x, dragStart.y, p.x, p.y);
    selection = (r.w >= 4 && r.h >= 4) ? r : null;
  }

  dragAction = null;
  dragStart = null;
  selAtDragStart = null;

  drawSelection();
  if (selection) {
    applyCropBtn.disabled = false;
    setStatus(`Selection: ${selection.w} × ${selection.h} px`);
  } else {
    applyCropBtn.disabled = true;
    setStatus('');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && selection) {
    selection = null;
    dragAction = null;
    applyCropBtn.disabled = true;
    selCtx.clearRect(0, 0, selCanvas.width, selCanvas.height);
    setStatus('');
  }
});

// ── Apply crop ────────────────────────────────────────────────────────────
applyCropBtn.addEventListener('click', () => {
  if (!selection) return;
  const { x, y, w, h } = selection;
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  tmp.getContext('2d').drawImage(mainCanvas, x, y, w, h, 0, 0, w, h);
  mainCanvas.width = w; mainCanvas.height = h;
  mainCtx.drawImage(tmp, 0, 0);
  selection = null;
  applyCropBtn.disabled = true;
  fitCanvas(w, h);
  syncOverlay();
  drawSelection();
  setStatus(`Cropped to ${w} × ${h} px`);
});

// ── Reset ─────────────────────────────────────────────────────────────────
resetBtn.addEventListener('click', () => {
  if (!originalImage) return;
  mainCanvas.width = originalImage.width; mainCanvas.height = originalImage.height;
  mainCtx.drawImage(originalImage, 0, 0);
  selection = null;
  applyCropBtn.disabled = true;
  selCtx.clearRect(0, 0, selCanvas.width, selCanvas.height);
  fitCanvas(originalImage.width, originalImage.height);
  syncOverlay();
  setStatus(`Reset to ${originalImage.width} × ${originalImage.height} px`);
});

// ── Recording ─────────────────────────────────────────────────────────────
function startTimer() {
  recSecs = 0;
  timerIv = setInterval(() => {
    recSecs++;
    const m = Math.floor(recSecs / 60);
    const s = String(recSecs % 60).padStart(2, '0');
    recTimerEl.textContent = `${m}:${s}`;
  }, 1000);
}

function stopTimer() { clearInterval(timerIv); timerIv = null; }

function setRecUI(recording) {
  recordBtn.textContent = recording ? 'Stop' : 'Record';
  recordBtn.classList.toggle('tbtn-record-active', recording);
  recDot.hidden = !recording;
  recTimerEl.hidden = !recording;
}

async function startRecording() {
  // Check permission first
  try {
    const perm = await navigator.permissions.query({ name: 'microphone' });
    if (perm.state === 'denied') {
      setStatus('Microphone blocked — allow it in Chrome Site Settings.', 'err');
      return;
    }
  } catch { /* permissions API may not support 'microphone' query */ }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    setStatus(err.name === 'NotFoundError'
      ? 'No microphone detected.'
      : 'Microphone access denied — check Chrome Site Settings.', 'err');
    return;
  }

  audioChunks = [];
  recFinal    = '';
  recInterim  = '';
  isRecording = true;

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus' : 'audio/webm';
  mediaRecorder = new MediaRecorder(stream, { mimeType });
  mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
  mediaRecorder.start(500);

  // Web Speech API
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || 'en-US';
    recognition.onresult = (ev) => {
      recInterim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        if (ev.results[i].isFinal) recFinal += ev.results[i][0].transcript;
        else recInterim += ev.results[i][0].transcript;
      }
    };
    recognition.onerror = (ev) => {
      if (ev.error !== 'aborted' && ev.error !== 'no-speech') {
        console.warn('SpeechRecognition error:', ev.error);
        setStatus(`Transcription unavailable (${ev.error}) — audio will still be saved.`);
      }
    };
    recognition.start();
  } else {
    setStatus('SpeechRecognition not available — audio will still be saved.');
  }

  setRecUI(true);
  startTimer();
  setStatus('Recording…');
}

async function stopRecording() {
  isRecording = false;
  stopTimer();

  // Stop speech recognition and wait for onend so all final onresult events
  // have fired before we read recFinal.
  const recognitionDone = recognition
    ? new Promise((resolve) => { recognition.onend = resolve; recognition.stop(); })
    : Promise.resolve();

  const mimeType = mediaRecorder.mimeType;

  // Stop the recorder. Tracks are stopped inside onstop — doing it before
  // onstop fires causes the final ondataavailable to be skipped, losing data.
  const audioBlob = await new Promise((resolve) => {
    mediaRecorder.onstop = () => {
      mediaRecorder.stream.getTracks().forEach((t) => t.stop());
      resolve(new Blob(audioChunks, { type: mimeType }));
    };
    mediaRecorder.stop();
  });

  // Now wait for the last speech results to arrive
  await recognitionDone;
  recognition = null;

  setRecUI(false);

  const ts  = fileTimestamp();
  const ext = mimeType.includes('webm') ? 'webm' : 'ogg';
  pendingAudio.push({ blob: audioBlob, mimeType, ts, ext });

  // Show transcript in the notes textarea
  if (recFinal.trim()) {
    notesInput.value = notesInput.value
      ? notesInput.value + '\n\n' + recFinal.trim()
      : recFinal.trim();
    notesInput.scrollTop = notesInput.scrollHeight;
    setStatus(`Recording done — transcript added. ${pendingAudio.length} audio clip(s) pending.`);
  } else {
    setStatus(`Recording done — no transcript. ${pendingAudio.length} audio clip(s) pending.`);
  }
}

recordBtn.addEventListener('click', () => {
  if (isRecording) stopRecording();
  else startRecording();
});

// ── Save ──────────────────────────────────────────────────────────────────
saveBtn.addEventListener('click', async () => {
  saveBtn.disabled = true;
  setStatus('Saving…', 'busy');

  try {
    const dirHandle = await getOrRequestProjectFolder();
    const ts         = fileTimestamp();
    const displayTs  = displayTimestamp();
    const imgName    = `screenshot-${ts}.png`;
    const notes      = notesInput.value.trim();

    // Screenshot PNG
    const pngBlob = await new Promise((resolve) =>
      mainCanvas.toBlob(resolve, 'image/png')
    );
    const imgFH = await dirHandle.getFileHandle(imgName, { create: true });
    const imgW  = await imgFH.createWritable();
    await imgW.write(pngBlob); await imgW.close();

    // Pending audio files
    for (const rec of pendingAudio) {
      const audioName = `note-${rec.ts}.${rec.ext}`;
      const audioFH = await dirHandle.getFileHandle(audioName, { create: true });
      const audioW  = await audioFH.createWritable();
      await audioW.write(rec.blob); await audioW.close();
    }
    pendingAudio = [];

    // notes.md section: screenshot first, then notes/transcript, then audio links
    let section = `\n## ${displayTs}\n\n![screenshot](${imgName})\n`;
    if (notes) section += `\n${notes}\n`;
    for (const rec of pendingAudio) {
      section += `\n*Audio: [note-${rec.ts}.${rec.ext}](note-${rec.ts}.${rec.ext})*\n`;
    }
    section += '\n---\n';

    await appendToProjectNotes(dirHandle, section);

    setStatus(`Saved to "${dirHandle.name}" ✓`, 'ok');
    // Tell side panel to refresh its preview
    chrome.runtime.sendMessage({ type: 'NOTES_UPDATED' }).catch(() => {});
    setTimeout(() => window.close(), 1500);
  } catch (err) {
    if (err.name === 'AbortError') {
      setStatus('Save cancelled — no folder chosen.', '');
    } else {
      setStatus('Save failed: ' + err.message, 'err');
      console.error(err);
    }
    saveBtn.disabled = false;
  }
});

// ── Cancel ────────────────────────────────────────────────────────────────
cancelBtn.addEventListener('click', () => window.close());

// ── Init ──────────────────────────────────────────────────────────────────
window.addEventListener('resize', () => {
  if (mainCanvas.width) fitCanvas(mainCanvas.width, mainCanvas.height);
});

loadScreenshot();
