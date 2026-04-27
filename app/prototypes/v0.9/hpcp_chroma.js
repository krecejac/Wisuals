/**
 * hpcp_chroma.js — Sdílený HPCP chroma extraktor
 *
 * Vytahuje per-frame HPCP chroma vektor z AnalyserNode spektra.
 * Používán jak KeyDetectorem (dlouhé EMA okno pro tóninu) tak
 * ChordDetectorem (krátké EMA okno pro akordy).
 *
 * Algoritmus viz key_hpcp.js hlavička — HPCP podle Gómez (2006):
 *   1. Peak picking
 *   2. Parabolická interpolace
 *   3. Vážené cos² mapování na spojité třídy tónů
 *   4. Harmonický součet (f, 2f, ..., 8f)
 *   5. L∞ normalizace
 *
 * Detektor (klíče/akordu) nad tímto modulem pak dělá jen:
 *   - EMA vyhlazení s vlastní časovou konstantou
 *   - Pearsonovu korelaci s vlastními šablonami
 */

(function() {  // IIFE — scope constants to avoid collisions with bpm.js / chord.js / key_hpcp.js

const FFT_SIZE        = 4096;
const FREQ_MIN        = 130.81;  // C3 — i s peak pickingem nemá smysl chodit nízko
const FREQ_MAX        = 4186.0;  // C8
const HPCP_HARMONICS  = 8;
const HPCP_HARMONIC_S = 0.6;
const HPCP_WINDOW_L   = 4 / 3;
const HPCP_PEAK_DB    = -80;

class HPCPChroma {
  /**
   * @param {AudioContext} audioContext
   */
  constructor(audioContext) {
    this.ctx = audioContext;

    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;

    const N  = this.analyser.frequencyBinCount;   // = FFT_SIZE / 2
    const fs = audioContext.sampleRate;

    this._N  = N;
    this._fs = fs;

    this._minBin = Math.max(1, Math.ceil(FREQ_MIN * FFT_SIZE / fs));
    this._maxBin = Math.min(N - 1, Math.floor(FREQ_MAX * FFT_SIZE / fs));

    this._hWeights = new Float64Array(HPCP_HARMONICS);
    for (let h = 0; h < HPCP_HARMONICS; h++) {
      this._hWeights[h] = Math.pow(HPCP_HARMONIC_S, h);
    }

    this._spec = new Float32Array(N);
  }

  connect(sourceNode) { sourceNode.connect(this.analyser); }

  /**
   * Spočítá HPCP chroma vektor z aktuálního snímku AnalyserNode.
   * Volat jednou per frame (typicky v rAF callbacku).
   * @returns {Float32Array} raw HPCP vektor (12), L∞ normalizovaný
   */
  computeFrame() {
    this.analyser.getFloatFrequencyData(this._spec);
    return this._hpcp(this._spec);
  }

  _hpcp(specDb) {
    const raw = new Float32Array(12);
    const fs  = this._fs;

    for (let k = this._minBin; k <= this._maxBin; k++) {
      // lokální maximum
      if (specDb[k] <= specDb[k - 1] || specDb[k] <= specDb[k + 1]) continue;
      // dB práh
      if (specDb[k] < HPCP_PEAK_DB) continue;

      // parabolická interpolace na log-magnitudách
      const y1 = specDb[k - 1];
      const y2 = specDb[k];
      const y3 = specDb[k + 1];
      const denom = y1 - 2 * y2 + y3;
      const delta = denom !== 0 ? 0.5 * (y1 - y3) / denom : 0;
      const refinedBin = k + delta;
      const refinedDb  = y2 - 0.25 * (y1 - y3) * delta;
      const peakPower  = Math.pow(10, refinedDb / 10);

      const fFund = refinedBin * fs / FFT_SIZE;
      if (fFund < FREQ_MIN || fFund > FREQ_MAX) continue;

      // harmonický součet
      for (let h = 0; h < HPCP_HARMONICS; h++) {
        const fh = fFund * (h + 1);
        if (fh > FREQ_MAX) break;

        // spojitá třída tónu [0, 12)
        const pc = ((12 * Math.log2(fh / 440) + 9) % 12 + 12) % 12;

        // cos² okno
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

    // L∞ normalizace
    let maxVal = 0;
    for (let c = 0; c < 12; c++) if (raw[c] > maxVal) maxVal = raw[c];
    if (maxVal > 1e-12) {
      for (let c = 0; c < 12; c++) raw[c] /= maxVal;
    }
    return raw;
  }
}

globalThis.HPCPChroma = HPCPChroma;
})();
