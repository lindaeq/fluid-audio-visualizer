/*
★ main.js

app loop,  physics math, & ui wiring
* combines ui audio analysis and gpu rendering into a loop (๑ᵔ⤙ᵔ๑)

stuff:
- moveBlobs(step): has standard pairs mode and lava lamp mode (PAIRS and LAVA_BLOBS)
- tracks touch/pointer/mouse stuff on the canvas for the dragging, zooming, +/- keyboard shortcuts and ofc
  the double-click space reset
- color swatch selection (Float32Array)
- ascii layer, 2d vs 3d, h HUD display and toggling
- loads the saved recent tracks from localTrackStore.js when startup
  - creates blob: URLs for playnack, and updates recent tracks etc. etc.
*/

import vertSource from './shaders/quad.vert?raw';
import fragSource from './shaders/liquid.frag?raw';
import { AudioEngine } from './audioEngine.js';
import { WebGLRenderer } from './webglRenderer.js';
import { recordCanvasLoop } from './recorder.js';
import { getRecentTracks, saveRecentTrack } from './localTrackStore.js';

const MAX_RECENT_TRACKS = 3;

const canvas = document.getElementById('gl-canvas');
const renderer = new WebGLRenderer(canvas, vertSource, fragSource);
const audio = new AudioEngine();

// four pairs of drops; the two in each pair move in opposite directions
const PAIRS = [
  { r: 0.44, fx: 0.31, fy: 0.23, fz: 0.19, off: 0.4 },
  { r: 0.36, fx: 0.23, fy: 0.37, fz: 0.29, off: 2.1 },
  { r: 0.3, fx: 0.41, fy: 0.29, fz: 0.33, off: 3.7 },
  { r: 0.24, fx: 0.37, fy: 0.43, fz: 0.47, off: 5.2 },
];
// x, y, z, radius for each of the 8 drops
const blobData = new Float32Array(8 * 4);
let motionPhase = 0;

// lava lamp wax blobs: buoyant vertical convection inside the glass bottle (y in -0.58..+0.58)
const LAVA_BLOBS = [
  { r: 0.118, fy: 0.21, fx: 0.17, fz: 0.19, off: 0.3, yMid: -0.06, yAmp: 0.50 },
  { r: 0.102, fy: 0.27, fx: 0.23, fz: 0.15, off: 2.0, yMid: 0.04, yAmp: 0.52 },
  { r: 0.090, fy: 0.32, fx: 0.19, fz: 0.27, off: 3.5, yMid: -0.02, yAmp: 0.48 },
  { r: 0.078, fy: 0.38, fx: 0.29, fz: 0.21, off: 4.9, yMid: 0.10, yAmp: 0.46 },
  { r: 0.072, fy: 0.29, fx: 0.33, fz: 0.25, off: 2.7, yMid: -0.18, yAmp: 0.40 },
  { r: 0.064, fy: 0.44, fx: 0.25, fz: 0.31, off: 5.6, yMid: 0.14, yAmp: 0.44 },
  { r: 0.056, fy: 0.49, fx: 0.37, fz: 0.29, off: 1.2, yMid: -0.04, yAmp: 0.50 },
  { r: 0.096, fy: 0.19, fx: 0.14, fz: 0.16, off: 4.2, yMid: -0.32, yAmp: 0.24 },
];
const lavaBlobData = new Float32Array(8 * 4);

function moveBlobs(step) {
  motionPhase += step;
  PAIRS.forEach((p, i) => {
    const x = 0.95 * Math.sin(motionPhase * p.fx * 2 + p.off);
    const y = 0.5 * Math.sin(motionPhase * p.fy * 2 + p.off * 1.7);
    const z = 0.5 * Math.cos(motionPhase * p.fz * 2 + p.off);
    blobData.set([x, y, z, p.r], i * 8);
    blobData.set([-x, -y, -z, p.r * 0.85], i * 8 + 4);
  });

  LAVA_BLOBS.forEach((b, i) => {
    const a = motionPhase * b.fy * 1.45 + b.off;
    // gentle dwell near bottom heater and top cap before detaching
    const wave = Math.sin(a) + 0.16 * Math.sin(3 * a);
    const y = b.yMid + (wave / 1.16) * b.yAmp;
    // narrow horizontal swirl as blobs rise toward the tapered neck
    const heightT = clamp((y + 0.58) / 1.18, 0, 1);
    const maxSpread = 0.17 * (1 - heightT * 0.62);
    const x = maxSpread * Math.sin(motionPhase * b.fx * 1.8 + b.off * 1.3);
    const z = maxSpread * Math.cos(motionPhase * b.fz * 1.8 + b.off * 0.9);
    lavaBlobData.set([x, y, z, b.r], i * 4);
  });
}

// camera: drag to orbit, scroll or pinch to zoom, double click to reset
const HOME = { yaw: 0, pitch: 0.22, distance: 4 };
const view = { ...HOME };
let zoomTarget = HOME.distance;
const pointers = new Map();
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const zoomBy = (factor) => {
  zoomTarget = clamp(zoomTarget * factor, 2.4, 8);
};

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  // trackpad pinch arrives as ctrl + wheel with small values
  zoomBy(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0012)));
}, { passive: false });

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
});

canvas.addEventListener('pointermove', (e) => {
  const last = pointers.get(e.pointerId);
  if (!last) return;
  const next = { x: e.clientX, y: e.clientY };
  if (pointers.size === 1) {
    view.yaw -= (next.x - last.x) * 0.006;
    view.pitch = clamp(view.pitch + (next.y - last.y) * 0.006, -0.1, 1.2);
  } else {
    const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
    const before = Math.hypot(last.x - other.x, last.y - other.y);
    const after = Math.hypot(next.x - other.x, next.y - other.y);
    if (after > 0) zoomBy(before / after);
  }
  pointers.set(e.pointerId, next);
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, (e) => pointers.delete(e.pointerId));
}

canvas.addEventListener('dblclick', () => {
  Object.assign(view, { yaw: HOME.yaw, pitch: HOME.pitch });
  zoomTarget = HOME.distance;
});

window.addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.matches('input, textarea, [contenteditable]')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '+' || e.key === '=') zoomBy(0.88);
  if (e.key === '-') zoomBy(1.14);
});

const hud = document.getElementById('hud');
const spectrumBars = [...document.querySelectorAll('#spectrum .bar')];
const viscosityInput = document.getElementById('viscosity');
const speedInput = document.getElementById('speed');
const reactivityInput = document.getElementById('reactivity');
const playBtn = document.getElementById('btn-play');
const recordStatus = document.getElementById('record-status');
const recordCount = document.getElementById('record-count');
const recordBtn = document.getElementById('btn-record');
const micBtn = document.getElementById('btn-mic');
const uploadInput = document.getElementById('audio-upload');
const recentContainer = document.getElementById('recent-container');
const recentToggle = document.getElementById('btn-recent-toggle');
const recentList = document.getElementById('recent-list');
const seekPanel = document.getElementById('seek-panel');
const seekInput = document.getElementById('audio-seek');
const elapsedTime = document.getElementById('elapsed-time');
const durationTime = document.getElementById('duration-time');
const audioError = document.getElementById('audio-error');

// colour dots: shadow, main, highlight, complement
const PALETTES = {
  clear: ['#56606b', '#b9c2cc', '#ffffff', '#8fb0d0'],
  pink: ['#8a2f6b', '#ff7ab6', '#ffd6ea', '#ffc27a'],
  orange: ['#9c3b3f', '#ff9a62', '#ffe3c2', '#ff6f91'],
  green: ['#177a70', '#72ffaa', '#e2ffd9', '#5fd8ff'],
  purple: ['#4b3799', '#b67cff', '#e7d9ff', '#6fc3ff'],
  thermal: ['#280c72', '#e13264', '#fff49c', '#ff7b00'],
};
const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

let colorName = 'clear';
let palette = new Float32Array(PALETTES.clear.flatMap(toRgb));
let asciiOn = false;
let lavaOn = false;
let is2d = false;

// click a dot to select it; clicking a colour dot again returns to clear glass
const swatches = [...document.querySelectorAll('.swatch')];
for (const swatch of swatches) {
  swatch.onclick = () => {
    const picked = swatch.dataset.color;
    colorName = picked === 'clear' || colorName === picked ? 'clear' : picked;
    palette = new Float32Array(PALETTES[colorName].flatMap(toRgb));
    for (const s of swatches) {
      s.setAttribute('aria-pressed', String(s.dataset.color === colorName));
    }
  };
}

// ascii is a setting layered on top of the current view
const asciiBtn = document.getElementById('btn-ascii');
asciiBtn.onclick = () => {
  asciiOn = !asciiOn;
  asciiBtn.setAttribute('aria-pressed', String(asciiOn));
};

// switch between basic blobs and the 3d lava lamp
const viewBtns = [...document.querySelectorAll('.view-btn[data-view]')];
const dimBtns = [...document.querySelectorAll('.dim-btn[data-dim]')];
function updateModeButtons() {
  for (const btn of dimBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.dim === (is2d ? '2d' : '3d')));
  }
  for (const btn of viewBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.view === (lavaOn ? 'lava' : 'basic')));
    btn.disabled = is2d && btn.dataset.view === 'lava';
  }
}
for (const btn of dimBtns) {
  btn.onclick = () => {
    is2d = btn.dataset.dim === '2d';
    if (is2d) lavaOn = false;
    updateModeButtons();
  };
}
for (const btn of viewBtns) {
  btn.onclick = () => {
    lavaOn = btn.dataset.view === 'lava';
    updateModeButtons();
  };
}

for (const input of [viscosityInput, speedInput, reactivityInput]) {
  const updateTrack = () => {
    const progress = (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min));
    input.style.setProperty('--progress', `${progress * 100}%`);
  };
  input.addEventListener('input', updateTrack);
  updateTrack();
}

// recent track list (max 3)
let recentFiles = [];
let activeTrackUrl = null;
let playingBlobUrl = null;

function revokeIfUnused(item) {
  if (item?.isLocal && item.url && item.url !== playingBlobUrl) {
    URL.revokeObjectURL(item.url);
  }
}

// one button that swaps between play and pause
let playing = false;
function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}

audio.onTimelineChange = ({ available, time, duration }) => {
  seekPanel.hidden = !available || duration <= 0;
  const progress = duration > 0 ? Math.min(1, time / duration) : 0;
  seekInput.value = String(Math.round(progress * 1000));
  seekInput.style.setProperty('--progress', `${progress * 100}%`);
  seekInput.setAttribute('aria-valuetext', `${formatTime(time)} of ${formatTime(duration)}`);
  elapsedTime.textContent = formatTime(time);
  durationTime.textContent = formatTime(duration);
};
seekInput.addEventListener('input', () => {
  const duration = audio.audioEl?.duration;
  if (Number.isFinite(duration)) audio.seek((Number(seekInput.value) / 1000) * duration);
});

function showAudioError(message) {
  audioError.textContent = message;
  audioError.hidden = !message;
}

async function playTrack(item) {
  showAudioError('');
  try {
    if (audio.mode === 'file' && activeTrackUrl === item.url) {
      if (!audio.isPlaying) await audio.resume();
      return;
    }
    const previousUrl = playingBlobUrl;
    const started = await audio.playUrl(item.url);
    if (!started) return;
    playingBlobUrl = item.isLocal ? item.url : null;
    activeTrackUrl = item.url;
    if (previousUrl && previousUrl !== playingBlobUrl && !recentFiles.some((track) => track.url === previousUrl)) {
      URL.revokeObjectURL(previousUrl);
    }
    renderRecentFiles();
  } catch (err) {
    console.error(err);
    showAudioError('Could not play this audio.');
    renderRecentFiles();
  }
}

function setMicActive(active) {
  micBtn.classList.toggle('active', active);
  micBtn.setAttribute('aria-pressed', String(active));
}
function setTransportState(isPlaying) {
  playing = isPlaying;
  playBtn.classList.toggle('playing', isPlaying);
  playBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
  playBtn.title = isPlaying ? 'Pause' : 'Play';
}

// rebuild clickable recent tracks list
function renderRecentFiles() {
  recentContainer.classList.toggle('hidden', recentFiles.length === 0);
  recentList.textContent = '';

  for (const item of recentFiles.slice(0, MAX_RECENT_TRACKS)) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'recent-item';
    if (item.url === activeTrackUrl && audio.mode === 'file') {
      btn.classList.add('active');
    }
    btn.textContent = item.name;
    btn.onclick = () => playTrack(item);
    li.appendChild(btn);
    recentList.appendChild(li);
  }
}

audio.onStateChange = () => {
  setTransportState(audio.isPlaying);
  setMicActive(audio.mode === 'mic');
};

// Restore this browser's recent uploads.
async function loadSavedTracks() {
  try {
    const saved = await getRecentTracks();
    for (const track of saved) {
      if (recentFiles.length >= MAX_RECENT_TRACKS) break;
      if (recentFiles.some((item) => item.name === track.name)) continue;
      recentFiles.push({ name: track.name, url: URL.createObjectURL(track.blob), isLocal: true });
    }
    renderRecentFiles();
  } catch (err) {
    console.warn('Local audio storage unavailable:', err);
  }
}

loadSavedTracks();

// h key hides/shows ui
window.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.target instanceof Element && e.target.matches('input, textarea, [contenteditable]'))) return;
  if (e.key.toLowerCase() === 'h') {
    const hidden = hud.classList.toggle('hidden');
    hud.inert = hidden;
  }
});

// expand/collapse recent list
recentToggle.onclick = () => {
  const expanded = recentToggle.getAttribute('aria-expanded') === 'true';
  recentToggle.setAttribute('aria-expanded', String(!expanded));
  recentList.classList.toggle('collapsed', expanded);
};

playBtn.onclick = async () => {
  if (playing) {
    audio.pause();
    return;
  }
  try {
    if (audio.mode) {
      await audio.resume();
    } else if (recentFiles.length > 0) {
      await playTrack(recentFiles[0]);
    } else {
      uploadInput.click();
      return;
    }
  } catch (err) {
    console.error(err);
    showAudioError('Could not resume audio.');
  }
};

micBtn.onclick = async () => {
  if (audio.mode === 'mic') {
    audio.disconnectSource();
    return;
  }
  try {
    await audio.useMicrophone();
    if (audio.mode !== 'mic') return;
    playingBlobUrl = null;
    activeTrackUrl = null;
    renderRecentFiles();
  } catch (err) {
    console.error(err);
  }
};

// Play immediately and save the latest three uploads on this device.
uploadInput.onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const localUrl = URL.createObjectURL(file);
  const existingIndex = recentFiles.findIndex((item) => item.name === file.name);
  if (existingIndex !== -1) {
    const [removed] = recentFiles.splice(existingIndex, 1);
    revokeIfUnused(removed);
  }
  const item = { name: file.name, url: localUrl, isLocal: true };
  recentFiles.unshift(item);
  while (recentFiles.length > MAX_RECENT_TRACKS) {
    revokeIfUnused(recentFiles.pop());
  }

  uploadInput.value = '';
  renderRecentFiles();
  saveRecentTrack(file).catch((err) => {
    console.warn('Local audio save failed:', err);
    showAudioError('Could not save audio in this browser.');
  });
  await playTrack(item);
};

const RECORD_MS = 5000;

recordBtn.onclick = async () => {
  recordBtn.disabled = true;
  let timer;

  try {
    await recordCanvasLoop(canvas, audio.getRecordingStream(), RECORD_MS, (isRecording) => {
      recordBtn.classList.toggle('recording', isRecording);
      recordStatus.hidden = !isRecording;
      clearInterval(timer);
      if (!isRecording) return;

      // count down [5] [4] [3] [2] [1]
      const end = performance.now() + RECORD_MS;
      const tick = () => {
        const left = Math.max(1, Math.ceil((end - performance.now()) / 1000));
        recordCount.textContent = `[${left}]`;
      };
      tick();
      timer = setInterval(tick, 100);
    });
  } catch (err) {
    console.error(err);
    recordBtn.classList.remove('recording');
    recordStatus.hidden = true;
    clearInterval(timer);
  } finally {
    recordBtn.disabled = false;
  }
};

// main render loop
const startTime = performance.now();
let lastTime = startTime;
function animate(now) {
  const elapsed = (now - startTime) * 0.001;
  const delta = clamp((now - lastTime) * 0.001, 0, 0.05);
  lastTime = now;
  const levels = audio.update(parseFloat(reactivityInput.value));

  spectrumBars.forEach((bar, i) => {
    const height = 8 + (levels.bars?.[i] ?? 0) * 92;
    bar.style.height = `${height}%`;
  });

  // keep it slower when no audio and faster when audio
  const motion = 0.08 + (levels.activity ?? 0) * 0.9 + (levels.transient ?? 0) * 1.4;
  moveBlobs(delta * parseFloat(speedInput.value) * motion);
  view.distance += (zoomTarget - view.distance) * 0.12;

  renderer.render({
    time: elapsed,
    bass: levels.bass,
    mid: levels.mid,
    treble: levels.treble,
    shockwave: levels.shockwave,
    viscosity: parseFloat(viscosityInput.value),
    blobData: lavaOn ? lavaBlobData : blobData,
    camera: [view.yaw + Math.sin(elapsed * 0.15) * 0.2, view.pitch, view.distance],
    palette,
    tint: colorName === 'clear' ? 0 : 1,
    thermal: colorName === 'thermal',
    ascii: asciiOn,
    lava: lavaOn,
    is2d,
  });

  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

