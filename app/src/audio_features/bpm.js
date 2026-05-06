(function () {
/**
 * Real-time BPM detector — tenka obalka nad BpmCore.
 * Algoritmus (spectralni flux + tempogram + autokorelace) bydli v bpm_core.js,
 * tady se jen propojuje AnalyserNode + requestAnimationFrame s tim corem.
 * Diky tomu offline evaluace v Audio_Features/BPM/testing/ pousti uplne ten
 * samy kod, jen mu krmi spektra z FFT misto z AnalyserNodu.
 */

const FFT_SIZE  = 2048;
const UPDATE_MS = 1000;   // jak casto pocitam novy odhad BPM

class BpmDetector {
  constructor(audioContext) {
    this.ctx = audioContext;
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;  // chceme syrove rozdily

    this._specSize = this.analyser.frequencyBinCount;
    this._spec     = new Float32Array(this._specSize);

    this._core = new BpmCore(60);   // browser typicky bezi 60 fps, fps se za behu jeste doladi

    this._currentBpm  = 0;
    this._lastUpdate  = 0;
    this._rafId       = null;
    this._lastFrameTs = null;
    this._fpsEst      = 60;

    this.onBpm      = null;   // (bpm: number) => void
    this.onProgress = null;   // (seconds: number, needed: number) => void
  }

  connect(sourceNode) { sourceNode.connect(this.analyser); }
  start() { this._loop(); }
  stop()  { if (this._rafId) cancelAnimationFrame(this._rafId); }

  // ── Privatni ──────────────────────────────────────────────────────────

  _updateFps(ts) {
    if (this._lastFrameTs === null) return;
    const dt = (ts - this._lastFrameTs) / 1000;
    if (dt <= 0 || dt >= 0.5) return;   // ignoruj velke skoky (skryta zalozka)
    this._fpsEst = this._fpsEst * 0.95 + (1 / dt) * 0.05;
    this._core.setFps(this._fpsEst);
  }

  _loop() {
    this._rafId = requestAnimationFrame((ts) => {
      this._tick(ts);
      this._loop();
    });
  }

  _tick(ts) {
    this._updateFps(ts);
    this._lastFrameTs = ts;

    this.analyser.getFloatFrequencyData(this._spec);
    this._core.addFrame(this._spec);

    if (this.onProgress) this.onProgress(this._core.secondsFilled(), this._core.warmupSeconds());

    const now = performance.now();
    if (now - this._lastUpdate > UPDATE_MS && this._core.isWarm()) {
      this._lastUpdate = now;
      const bpm = this._core.estimateBpm();
      if (bpm > 0) {
        this._currentBpm = bpm;
        if (this.onBpm) this.onBpm(bpm);
      }
    }
  }
}

window.BpmDetector = BpmDetector;
})();
