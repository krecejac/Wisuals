// beat tracker - algorithmic core, no AudioContext or DOM.
// based on: Meier, Chiu, Muller (2024) - "Real-time Beat Tracking with PLP".
// algorithm: PLP (Preferred Local Period) overlap-add over the spectral
// flux novelty. each hop drops a Hann*cosine kernel with period matching
// the current BPM into a ring buffer, peak picking with an adaptive
// threshold returns the beat times.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BeatCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  const DB_FLOOR        = -100;
  const HOP_MS          = 50;
  const KERNEL_PERIODS  = 4;
  const PEAK_HISTORY_S  = 2.0;
  const PEAK_FACTOR     = 1.0;
  const REFRACTORY      = 0.9;
  const PLP_BUF_LEN     = 512;

  class BeatCore {
    // getBpm: () => current BPM estimate (called every hop to size the kernel)
    constructor(getBpm) {
      this.getBpm = getBpm;

      this._fluxAcc = 0;
      this._fluxN   = 0;
      this._prevSpec = null;

      this._plp = new Float64Array(PLP_BUF_LEN);
      this._hopCount = 0;

      const histLen = Math.ceil(PEAK_HISTORY_S * 1000 / HOP_MS);
      this._peakHist = new Float64Array(histLen);
      this._peakHistIdx = 0;
      this._peakHistFilled = 0;

      this._lastBeatHop = -Infinity;

      // callback for the production wrapper.
      this.onBeat = null;
      this._beatHopBuffer = [];
    }

    // add a spectrum frame (browser calls this every RAF). accumulates flux for the next hop.
    addFrame(specDb) {
      if (this._prevSpec === null || this._prevSpec.length !== specDb.length) {
        this._prevSpec = new Float32Array(specDb.length).fill(DB_FLOOR);
      }
      let flux = 0;
      for (let k = 0; k < specDb.length; k++) {
        let cur = specDb[k];
        if (cur < DB_FLOOR) cur = DB_FLOOR;
        const diff = cur - this._prevSpec[k];
        if (diff > 0) flux += diff;
        this._prevSpec[k] = cur;
      }
      this._fluxAcc += flux;
      this._fluxN++;
    }

    // process a hop (every HOP_MS). returns the hop index where a beat fired, or null.
    processHop() {
      const fps = 1000 / HOP_MS;
      const flux = this._fluxN > 0 ? this._fluxAcc / this._fluxN : 0;
      this._fluxAcc = 0;
      this._fluxN = 0;

      const bpm = this.getBpm();
      const cur = this._hopCount % PLP_BUF_LEN;

      this._addKernel(flux, bpm, cur, fps);
      const beat = this._pickPeak(cur);
      this._hopCount++;

      if (beat !== null) {
        this._beatHopBuffer.push(beat);
        if (this.onBeat) this.onBeat();
      }
      return beat;
    }

    // offline helper: returns the hop indices where beats fired, drains the buffer
    popBeats() {
      const out = this._beatHopBuffer;
      this._beatHopBuffer = [];
      return out;
    }

    static get HOP_MS() { return HOP_MS; }

    // overlap-add a kernel into the PLP buffer. kernel shape = Hann envelope
    // * cosine with period of the current BPM, so bumps line up where beats
    // should land.
    _addKernel(flux, bpm, cur, fps) {
      if (bpm <= 0 || flux <= 0) return;
      const periodHops = fps * 60 / bpm;
      // kernel covers KERNEL_PERIODS beat periods (default 4 beats ahead)
      const winLen = Math.max(2, Math.round(KERNEL_PERIODS * periodHops));
      for (let j = 0; j < winLen; j++) {
        const hann = 0.5 * (1 - Math.cos(2 * Math.PI * j / winLen));
        const cosine = Math.cos(2 * Math.PI * (bpm / 60) * (j / fps));
        // only positive half of the cosine, negative part would push the buffer below zero
        const kernel = hann * Math.max(0, cosine);
        const idx = (cur + j) % PLP_BUF_LEN;
        this._plp[idx] += flux * kernel;
      }
    }

    // local maximum in the PLP buffer, looking one hop back (so we can compare
    // to both neighbours). adaptive threshold = moving average over the last
    // PEAK_HISTORY_S seconds.
    _pickPeak(cur) {
      if (this._hopCount < 2) return null;
      // p1 = hop we evaluate, p2 = one hop earlier (for neighbour comparison)
      const p2 = (this._hopCount - 2) % PLP_BUF_LEN;
      const p1 = (this._hopCount - 1) % PLP_BUF_LEN;
      const v = this._plp[p1];

      // ring buffer of past values for the adaptive threshold
      this._peakHist[this._peakHistIdx] = v;
      this._peakHistIdx = (this._peakHistIdx + 1) % this._peakHist.length;
      if (this._peakHistFilled < this._peakHist.length) this._peakHistFilled++;

      let mean = 0;
      for (let i = 0; i < this._peakHistFilled; i++) mean += this._peakHist[i];
      mean /= this._peakHistFilled;
      const threshold = mean * PEAK_FACTOR;

      // refractory - after firing a beat we can't fire another sooner than
      // REFRACTORY * (60/BPM) seconds, otherwise we get double hits
      const bpm = this.getBpm();
      const minGapHops = bpm > 0 ? (1000 / HOP_MS) * 60 / bpm * REFRACTORY : 0;
      const sinceLast = (this._hopCount - 1) - this._lastBeatHop;

      let beatHop = null;
      // peak = above threshold, higher than both neighbours, and far enough from the last beat
      if (v > threshold && v >= this._plp[p2] && v >= this._plp[cur] && sinceLast >= minGapHops) {
        this._lastBeatHop = this._hopCount - 1;
        beatHop = this._hopCount - 1;
      }
      // clear the processed hop - when the ring buffer wraps around, old
      // values must not add up with new kernels
      this._plp[p1] = 0;
      return beatHop;
    }
  }

  return BeatCore;
});
