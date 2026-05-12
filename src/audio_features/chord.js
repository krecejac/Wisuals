// real-time chord detector. 24 triad templates matched against HPCP chroma.
// thin wrapper over ChordCore. all the math (HPCP + EMA + template match)
// lives in the core, this file just hooks AnalyserNode + requestAnimationFrame into it.

(function () {

const FFT_SIZE   = 4096;
const UPDATE_MS  = 250;
const STABLE_WINS = 2;
const MIN_CONF   = 0.15;

class ChordDetector {
  constructor(audioContext) {
    this.ctx = audioContext;
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;
    this._N = this.analyser.frequencyBinCount;
    this._spec = new Float32Array(this._N);
    this._core = new ChordCore(audioContext.sampleRate, FFT_SIZE);

    this._lastTs = null;
    this._lastUpdate = 0;
    this._candidate = '';
    this._stableCount = 0;
    this._rafId = null;

    this.onChroma = null;
    this.onChord = null;
  }

  connect(sourceNode) { sourceNode.connect(this.analyser); }
  start() { this._loop(); }
  stop() { if (this._rafId) cancelAnimationFrame(this._rafId); this._rafId = null; this._lastTs = null; }
  reset() { this._core.reset(); this._candidate = ''; this._stableCount = 0; this._lastTs = null; }
  get chroma() { return this._core.chroma; }

  _loop() {
    this._rafId = requestAnimationFrame((ts) => { this._tick(ts); this._loop(); });
  }

  _tick(ts) {
    const dt = this._lastTs === null ? 0 : Math.min((ts - this._lastTs) / 1000, 0.5);
    this._lastTs = ts;

    this.analyser.getFloatFrequencyData(this._spec);
    this._core.addFrame(this._spec, dt);

    if (this.onChroma) this.onChroma(this._core.chroma);

    const now = performance.now();
    if (now - this._lastUpdate >= UPDATE_MS) {
      this._lastUpdate = now;
      this._updateChord();
    }
  }

  _updateChord() {
    const best = this._core.estimateChord();

    if (best.name === this._candidate) this._stableCount++;
    else { this._candidate = best.name; this._stableCount = 1; }

    const stable = this._stableCount >= STABLE_WINS && best.corr >= MIN_CONF;

    if (this.onChord) {
      // earlier version returned top-N candidates over the whole template array,
      // simplified here to single best - the app does not need more.
      this.onChord({ name: best.name, root: best.root, mode: best.mode, corr: best.corr },
                   [{ name: best.name, corr: best.corr }], stable);
    }
  }
}

globalThis.ChordDetector = ChordDetector;
})();
