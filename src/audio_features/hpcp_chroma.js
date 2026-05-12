// shared HPCP chroma extractor.
// pulls per-frame HPCP chroma from the AnalyserNode spectrum.
// used both by KeyDetector (long EMA window for key) and
// ChordDetector (short EMA window for chords).
//
// algorithm follows Gomez (2006):
//   1. peak picking
//   2. parabolic interpolation
//   3. weighted cos^2 mapping to continuous pitch classes
//   4. harmonic sum (f, 2f, ..., 8f)
//   5. L-infinity normalisation
//
// each detector on top just does:
//   - EMA smoothing with its own time constant
//   - Pearson correlation against its own templates

(function() {  // IIFE - scope constants away from bpm.js / chord.js / key_hpcp.js

const FFT_SIZE        = 4096;
const FREQ_MIN        = 130.81;  // C3 - even with peak picking lower bins are useless
const FREQ_MAX        = 4186.0;  // C8
const HPCP_HARMONICS  = 8;
const HPCP_HARMONIC_S = 0.6;
const HPCP_WINDOW_L   = 4 / 3;
const HPCP_PEAK_DB    = -80;

class HPCPChroma {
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

  // compute one HPCP chroma vector from the current AnalyserNode frame.
  // call once per frame (typically inside the rAF callback).
  // returns Float32Array(12), L-inf normalised.
  computeFrame() {
    this.analyser.getFloatFrequencyData(this._spec);
    return this._hpcp(this._spec);
  }

  _hpcp(specDb) {
    const raw = new Float32Array(12);
    const fs  = this._fs;

    for (let k = this._minBin; k <= this._maxBin; k++) {
      // local maximum
      if (specDb[k] <= specDb[k - 1] || specDb[k] <= specDb[k + 1]) continue;
      // dB threshold
      if (specDb[k] < HPCP_PEAK_DB) continue;

      // parabolic interpolation in log-magnitude space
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

      // harmonic sum
      for (let h = 0; h < HPCP_HARMONICS; h++) {
        const fh = fFund * (h + 1);
        if (fh > FREQ_MAX) break;

        // continuous pitch class [0, 12)
        const pc = ((12 * Math.log2(fh / 440) + 9) % 12 + 12) % 12;

        // cos^2 window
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

    // L-infinity normalisation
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
