(function () {
/**
 * key.js — Real-time Key Detector
 *
 * Algoritmus vychází z:
 *   Müller (2015), "Fundamentals of Music Processing", kap. 5
 *   Krumhansl & Schmuckler (1990), "Cognitive Foundations of Musical Pitch"
 *
 * ══════════════════════════════════════════════════════════════════════════
 * POSTUP:
 *
 *  1. FFT SPEKTRUM
 *     AnalyserNode.getFloatFrequencyData() → dB[k]  pro k = 0 … N/2−1
 *     Frekvence binu k:  f_k = k · f_s / fftSize
 *
 *  2. POWER SPECTRUM
 *     P[k] = 10^(dB[k] / 10)   (konverze dB → lineární výkon)
 *
 *  3. MAPOVÁNÍ BINS → CHROMA
 *     MIDI výška (kontinuální):  p(k) = 69 + 12 · log₂(f_k / 440)
 *     Chroma index (diskrétní):  c(k) = round(p(k)) mod 12
 *     C=0, C#=1, D=2, D#=3, E=4, F=5, F#=6, G=7, G#=8, A=9, A#=10, B=11
 *     Biny mimo rozsah [FREQ_MIN, FREQ_MAX] jsou ignorovány.
 *
 *  4. CHROMA VEKTOR  (Müller FMP, kap. 5.2)
 *     chroma[c] = Σ_{k : c(k)=c}  P[k]^γ      (γ = 1/3, komprese)
 *     L1 normalizace: chroma /= Σ_c chroma[c]
 *
 *  5. EXPONENCIÁLNÍ VYHLAZENÍ — TIME-BASED EMA
 *     α(dt) = exp(−dt / τ)     kde τ = SMOOTH_TAU [s]
 *     smoothed[c] ← α·smoothed[c]  +  (1−α)·chroma[c]
 *
 *     Proč time-based a ne per-frame?
 *     Per-frame alpha závisí na FPS. Při 60 fps a α=0.85 je efektivní
 *     okno jen ~6 snímků = 100 ms → detektor skáče na každém tranzienty.
 *     Time-based EMA (τ = 6 s) dává okno ~6 s bez ohledu na FPS.
 *
 *  6. KRUMHANSL–SCHMUCKLER KLÍČOVÉ PROFILY
 *     Empiricky naměřené "probe-tone ratings" (Krumhansl 1990, tab. 2.1).
 *     Rotací o root semitonů → 24 profilů (12 dur + 12 mol).
 *
 *  7. PEARSONOVA KORELACE
 *     r(x, t) = Σ_i (x_i − x̄)(t_i − t̄)  /  (σ_x · σ_t · 12)
 *     Detekovaná tónina = argmax_{k} r(smoothed, T_k)
 *
 *  8. STABILIZACE
 *     Tónina se vypíše (onKey) jen pokud vyhrává STABLE_WINS snímků po sobě.
 *     Tím se eliminují krátkodobé výkyvy na transientech.
 * ══════════════════════════════════════════════════════════════════════════
 */

const FFT_SIZE      = 4096;   // frekvenční rozlišení Δf ≈ 10.8 Hz při 44.1 kHz
const GAMMA         = 1 / 3;  // kompresní exponent (cube-root compression, Müller FMP kap. 5.2)
const SMOOTH_TAU    = 6.0;    // časová konstanta EMA [s]; zvyšte pro stabilnější, pomalejší odezvu
const FREQ_MIN      = 65.41;  // C2 — spodní mez hudebně relevantního rozsahu
const FREQ_MAX      = 4186.0; // C8 — horní mez
const UPDATE_MS     = 1000;   // interval výpočtu tóniny [ms]
const STABLE_WINS   = 3;      // kolikrát musí tónina vyhrát za sebou, než ji vypíšeme

/**
 * Krumhansl–Schmuckler klíčové profily (C dur / C mol jako reference).
 * Zdroj: Krumhansl (1990), citováno dle Müller (2015) FMP kap. 5.4.
 * KS_MAJOR[i] = míra stability tónu i v kontextu C dur (C=0 … B=11).
 */
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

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

    // ── Předpočtení mapování bin → chroma ─────────────────────────────────
    // f_k = k · fs / fftSize  =  k · fs / (2·N)
    this._N           = N;
    this._binToChroma = new Int8Array(N).fill(-1);

    for (let k = 1; k < N; k++) {
      const f = k * fs / (2 * N);
      if (f < FREQ_MIN || f > FREQ_MAX) continue;
      const p = 69 + 12 * Math.log2(f / 440);   // MIDI výška
      this._binToChroma[k] = ((Math.round(p) % 12) + 12) % 12;
    }

    // ── Klíčové profily ────────────────────────────────────────────────────
    this._profiles = _buildProfiles();

    // ── Stav ──────────────────────────────────────────────────────────────
    this._spec          = new Float32Array(N);
    this._chroma        = new Float32Array(12);   // vyhlazený chroma vektor
    this._lastTs        = null;                   // timestamp předchozího snímku
    this._lastUpdate    = 0;
    this._candidateKey  = '';                     // aktuální kandidát na tóninu
    this._candidateCorr = 0;
    this._stableCount   = 0;                      // kolikrát kandidát vyhrál za sebou
    this._rafId         = null;

    /** Voláno každý snímek; předává vyhlazený chroma vektor (Float32Array[12]). */
    this.onChroma = null;   // (chroma: Float32Array) => void

    /**
     * Voláno při stabilní detekci tóniny.
     * @param {string}  name  — název tóniny, e.g. "A dur"
     * @param {number}  corr  — Pearsonova korelace ∈ [−1, 1]
     * @param {Array}   top   — top-5 kandidátů [{name, corr}, …]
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

  /** Smaže akumulovanou chroamu — použij při analýze nové skladby. */
  reset() {
    this._chroma.fill(0);
    this._candidateKey  = '';
    this._stableCount   = 0;
    this._lastTs        = null;
  }

  // ── Privátní ─────────────────────────────────────────────────────────────

  _loop() {
    this._rafId = requestAnimationFrame((ts) => {
      this._tick(ts);
      this._loop();
    });
  }

  _tick(ts) {
    // ── Time-based EMA alpha ──────────────────────────────────────────────
    // α = exp(−Δt / τ)
    // Při τ = 6 s: data stará 6 s mají váhu e^(-1) ≈ 37 %, data stará 18 s ≈ 5 %.
    let alpha = 0.0;
    if (this._lastTs !== null) {
      const dt = Math.min((ts - this._lastTs) / 1000, 0.5); // max 0.5s gap (tab hidden)
      alpha = Math.exp(-dt / SMOOTH_TAU);
    }
    this._lastTs = ts;

    // ── Krok 1–4: Spektrum → surový chroma vektor ─────────────────────────
    this.analyser.getFloatFrequencyData(this._spec);
    const raw = this._computeChroma(this._spec);

    // ── Krok 5: EMA vyhlazení ─────────────────────────────────────────────
    for (let c = 0; c < 12; c++) {
      this._chroma[c] = alpha * this._chroma[c] + (1 - alpha) * raw[c];
    }

    if (this.onChroma) this.onChroma(this._chroma);

    // ── Kroky 6–8: Template matching + stabilizace ────────────────────────
    const now = performance.now();
    if (now - this._lastUpdate >= UPDATE_MS) {
      this._lastUpdate = now;
      this._updateKey();
    }
  }

  _updateKey() {
    // Seřaď všech 24 profilů podle korelace
    const scored = this._profiles.map(({ name, template }) => ({
      name,
      corr: _pearson(this._chroma, template),
    }));
    scored.sort((a, b) => b.corr - a.corr);

    const best = scored[0];

    // Stabilizace: tónina musí vyhrát STABLE_WINS krát za sebou
    if (best.name === this._candidateKey) {
      this._stableCount++;
    } else {
      this._candidateKey  = best.name;
      this._candidateCorr = best.corr;
      this._stableCount   = 1;
    }

    if (this.onKey) {
      // Vždy posíláme aktuální stav — UI rozhodne, co zobrazit
      // isStable = true pokud tónina vyhrává aspoň STABLE_WINS krát za sebou
      this.onKey(best.name, best.corr, scored.slice(0, 5), this._stableCount >= STABLE_WINS);
    }
  }

  /**
   * Surový chroma vektor z dB spektra.
   * chroma[c] = Σ P[k]^γ  pro biny k s c(k)=c, pak L1 normalizace.
   */
  _computeChroma(spec) {
    const raw = new Float32Array(12);
    for (let k = 1; k < this._N; k++) {
      const c = this._binToChroma[k];
      if (c < 0) continue;
      const dB = spec[k];
      if (!Number.isFinite(dB) || dB < -100) continue;
      raw[c] += Math.pow(Math.pow(10, dB / 10), GAMMA);
    }
    let sum = 0;
    for (let c = 0; c < 12; c++) sum += raw[c];
    if (sum > 1e-9) for (let c = 0; c < 12; c++) raw[c] /= sum;
    return raw;
  }

  get chroma() { return this._chroma; }
}


// ── Pomocné funkce ────────────────────────────────────────────────────────────

/**
 * Sestaví 24 klíčových profilů rotací KS profilů.
 * T_major[root][i] = KS_MAJOR[(i − root + 12) mod 12]
 */
function _buildProfiles() {
  const profiles = [];
  for (let root = 0; root < 12; root++) {
    const maj = new Float32Array(12);
    const min = new Float32Array(12);
    for (let i = 0; i < 12; i++) {
      maj[i] = KS_MAJOR[(i - root + 12) % 12];
      min[i] = KS_MINOR[(i - root + 12) % 12];
    }
    profiles.push({ name: NOTE_NAMES[root] + ' dur', template: maj });
    profiles.push({ name: NOTE_NAMES[root] + ' mol', template: min });
  }
  return profiles;
}

/**
 * Pearsonova korelace dvou 12-dimenzionálních vektorů.
 * r = Σ(x_i−x̄)(t_i−t̄) / sqrt(Σ(x_i−x̄)² · Σ(t_i−t̄)²)
 */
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

window.KeyDetector = KeyDetector;
})();

