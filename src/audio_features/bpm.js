(function () {
// real-time BPM detector. thin wrapper over BpmCore which holds the math
// (spectral flux + tempogram + autocorrelation).

const FFT_SIZE  = 2048;
const UPDATE_MS = 1000;   // how often to re-estimate BPM

class BpmDetector {
  constructor(audioContext) {
    this.ctx = audioContext;
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;  // we want raw frame to frame differences

    this._specSize = this.analyser.frequencyBinCount;
    this._spec     = new Float32Array(this._specSize);

    this._core = new BpmCore(60);   // browser usually runs 60 fps, fps gets refined at runtime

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

  _updateFps(ts) {
    if (this._lastFrameTs === null) return;
    const dt = (ts - this._lastFrameTs) / 1000;
    if (dt <= 0 || dt >= 0.5) return;   // ignore big jumps (e.g. tab hidden)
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
      const raw = this._core.estimateBpm();
      // octave lock + rolling median - drops short-lived half/double tempo flips
      const bpm = this._core.stableBpm(raw);
      if (bpm > 0) {
        this._currentBpm = bpm;
        if (this.onBpm) this.onBpm(bpm);
      }
    }
  }
}

window.BpmDetector = BpmDetector;
})();
