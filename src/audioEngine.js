/*
★ audioEngine.js

uses browser's web audio api such that the rest of the app only uses number
- creates an AudioContext and sets up AnalyserNode to inspect sound frequencies.
- also uses MediaStreamDestination node to capture audio without clashing with speaker playback

file mode: creates <audio> element that loops, routes sound to analyser and speaks
mic mode: uses live mic audio via getUserMedia and routes only to analyser and recorder
* note- ctx.destination is skipped to prevent speaker feedback

update
- runs every frame to extract
  - averaged low mid high frequency bins (bass, mid, treble)
    - lerp (linear interpolation) so visuals are smooth, not jittery
  - 8 logarithmic bands spectrum extracted, tracking peak volume
  - rms (overall volume) and transient (sudden volume jumps) to speed/slow nodes
*/
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.dataArray = null;
    this.waveformArray = null;
    this.source = null;
    this.audioEl = null;
    this.stream = null;
    this.mode = null;
    this.onStateChange = null;
    this.onTimelineChange = null;
    this.loadController = null;
    this.mediaUrl = null;
    this.sourceVersion = 0;
    this.micPaused = false;

    // smoothed frequency levels
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;

    // rolling bass buffer for kick detection
    this.energyHistory = new Float32Array(43);
    this.historyIndex = 0;
    this.shockwave = 0;

    // 8 smoothed spectrum bars
    this.bars = new Float32Array(8);
    this.activity = 0;
    this.transient = 0;
    this.previousRms = 0;
  }

  // lazy-create audio context
  async initContext() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.minDecibels = -90;
      this.analyser.maxDecibels = -20;
      this.analyser.smoothingTimeConstant = 0.55;
      this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
      this.waveformArray = new Uint8Array(this.analyser.fftSize);
      // second output that the recorder listens to
      this.recordingDest = this.ctx.createMediaStreamDestination();
      this.ctx.addEventListener('statechange', () => this.notifyState());
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  get isPlaying() {
    if (this.mode === 'file') return !!this.audioEl && !this.audioEl.paused && !this.audioEl.ended && !this.audioEl.error && this.ctx?.state === 'running';
    return this.mode === 'mic' && !this.micPaused && this.ctx?.state === 'running';
  }

  notifyState() {
    this.onStateChange?.();
    this.notifyTimeline();
  }

  notifyTimeline() {
    this.onTimelineChange?.({
      available: this.mode === 'file',
      time: this.audioEl?.currentTime || 0,
      duration: Number.isFinite(this.audioEl?.duration) ? this.audioEl.duration : 0,
    });
  }

  seek(seconds) {
    const el = this.audioEl;
    if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
    el.currentTime = Math.max(0, Math.min(seconds, el.duration));
    this.notifyTimeline();
  }

  // play audio file or url on loop
  async playUrl(url) {
    const ready = this.initContext();
    this.disconnectSource();
    const version = this.sourceVersion;
    const controller = new AbortController();
    this.loadController = controller;

    // Download saved tracks first so playback and seeking use a local media URL.
    // Keep the original local upload URL when one is already available.
    let playableUrl = url;
    try {
      if (/^https?:\/\//i.test(url)) {
        const [response] = await Promise.all([fetch(url, { signal: controller.signal }), ready]);
        if (!response.ok) throw new Error(`Audio download failed (${response.status})`);
        const blob = await response.blob();
        if (version !== this.sourceVersion) return false;
        playableUrl = URL.createObjectURL(blob);
        this.mediaUrl = playableUrl;
      } else {
        await ready;
        if (version !== this.sourceVersion) return false;
      }
    } catch (err) {
      if (version !== this.sourceVersion) return false;
      this.disconnectSource();
      throw err;
    }

    const element = new Audio();
    element.crossOrigin = 'anonymous';
    element.loop = true;
    this.audioEl = element;

    this.source = this.ctx.createMediaElementSource(element);
    this.source.connect(this.analyser);
    this.source.connect(this.ctx.destination);
    this.source.connect(this.recordingDest);
    this.mode = 'file';
    for (const event of ['play', 'playing', 'pause', 'ended', 'error']) {
      element.addEventListener(event, () => {
        if (this.audioEl === element) this.notifyState();
      });
    }
    for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'seeked']) {
      element.addEventListener(event, () => {
        if (this.audioEl === element) this.notifyTimeline();
      });
    }
    element.src = playableUrl;
    try {
      await Promise.all([ready, element.play()]);
      if (version === this.sourceVersion) this.notifyState();
      return version === this.sourceVersion;
    } catch (err) {
      if (version !== this.sourceVersion) return false;
      if (version === this.sourceVersion) this.disconnectSource();
      throw err;
    }
  }

  // hook up mic without speaker output
  async useMicrophone() {
    const ready = this.initContext();
    this.disconnectSource();
    const version = this.sourceVersion;
    const [, stream] = await Promise.all([ready, navigator.mediaDevices.getUserMedia({ audio: true })]);
    if (version !== this.sourceVersion) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.analyser);
    this.source.connect(this.recordingDest);
    this.mode = 'mic';
    this.micPaused = false;
    this.notifyState();
  }

  // audio stream for recordings; stays the same when the track or mic changes
  getRecordingStream() {
    if (!this.ctx) this.initContext();
    return this.recordingDest.stream;
  }

  async resume() {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.mode === 'file' && this.audioEl) {
      await this.audioEl.play();
    } else if (this.mode === 'mic' && this.stream) {
      this.stream.getAudioTracks().forEach((track) => { track.enabled = true; });
      this.micPaused = false;
    }
    this.notifyState();
  }

  pause() {
    if (this.mode === 'file' && this.audioEl) {
      this.audioEl.pause();
    } else if (this.mode === 'mic' && this.ctx && this.ctx.state === 'running') {
      this.stream?.getAudioTracks().forEach((track) => { track.enabled = false; });
      this.micPaused = true;
    }
    this.notifyState();
  }

  // stop and clean up current input
  disconnectSource() {
    this.sourceVersion++;
    this.loadController?.abort();
    this.loadController = null;
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }
    if (this.mediaUrl) {
      URL.revokeObjectURL(this.mediaUrl);
      this.mediaUrl = null;
    }
    this.mode = null;
    this.micPaused = false;
    this.notifyState();
  }

  // pull latest bass, mid, treble + shockwave
  update(sensitivity = 1.2) {
    if (!this.analyser) {
      for (let i = 0; i < this.bars.length; i++) this.bars[i] *= 0.9;
      return { bass: 0, mid: 0, treble: 0, shockwave: 0, bars: this.bars };
    }

    this.analyser.getByteFrequencyData(this.dataArray);
    this.analyser.getByteTimeDomainData(this.waveformArray);

    let squareSum = 0;
    for (let i = 0; i < this.waveformArray.length; i++) {
      const sample = (this.waveformArray[i] - 128) / 128;
      squareSum += sample * sample;
    }
    const rms = Math.sqrt(squareSum / this.waveformArray.length);
    const rawActivity = Math.max(0, Math.min(1, (rms - 0.008) / 0.085));
    const attack = rawActivity > this.activity ? 0.42 : 0.08;
    this.activity += (rawActivity - this.activity) * attack;
    const rmsRise = Math.max(0, rms - this.previousRms);
    this.previousRms = rms;
    this.transient = Math.max(this.transient * 0.84, Math.min(1, rmsRise * 10));

    // average a range of fft bins
    const avg = (start, end) => {
      let sum = 0;
      for (let i = start; i < end; i++) sum += this.dataArray[i];
      return (sum / (end - start) / 255) * sensitivity;
    };

    // Logarithmic frequency bands, with peak response so narrow tones show up.
    const maxBin = this.dataArray.length;
    const ranges = Array.from({ length: 8 }, (_, i) => {
      const start = Math.max(1, Math.floor(1.5 * Math.pow(maxBin / 1.5, i / 8)));
      const end = Math.max(start + 1, Math.floor(1.5 * Math.pow(maxBin / 1.5, (i + 1) / 8)));
      return [start, Math.min(maxBin, end)];
    });
    for (let i = 0; i < ranges.length; i++) {
      const [start, end] = ranges[i];
      let peak = 0;
      for (let bin = start; bin < end; bin++) peak = Math.max(peak, this.dataArray[bin] / 255);
      const level = Math.max(0, Math.min(1, (peak - 0.055) * 1.65 * sensitivity));
      this.bars[i] += (level - this.bars[i]) * (level > this.bars[i] ? 0.55 : 0.12);
    }

    const rawBass = Math.min(avg(0, 10), 1.0);
    const rawMid = Math.min(avg(10, 80), 1.0);
    const rawTreble = Math.min(avg(80, 200), 1.0);

    // lerp for smoother motion
    this.bass += (rawBass - this.bass) * 0.25;
    this.mid += (rawMid - this.mid) * 0.2;
    this.treble += (rawTreble - this.treble) * 0.2;

    // spike check against recent average
    let historySum = 0;
    for (let i = 0; i < this.energyHistory.length; i++) {
      historySum += this.energyHistory[i];
    }
    const localAvg = historySum / this.energyHistory.length;

    if (rawBass > localAvg * 1.3 && rawBass > 0.35) {
      this.shockwave = 1.0;
    } else {
      this.shockwave *= 0.92;
    }

    this.energyHistory[this.historyIndex] = rawBass;
    this.historyIndex = (this.historyIndex + 1) % this.energyHistory.length;

    return {
      bass: this.bass,
      mid: this.mid,
      treble: this.treble,
      shockwave: this.shockwave,
      bars: this.bars,
      activity: this.activity,
      transient: this.transient,
    };
  }
}
