// BPM detector - algorithmic core, no AudioContext or DOM.
// holds all the math: spectral flux, Fourier tempogram, autocorrelation,
// final tempo pick + octave lock.
// browser wrapper: bpm.js (over AnalyserNode + requestAnimationFrame)

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BpmCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  const DB_FLOOR    = -100;     // clip -Infinity dB to this (so diffs work)
  const BUFFER_SECS = 8;        // novelty held in the ring buffer
  const WARMUP_SECS = 2;        // minimum data before the first estimate
  const BPM_MIN     = 60;
  const BPM_MAX     = 200;

  class BpmCore {
    constructor(fps = 60) {
      this._fps = fps;
      this._bufLen = Math.ceil(BUFFER_SECS * this._fps);
      this._flux = new Float32Array(this._bufLen);
      this._fluxIdx = 0;
      this._fluxFilled = 0;
      this._prevSpec = null;     // allocated on first addFrame() to match spectrum length

      // BPM estimate history for octave lock + median. rolling, keeps last 10
      // (~10 seconds when callers update once a second).
      this._bpmHistory = [];
      this._bpmStable  = 0;
    }

    // resize the buffer when fps estimate changes (browser corrects fps a few times at startup)
    setFps(fps) {
      if (fps === this._fps) return;
      this._fps = fps;
      const newLen = Math.ceil(BUFFER_SECS * this._fps);
      if (newLen === this._bufLen) return;
      const newFlux = new Float32Array(newLen);
      const copyLen = Math.min(this._fluxFilled, newLen);
      for (let i = 0; i < copyLen; i++) {
        newFlux[i] = this._flux[(this._fluxIdx - copyLen + i + this._bufLen) % this._bufLen];
      }
      this._flux = newFlux;
      this._bufLen = newLen;
      this._fluxIdx = copyLen % newLen;
      this._fluxFilled = copyLen;
    }

    // add one spectrum frame (dB values, same shape AnalyserNode in the browser or
    // computeSpectrum() in the offline path produce).
    // returns the spectral flux for this frame (used by the debug HUD).
    addFrame(specDb) {
      if (this._prevSpec === null || this._prevSpec.length !== specDb.length) {
        this._prevSpec = new Float32Array(specDb.length).fill(DB_FLOOR);
      }

      // spectral flux = sum of positive dB changes between consecutive frames.
      // positive only because we look for onsets (rising energy, not falling).
      let flux = 0;
      for (let i = 0; i < specDb.length; i++) {
        let cur = specDb[i];
        if (!Number.isFinite(cur) || cur < DB_FLOOR) cur = DB_FLOOR;
        const diff = cur - this._prevSpec[i];
        if (diff > 0) flux += diff;
        this._prevSpec[i] = cur;
      }

      this._flux[this._fluxIdx] = flux;
      this._fluxIdx = (this._fluxIdx + 1) % this._bufLen;
      if (this._fluxFilled < this._bufLen) this._fluxFilled++;

      return flux;
    }

    // seconds of novelty data we have so far (for UI progress bar / warmup check)
    secondsFilled() { return this._fluxFilled / this._fps; }
    warmupSeconds() { return WARMUP_SECS; }
    isWarm() { return this.secondsFilled() >= WARMUP_SECS; }

    // compute BPM from the current buffer. returns 0 when there is not enough data.
    // algorithm: combine Fourier tempogram (boosts multiples) with autocorrelation
    // (boosts fractions). false harmonics cancel out, the fundamental wins.
    estimateBpm() {
      const n = this._fluxFilled;
      if (n === 0) return 0;

      // pull the full novelty trace out of the ring buffer in order
      const signal = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        signal[i] = this._flux[(this._fluxIdx - n + i + this._bufLen) % this._bufLen];
      }

      // zero-center the signal, otherwise the tempogram sees the DC bias
      let mean = 0;
      for (let i = 0; i < n; i++) mean += signal[i];
      mean /= n;
      for (let i = 0; i < n; i++) signal[i] -= mean;

      // lag range matching BPM_MIN..BPM_MAX at the current fps
      const lagMax = Math.floor(this._fps * 60 / BPM_MIN);
      const lagMin = Math.ceil (this._fps * 60 / BPM_MAX);
      if (lagMax >= n) return 0;

      const fourierScores = this._fourierTempogram(signal, n, lagMin, lagMax);

      const acScores = new Float32Array(lagMax + 1);
      let acMax = 1e-9;
      for (let lag = lagMin; lag <= lagMax; lag++) {
        acScores[lag] = this._acAt(signal, n, lag);
        if (acScores[lag] > acMax) acMax = acScores[lag];
      }

      let bestScore = -Infinity;
      let bestLag = -1;
      for (let lag = lagMin; lag <= lagMax; lag++) {
        const acNorm = acScores[lag] / acMax;
        const combined = acNorm + fourierScores[lag];
        if (combined > bestScore) {
          bestScore = combined;
          bestLag = lag;
        }
      }

      if (bestLag <= 0) return 0;
      return this._fps * 60 / bestLag;
    }

    reset() {
      this._flux.fill(0);
      this._fluxIdx = 0;
      this._fluxFilled = 0;
      this._prevSpec = null;
      this._bpmHistory = [];
      this._bpmStable = 0;
    }

    // octave lock + rolling median.
    // for each new raw estimate:
    //   1) if it lies within 8% of half or double the current stable BPM,
    //      snap it back into the stable octave (catches dnb-as-halftempo etc.)
    //   2) push into rolling history (last 10), use the median as the
    //      stable value.
    // the snap costs some responsiveness on real tempo changes but most
    // popular music holds tempo, so the trade is worth it.
    stableBpm(rawBpm) {
      if (!(rawBpm > 0)) return this._bpmStable;

      let bpm = rawBpm;
      if (this._bpmStable > 0) {
        const half = this._bpmStable / 2;
        const dbl  = this._bpmStable * 2;
        if (Math.abs(bpm - half) / half < 0.08)      bpm = bpm * 2;
        else if (Math.abs(bpm - dbl)  / dbl  < 0.08) bpm = bpm / 2;
      }

      this._bpmHistory.push(bpm);
      if (this._bpmHistory.length > 10) this._bpmHistory.shift();

      const sorted = [...this._bpmHistory].sort((a, b) => a - b);
      this._bpmStable = sorted[Math.floor(sorted.length / 2)];
      return this._bpmStable;
    }

    // last stable BPM (0 until the first stableBpm() call goes through)
    currentStableBpm() { return this._bpmStable; }

    // private helpers

    // F(lag) = |Sum signal[n] * exp(-2*PI*i * n / lag)|
    // for each lag we compute a DFT bin at the tempo frequency that matches it.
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

  return BpmCore;
});
