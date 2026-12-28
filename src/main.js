import vertSource from './shaders/quad.vert?raw';
import fragSource from './shaders/liquid.frag?raw';
import { AudioEngine } from './audioEngine.js';
import { WebGLRenderer } from './webglRenderer.js';
import { recordCanvasLoop } from './recorder.js';
import { getUserTracks, isFirebaseEnabled, saveUserTrack } from './firebaseStorage.js';

const MAX_RECENT_TRACKS = 3;

const canvas = document.getElementById('gl-canvas');
const renderer = new WebGLRenderer(canvas, vertSource, fragSource);
const audio = new AudioEngine();

// floating metaballs (pos, velocity, radius)
const blobs = Array.from({ length: 8 }, () => ({
  x: (Math.random() - 0.5) * 1.2,
  y: (Math.random() - 0.5) * 1.2,
  vx: (Math.random() - 0.5) * 0.008,
  vy: (Math.random() - 0.5) * 0.008,
  r: 0.14 + Math.random() * 0.1,
}));
// flat xyz array for webgl uniform
const blobData = new Float32Array(8 * 3);

const hud = document.getElementById('hud');
const viscosityInput = document.getElementById('viscosity');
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

// colour dots: shadow, main, highlight, complement
const PALETTES = {
  clear: ['#56606b', '#b9c2cc', '#ffffff', '#8fb0d0'],
  pink: ['#8a2f6b', '#ff7ab6', '#ffd6ea', '#ffc27a'],
  orange: ['#9c3b3f', '#ff9a62', '#ffe3c2', '#ff6f91'],
  green: ['#177a70', '#72ffaa', '#e2ffd9', '#5fd8ff'],
  purple: ['#4b3799', '#b67cff', '#e7d9ff', '#6fc3ff'],
};
const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

let colorName = 'clear';
let palette = new Float32Array(PALETTES.clear.flatMap(toRgb));
let asciiOn = false;

// click a dot to tint; click it again to go back to clear glass
const swatches = [...document.querySelectorAll('.swatch')];
for (const swatch of swatches) {
  swatch.onclick = () => {
    colorName = colorName === swatch.dataset.color ? 'clear' : swatch.dataset.color;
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

// recent track list (max 3)
let recentFiles = [];
let activeFileName = null;
let playingBlobUrl = null;

function revokeIfUnused(item) {
  if (item?.isLocal && item.url && item.url !== playingBlobUrl) {
    URL.revokeObjectURL(item.url);
  }
}

// one button that swaps between play and pause
let playing = false;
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
    if (item.name === activeFileName && audio.mode === 'file') {
      btn.classList.add('active');
    }
    btn.textContent = item.name;
    btn.onclick = async () => {
      try {
        await audio.playUrl(item.url);
        playingBlobUrl = item.isLocal ? item.url : null;
        activeFileName = item.name;
        micBtn.classList.remove('active');
        setTransportState(true);
        renderRecentFiles();
      } catch (err) {
        console.error(err);
      }
    };
    li.appendChild(btn);
    recentList.appendChild(li);
  }
}

// pull saved tracks from firestore on load
async function loadSavedTracks() {
  const saved = await getUserTracks();
  if (saved.length === 0) return;

  // skip overwriting if user already uploaded locally during load
  if (recentFiles.some((item) => item.isLocal)) return;

  recentFiles = saved.slice(0, MAX_RECENT_TRACKS).map((track) => ({
    name: track.name,
    url: track.url,
    isLocal: false,
  }));
  renderRecentFiles();
}

loadSavedTracks();

// h key hides/shows ui
window.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'h') hud.classList.toggle('hidden');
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
    setTransportState(false);
    return;
  }
  try {
    if (audio.mode) {
      await audio.resume();
    } else if (recentFiles.length > 0) {
      const latest = recentFiles[0];
      await audio.playUrl(latest.url);
      playingBlobUrl = latest.isLocal ? latest.url : null;
      activeFileName = latest.name;
      renderRecentFiles();
    } else {
      await audio.playUrl('/demo-track.mp3');
      playingBlobUrl = null;
    }
    setTransportState(true);
  } catch (err) {
    console.error(err);
  }
};

micBtn.onclick = async () => {
  if (audio.mode === 'mic') {
    audio.disconnectSource();
    micBtn.classList.remove('active');
    setTransportState(false);
    return;
  }
  try {
    await audio.useMicrophone();
    playingBlobUrl = null;
    activeFileName = null;
    micBtn.classList.add('active');
    setTransportState(true);
    renderRecentFiles();
  } catch (err) {
    console.error(err);
  }
};

// play upload immediately, then sync to firebase in background
uploadInput.onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const localUrl = URL.createObjectURL(file);
  const existingIndex = recentFiles.findIndex((item) => item.name === file.name);
  if (existingIndex !== -1) {
    const [removed] = recentFiles.splice(existingIndex, 1);
    revokeIfUnused(removed);
  }
  recentFiles.unshift({ name: file.name, url: localUrl, isLocal: true });
  while (recentFiles.length > MAX_RECENT_TRACKS) {
    revokeIfUnused(recentFiles.pop());
  }

  activeFileName = file.name;
  playingBlobUrl = localUrl;
  uploadInput.value = '';

  try {
    await audio.playUrl(localUrl);
    micBtn.classList.remove('active');
    setTransportState(true);
  } catch (err) {
    console.error(err);
  }
  renderRecentFiles();

  // upload + refresh list from firestore when firebase is configured
  if (isFirebaseEnabled) {
    saveUserTrack(file)
      .then(async (saved) => {
        if (!saved) return;
        const fresh = await getUserTracks();
        if (fresh.length === 0) return;
        for (const item of recentFiles) revokeIfUnused(item);
        recentFiles = fresh.slice(0, MAX_RECENT_TRACKS).map((track) => ({
          name: track.name,
          url: track.url,
          isLocal: false,
        }));
        renderRecentFiles();
      })
      .catch((err) => {
        console.warn('cloud upload skipped:', err);
      });
  }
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
function animate(now) {
  const elapsed = (now - startTime) * 0.001;
  const levels = audio.update(parseFloat(reactivityInput.value));
  const speedBoost = 1.0 + levels.bass * 2.5;

  // move blobs and bounce off edges
  for (let i = 0; i < blobs.length; i++) {
    const b = blobs[i];
    b.x += b.vx * speedBoost;
    b.y += b.vy * speedBoost;

    if (Math.abs(b.x) > 0.85) b.vx *= -1;
    if (Math.abs(b.y) > 0.85) b.vy *= -1;

    blobData[i * 3] = b.x;
    blobData[i * 3 + 1] = b.y;
    blobData[i * 3 + 2] = b.r;
  }

  renderer.render({
    time: elapsed,
    bass: levels.bass,
    mid: levels.mid,
    treble: levels.treble,
    shockwave: levels.shockwave,
    viscosity: parseFloat(viscosityInput.value),
    blobData,
    palette,
    tint: colorName === 'clear' ? 0 : 1,
    ascii: asciiOn,
  });

  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);