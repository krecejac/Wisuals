// Key detector — algoritmicke jadro (zadne AudioContext / DOM).
// Sdileny modul pro produkcni browser key_hpcp.js i offline test harness
// v Audio_Features/Key/testing/. Diky tomu offline evaluace pousti uplne
// stejnou matiku jako real-time detektor v aplikaci.
//
// Algoritmus (Gomez 2006):
//   1) HPCP chroma z dB spektra (peak picking + parabolicka interpolace
//      + harmonic summation + cos^2 weighting)
//   2) EMA vyhlazeni vektoru chroma
//   3) Pearsonova korelace s 24 templates (Albrecht & Shanahan dur/mol profily
//      ve vsech 12 transpositions)
//   4) Vraci nejlepsi tonum + score

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.KeyCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  const SMOOTH_TAU    = 6.0;
  const FREQ_MIN      = 130.81;
  const FREQ_MAX      = 4186.0;
  const HPCP_HARMONICS  = 8;
  const HPCP_HARMONIC_S = 0.6;
  const HPCP_WINDOW_L   = 4 / 3;
  const HPCP_PEAK_DB    = -80;

  // Albrecht & Shanahan (2013) profily, navrzene k maximalizaci dur/mol kontrastu.
  const AS_MAJOR = [0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.080, 0.008, 0.081];
  const AS_MINOR = [0.220, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052];
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  function buildProfiles() {
    const out = [];
    for (let root = 0; root < 12; root++) {
      const maj = new Float32Array(12);
      const min = new Float32Array(12);
      for (let i = 0; i < 12; i++) {
        maj[i] = AS_MAJOR[(i - root + 12) % 12];
        min[i] = AS_MINOR[(i - root + 12) % 12];
      }
      out.push({ name: NOTE_NAMES[root] + ' dur', root, mode: 'major', template: maj });
      out.push({ name: NOTE_NAMES[root] + ' mol', root, mode: 'minor', template: min });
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

  class KeyCore {
    /**
     * @param {number} sampleRate vzorkovaci frekvence (Hz)
     * @param {number} fftSize    delka FFT okna (sample), produkce 4096
     */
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

      this._profiles = buildProfiles();
      this._chroma = new Float32Array(12);
      this._lastTs = null;
    }

    /**
     * Pridat frame spektra. dt = sekundy od minuleho framu (kvuli EMA alpha).
     * Pro offline pouzij dt = 1/fps (presne tolik jako bezi requestAnimationFrame).
     */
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

    /** Vrati nejpravdepodobnejsi tonum jako string ("E dur" / "A mol"). */
    estimateKey() {
      let bestName = '', bestCorr = -Infinity;
      for (const p of this._profiles) {
        const c = pearson(this._chroma, p.template);
        if (c > bestCorr) { bestCorr = c; bestName = p.name; }
      }
      return { name: bestName, corr: bestCorr };
    }

    reset() {
      this._chroma.fill(0);
      this._lastTs = null;
    }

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

  return KeyCore;
});
