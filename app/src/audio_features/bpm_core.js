// BPM detector — algorithmic core (no AudioContext / no DOM).
// Tahle vrstva drzi vsechnu matematiku: spektralni flux, Fourieruv tempogram,
// autokorelace, vyber finalniho tempa. Pouziva se ve dvou mistech:
//   1) bpm.js (browser) — produkcni real-time obalka pres AnalyserNode + RAF
//   2) Audio_Features/BPM/testing/bpm_offline.js — offline evaluace nad WAV/MP3
// Diky tomu se algoritmus testuje uplne presne tak jak bezi v aplikaci.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BpmCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  const DB_FLOOR    = -100;     // -Infinity dB se orezava sem (kvuli rozdilum)
  const BUFFER_SECS = 8;        // kolik vterin novelty drzime v kruhovem bufferu
  const WARMUP_SECS = 2;        // minimum dat pred prvnim odhadem
  const BPM_MIN     = 60;
  const BPM_MAX     = 200;

  class BpmCore {
    constructor(fps = 60) {
      this._fps = fps;
      this._bufLen = Math.ceil(BUFFER_SECS * this._fps);
      this._flux = new Float32Array(this._bufLen);
      this._fluxIdx = 0;
      this._fluxFilled = 0;
      this._prevSpec = null;     // alokuje se pri prvnim addFrame() podle delky spektra
    }

    /** Resize buffer kdyz se zmeni odhad fps (browser udela par korekci za behu). */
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

    /**
     * Pridat jeden frame spektra (dB hodnoty, jak je davaji AnalyserNode v browseru
     * nebo computeSpectrum() v offline ceste).
     * Vraci spectralni flux pro tento frame (kvuli vizualizaci v debug HUDu).
     */
    addFrame(specDb) {
      if (this._prevSpec === null || this._prevSpec.length !== specDb.length) {
        this._prevSpec = new Float32Array(specDb.length).fill(DB_FLOOR);
      }

      // Spectralni flux = soucet kladnych zmen dB mezi sousednimi framy.
      // Jenom kladne, protoze hledame onsety (energie pribyvajici, ne ubyvajici).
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

    /** Kolik sekund novelty uz mame (pro UI progress bar / warmup check). */
    secondsFilled() { return this._fluxFilled / this._fps; }
    warmupSeconds() { return WARMUP_SECS; }
    isWarm() { return this.secondsFilled() >= WARMUP_SECS; }

    /**
     * Spocitat BPM z aktualniho obsahu bufferu. Vraci 0 kdyz mame moc malo dat.
     * Algoritmus: kombinace Fourierova tempogramu (zduraznuje nasobky) a
     * autokorelace (zduraznuje zlomky) — falesne harmoniky se vzajemne potlaci,
     * zustane fundamentalni tempo.
     */
    estimateBpm() {
      const n = this._fluxFilled;
      if (n === 0) return 0;

      // Vytahnu plnou novelty stopu z kruhoveho bufferu v poradi.
      const signal = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        signal[i] = this._flux[(this._fluxIdx - n + i + this._bufLen) % this._bufLen];
      }

      // Zero-center, jinak by tempogram videl DC slozku.
      let mean = 0;
      for (let i = 0; i < n; i++) mean += signal[i];
      mean /= n;
      for (let i = 0; i < n; i++) signal[i] -= mean;

      // Lag range odpovida BPM_MIN..BPM_MAX pri aktualnim fps.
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
    }

    // ── Privatni helpery ──────────────────────────────────────────────────

    // F(lag) = |Sum signal[n] * exp(-2*PI*i * n / lag)|
    // Pro kazdy lag pocitam DFT na frekvenci tempa odpovidajici tomu lagu.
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
