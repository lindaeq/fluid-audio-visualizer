// handles web audio fft + beat detection
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.dataArray = null;
    this.source = null;
    this.audioEl = null;
    this.stream = null;
    this.mode = null;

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
  }

  // lazy-create audio context
  initContext() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.8;
      this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
      // second output that the recorder listens to
      this.recordingDest = this.ctx.createMediaStreamDestination();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  // play audio file or url on loop
  async playUrl(url) {
    this.initContext();
    this.disconnectSource();

    this.audioEl = new Audio(url);
    this.audioEl.crossOrigin = 'anonymous';
    this.audioEl.loop = true;

    // route file directly to speakers to avoid mic feedback later
    this.source = this.ctx.createMediaElementSource(this.audioEl);
    this.source.connect(this.analyser);
    this.source.connect(this.ctx.destination);
    this.source.connect(this.recordingDest);
    this.mode = 'file';
    await this.audioEl.play();
  }

  // hook up mic without speaker output
  async useMicrophone() {
    this.initContext();
    this.disconnectSource();

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.analyser);
    this.source.connect(this.recordingDest);
    this.mode = 'mic';
  }

  // audio stream for recordings, stays the same when the track or mic changes
  getRecordingStream() {
    if (!this.ctx) this.initContext();
    return this.recordingDest.stream;
  }

  async resume() {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.mode === 'file' && this.audioEl) {
      await this.audioEl.play();
    }
  }

  pause() {
    if (this.mode === 'file' && this.audioEl) {
      this.audioEl.pause();
    } else if (this.mode === 'mic' && this.ctx && this.ctx.state === 'running') {
      this.ctx.suspend();
    }
  }

  // stop and clean up current input
  disconnectSource() {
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
    this.mode = null;
  }

  // pull latest bass, mid, treble + shockwave
  update(sensitivity = 1.2) {
    if (!this.analyser) {
      for (let i = 0; i < this.bars.length; i++) this.bars[i] *= 0.9;
      return { bass: 0, mid: 0, treble: 0, shockwave: 0, bars: this.bars };
    }

    this.analyser.getByteFrequencyData(this.dataArray);

    // average a range of fft bins
    const avg = (start, end) => {
      let sum = 0;
      for (let i = start; i < end; i++) sum += this.dataArray[i];
      return (sum / (end - start) / 255) * sensitivity;
    };

    // log-ish bin ranges for 8 corner bars
    const ranges = [
      [0, 2],
      [2, 4],
      [4, 8],
      [8, 16],
      [16, 32],
      [32, 64],
      [64, 128],
      [128, 220],
    ];
    for (let i = 0; i < ranges.length; i++) {
      const [start, end] = ranges[i];
      const level = Math.min(avg(start, end) * 1.15, 1.0);
      this.bars[i] += (level - this.bars[i]) * 0.35;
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
    };
  }
}
