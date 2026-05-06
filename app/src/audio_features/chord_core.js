// Chord detector — algoritmicke jadro (zadne AudioContext / DOM).
// Sdileny modul pro produkcni browser chord.js i offline harness
// v Audio_Features/Chord/testing/.
//
// Algoritmus: HPCP chroma + EMA (kratsi tau nez Key, taktova uroven)
//             + Pearson korelace s 24 triad templates (12 maj + 12 min).

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChordCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  const SMOOTH_TAU = 1.5;
  const FREQ_MIN = 130.81;
  const FREQ_MAX = 4186.0;
  const HPCP_HARMONICS = 8;
  const HPCP_HARMONIC_S = 0.6;
  const HPCP_WINDOW_L = 4 / 3;
  const HPCP_PEAK_DB = -80;

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  function buildTemplates() {
    // Sparse triad templates: maj = [0, 4, 7], min = [0, 3, 7], L1 normalizovane.
    const out = [];
    for (let r = 0; r < 12; r++) {
      const maj = new Float32Array(12);
      const min = new Float32Array(12);
      for (const i of [0, 4, 7]) maj[(r + i) % 12] = 1 / 3;
      for (const i of [0, 3, 7]) min[(r + i) % 12] = 1 / 3;
      out.push({ name: NOTE_NAMES[r], root: r, mode: 'maj', template: maj });
      out.push({ name: NOTE_NAMES[r] + 'm', root: r, mode: 'min', template: min });
    }
    return out;
  }

  function pearson(x, t) {
    let mx = 0, mt = 0;
    for (let i = 0; i < 12; i++) { mx += x[i]; mt += t[i]; }
    mx /= 12; mt /= 12;
    let num = 0, sx2 = 0, st2 = 0;
    for (let i = 0; i < 12; i++) {
      const dx = x[i] - mx, dt = t[i] - mt;
      num += dx * dt; sx2 += dx * dx; st2 += dt * dt;
    }
    const denom = Math.sqrt(sx2 * st2);
    return denom < 1e-9 ? 0 : num / denom;
  }

  class ChordCore {
    constructor(sampleRate, fftSize) {
      this._fs = sampleRate;
      this._fftSize = fftSize;
      const N = fftSize / 2;
      this._minBin = Math.max(1, Math.ceil(FREQ_MIN * fftSize / sampleRate));
      this._maxBin = Math.min(N - 1, Math.floor(FREQ_MAX * fftSize / sampleRate));
      this._hWeights = new Float64Array(HPCP_HARMONICS);
      for (let h = 0; h < HPCP_HARMONICS; h++) {
        this._hWeights[h] = Math.pow(HPCP_HARMONIC_S, h);
      }
      this._templates = buildTemplates();
      this._chroma = new Float32Array(12);
      this._lastTs = null;
    }

    addFrame(specDb, dt) {
      const raw = this._computeHPCP(specDb);
      let alpha = 0.0;
      if (this._lastTs !== null && dt > 0) {
        alpha = Math.exp(-Math.min(dt, 0.5) / SMOOTH_TAU);
      }
      this._lastTs = (this._lastTs || 0) + dt;
      for (let c = 0; c < 12; c++) {
        this._chroma[c] = alpha * this._chroma[c] + (1 - alpha) * raw[c];
      }
    }

    /** Vrati nejlepsi akord ("C", "F#m" atd.) z aktualniho chroma. */
    estimateChord() {
      let bestName = '', bestCorr = -Infinity, bestRoot = -1, bestMode = '';
      for (const t of this._templates) {
        const c = pearson(this._chroma, t.template);
        if (c > bestCorr) { bestCorr = c; bestName = t.name; bestRoot = t.root; bestMode = t.mode; }
      }
      return { name: bestName, corr: bestCorr, root: bestRoot, mode: bestMode };
    }

    reset() { this._chroma.fill(0); this._lastTs = null; }
    get chroma() { return this._chroma; }

    _computeHPCP(specDb) {
      const raw = new Float32Array(12);
      const fs = this._fs, fftSize = this._fftSize;
      for (let k = this._minBin; k <= this._maxBin; k++) {
        if (specDb[k] <= specDb[k - 1] || specDb[k] <= specDb[k + 1]) continue;
        if (specDb[k] < HPCP_PEAK_DB) continue;
        const y1 = specDb[k - 1], y2 = specDb[k], y3 = specDb[k + 1];
        const denom = y1 - 2 * y2 + y3;
        const delta = denom !== 0 ? 0.5 * (y1 - y3) / denom : 0;
        const refinedBin = k + delta;
        const refinedDb = y2 - 0.25 * (y1 - y3) * delta;
        const peakPower = Math.pow(10, refinedDb / 10);
        const fFund = refinedBin * fs / fftSize;
        if (fFund < FREQ_MIN || fFund > FREQ_MAX) continue;
        for (let h = 0; h < HPCP_HARMONICS; h++) {
          const fh = fFund * (h + 1);
          if (fh > FREQ_MAX) break;
          const pc = ((12 * Math.log2(fh / 440) + 9) % 12 + 12) % 12;
          for (let c = 0; c < 12; c++) {
            let d = Math.abs(pc - c);
            if (d > 6) d = 12 - d;
            if (d > HPCP_WINDOW_L) continue;
            const cosArg = Math.cos(Math.PI * d / (2 * HPCP_WINDOW_L));
            const w = cosArg * cosArg;
            raw[c] += w * peakPower * this._hWeights[h];
          }
        }
      }
      let maxVal = 0;
      for (let c = 0; c < 12; c++) if (raw[c] > maxVal) maxVal = raw[c];
      if (maxVal > 1e-12) {
        for (let c = 0; c < 12; c++) raw[c] /= maxVal;
      }
      return raw;
    }
  }

  return ChordCore;
});
