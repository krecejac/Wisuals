// key detector - algorithmic core, no AudioContext or DOM.
//
// HPCP based on: Gomez, E. (2006) - "Tonal Description of Music Audio Signals",
//   PhD thesis, Universitat Pompeu Fabra, Barcelona.
// key templates from: Albrecht & Shanahan (2013) - "The Use of Large Corpora
//   to Train a New Type of Key-Finding Algorithm", Music Perception 31(1).
//
// algorithm:
//   1) HPCP chroma from dB spectrum (peak picking + parabolic interpolation
//      + harmonic summation + cos^2 weighting)
//   2) EMA smoothing of the chroma vector
//   3) Pearson correlation against 24 templates (Albrecht & Shanahan
//      major/minor profiles in all 12 transpositions)
//   4) returns the best key + score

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

  // Albrecht & Shanahan (2013) profiles, designed to maximise major/minor contrast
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
      out.push({ name: NOTE_NAMES[root] + ' major', root, mode: 'major', template: maj });
      out.push({ name: NOTE_NAMES[root] + ' minor', root, mode: 'minor', template: min });
    }
    return out;
  }

  // Pearson correlation coefficient between two 12-element vectors.
  // formula: r = sum((x-mean_x)*(t-mean_t)) / sqrt(sum((x-mean_x)^2)*sum((t-mean_t)^2))
  // see https://en.wikipedia.org/wiki/Pearson_correlation_coefficient
  // returns value in [-1, 1], we use it to compare chroma against templates.
  function pearson(chroma, template) {
    // step 1: means of both vectors
    let meanChroma = 0, meanTemplate = 0;
    for (let i = 0; i < 12; i++) {
      meanChroma   += chroma[i];
      meanTemplate += template[i];
    }
    meanChroma   /= 12;
    meanTemplate /= 12;

    // step 2: numerator (covariance) and denominator parts (variances)
    let numerator = 0, varChroma = 0, varTemplate = 0;
    for (let i = 0; i < 12; i++) {
      const diffChroma   = chroma[i]   - meanChroma;
      const diffTemplate = template[i] - meanTemplate;
      numerator   += diffChroma * diffTemplate;
      varChroma   += diffChroma * diffChroma;
      varTemplate += diffTemplate * diffTemplate;
    }

    // step 3: divide, guard against division by zero (flat vectors)
    const denom = Math.sqrt(varChroma * varTemplate);
    return denom < 1e-9 ? 0 : numerator / denom;
  }

  class KeyCore {
    // sampleRate: Hz, fftSize: FFT window length in samples (4096 in production)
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

    // add a spectrum frame. dt = seconds since last frame (for EMA alpha).
    // offline path passes dt = 1 / fps (matches requestAnimationFrame in the browser).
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

    // returns the most likely key as a string ("E major" / "A minor")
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

    // HPCP = Harmonic Pitch Class Profile. fold the spectrum into 12 pitch
    // classes (C, C#, ..., B), each peak spreads its energy across harmonics.
    _computeHPCP(specDb) {
      const hpcp = new Float32Array(12);
      const sampleRate = this._fs;
      const fftSize = this._fftSize;

      // walk through spectrum bins, only keep local peaks above noise floor
      for (let bin = this._minBin; bin <= this._maxBin; bin++) {
        if (specDb[bin] <= specDb[bin - 1] || specDb[bin] <= specDb[bin + 1]) continue;
        if (specDb[bin] < HPCP_PEAK_DB) continue;

        // parabolic interpolation - 3 samples around the peak to estimate
        // a sub-bin frequency (better than just snapping to bin index)
        const leftDb   = specDb[bin - 1];
        const centerDb = specDb[bin];
        const rightDb  = specDb[bin + 1];
        const denom = leftDb - 2 * centerDb + rightDb;
        const delta = denom !== 0 ? 0.5 * (leftDb - rightDb) / denom : 0;
        const refinedBin = bin + delta;
        const refinedDb  = centerDb - 0.25 * (leftDb - rightDb) * delta;
        const peakPower  = Math.pow(10, refinedDb / 10);

        const fundamentalFreq = refinedBin * sampleRate / fftSize;
        if (fundamentalFreq < FREQ_MIN || fundamentalFreq > FREQ_MAX) continue;

        // each peak contributes to its fundamental and a few harmonics above it
        for (let harmonic = 0; harmonic < HPCP_HARMONICS; harmonic++) {
          const harmonicFreq = fundamentalFreq * (harmonic + 1);
          if (harmonicFreq > FREQ_MAX) break;

          // convert frequency to pitch class 0..11 (C=0, C#=1, ..., B=11)
          const pitchClass = ((12 * Math.log2(harmonicFreq / 440) + 9) % 12 + 12) % 12;

          // smear energy across nearby chroma bins with a cos^2 window
          for (let chromaBin = 0; chromaBin < 12; chromaBin++) {
            let distance = Math.abs(pitchClass - chromaBin);
            // wrap around the circle (bin 0 and bin 11 are neighbours)
            if (distance > 6) distance = 12 - distance;
            if (distance > HPCP_WINDOW_L) continue;
            const cosArg = Math.cos(Math.PI * distance / (2 * HPCP_WINDOW_L));
            const weight = cosArg * cosArg;
            hpcp[chromaBin] += weight * peakPower * this._hWeights[harmonic];
          }
        }
      }

      // normalize so the strongest pitch class equals 1.0
      let maxValue = 0;
      for (let chromaBin = 0; chromaBin < 12; chromaBin++) {
        if (hpcp[chromaBin] > maxValue) maxValue = hpcp[chromaBin];
      }
      if (maxValue > 1e-12) {
        for (let chromaBin = 0; chromaBin < 12; chromaBin++) hpcp[chromaBin] /= maxValue;
      }
      return hpcp;
    }
  }

  return KeyCore;
});
