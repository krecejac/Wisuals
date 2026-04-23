(function () {
/**
 * Real-time beat tracker — PLP (Preferred Local Period)
 *
 * Algorithm mirrors evaluate.py / algo_plp_realtime:
 *   1. Spectral flux novelty function (dB spectrogram, clamped at DB_FLOOR)
 *   2. Per-hop BPM from external callback (bpm.js autocorrelation)
 *   3. PLP overlap-add: each hop contributes a Hann×cosine kernel of length
 *      KERNEL_PERIODS × beat_period into a ring buffer of future positions
 *   4. Peak picking with adaptive threshold on the PLP ring buffer
 *      (1-hop delay so the "next" sample is available for local-max check)
 */

const FFT_SIZE        = 2048;
const DB_FLOOR        = -100;
const HOP_MS          = 50;           // hop interval (ms)
const KERNEL_PERIODS  = 4;            // kernel spans this many beat periods (4 = looks 4 beats ahead, more stable)
const PEAK_HISTORY_S  = 2.0;          // adaptive threshold window (s)
const PEAK_FACTOR     = 1.0;          // threshold = mean(PLP history) × this
const REFRACTORY      = 0.9;          // min gap between beats as fraction of beat period (90% = strict)
const PLP_BUF_LEN     = 512;          // ring buffer size; >> max kernel (~40 hops at 60 BPM)

class BeatTracker {
  /**
   * @param {AudioContext} audioContext
   * @param {function(): number} getBpm  — callback returning current BPM estimate
   */
  constructor(audioContext, getBpm) {
    this.ctx    = audioContext;
    this.getBpm = getBpm;

    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;

    this._specSize = this.analyser.frequencyBinCount;
    this._prevSpec = new Float32Array(this._specSize).fill(DB_FLOOR);

    // rAF flux accumulation (averaged per hop)
    this._fluxAcc = 0;
    this._fluxN   = 0;

    // PLP ring buffer
    this._plp      = new Float64Array(PLP_BUF_LEN);
    this._hopCount = 0;

    // Adaptive threshold history
    const histLen           = Math.ceil(PEAK_HISTORY_S * 1000 / HOP_MS);
    this._peakHist          = new Float64Array(histLen);
    this._peakHistIdx       = 0;
    this._peakHistFilled    = 0;

    this._lastBeatHop = -Infinity;   // hop index of last fired beat (refractory)

    // Callbacks
    this.onBeat     = null;   // () => void
    this.onProgress = null;   // (plpValue, threshold) => void

    this._rafId    = null;
    this._hopTimer = null;
    this._running  = false;
  }

  connect(sourceNode) {
    sourceNode.connect(this.analyser);
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._loop();
    this._hopTimer = setInterval(() => this._processHop(), HOP_MS);
  }

  stop() {
    this._running = false;
    if (this._rafId)    cancelAnimationFrame(this._rafId);
    if (this._hopTimer) clearInterval(this._hopTimer);
    this._rafId = this._hopTimer = null;
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  _loop() {
    if (!this._running) return;
    this._rafId = requestAnimationFrame(() => this._loop());

    const spec = new Float32Array(this._specSize);
    this.analyser.getFloatFrequencyData(spec);

    let flux = 0;
    for (let k = 0; k < this._specSize; k++) {
      // Clamp na DB_FLOOR — getFloatFrequencyData muze vratit -Infinity
      // pro uplne ticho (ciste tab audio), coz by dalo diff = +Infinity
      // a rozbilo PLP. Normalni signal je vzdycky nad -100 dB, takze
      // tohle nezmeni beat tracking pro bezne vstupy.
      if (spec[k] < DB_FLOOR) spec[k] = DB_FLOOR;
      const diff = spec[k] - this._prevSpec[k];
      if (diff > 0) flux += diff;
    }
    this._prevSpec.set(spec);

    this._fluxAcc += flux;
    this._fluxN++;
  }

  _processHop() {
    const fps = 1000 / HOP_MS;  // 20 hops/s

    const flux = this._fluxN > 0 ? this._fluxAcc / this._fluxN : 0;
    this._fluxAcc = 0;
    this._fluxN   = 0;

    const bpm = this.getBpm();
    const cur  = this._hopCount % PLP_BUF_LEN;

    this._addKernel(flux, bpm, cur, fps);
    this._pickPeak(cur);
    this._hopCount++;
  }

  _addKernel(flux, bpm, cur, fps) {
    if (bpm <= 0 || flux <= 0) return;

    const periodHops = fps * 60 / bpm;
    const winLen     = Math.max(2, Math.round(KERNEL_PERIODS * periodHops));

    for (let j = 0; j < winLen; j++) {
      const hann   = .5 * (1 - Math.cos(2 * Math.PI * j / winLen));
      const cosine = Math.cos(2 * Math.PI * (bpm / 60) * (j / fps));
      const kernel = hann * Math.max(0, cosine);
      const idx    = (cur + j) % PLP_BUF_LEN;
      this._plp[idx] += flux * kernel;
    }
  }

  _pickPeak(cur) {
    if (this._hopCount < 2) return;

    const p2 = (this._hopCount - 2) % PLP_BUF_LEN;
    const p1 = (this._hopCount - 1) % PLP_BUF_LEN;
    const v  = this._plp[p1];

    // Adaptive threshold
    this._peakHist[this._peakHistIdx] = v;
    this._peakHistIdx = (this._peakHistIdx + 1) % this._peakHist.length;
    if (this._peakHistFilled < this._peakHist.length) this._peakHistFilled++;

    let mean = 0;
    for (let i = 0; i < this._peakHistFilled; i++) mean += this._peakHist[i];
    mean /= this._peakHistFilled;
    const threshold = mean * PEAK_FACTOR;

    if (this.onProgress) this.onProgress(v, threshold);

    const bpm = this.getBpm();
    const minGapHops = bpm > 0 ? (1000 / HOP_MS) * 60 / bpm * REFRACTORY : 0;
    const sinceLastBeat = (this._hopCount - 1) - this._lastBeatHop;

    if (v > threshold && v >= this._plp[p2] && v >= this._plp[cur]
        && sinceLastBeat >= minGapHops) {
      this._lastBeatHop = this._hopCount - 1;
      if (this.onBeat) this.onBeat();
    }

    // Free p1 — all kernels that could reach it have already been written
    this._plp[p1] = 0;
  }
}

window.BeatTracker = BeatTracker;
})();
