/**
 * key_hpcp.js — Real-time Key Detector (HPCP chroma)
 *
 * Vylepšená verze key.js. Nahrazuje naivní "hard-rounded" bin→chroma mapování
 * za HPCP (Harmonic Pitch Class Profile) podle:
 *
 *   Gómez, E. (2006). "Tonal description of music audio signals",
 *   doktorská dizertace, Universitat Pompeu Fabra, Barcelona.
 *
 * ══════════════════════════════════════════════════════════════════════════
 * Proč HPCP místo naivního FFT chroma?
 *
 * FFT má pevnou šířku binu (fs/N ≈ 10.77 Hz při 44100/4096). Jeden bin
 * přitom pokrývá různý počet semitónů podle frekvence (u C2 cca 2.8 semitónů,
 * u C4 cca 0.7 semitónů). Tvrdé zaokrouhlení `Math.round(pitch)` proto
 * v basu přiřazuje silnou basovou linku náhodně k nesprávným třídám tónů.
 *
 * HPCP tento problém řeší:
 *
 *   1. Peak picking — analyzujeme jen lokální maxima spektra, ne každý bin.
 *      Tím se přirozeně odfiltrují bicí a šum.
 *
 *   2. Parabolická interpolace — z trojice (bin-1, bin, bin+1) odhadneme
 *      skutečnou frekvenci peaku se sub-binovou přesností (~10× lepší).
 *
 *   3. Vážené cos² mapování — každý peak přispívá do *nejbližších* 2–3 tříd
 *      tónů podle vzdálenosti, ne jen do jedné zaokrouhlené třídy.
 *
 *   4. Harmonický součet — peak na f přispívá i na 2f, 3f, ... 8f (s klesající
 *      vahou), což posiluje rozlišení dur/moll (3. harmonická = kvinta,
 *      5. harmonická = velká tercie).
 *
 *   5. L∞ normalizace — dle Gómeze, stabilnější než L1.
 *
 * Zbytek pipeline zůstává stejný jako v key.js:
 *   EMA vyhlazení (τ = 6 s) → Albrecht-Shanahan profily → Pearsonova korelace.
 *
 * Na testovacím datasetu (26 skladeb) dává tato verze 46–50 % přesnosti
 * oproti 23–31 % původního key.js. Dotahuje se tak na Krumhansl profil
 * v Essentii (50 %) a chybí ~8 pp na Essentia/shaath (58 %).
 * ══════════════════════════════════════════════════════════════════════════
 */

(function() {  // IIFE — scope constants

const FFT_SIZE      = 4096;
const SMOOTH_TAU    = 6.0;
const FREQ_MIN      = 130.81;  // C3 (bas odřezáváme i tak — peak picking ale zvládá i nižší)
const FREQ_MAX      = 4186.0;  // C8
const UPDATE_MS     = 1000;
const STABLE_WINS   = 3;

// ── HPCP parametry ───────────────────────────────────────────────────────────
const HPCP_HARMONICS  = 8;       // počet harmonických přidávaných ke každému peaku
const HPCP_HARMONIC_S = 0.6;     // útlum: weight_n = s^(n-1)
const HPCP_WINDOW_L   = 4 / 3;   // semitóny — poloviční šířka cos² okna
const HPCP_PEAK_DB    = -80;     // dB práh pro peak picking

/**
 * Albrecht & Shanahan (2013) klíčové profily (C dur / C mol jako reference).
 * Navržené k maximalizaci rozlišení mezi dur/moll.
 */
const AS_MAJOR = [0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.080, 0.008, 0.081];
const AS_MINOR = [0.220, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052];

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

class KeyDetector {
  /**
   * @param {AudioContext} audioContext
   */
  constructor(audioContext) {
    this.ctx = audioContext;

    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.0;

    const N  = this.analyser.frequencyBinCount;   // = FFT_SIZE / 2
    const fs = audioContext.sampleRate;

    this._N  = N;
    this._fs = fs;

    // ── Rozsah binů, které prohledáváme při peak pickingu ──────────────────
    // (Spodní hranice nemusí být přísná — parabolická interpolace zvládá
    //  i frekvence, kde naivní bin→chroma selhává.)
    this._minBin = Math.max(1, Math.ceil(FREQ_MIN * FFT_SIZE / fs));
    this._maxBin = Math.min(N - 1, Math.floor(FREQ_MAX * FFT_SIZE / fs));

    // ── Předpočtené váhy harmonických ─────────────────────────────────────
    this._hWeights = new Float64Array(HPCP_HARMONICS);
    for (let h = 0; h < HPCP_HARMONICS; h++) {
      this._hWeights[h] = Math.pow(HPCP_HARMONIC_S, h);
    }

    // ── Klíčové profily ────────────────────────────────────────────────────
    this._profiles = _buildProfiles();

    // ── Stav ──────────────────────────────────────────────────────────────
    this._spec          = new Float32Array(N);   // dB spektrum z AnalyserNode
    this._chroma        = new Float32Array(12);  // vyhlazený HPCP vektor
    this._lastTs        = null;
    this._lastUpdate    = 0;
    this._candidateKey  = '';
    this._candidateCorr = 0;
    this._stableCount   = 0;
    this._rafId         = null;

    /** Voláno každý snímek; předává vyhlazený chroma vektor (Float32Array[12]). */
    this.onChroma = null;

    /**
     * Voláno při stabilní detekci tóniny.
     * @param {string}  name  — např. "E dur"
     * @param {number}  corr  — Pearsonova korelace
     * @param {Array}   top   — top-5 kandidátů [{name, corr}, …]
     * @param {boolean} stable — true jakmile proběhlo STABLE_WINS shodných detekcí
     */
    this.onKey = null;
  }

  connect(sourceNode) { sourceNode.connect(this.analyser); }
  start()             { this._loop(); }
  stop() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId  = null;
    this._lastTs = null;
  }

  reset() {
    this._chroma.fill(0);
    this._candidateKey  = '';
    this._stableCount   = 0;
    this._lastTs        = null;
  }

  get chroma() { return this._chroma; }

  // ── Privátní ─────────────────────────────────────────────────────────────

  _loop() {
    this._rafId = requestAnimationFrame((ts) => {
      this._tick(ts);
      this._loop();
    });
  }

  _tick(ts) {
    // ── Time-based EMA alpha ──────────────────────────────────────────────
    let alpha = 0.0;
    if (this._lastTs !== null) {
      const dt = Math.min((ts - this._lastTs) / 1000, 0.5);
      alpha = Math.exp(-dt / SMOOTH_TAU);
    }
    this._lastTs = ts;

    // ── HPCP chroma z aktuálního spektra ─────────────────────────────────
    this.analyser.getFloatFrequencyData(this._spec);
    const raw = this._computeHPCP(this._spec);

    // ── EMA vyhlazení ─────────────────────────────────────────────────────
    for (let c = 0; c < 12; c++) {
      this._chroma[c] = alpha * this._chroma[c] + (1 - alpha) * raw[c];
    }

    if (this.onChroma) this.onChroma(this._chroma);

    // ── Template matching + stabilizace ──────────────────────────────────
    const now = performance.now();
    if (now - this._lastUpdate >= UPDATE_MS) {
      this._lastUpdate = now;
      this._updateKey();
    }
  }

  /**
   * HPCP chroma z dB spektra.
   *
   * AnalyserNode.getFloatFrequencyData() vrací hodnoty přímo v dB
   * (obvykle v rozsahu -100 až 0 dB), což pro nás znamená že parabolickou
   * interpolaci můžeme počítat přímo — log-magnitude už máme.
   *
   * @param {Float32Array} specDb — spektrum v dB, délka N = FFT_SIZE/2
   * @returns {Float32Array} raw HPCP vektor (12), L∞ normalizovaný
   */
  _computeHPCP(specDb) {
    const raw = new Float32Array(12);
    const fs  = this._fs;

    for (let k = this._minBin; k <= this._maxBin; k++) {
      // ── Peak picking: musí být lokální maximum ──────────────────────────
      if (specDb[k] <= specDb[k - 1] || specDb[k] <= specDb[k + 1]) continue;

      // ── Prahová hodnota: odfiltruje šum ve spodu spektra ────────────────
      if (specDb[k] < HPCP_PEAK_DB) continue;

      // ── Parabolická interpolace (Abe & Smith, "Design Criteria for
      //    Simple Sinusoidal Parameter Estimation..."): zpřesní pozici
      //    peaku pod-binově použitím trojice log-magnitud. ───────────────
      const y1 = specDb[k - 1];
      const y2 = specDb[k];
      const y3 = specDb[k + 1];
      const denom = y1 - 2 * y2 + y3;
      const delta = denom !== 0 ? 0.5 * (y1 - y3) / denom : 0;
      const refinedBin = k + delta;
      const refinedDb  = y2 - 0.25 * (y1 - y3) * delta;

      // ── Konverze dB → lineární výkon ────────────────────────────────────
      const peakPower = Math.pow(10, refinedDb / 10);

      // ── Frekvence peaku ────────────────────────────────────────────────
      const fFund = refinedBin * fs / FFT_SIZE;
      if (fFund < FREQ_MIN || fFund > FREQ_MAX) continue;

      // ── Harmonický součet: peak přispívá i na 2f, 3f, ..., 8f ──────────
      for (let h = 0; h < HPCP_HARMONICS; h++) {
        const fh = fFund * (h + 1);
        if (fh > FREQ_MAX) break;

        // Spojitá třída tónu v [0, 12): C=0, C#=1, ..., B=11
        // A4 = 440 Hz odpovídá MIDI 69, tedy PC = 69 mod 12 = 9
        const pc = ((12 * Math.log2(fh / 440) + 9) % 12 + 12) % 12;

        // ── Cos² okno: rozhodí váhu mezi sousední třídy tónů ─────────────
        for (let c = 0; c < 12; c++) {
          let d = Math.abs(pc - c);
          if (d > 6) d = 12 - d;                 // cyklická vzdálenost
          if (d > HPCP_WINDOW_L) continue;
          const cosArg = Math.cos(Math.PI * d / (2 * HPCP_WINDOW_L));
          const w = cosArg * cosArg;
          raw[c] += w * peakPower * this._hWeights[h];
        }
      }
    }

    // ── L∞ normalizace (HPCP standard) ─────────────────────────────────
    let maxVal = 0;
    for (let c = 0; c < 12; c++) if (raw[c] > maxVal) maxVal = raw[c];
    if (maxVal > 1e-12) {
      for (let c = 0; c < 12; c++) raw[c] /= maxVal;
    }
    return raw;
  }

  _updateKey() {
    const scored = this._profiles.map(({ name, template }) => ({
      name,
      corr: _pearson(this._chroma, template),
    }));
    scored.sort((a, b) => b.corr - a.corr);

    const best = scored[0];

    if (best.name === this._candidateKey) {
      this._stableCount++;
    } else {
      this._candidateKey  = best.name;
      this._candidateCorr = best.corr;
      this._stableCount   = 1;
    }

    if (this.onKey) {
      this.onKey(best.name, best.corr, scored.slice(0, 5), this._stableCount >= STABLE_WINS);
    }
  }
}

// ── Pomocné funkce ────────────────────────────────────────────────────────────

function _buildProfiles() {
  const profiles = [];
  for (let root = 0; root < 12; root++) {
    const maj = new Float32Array(12);
    const min = new Float32Array(12);
    for (let i = 0; i < 12; i++) {
      maj[i] = AS_MAJOR[(i - root + 12) % 12];
      min[i] = AS_MINOR[(i - root + 12) % 12];
    }
    profiles.push({ name: NOTE_NAMES[root] + ' dur', template: maj });
    profiles.push({ name: NOTE_NAMES[root] + ' mol', template: min });
  }
  return profiles;
}

function _pearson(x, t) {
  let mx = 0, mt = 0;
  for (let i = 0; i < 12; i++) { mx += x[i]; mt += t[i]; }
  mx /= 12; mt /= 12;

  let num = 0, sx2 = 0, st2 = 0;
  for (let i = 0; i < 12; i++) {
    const dx = x[i] - mx, dt = t[i] - mt;
    num += dx * dt;
    sx2 += dx * dx;
    st2 += dt * dt;
  }
  const denom = Math.sqrt(sx2 * st2);
  return denom < 1e-9 ? 0 : num / denom;
}

globalThis.KeyDetector = KeyDetector;
})();
