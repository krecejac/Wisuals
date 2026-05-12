// real-time valence/arousal on Russell's 2D model
// arousal = tempo + loudness + brightness, valence = mode + harmonic info
// formulas + chosen weights are explained in the thesis (chapter 1 + 4)

(function() {

const WINDOW_S     = 30;    // seconds of chord history used for stats
const BPM_NEUTRAL  = 100;   // tempo around which arousal contribution is zero
const BPM_RANGE    = 60;    // +/- range mapped to +/- 1 arousal

const W_MODE  = 0.5;
const W_RATIO = 0.3;
const W_DYN   = 0.2;

// Arousal weights — tempo reduced so classical music (steady BPM) still shows dynamics
const W_TEMPO = 0.15;
const W_LOUDNESS = 0.50;
const W_CENT  = 0.35;

// Centroid normalization range (Hz) — maps to [-1, +1]
const CENT_LOW  = 500;    // dark/bass-heavy → arousal ≈ -1
const CENT_HIGH = 4000;   // bright/treble   → arousal ≈ +1

class MoodMapper {
  constructor() {
    this._chordLog = [];          // [{t, root, mode}] — sliding window
    this._keyMode       = 0;      // smoothed value used in valence formula
    this._keyModeTarget = 0;      // raw step from key detector (+1 major, -1 minor, 0 unknown)
    this._bpm      = 0;

    // BPM stabilizace — median + octave lock
    this._bpmHistory = [];
    this._bpmStable  = 0;

    this._prevChord   = null;
    this._brightening = 0;
    this._darkening   = 0;
    this._transitions = 0;

    // Smoothed loudness & brightness for arousal (EMA, ~2s time constant)
    this._loudness = 0;
    this._centroid = 0;

    // EMA factor for keyMode smoothing. Default ~2.3s half-life. Consumer
    // modules can crank this up to bypass smoothing (responsiveness slider).
    this.keySmooth = 0.005;

    // called on each compute() with (valence, arousal, details)
    this.onMood = null;
  }

  // input callbacks from the detectors

  // from key_hpcp.js onKey - name is "C major" / "C minor"
  onKeyUpdate(name /*, corr, top, stable*/) {
    if (!name) return;
    // just store the target. smoothing happens per frame in compute() so a
    // sudden major->minor flip does not yank valence by 1.0 in one step.
    if (name.endsWith(' major'))      this._keyModeTarget =  1;
    else if (name.endsWith(' minor')) this._keyModeTarget = -1;
    else                              this._keyModeTarget =  0;
  }

  // from chord.js onChord - { name, root, mode, corr }. only stable chords.
  onChordUpdate(chord) {
    if (!chord || !chord.mode) return;

    const now = performance.now() / 1000;
    this._chordLog.push({ t: now, root: chord.root, mode: chord.mode });

    // drop entries older than the window
    const cutoff = now - WINDOW_S;
    while (this._chordLog.length && this._chordLog[0].t < cutoff) {
      this._chordLog.shift();
    }

    // bigram tracking (mode flips)
    if (this._prevChord) {
      if (this._prevChord.mode === 'maj' && chord.mode === 'min') this._darkening++;
      if (this._prevChord.mode === 'min' && chord.mode === 'maj') this._brightening++;
      this._transitions++;
    }
    this._prevChord = chord;

    // simple exponential forgetting on bigrams (not exact WINDOW_S boundary
    // but close enough)
    if (this._transitions > 60) {
      this._brightening *= 0.5;
      this._darkening   *= 0.5;
      this._transitions *= 0.5;
    }
  }

  // from bpm.js onBpm. post-processing: octave-lock + rolling median against
  // x2 / x0.5 jumps.
  onBpmUpdate(bpm) {
    if (bpm <= 0) return;

    // 1) octave lock - if the new reading is near half or double the stable BPM,
    //    snap it back into the same octave (kills x2 / x0.5 jumps).
    if (this._bpmStable > 0) {
      const relHalf = Math.abs(bpm - this._bpmStable / 2) / (this._bpmStable / 2);
      const relDbl  = Math.abs(bpm - this._bpmStable * 2) / (this._bpmStable * 2);
      if (relHalf < 0.08)     bpm = bpm * 2;   // was in the half-tempo octave
      else if (relDbl < 0.08) bpm = bpm / 2;   // was in the double-tempo octave
    }

    // 2) rolling median (last 10 samples) drops one-off outliers.
    this._bpmHistory.push(bpm);
    if (this._bpmHistory.length > 10) this._bpmHistory.shift();

    const sorted = [...this._bpmHistory].sort((a, b) => a - b);
    this._bpmStable = sorted[Math.floor(sorted.length / 2)];
    this._bpm       = this._bpmStable;
  }

  // computation

  /**
   * @param {object} [audio] — optional live audio features
   * @param {number} [audio.loudness] — 0..1 (bass+mid+high normalized, band-energy proxy)
   * @param {number} [audio.centroid] — spectral centroid in Hz
   */
  compute(audio) {
    // smooth loudness + centroid with EMA, ~2s at 60fps
    if (audio) {
      const alpha = 0.03;   // ~2s time constant at 60fps
      this._loudness += ((audio.loudness || 0) - this._loudness) * alpha;
      this._centroid += ((audio.centroid || 0) - this._centroid) * alpha;
    }

    // smooth keyMode toward its target. default half-life ~2.3s, slow enough
    // that wobbling key detector does not ping +1 / -1 every measure.
    // consumer can override this.keySmooth for instant tracking.
    this._keyMode += (this._keyModeTarget - this._keyMode) * this.keySmooth;

    // arousal = tempo + loudness + brightness
    const tempoNorm = this._bpm > 0
      ? clamp((this._bpm - BPM_NEUTRAL) / BPM_RANGE, -1, 1)
      : 0;
    // loudness: 0 -> -1, 0.5 -> 0, 1.0 -> +1
    const loudnessNorm = clamp(this._loudness * 2 - 1, -1, 1);
    // centroid: CENT_LOW -> -1, CENT_HIGH -> +1
    const centNorm = clamp(
      (this._centroid - CENT_LOW) / (CENT_HIGH - CENT_LOW) * 2 - 1, -1, 1);

    const arousal = clamp(
      W_TEMPO * tempoNorm + W_LOUDNESS * loudnessNorm + W_CENT * centNorm,
      -1, 1);

    // valence = mode + harmonic content + mode dynamics
    let majCount = 0;
    for (const c of this._chordLog) if (c.mode === 'maj') majCount++;
    const majorRatio = this._chordLog.length > 0
      ? majCount / this._chordLog.length
      : 0.5;

    const modeDynamic = this._transitions > 0
      ? (this._brightening - this._darkening) / this._transitions
      : 0;

    const valence = clamp(
      W_MODE  * this._keyMode +
      W_RATIO * (2 * majorRatio - 1) +
      W_DYN   * modeDynamic,
      -1, 1,
    );

    const details = {
      bpm:         this._bpm,
      keyMode:     this._keyMode,
      majorRatio,
      modeDynamic,
      chordCount:  this._chordLog.length,
      transitions: Math.round(this._transitions),
      tempoNorm,
      loudnessNorm,
      centNorm,
    };

    if (this.onMood) this.onMood(valence, arousal, details);
    return { valence, arousal, details };
  }

  // returns the Russell quadrant from current (valence, arousal)
  quadrant() {
    const { valence, arousal } = this.compute();
    if (valence >= 0 && arousal >= 0) return 'happy / excited';
    if (valence <  0 && arousal >= 0) return 'angry / tense';
    if (valence <  0 && arousal <  0) return 'sad / tender';
    return 'calm / serene';
  }
}

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

globalThis.MoodMapper = MoodMapper;
})();
