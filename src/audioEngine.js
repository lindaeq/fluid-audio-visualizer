// handles web audio fft + beat detection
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
  initContext() {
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
