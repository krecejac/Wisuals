/*
 * EnergyDetector - adaptive flux peak detector.
 *
 * The BPM detector handles periodicity. This handles instantaneous
 * energy spikes - useful as a rhythm fallback when BPM is unstable
 * (atmospheric music, free jazz, speech). Vedoucí ked rikal ze flux
 * mam pouzit "na ty okamzite vykyvy" myslel presne tohle.
 *
 * Algorithm: rolling window of recent flux values, threshold =
 * mean + K * std. Fire when current flux exceeds threshold AND
 * we are past a refractory period from the last fire.
 *
 * Inputs: spectral flux value per frame (from AudioAnalyzer).
 * Outputs: onPulse callback fires when a peak is detected.
 */
class EnergyDetector {
  constructor() {
    // ~1 second of history at 60 fps. Long enough to learn a baseline
    // but short enough to follow style changes within a track.
    this.WINDOW       = 60;
    // need at least this many samples before we trust the threshold.
    // Without warmup the first frame would always trigger (mean = first sample).
    this.WARMUP       = 30;
    // sensitivity: how many sigmas above the mean. Higher = fewer events.
    // 1.8 was tuned by hand on a few mixed tracks.
    this.K            = 1.8;
    // refractory: minimum gap between two events. 120 ms ≈ 8 events/s
    // upper bound. Stops a single transient from firing 5x.
    this.REFRACT_MS   = 120;

    this.history       = [];
    this.lastEventTime = 0;
    this.onPulse       = null;
  }

  feed(flux) {
    this.history.push(flux);
    if (this.history.length > this.WINDOW) this.history.shift();
    if (this.history.length < this.WARMUP) return;

    // mean + std of the rolling window
    let sum = 0;
    for (const v of this.history) sum += v;
    const mean = sum / this.history.length;

    let varAcc = 0;
    for (const v of this.history) {
      const diff = v - mean;
      varAcc += diff * diff;
    }
    const std = Math.sqrt(varAcc / this.history.length);

    const threshold = mean + this.K * std;
    const now = performance.now();
    if (flux > threshold && now - this.lastEventTime > this.REFRACT_MS) {
      this.lastEventTime = now;
      if (this.onPulse) this.onPulse();
    }
  }
}

globalThis.EnergyDetector = EnergyDetector;
