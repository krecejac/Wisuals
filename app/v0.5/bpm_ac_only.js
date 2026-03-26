/**
 * Real-time BPM detector — autokorelační verze (bez Fourierova tempogramu)
 *
 * Výsledky evaluace (9 písní, octave-corrected):
 *   Mean error: 8.1%  (librosa offline: 6.4%)
 *   7/9 písní pod 5% chybou
 *   Selhání: The Hills (33%), Moonlight Sonata (31%)
 *
 * Algorithm:
 *   1. FFT každý frame (AnalyserNode, FFT_SIZE=2048)
 *   2. Spectral flux = suma pozitivních dB rozdílů (DB_FLOOR clamp kvůli -Infinity bugu)
 *   3. Circular buffer 8 sekund
 *   4. Autokorelace + comb filter → peak lag → BPM
 *   5. Warmup 4 s, update každou sekundu
 */

const FFT_SIZE    = 2048;
const DB_FLOOR    = -100;
const BUFFER_SECS = 8;
const UPDATE_MS   = 1000;
const WARMUP_SECS = 4;
const BPM_MIN     = 60;
const BPM_MAX     = 200;

class BpmDetector {
  constructor(audioContext) {
    this.ctx = audioContext;

    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;

    this._specSize   = this.analyser.frequencyBinCount;
    this._prevSpec   = new Float32Array(this._specSize).fill(DB_FLOOR);
    this._fps        = 60;
    this._bufLen     = Math.ceil(BUFFER_SECS * this._fps);
    this._flux       = new Float32Array(this._bufLen);
    this._fluxIdx    = 0;
    this._fluxFilled = 0;

    this._currentBpm   = 0;
    this._lastUpdate   = 0;
    this._rafId        = null;
    this._lastFrameTs  = null;

    this.onBpm      = null;
    this.onProgress = null;
  }

  connect(sourceNode) { sourceNode.connect(this.analyser); }
  start() { this._loop(); }
  stop()  { if (this._rafId) cancelAnimationFrame(this._rafId); }

  _updateFps(ts) {
    if (this._lastFrameTs === null) return;
    const dt = (ts - this._lastFrameTs) / 1000;
    if (dt <= 0 || dt >= 0.5) return;
    this._fps = this._fps * 0.95 + (1 / dt) * 0.05;
    const newLen = Math.ceil(BUFFER_SECS * this._fps);
    if (newLen === this._bufLen) return;
    const newFlux = new Float32Array(newLen);
    const copyLen = Math.min(this._fluxFilled, newLen);
    for (let i = 0; i < copyLen; i++) {
      newFlux[i] = this._flux[(this._fluxIdx - copyLen + i + this._bufLen) % this._bufLen];
    }
    this._flux = newFlux; this._bufLen = newLen;
    this._fluxIdx = copyLen % newLen; this._fluxFilled = copyLen;
  }

  _loop() {
    this._rafId = requestAnimationFrame((ts) => { this._tick(ts); this._loop(); });
  }

  _tick(ts) {
    this._updateFps(ts);
    this._lastFrameTs = ts;

    const spec = new Float32Array(this._specSize);
    this.analyser.getFloatFrequencyData(spec);
    for (let i = 0; i < this._specSize; i++) {
      if (!Number.isFinite(spec[i]) || spec[i] < DB_FLOOR) spec[i] = DB_FLOOR;
    }

    let flux = 0;
    for (let i = 0; i < this._specSize; i++) {
      const diff = spec[i] - this._prevSpec[i];
      if (diff > 0) flux += diff;
    }
    this._prevSpec.set(spec);

    this._flux[this._fluxIdx] = flux;
    this._fluxIdx = (this._fluxIdx + 1) % this._bufLen;
    if (this._fluxFilled < this._bufLen) this._fluxFilled++;

    const secsFilled = this._fluxFilled / this._fps;
    if (this.onProgress) this.onProgress(secsFilled, WARMUP_SECS);

    const now = performance.now();
    if (now - this._lastUpdate > UPDATE_MS && secsFilled >= WARMUP_SECS) {
      this._lastUpdate = now;
      const bpm = this._estimateBpm();
      if (bpm > 0) { this._currentBpm = bpm; if (this.onBpm) this.onBpm(bpm); }
    }
  }

  _estimateBpm() {
    const n = this._fluxFilled;
    const signal = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      signal[i] = this._flux[(this._fluxIdx - n + i + this._bufLen) % this._bufLen];
    }

    let mean = 0;
    for (let i = 0; i < n; i++) mean += signal[i];
    mean /= n;
    for (let i = 0; i < n; i++) signal[i] -= mean;

    const lagMax = Math.floor(this._fps * 60 / BPM_MIN);
    const lagMin = Math.ceil (this._fps * 60 / BPM_MAX);
    if (lagMax >= n) return 0;

    let bestAc = -Infinity, bestLag = -1;
    for (let lag = lagMin; lag <= lagMax; lag++) {
      let ac = this._acAt(signal, n, lag);
      if (lag * 2 <= lagMax) ac += 0.5 * this._acAt(signal, n, lag * 2);
      if (lag / 2 >= lagMin) ac += 0.5 * this._acAt(signal, n, Math.round(lag / 2));
      if (ac > bestAc) { bestAc = ac; bestLag = lag; }
    }

    if (bestLag <= 0) return 0;
    return this._fps * 60 / bestLag;
  }

  _acAt(signal, n, lag) {
    if (lag <= 0 || lag >= n) return 0;
    let ac = 0;
    const len = n - lag;
    for (let i = 0; i < len; i++) ac += signal[i] * signal[i + lag];
    return ac / len;
  }
}

export { BpmDetector };
