/**
 * chord.js — Real-time Chord Detector (24 triad templates on HPCP chroma)
 *
 * Sdílí stejné HPCP chroma jako key_hpcp.js, ale místo 24 KS profilů (celé tóniny)
 * používá 24 sparse triad templatů (12 dur trojzvuků + 12 moll trojzvuků):
 *
 *   C dur  = { C, E,  G }  = [1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0]
 *   C moll = { C, Eb, G }  = [1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0]
 *   ... (rotace o 12 kořenů)
 *
 * ══════════════════════════════════════════════════════════════════════════
 * Rozdíl oproti key detekci:
 *
 *   Vrstva     │ Časová konstanta │ Rozlišení     │ Účel
 *   ───────────┼──────────────────┼───────────────┼────────────────────────
 *   Tónina     │  τ = 6 s         │ frázová       │ referenční rámec
 *   Akord      │  τ = 0.5 s       │ taktová       │ okamžitá harmonie
 *
 * Detektor akordu musí reagovat rychle (aby zachytil střídání na úrovni taktu),
 * ale ne TAK rychle, aby bliknul na každý melodický tón v základním hlasu.
 * τ ≈ 0.5 s je kompromis — uhlazuje přes cca 2 beaty při 120 BPM.
 * ══════════════════════════════════════════════════════════════════════════
 */

// HPCPChroma is loaded globally from hpcp_chroma.js (v0.8 uses plain scripts, not ES modules)

(function() {  // IIFE — scope constants

const HPCPChroma = globalThis.HPCPChroma;

const UPDATE_MS    = 250;    // jak často aktualizovat candidate akord [ms]
const SMOOTH_TAU   = 1.5;    // EMA časová konstanta [s] — taktová úroveň
const STABLE_WINS  = 2;      // kolikrát musí akord vyhrát za sebou než ho propíšeme do UI
const MIN_CONF     = 0.15;   // minimální Pearsonova korelace pro "detected"

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

class ChordDetector {
  /**
   * @param {AudioContext} audioContext
   */
  constructor(audioContext) {
    this.ctx = audioContext;

    this._hpcp = new HPCPChroma(audioContext);

    this._chroma        = new Float32Array(12);
    this._lastTs        = null;
    this._lastUpdate    = 0;
    this._templates     = _buildTemplates();
    this._candidate     = '';
    this._candidateCorr = 0;
    this._candidateRoot = 0;
    this._candidateMode = 'maj';
    this._stableCount   = 0;
    this._rafId         = null;

    /** Voláno každý snímek se smoothed chroma vektorem (Float32Array[12]). */
    this.onChroma = null;

    /**
     * Voláno při aktualizaci akordu.
     * @param {object}  chord  — { name, root, mode, corr }
     * @param {Array}   top    — top-5 kandidátů
     * @param {boolean} stable — true po STABLE_WINS shodných detekcích
     */
    this.onChord = null;
  }

  connect(sourceNode) { this._hpcp.connect(sourceNode); }
  start()             { this._loop(); }
  stop() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId  = null;
    this._lastTs = null;
  }

  reset() {
    this._chroma.fill(0);
    this._candidate   = '';
    this._stableCount = 0;
    this._lastTs      = null;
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
    let alpha = 0.0;
    if (this._lastTs !== null) {
      const dt = Math.min((ts - this._lastTs) / 1000, 0.5);
      alpha = Math.exp(-dt / SMOOTH_TAU);
    }
    this._lastTs = ts;

    const raw = this._hpcp.computeFrame();
    for (let c = 0; c < 12; c++) {
      this._chroma[c] = alpha * this._chroma[c] + (1 - alpha) * raw[c];
    }

    if (this.onChroma) this.onChroma(this._chroma);

    const now = performance.now();
    if (now - this._lastUpdate >= UPDATE_MS) {
      this._lastUpdate = now;
      this._updateChord();
    }
  }

  _updateChord() {
    const scored = this._templates.map(({ name, root, mode, template }) => ({
      name, root, mode,
      corr: _pearson(this._chroma, template),
    }));
    scored.sort((a, b) => b.corr - a.corr);

    const best = scored[0];

    if (best.name === this._candidate) {
      this._stableCount++;
    } else {
      this._candidate     = best.name;
      this._candidateCorr = best.corr;
      this._candidateRoot = best.root;
      this._candidateMode = best.mode;
      this._stableCount   = 1;
    }

    const stable = this._stableCount >= STABLE_WINS && best.corr >= MIN_CONF;

    if (this.onChord) {
      this.onChord(
        { name: best.name, root: best.root, mode: best.mode, corr: best.corr },
        scored.slice(0, 5),
        stable,
      );
    }
  }
}

// ── Šablony akordů ────────────────────────────────────────────────────────────

/**
 * 24 triad templates (12 dur + 12 moll trojzvuků).
 * Sparse 3-element chroma vektory, L1 normalizované (sum=1 → každý tón = 0.333).
 */
function _buildTemplates() {
  // Intervaly relativně ke kořeni akordu:
  //   major:  root(0), major3rd(4), perfect5th(7)
  //   minor:  root(0), minor3rd(3), perfect5th(7)
  const MAJ = [0, 4, 7];
  const MIN = [0, 3, 7];
  const templates = [];

  for (let root = 0; root < 12; root++) {
    const maj = new Float32Array(12);
    const min = new Float32Array(12);
    for (const interval of MAJ) maj[(root + interval) % 12] = 1 / 3;
    for (const interval of MIN) min[(root + interval) % 12] = 1 / 3;
    templates.push({ name: NOTE_NAMES[root],          root, mode: 'maj', template: maj });
    templates.push({ name: NOTE_NAMES[root] + 'm',    root, mode: 'min', template: min });
  }
  return templates;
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

globalThis.ChordDetector = ChordDetector;
})();
