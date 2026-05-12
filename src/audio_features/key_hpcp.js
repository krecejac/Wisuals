// real-time key detector (HPCP chroma).
// thin wrapper over KeyCore for the browser. all the math (HPCP + EMA +
// template matching) lives in the core, this file just hooks AnalyserNode
// + requestAnimationFrame into it.
//
// algorithm: Gomez (2006), Albrecht-Shanahan (2013) profiles.
//
// callbacks:
//   onChroma(chroma)              - per frame
//   onKey(name, corr, top, stable) - once per second after stabilisation

(function() {

const FFT_SIZE   = 4096;
const UPDATE_MS  = 1000;
const STABLE_WINS = 3;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

class KeyDetector {
  constructor(audioContext) {
    this.ctx = audioContext;
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;

    this._N = this.analyser.frequencyBinCount;
    this._spec = new Float32Array(this._N);
    this._core = new KeyCore(audioContext.sampleRate, FFT_SIZE);

    // full 24-template profile list for top-N candidates in the UI HUD.
    // Pearson is computed here so we do not have to widen the core API.
    this._profiles = this._core._profiles;

    this._lastTs = null;
    this._lastUpdate = 0;
    this._candidateKey = '';
    this._stableCount = 0;
    this._rafId = null;

    this.onChroma = null;
    this.onKey = null;
  }

  connect(sourceNode) { sourceNode.connect(this.analyser); }
  start() { this._loop(); }
  stop() { if (this._rafId) cancelAnimationFrame(this._rafId); this._rafId = null; this._lastTs = null; }
  reset() { this._core.reset(); this._candidateKey = ''; this._stableCount = 0; this._lastTs = null; }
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
      this._updateKey();
    }
  }

  _updateKey() {
    const chroma = this._core.chroma;
    const scored = this._profiles.map(p => ({ name: p.name, corr: this._pearson(chroma, p.template) }));
    scored.sort((a, b) => b.corr - a.corr);
    const best = scored[0];

    if (best.name === this._candidateKey) this._stableCount++;
    else { this._candidateKey = best.name; this._stableCount = 1; }

    if (this.onKey) {
      this.onKey(best.name, best.corr, scored.slice(0, 5), this._stableCount >= STABLE_WINS);
    }
  }

  _pearson(x, t) {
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
}

globalThis.KeyDetector = KeyDetector;
})();
