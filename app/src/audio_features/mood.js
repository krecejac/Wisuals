/**
 * mood.js — Real-time Valence/Arousal mapping to Russell's 2D model
 *
 * ══════════════════════════════════════════════════════════════════════════
 * Model:
 *
 *   arousal ∈ [-1, +1]  = tempo + loudness + brightness
 *   valence ∈ [-1, +1]  = mode + harmonic content
 *
 *   arousal = w_tempo·tempo_norm + w_loudness·loudness_norm + w_cent·centroid_norm
 *     tempo_norm    = clamp((BPM - 120) / 60, -1, 1)
 *     loudness_norm = clamp(loudness * 2 - 1, -1, 1)   — band-energy proxy (0..1 → -1..+1)
 *     cent_norm     = clamp((centroid - 500) / 1750 * 2 - 1, -1, 1)  — brightness
 *     w_tempo = 0.35, w_loudness = 0.40, w_cent = 0.25
 *
 *   Eerola & Vuoskoski (2011): tempo, loudness, spectral centroid all
 *   significantly correlate with perceived arousal.
 *
 *   valence = w_mode·mode + w_ratio·(2·majorRatio - 1) + w_dyn·modeDynamic
 *     mode         — from key detector: +1 dur, -1 mol, 0 unknown
 *     majorRatio   — fraction of major-triad detections over last WINDOW_S
 *     modeDynamic  — (brightening - darkening) / transitions over same window
 *                    tracks chord-level mood *change* (major→minor = darkening)
 *
 *   Default weights chosen per Eerola & Vuoskoski (2011) finding that mode
 *   is the dominant valence cue, with harmonic features as secondary:
 *     w_mode = 0.5, w_ratio = 0.3, w_dyn = 0.2
 * ══════════════════════════════════════════════════════════════════════════
 *
 * References:
 *   Schubert, E. (2004). Modeling perceived emotion with continuous musical
 *     features. Music Perception 21(4), 561–585.
 *   Eerola, T. & Vuoskoski, J. K. (2011). A comparison of the discrete and
 *     dimensional models of emotion in music. Psychology of Music 39(1).
 *   Lu, L., Liu, D. & Zhang, H. J. (2006). Automatic mood detection and
 *     tracking of music audio signals. IEEE TASLP 14(1), 5–18.
 */

(function() {  // IIFE — scope constants

const WINDOW_S     = 30;    // seconds of chord history used for stats
const BPM_NEUTRAL  = 120;
const BPM_RANGE    = 60;    // ±range mapped to ±1 arousal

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
    this._keyModeTarget = 0;      // raw step from key detector (+1 dur, -1 mol, 0 unknown)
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

    /** Voláno při aktualizaci (valence, arousal, details). */
    this.onMood = null;
  }

  // ── Vstupní callbacky z detektorů ────────────────────────────────────────

  /** Z key_hpcp.js onKey — name je "C dur" / "C mol". */
  onKeyUpdate(name /*, corr, top, stable*/) {
    if (!name) return;
    // Just store the target. The smoothing happens per frame in compute()
    // so a sudden dur->mol flip does not yank valence by 1.0 in one step.
    if (name.endsWith(' dur'))      this._keyModeTarget =  1;
    else if (name.endsWith(' mol')) this._keyModeTarget = -1;
    else                            this._keyModeTarget =  0;
  }

  /** Z chord.js onChord — { name, root, mode, corr }. Jen stabilní akordy! */
  onChordUpdate(chord) {
    if (!chord || !chord.mode) return;

    const now = performance.now() / 1000;
    this._chordLog.push({ t: now, root: chord.root, mode: chord.mode });

    // Prune starý obsah mimo okno
    const cutoff = now - WINDOW_S;
    while (this._chordLog.length && this._chordLog[0].t < cutoff) {
      this._chordLog.shift();
    }

    // Bigram tracking (mode flips)
    if (this._prevChord) {
      if (this._prevChord.mode === 'maj' && chord.mode === 'min') this._darkening++;
      if (this._prevChord.mode === 'min' && chord.mode === 'maj') this._brightening++;
      this._transitions++;
    }
    this._prevChord = chord;

    // Stejně jako okno: zapomínej staré bigramy
    // (jednoduchá exponenciální zapomínka — ne všechny přesně po WINDOW_S)
    if (this._transitions > 60) {
      this._brightening *= 0.5;
      this._darkening   *= 0.5;
      this._transitions *= 0.5;
    }
  }

  /**
   * Z bpm.js onBpm.
   * Post-processing: octave-lock + rolling median proti skákání x2 / x0.5.
   */
  onBpmUpdate(bpm) {
    if (bpm <= 0) return;

    // 1) Octave lock — pokud nové čtení je blízko 2× nebo 0.5× dosavadnímu
    //    stabilnímu BPM, snap ho do stejné oktávy (zabrání skokům x2 / x0.5).
    if (this._bpmStable > 0) {
      const relHalf = Math.abs(bpm - this._bpmStable / 2) / (this._bpmStable / 2);
      const relDbl  = Math.abs(bpm - this._bpmStable * 2) / (this._bpmStable * 2);
      if (relHalf < 0.08)     bpm = bpm * 2;   // bylo v poloviční oktávě
      else if (relDbl < 0.08) bpm = bpm / 2;   // bylo v dvojnásobné oktávě
    }

    // 2) Rolling median (posledních 10 vzorků) — odfiltruje jednorázové výstřelky.
    this._bpmHistory.push(bpm);
    if (this._bpmHistory.length > 10) this._bpmHistory.shift();

    const sorted = [...this._bpmHistory].sort((a, b) => a - b);
    this._bpmStable = sorted[Math.floor(sorted.length / 2)];
    this._bpm       = this._bpmStable;
  }

  // ── Výpočet ──────────────────────────────────────────────────────────────

  /**
   * @param {object} [audio] — optional live audio features
   * @param {number} [audio.loudness] — 0..1 (bass+mid+high normalized, band-energy proxy)
   * @param {number} [audio.centroid] — spectral centroid in Hz
   */
  compute(audio) {
    // ── Smooth loudness & centroid with EMA (~2s at 60fps) ─────────────────
    if (audio) {
      const α = 0.03;   // ≈ 2s time constant at 60fps
      this._loudness += ((audio.loudness || 0) - this._loudness) * α;
      this._centroid += ((audio.centroid || 0) - this._centroid) * α;
    }

    // ── Smooth keyMode toward its target ───────────────────────────────────
    // Default half-life ~2.3s — slow enough that even when key detector
    // wobbles every measure, the smoothed value stays near zero instead of
    // pinging between +1 and -1. Consumer can override this.keySmooth to
    // bring back instant tracking at high responsiveness.
    this._keyMode += (this._keyModeTarget - this._keyMode) * this.keySmooth;

    // ── Arousal: tempo + loudness + brightness ─────────────────────────────
    const tempoNorm = this._bpm > 0
      ? clamp((this._bpm - BPM_NEUTRAL) / BPM_RANGE, -1, 1)
      : 0;
    // Loudness: 0 → -1, 0.5 → 0, 1.0 → +1
    const loudnessNorm = clamp(this._loudness * 2 - 1, -1, 1);
    // Centroid: CENT_LOW → -1, CENT_HIGH → +1
    const centNorm = clamp(
      (this._centroid - CENT_LOW) / (CENT_HIGH - CENT_LOW) * 2 - 1, -1, 1);

    const arousal = clamp(
      W_TEMPO * tempoNorm + W_LOUDNESS * loudnessNorm + W_CENT * centNorm,
      -1, 1);

    // ── Valence: mode + harmonic content ───────────────────────────────────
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

  /** Vrací jeden z kvadrantů podle (valence, arousal). */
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
