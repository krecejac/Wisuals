/**
 * Real-time BPM detector.
 *
 * Pipeline (runs every animation frame):
 *   1. Get frequency spectrum from AnalyserNode (Web Audio API does the FFT for us)
 *   2. Compute spectral flux = sum of positive magnitude changes across all bins
 *      (this gives us a "novelty function" - peaks where sound energy suddenly rises = onsets)
 *   3. Store flux values in a circular buffer (last ~8 seconds)
 *   4. Every 1 second, estimate tempo from that buffer using two methods:
 *      a) Autocorrelation - finds periodicity by comparing the signal with shifted copies
 *         of itself. Good at finding the fundamental tempo, but also picks up sub-harmonics
 *         (half tempo, third tempo, etc.)
 *      b) Fourier tempogram - tests how well each possible tempo frequency fits the signal.
 *         Good at finding the fundamental, but also picks up harmonics (double, triple tempo).
 *      We combine both scores. The true tempo shows up in BOTH methods, while false peaks
 *      (sub-harmonics from AC, harmonics from Fourier) get suppressed because they only
 *      appear strongly in one method.
 *   5. Convert winning lag (in frames) to BPM: fps * 60 / lag
 *
 * Reference: the spectral flux onset detection is a standard approach described in
 * Muller Fundamentals of Music Processing (2015).
 * The Fourier tempogram idea comes from Grosche & Muller, "Extracting Predominant Local
 * Pulse Information from Music Recordings" (IEEE TASLP, 2011).
 * Combining AC + Fourier to cancel harmonics/sub-harmonics is our approach.
 */

const FFT_SIZE    = 2048;
const DB_FLOOR    = -100;     // same floor as AnalyserNode.minDecibels default
const BUFFER_SECS = 8;        // seconds of flux history to keep for analysis
const UPDATE_MS   = 1000;     // re-estimate BPM every 1 second (no need to do it every frame)
const WARMUP_SECS = 4;        // need at least 4 seconds of data before first estimate
const BPM_MIN     = 60;       // slowest tempo we look for
const BPM_MAX     = 200;      // fastest tempo we look for

class BpmDetector {
  constructor(audioContext) {
    this.ctx = audioContext;

    // AnalyserNode does the FFT for us in real-time (browser handles windowing etc.)
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;  // no smoothing, we want raw frame-to-frame changes

    this._binCount   = this.analyser.frequencyBinCount;  // = FFT_SIZE / 2
    this._previousSpectrum   = new Float32Array(this._binCount).fill(DB_FLOOR);
    this._fps        = 60;
    this._bufferLength     = Math.ceil(BUFFER_SECS * this._fps);
    this._flux       = new Float32Array(this._bufferLength);
    this._fluxWriteIndex    = 0;       // write position in circular buffer
    this._fluxSampleCount = 0;       // how many slots have been written so far

    this._currentBpm   = 0;
    this._lastUpdateTime   = 0;
    this._animationFrameId        = null;
    this._lastFrameTime  = null;

    // public callbacks
    this.onBpm      = null;   // called with (bpm) when a new estimate is ready
    this.onProgress = null;   // called with (secondsFilled, secondsNeeded) during warmup
  }

  // -- Public API --

  connect(sourceNode) {
    sourceNode.connect(this.analyser);
  }

  start() {
    this._loop();
  }

  stop() {
    if (this._animationFrameId) cancelAnimationFrame(this._animationFrameId);
  }

  // -- Internal --

  _loop() {
    this._animationFrameId = requestAnimationFrame((ts) => {
      this._tick(ts);
      this._loop();
    });
  }

  // called every animation frame (~60 fps)
  _tick(ts) {
    this._updateFps(ts);
    this._lastFrameTime = ts;

    // grab current spectrum from AnalyserNode (array of dB values, one per frequency bin)
    const spec = new Float32Array(this._binCount);
    this.analyser.getFloatFrequencyData(spec);
    for (let i = 0; i < this._binCount; i++) {
      if (!Number.isFinite(spec[i]) || spec[i] < DB_FLOOR) spec[i] = DB_FLOOR;
    }

    // spectral flux: sum up all the POSITIVE differences between current and previous spectrum.
    // positive only = we care about energy INCREASES (onsets), not decreases (note endings).
    let flux = 0;
    for (let i = 0; i < this._binCount; i++) {
      const diff = spec[i] - this._previousSpectrum[i];
      if (diff > 0) flux += diff;
    }
    this._previousSpectrum.set(spec);

    // write flux into circular buffer (overwrites oldest value when full)
    this._flux[this._fluxWriteIndex] = flux;
    this._fluxWriteIndex = (this._fluxWriteIndex + 1) % this._bufferLength;
    if (this._fluxSampleCount < this._bufferLength) this._fluxSampleCount++;

    // let the UI know how much data we have so far (for warmup progress bar etc.)
    const secsFilled = this._fluxSampleCount / this._fps;
    if (this.onProgress) this.onProgress(secsFilled, WARMUP_SECS);

    // once we have enough data and enough time has passed, re-estimate BPM
    const now = performance.now();
    if (now - this._lastUpdateTime > UPDATE_MS && secsFilled >= WARMUP_SECS) {
      this._lastUpdateTime = now;
      const bpm = this._estimateBpm();
      if (bpm > 0) {
        this._currentBpm = bpm;
        if (this.onBpm) this.onBpm(bpm);
      }
    }
  }

  // track actual FPS so lag-to-BPM conversion is accurate even if browser drops frames.
  // uses exponential moving average (0.95 old + 0.05 new) to smooth out jitter.
  // also resizes the circular buffer if FPS changes significantly.
  _updateFps(ts) {
    if (this._lastFrameTime === null) return;
    const dt = (ts - this._lastFrameTime) / 1000;
    if (dt <= 0 || dt >= 0.5) return;  // skip weird gaps (tab hidden, debugger pause, etc.)

    this._fps = this._fps * 0.95 + (1 / dt) * 0.05;

    // if FPS changed enough that buffer length changes, resize it
    const newLen = Math.ceil(BUFFER_SECS * this._fps);
    if (newLen === this._bufferLength) return;

    // copy existing data into the new buffer (keep the most recent values)
    const newFlux  = new Float32Array(newLen);
    const copyLen  = Math.min(this._fluxSampleCount, newLen);
    for (let i = 0; i < copyLen; i++) {
      // read from circular buffer in chronological order
      newFlux[i] = this._flux[(this._fluxWriteIndex - copyLen + i + this._bufferLength) % this._bufferLength];
    }
    this._flux       = newFlux;
    this._bufferLength     = newLen;
    this._fluxWriteIndex    = copyLen % newLen;
    this._fluxSampleCount = copyLen;
  }

  _estimateBpm() {
    const n = this._fluxSampleCount;

    // extract circular buffer into a normal linear array (chronological order)
    const signal = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      signal[i] = this._flux[(this._fluxWriteIndex - n + i + this._bufferLength) % this._bufferLength];
    }

    // zero-center the signal (subtract mean) so autocorrelation works properly
    let mean = 0;
    for (let i = 0; i < n; i++) mean += signal[i];
    mean /= n;
    for (let i = 0; i < n; i++) signal[i] -= mean;

    // convert BPM range to lag range (in frames).
    // slow tempo = long period = high lag, fast tempo = short period = low lag.
    // lag = fps * 60 / bpm, so: BPM_MIN -> lagMax, BPM_MAX -> lagMin
    const lagMax = Math.floor(this._fps * 60 / BPM_MIN);
    const lagMin = Math.ceil (this._fps * 60 / BPM_MAX);

    if (lagMax >= n) return 0;  // not enough data yet

    // run both estimation methods
    const fourierScores = this._fourierTempogram(signal, n, lagMin, lagMax);
    const acScores = new Float32Array(lagMax + 1);
    let acMax = 1e-9;
    for (let lag = lagMin; lag <= lagMax; lag++) {
      acScores[lag] = this._acAt(signal, n, lag);
      if (acScores[lag] > acMax) acMax = acScores[lag];
    }

    // combine: AC score (normalized to [0,1]) + Fourier score (already [0,1]).
    // the true tempo peaks in both, false harmonics/sub-harmonics peak in only one.
    let bestScore = -Infinity;
    let bestLag   = -1; // lag = how much we have to shift the signal for it to line up with itself = frames between beats
    for (let lag = lagMin; lag <= lagMax; lag++) {
      const combined = (acScores[lag] / acMax) + fourierScores[lag];
      if (combined > bestScore) {
        bestScore = combined;
        bestLag   = lag;
      }
    }

    if (bestLag <= 0) return 0;

    // convert lag (frames between beats) to BPM:
    // lag frames / fps = seconds per beat, then 60 / seconds = beats per minute
    return this._fps * 60 / bestLag;
  }

  // Fourier tempogram: for each candidate lag, compute how strongly that periodicity
  // appears in the signal. Basically a DFT at one specific frequency per lag.
  // F(lag) = |sum of signal[n] * exp(-2*pi*i * n / lag)| / n
  // Reference: Grosche & Muller (2011), simplified to single-frequency DFT probes.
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

    // normalize to [0,1] so we can fairly combine with autocorrelation
    for (let lag = lagMin; lag <= lagMax; lag++) scores[lag] /= maxVal;
    return scores;
  }

  // autocorrelation at a specific lag: multiply signal by a shifted copy of itself and average.
  // high value = the signal looks similar to itself shifted by `lag` frames = periodic at that lag.
  _acAt(signal, n, lag) {
    if (lag <= 0 || lag >= n) return 0;
    let sum = 0;
    const len = n - lag;
    for (let i = 0; i < len; i++) sum += signal[i] * signal[i + lag];
    return sum / len;
  }
}

window.BpmDetector = BpmDetector;
