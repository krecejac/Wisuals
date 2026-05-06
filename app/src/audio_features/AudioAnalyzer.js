/**
 * AudioAnalyzer — centrální audio engine pro v0.7
 *
 * Paralelně běží:
 *   - BpmDetector  (spectral flux + autokorelace → BPM)
 *   - KeyDetector  (chromagram + KS profily → tónina)
 *   - Vlastní AnalyserNode → beat detection, bass, spectral centroid
 */
class AudioAnalyzer {
  constructor() {
    this.audioCtx = null;
    this.bpmDet   = null;
    this.keyDet   = null;
    this._analyser = null;
    this._prevSpec = null;
    this._fluxBuf  = [];

    this.features = {
      bpm:          0,
      isBeat:       false,
      flux:         0,
      bass:         0,         // 0–255  (~0–215 Hz)
      mid:          0,         // 0–255  (~215–2150 Hz)
      high:         0,         // 0–255  (~2150–8600 Hz)
      centroid:     0,         // Hz
      chroma:       new Float32Array(12),
      key:          '—',
      keyIsStable:  false,
      isMajor:      true,
      dominantNote: 0,         // 0–11
      // Chord + mood (Russell 2D)
      chord:        '—',       // e.g. "Am" or "C"
      chordIsStable:false,
      valence:      0,         // −1..+1
      arousal:      0,         // −1..+1
      quadrant:     '—',       // "happy/excited" | "angry/tense" | "sad/tender" | "calm/serene"
      majorRatio:   0.5,
      modeDynamic:  0,
    };

    this.chordDet = null;
    this.mood     = null;

    this._beatTracker = null;
    this._running = false;
    this.onBeat = null;   // optional callback: () => void, fires immediately on beat
  }

  /**
   * Spustí audio pipeline (vyžaduje user gesture).
   * Pokud dostanes externi stream (napr. z getDisplayMedia pro tab share),
   * pouzije ho rovnou. Jinak si sahne pro mikrofon.
   * Vrátí true pokud se povedlo, false při chybě mikrofonu.
   */
  async start(providedStream = null) {
    this.audioCtx = new AudioContext();

    let stream = providedStream;
    if (!stream) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation:  false,  // beat tracker needs raw transients, not smoothed signal
            noiseSuppression:  false,
            autoGainControl:   false,  // AGC crushes the dynamic range the flux detector relies on
          },
          video: false,
        });
      } catch (err) {
        console.error('Microphone error:', err);
        return false;
      }
    }

    const src = this.audioCtx.createMediaStreamSource(stream);

    // ── BPM detector ────────────────────────────────────────────────────────
    // ── Mood mapper (Russell 2D valence/arousal) ────────────────────────────
    this.mood = new MoodMapper();

    this.bpmDet = new BpmDetector(this.audioCtx);
    this.bpmDet.connect(src);
    this.bpmDet.onBpm = (bpm) => {
      this.mood.onBpmUpdate(bpm);          // octave-locked median smoothing
      this.features.bpm = this.mood._bpm;  // use the stabilised value
    };
    this.bpmDet.start();

    // ── Key / chroma detector ────────────────────────────────────────────────
    this.keyDet = new KeyDetector(this.audioCtx);
    this.keyDet.connect(src);

    this.keyDet.onChroma = (chroma) => {
      this.features.chroma = chroma;
      let maxV = 0, dom = 0;
      for (let i = 0; i < 12; i++) {
        if (chroma[i] > maxV) { maxV = chroma[i]; dom = i; }
      }
      this.features.dominantNote = dom;
    };

    this.keyDet.onKey = (name, _corr, _top5, isStable) => {
      this.features.key        = name;
      this.features.keyIsStable = isStable;
      this.features.isMajor    = name.includes('dur');
      if (isStable) this.mood.onKeyUpdate(name);
    };

    this.keyDet.start();

    // ── Chord detector (24 triad templates on HPCP) ─────────────────────────
    this.chordDet = new ChordDetector(this.audioCtx);
    this.chordDet.connect(src);
    this.chordDet.onChord = (chord, _top5, isStable) => {
      this.features.chord         = chord.name;
      this.features.chordIsStable = isStable;
      if (isStable) this.mood.onChordUpdate(chord);
    };
    this.chordDet.start();

    // ── Low-level analyser: beat / bass / centroid ───────────────────────────
    this._analyser = this.audioCtx.createAnalyser();
    this._analyser.fftSize = 2048;
    this._analyser.smoothingTimeConstant = 0.0;
    src.connect(this._analyser);
    this._prevSpec = new Uint8Array(this._analyser.frequencyBinCount);
    this._fftSpec  = new Uint8Array(this._analyser.frequencyBinCount);

    // ── Beat tracker (PLP) ───────────────────────────────────────────────────
    if (globalThis.BeatTracker) {
      this._beatTracker = new BeatTracker(this.audioCtx, () => this.features.bpm || 120);
      this._beatTracker.connect(src);
      this._beatTracker.onBeat = () => {
        this.features.isBeat = true;
        if (this.onBeat) this.onBeat();
      };
      this._beatTracker.start();
    }

    this._running = true;
    this._loop();
    return true;
  }

  _loop() {
    if (!this._running) return;
    requestAnimationFrame(() => this._loop());

    const N    = this._analyser.frequencyBinCount;
    const spec = this._fftSpec;
    this._analyser.getByteFrequencyData(spec);

    // isBeat is set by BeatTracker callback; reset each frame so it's a one-frame pulse
    this.features.isBeat = false;

    // Bass (~0–215 Hz), Mid (~215–2150 Hz), High (~2150–8600 Hz)
    let bass = 0, mid = 0, high = 0;
    for (let i = 0;   i < 10;  i++) bass += spec[i];
    for (let i = 10;  i < 100; i++) mid  += spec[i];
    for (let i = 100; i < 400; i++) high += spec[i];
    this.features.bass = bass / 10;
    this.features.mid  = mid  / 90;
    this.features.high = high / 300;

    // Spectral centroid
    const fs = this.audioCtx.sampleRate;
    let wSum = 0, s = 0;
    for (let i = 0; i < N; i++) {
      wSum += (i * fs / (2 * N)) * spec[i];
      s    += spec[i];
    }
    this.features.centroid = s > 0 ? wSum / s : 0;

    // Spectral flux (half-wave rectified difference from previous frame)
    if (this._prevSpec) {
      let flux = 0;
      for (let i = 0; i < N; i++) {
        const diff = spec[i] - this._prevSpec[i];
        if (diff > 0) flux += diff;
      }
      this.features.flux = flux / N;   // normalize to ~0..50 range
    }
    if (!this._prevSpec) this._prevSpec = new Uint8Array(N);
    this._prevSpec.set(spec);

    // ── Mood mapping (Russell 2D) ──────────────────────────────────────────
    if (this.mood) {
      // hlasitost odhadnuta jako prumer z basu, stredu a vysek (0..1)
      const loudness = (this.features.bass + this.features.mid + this.features.high) / (3 * 255);
      const { valence, arousal, details } = this.mood.compute({
        loudness,
        centroid: this.features.centroid,
      });
      this.features.valence     = valence;
      this.features.arousal     = arousal;
      this.features.quadrant    = this.mood.quadrant();
      this.features.majorRatio  = details.majorRatio;
      this.features.modeDynamic = details.modeDynamic;
    }
  }

  getFeatures() { return this.features; }

  /** Raw FFT bins (Uint8Array, 0–255). Null until audio starts. */
  getFFT() { return this._fftSpec; }
}
