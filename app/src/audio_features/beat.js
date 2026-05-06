(function () {
/**
 * Real-time beat tracker — tenka obalka nad BeatCore (beat_core.js).
 * Algoritmus PLP (Preferred Local Period) bydli v core, tady se jen propojuje
 * AnalyserNode + RAF + setInterval(50ms) hop scheduler s tim corem.
 */

const FFT_SIZE = 2048;
const HOP_MS   = 50;

class BeatTracker {
  /**
   * @param {AudioContext} audioContext
   * @param {function(): number} getBpm callback vracejici aktualni BPM odhad
   */
  constructor(audioContext, getBpm) {
    this.ctx = audioContext;
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;
    this._N = this.analyser.frequencyBinCount;
    this._spec = new Float32Array(this._N);
    this._core = new BeatCore(getBpm);

    this.onBeat = null;
    this.onProgress = null;

    this._rafId = null;
    this._hopTimer = null;
    this._running = false;
  }

  connect(sourceNode) { sourceNode.connect(this.analyser); }

  start() {
    if (this._running) return;
    this._running = true;
    this._loop();
    this._hopTimer = setInterval(() => {
      if (!this._running) return;
      const beat = this._core.processHop();
      this._core.popBeats();
      if (beat !== null && this.onBeat) this.onBeat();
    }, HOP_MS);
  }

  stop() {
    this._running = false;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    if (this._hopTimer) clearInterval(this._hopTimer);
    this._rafId = this._hopTimer = null;
  }

  _loop() {
    if (!this._running) return;
    this._rafId = requestAnimationFrame(() => this._loop());
    this.analyser.getFloatFrequencyData(this._spec);
    this._core.addFrame(this._spec);
  }
}

window.BeatTracker = BeatTracker;
})();
