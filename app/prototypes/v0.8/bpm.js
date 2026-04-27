(function () {
/**
 * Real-time BPM detector
 *
 * Algorithm:
 *   1. FFT each frame (AnalyserNode)
 *   2. Spectral flux = sum of positive differences between consecutive spectra
 *   3. Store flux in a circular buffer (~8 s at 60 fps)
 *   4. Autocorrelation on the buffer
 *   5. Find peak lag in [60, 200] BPM range → tempo
 *   6. Update display every 1 s (after 4 s warmup)
 */

const FFT_SIZE    = 2048;
const DB_FLOOR    = -100;             // clamp -Infinity dB values to this
const BUFFER_SECS = 8;                // how many seconds of flux to keep
const UPDATE_MS   = 1000;            // how often to re-estimate BPM (ms)
const WARMUP_SECS = 2;               // seconds of data needed before first estimate
const BPM_MIN     = 60;
const BPM_MAX     = 200;

class BpmDetector {
  constructor(audioContext) {
    this.ctx = audioContext;

    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;  // no smoothing — we want raw differences

    this._specSize   = this.analyser.frequencyBinCount;  // FFT_SIZE / 2
    this._prevSpec   = new Float32Array(this._specSize).fill(DB_FLOOR);
    this._fps        = 60;                              // estimated frames-per-second
    this._bufLen     = Math.ceil(BUFFER_SECS * this._fps);
    this._flux       = new Float32Array(this._bufLen);
    this._fluxIdx    = 0;
    this._fluxFilled = 0;

    this._currentBpm   = 0;
    this._lastUpdate   = 0;
    this._rafId        = null;
    this._lastFrameTs  = null;

    this.onBpm      = null;   // callback: (bpm: number) => void
    this.onProgress = null;   // callback: (seconds: number, needed: number) => void
  }

  /** Connect a source node to this detector. */
  connect(sourceNode) {
    sourceNode.connect(this.analyser);
  }

  start() {
    this._loop();
  }

  stop() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
  }

  // ── Private ──────────────────────────────────────────────────────────────

  _updateFps(ts) {
    if (this._lastFrameTs === null) return;
    const dt = (ts - this._lastFrameTs) / 1000;
    if (dt <= 0 || dt >= 0.5) return;  // ignore huge gaps (tab hidden etc.)
    this._fps = this._fps * 0.95 + (1 / dt) * 0.05;
    const newLen = Math.ceil(BUFFER_SECS * this._fps);
    if (newLen === this._bufLen) return;
    const newFlux  = new Float32Array(newLen);
    const copyLen  = Math.min(this._fluxFilled, newLen);
    for (let i = 0; i < copyLen; i++) {
      newFlux[i] = this._flux[(this._fluxIdx - copyLen + i + this._bufLen) % this._bufLen];
    }
    this._flux       = newFlux;
    this._bufLen     = newLen;
    this._fluxIdx    = copyLen % newLen;
    this._fluxFilled = copyLen;
  }

  _loop() {
    this._rafId = requestAnimationFrame((ts) => {
      this._tick(ts);
      this._loop();
    });
  }

  _tick(ts) {
    this._updateFps(ts);
    this._lastFrameTs = ts;

    // Get current spectrum — clamp -Infinity to DB_FLOOR so diffs are finite
    const spec = new Float32Array(this._specSize);
    this.analyser.getFloatFrequencyData(spec);
    for (let i = 0; i < this._specSize; i++) {
      if (!Number.isFinite(spec[i]) || spec[i] < DB_FLOOR) spec[i] = DB_FLOOR;
    }

    // Spectral flux: sum of positive dB differences (onset strength)
    let flux = 0;
    for (let i = 0; i < this._specSize; i++) {
      const diff = spec[i] - this._prevSpec[i];
      if (diff > 0) flux += diff;
    }
    this._prevSpec.set(spec);

    // Store in circular buffer
    this._flux[this._fluxIdx] = flux;
    this._fluxIdx = (this._fluxIdx + 1) % this._bufLen;
    if (this._fluxFilled < this._bufLen) this._fluxFilled++;

    // Progress callback
    const secsFilled = this._fluxFilled / this._fps;
    if (this.onProgress) this.onProgress(secsFilled, WARMUP_SECS);

    // Re-estimate BPM periodically after warmup
    const now = performance.now();
    if (now - this._lastUpdate > UPDATE_MS && secsFilled >= WARMUP_SECS) {
      this._lastUpdate = now;
      const bpm = this._estimateBpm();
      if (bpm > 0) {
        this._currentBpm = bpm;
        if (this.onBpm) this.onBpm(bpm);
      }
    }
  }

  _estimateBpm() {
    // Extract filled portion of circular buffer in order
    const n = this._fluxFilled;
    const signal = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      signal[i] = this._flux[(this._fluxIdx - n + i + this._bufLen) % this._bufLen];
    }

    // Subtract mean (zero-center)
    let mean = 0;
    for (let i = 0; i < n; i++) mean += signal[i];
    mean /= n;
    for (let i = 0; i < n; i++) signal[i] -= mean;

    // Lag range for [BPM_MIN, BPM_MAX] at current fps
    const lagMax = Math.floor(this._fps * 60 / BPM_MIN);
    const lagMin = Math.ceil (this._fps * 60 / BPM_MAX);

    if (lagMax >= n) return 0;  // not enough data yet

    // Precompute Fourier scores (normalize to [0,1] for combining)
    const fourierScores = this._fourierTempogram(signal, n, lagMin, lagMax);

    // Compute autocorrelation scores (normalize to [0,1])
    const acScores = new Float32Array(lagMax + 1);
    let acMax = 1e-9;
    for (let lag = lagMin; lag <= lagMax; lag++) {
      acScores[lag] = this._acAt(signal, n, lag);
      if (acScores[lag] > acMax) acMax = acScores[lag];
    }

    // Combined score: Fourier (zdůrazňuje násobky) × Autokorelace (zdůrazňuje zlomky)
    // Prolnutím se vzájemně potlačí falešné harmoniky → zůstane fundamentální tempo
    let bestScore = -Infinity;
    let bestLag   = -1;

    for (let lag = lagMin; lag <= lagMax; lag++) {
      const acNorm  = acScores[lag] / acMax;
      const combined = acNorm + fourierScores[lag];  // obě složky sečteny

      if (combined > bestScore) {
        bestScore = combined;
        bestLag   = lag;
      }
    }

    if (bestLag <= 0) return 0;
    return this._fps * 60 / bestLag;
  }

  /**
   * Fourierův tempogram: pro každý lag spočítá |DFT| novelty funkce
   * na odpovídající frekvenci tempa.
   * F(lag) = |Σ signal[n] · exp(-2πi·n / lag)|
   * Vrací pole normalizovaných skóre [0,1] indexovaných lagem.
   */
  _fourierTempogram(signal, n, lagMin, lagMax) {
    const scores = new Float32Array(lagMax + 1);
    let maxVal = 1e-9;

    for (let lag = lagMin; lag <= lagMax; lag++) {
      let re = 0, im = 0;
      const omega = (2 * Math.PI) / lag;
      for (let i = 0; i < n; i++) {
        re += signal[i] * Math.cos(omega * i);
        im += signal[i] * Math.sin(omega * i);
      }
      scores[lag] = Math.hypot(re, im) / n;
      if (scores[lag] > maxVal) maxVal = scores[lag];
    }

    // Normalize to [0,1]
    for (let lag = lagMin; lag <= lagMax; lag++) scores[lag] /= maxVal;
    return scores;
  }

  _acAt(signal, n, lag) {
    if (lag <= 0 || lag >= n) return 0;
    let ac = 0;
    const len = n - lag;
    for (let i = 0; i < len; i++) ac += signal[i] * signal[i + lag];
    return ac / len;
  }
}

window.BpmDetector = BpmDetector;
})();

