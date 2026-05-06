/*
 * debug_panel.js (v1.0). Features panel that shows raw audio detector
 * output for debugging. Toggled by the HUD button in the top bar.
 *
 * Owns: every hud* DOM element, the per-module feature visibility map,
 * the flux sparkline ring buffer, the beat flash indicator, and the rAF
 * loop that updates them all.
 *
 * Used by app.js — it constructs a DebugPanel after DOM is ready, calls
 * setModule(name) on module switch, pulseBeat() from the beat tracker,
 * and start(checkActiveFn) when the app view becomes active.
 */

(function () {
  'use strict';

  const FLUX_HISTORY_LEN = 90;
  const BEAT_FLASH_MS = 150;

  // Per-module transitive closure of features used. Even features used
  // through intermediate steps count (mood needs bpm+loudness+centroid+chord,
  // so a module that reads mood also has those flagged).
  // false means n/a in the panel (grey bar) so the user sees the module
  // does not use that feature.
  const MODULE_FEATURES = {
    // retro: bass/high/bpm/key/beat directly, flux via bpm, chroma via key
    retro: { bpm: true, key: true, chord: false, mood: false, bass: true, mid: false, high: true, beat: true, loudness: false, flux: true, centroid: false, chroma: true },
    // flow uses everything (mood + harmonic too)
    flow:  { bpm: true, key: true, chord: true,  mood: true,  bass: true, mid: true,  high: true, beat: true, loudness: true,  flux: true, centroid: true,  chroma: true },
    // video uses everything except mood and harmonic (chord/key/chroma)
    video: { bpm: true, key: false, chord: false, mood: false, bass: true, mid: true,  high: true, beat: true, loudness: true,  flux: true, centroid: true,  chroma: false },
  };

  class DebugPanel {
    constructor() {
      this.panel    = document.getElementById('featuresPanel');
      this.btnDebug = document.getElementById('btnDebug');

      this.hudBpm      = document.getElementById('hudBpm');
      this.hudMode     = document.getElementById('hudMode');
      this.hudKey      = document.getElementById('hudKey');
      this.hudChord    = document.getElementById('hudChord');
      this.hudMood     = document.getElementById('hudMood');
      this.hudMoodDot  = document.getElementById('hudMoodDot');
      this.hudMoodNa   = document.getElementById('hudMoodNa');
      this.hudBass     = document.getElementById('hudBass');
      this.hudMid      = document.getElementById('hudMid');
      this.hudHigh     = document.getElementById('hudHigh');
      this.hudLoudness = document.getElementById('hudLoudness');
      this.hudFlux     = document.getElementById('hudFlux');
      this.hudCentroid = document.getElementById('hudCentroid');
      this.hudBeatDot  = document.getElementById('hudBeatDot');
      this.hudChroma   = Array.from(
        document.querySelectorAll('#hudChroma .chroma-bar')
      );

      // Ring buffer of recent flux samples drawn into the hudFlux canvas.
      // flux is roughly 0..30 but in calm parts often 0..3, so we keep a
      // dynamic max from the recent history instead of a fixed scale.
      this.fluxHistory   = new Float32Array(FLUX_HISTORY_LEN);
      this.fluxHead      = 0;
      this.fluxMaxRecent = 1;
      this.fluxCtx       = this.hudFlux ? this.hudFlux.getContext('2d') : null;

      // Timestamp of last beat. We track time instead of polling features.isBeat
      // because the polling read can miss the one-frame flag.
      this.lastBeatTime = 0;

      this.visible       = false;
      this.currentModule = null;

      this.btnDebug.addEventListener('click', () => {
        if (this.visible) this.hide();
        else              this.show();
      });
    }

    // ── Public API ─────────────────────────────────────────────────────────

    setModule(name) {
      this.currentModule = name;
    }

    // Called from the beat tracker callback when a beat fires.
    pulseBeat() {
      this.lastBeatTime = performance.now();
    }

    // Start the rAF loop. checkActive() returns false when we should stop
    // ticking (e.g. user left the app view).
    start(checkActive) {
      const tick = () => {
        if (!checkActive()) return;
        requestAnimationFrame(tick);
        if (!this.visible || !window.sharedAudio) return;
        this._update();
      };
      tick();
    }

    show() {
      this.visible = true;
      this.panel.classList.remove('hidden');
      this.btnDebug.classList.add('active');
    }

    hide() {
      this.visible = false;
      this.panel.classList.add('hidden');
      this.btnDebug.classList.remove('active');
    }

    // ── Internal: per-frame update ─────────────────────────────────────────

    _update() {
      const features = window.sharedAudio.getFeatures();
      const map = MODULE_FEATURES[this.currentModule] || {};

      this._setTextVal(this.hudBpm,   map.bpm,   features.bpm ? Math.round(features.bpm) : '-');
      this._updateMode(features, map);
      this._setTextVal(this.hudKey,   map.key,   features.key   || '-');
      this._setTextVal(this.hudChord, map.chord, features.chord || '-');

      this._updateMood(features, map);

      this._setBarVal(this.hudBass, map.bass, features.bass, 255);
      this._setBarVal(this.hudMid,  map.mid,  features.mid,  255);
      this._setBarVal(this.hudHigh, map.high, features.high, 255);

      // loudness proxy: 0..1, prumer band magnitud (basy + stredy + vysky)
      const loudness = (features.bass + features.mid + features.high) / (3 * 255);
      this._setBarVal(this.hudLoudness, map.loudness, loudness, 1);

      this._updateCentroid(features, map);
      this._updateFlux(features, map);
      this._updateChroma(features, map);
      this._updateBeat(map);
    }

    _updateMode(features, map) {
      // Mode si pujcuje "beat" map flag - kdyz modul nepouziva beats,
      // mode mu nedava smysl ukazovat. Vsechny tri moduly maji beat=true.
      if (!this.hudMode) return;
      if (!map.beat) {
        this.hudMode.textContent = 'n/a';
        this.hudMode.className = 'dbg-val na';
        return;
      }
      const isEnergy = features.rhythmMode === 'energy';
      this.hudMode.textContent = isEnergy ? 'ENERGY' : 'BPM';
      this.hudMode.className = 'dbg-val' + (isEnergy ? ' mode-energy' : '');
    }

    _updateMood(features, map) {
      if (map.mood) {
        // quadrant() returns "happy / excited" etc. Show just the first word.
        const qShort = (features.quadrant || '').split(' / ')[0] || '-';
        const moodClass = qShort.replace(/[^a-z]/gi, '').toLowerCase() || 'none';
        this.hudMood.textContent = qShort;
        this.hudMood.className = 'dbg-val mood-' + moodClass;

        // 2D Russell plot: valence/arousal are in [-1, 1]. Map valence to x
        // (0..100%), arousal to y with flipped axis (top = high arousal).
        const val = features.valence || 0;
        const aro = features.arousal || 0;
        this.hudMoodDot.style.left = ((val + 1) * 50).toFixed(1) + '%';
        this.hudMoodDot.style.top  = ((1 - aro) * 50).toFixed(1) + '%';
        this.hudMoodDot.className  = 'mood-dot mood-' + moodClass;
        this.hudMoodDot.style.opacity = '1';
        this.hudMoodNa.classList.add('hidden');
      } else {
        // mood is unused by this module. Show a clear "not designed" overlay
        // across the whole plot, so the user knows the blank plot is not a bug.
        this.hudMood.textContent = 'n/a';
        this.hudMood.className = 'dbg-val na';
        this.hudMoodDot.style.opacity = '0';
        this.hudMoodNa.classList.remove('hidden');
      }
    }

    _updateCentroid(features, map) {
      if (!this.hudCentroid) return;
      if (map.centroid) {
        this.hudCentroid.classList.remove('na');
        const cFreq = features.centroid || 0;
        const pct = Math.min(100, Math.max(0, (cFreq / 5000) * 100));
        this.hudCentroid.style.left = pct.toFixed(1) + '%';
      } else {
        this.hudCentroid.classList.add('na');
        this.hudCentroid.style.left = '50%';
      }
    }

    _updateFlux(features, map) {
      if (map.flux) {
        this.hudFlux.classList.remove('na');
        this._pushFlux(features.flux || 0);
        this._drawFluxSpark();
      } else {
        this.hudFlux.classList.add('na');
        this._drawFluxNa();
      }
    }

    _pushFlux(value) {
      this.fluxHistory[this.fluxHead] = value;
      this.fluxHead = (this.fluxHead + 1) % FLUX_HISTORY_LEN;
      // adaptive max from history, floor 1, slow decay
      let peak = 1;
      for (let i = 0; i < FLUX_HISTORY_LEN; i++) {
        if (this.fluxHistory[i] > peak) peak = this.fluxHistory[i];
      }
      this.fluxMaxRecent = this.fluxMaxRecent * 0.95 + peak * 0.05;
    }

    _drawFluxSpark() {
      const ctx = this.fluxCtx;
      if (!ctx) return;
      const width  = this.hudFlux.width;
      const height = this.hudFlux.height;
      ctx.clearRect(0, 0, width, height);
      // Thin green debug-terminal style polyline. Looks raw, like an old
      // oscilloscope readout.
      ctx.strokeStyle = '#4eff4e';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < FLUX_HISTORY_LEN; i++) {
        const ringIdx = (this.fluxHead + i) % FLUX_HISTORY_LEN;
        const norm    = this.fluxHistory[ringIdx] / Math.max(1, this.fluxMaxRecent);
        const x       = (i / (FLUX_HISTORY_LEN - 1)) * width;
        const y       = height - Math.max(1, norm * height);
        if (i === 0) ctx.moveTo(x, y);
        else         ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    _drawFluxNa() {
      const ctx = this.fluxCtx;
      if (!ctx) return;
      const width  = this.hudFlux.width;
      const height = this.hudFlux.height;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#1c1c22';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#555';
      ctx.font = 'italic 10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('n/a', width / 2, height / 2);
    }

    _updateChroma(features, map) {
      if (map.chroma && features.chroma && this.hudChroma.length === 12) {
        let dominantIdx = 0, dominantVal = 0;
        for (let i = 0; i < 12; i++) {
          if (features.chroma[i] > dominantVal) {
            dominantVal = features.chroma[i];
            dominantIdx = i;
          }
        }
        for (let i = 0; i < 12; i++) {
          const norm = Math.min(1, Math.max(0, features.chroma[i] || 0));
          this.hudChroma[i].style.height = (norm * 100).toFixed(0) + '%';
          this.hudChroma[i].classList.toggle('dom', i === dominantIdx && dominantVal > 0.05);
          this.hudChroma[i].classList.remove('na');
        }
      } else {
        for (const bar of this.hudChroma) {
          bar.style.height = '20%';
          bar.classList.add('na');
          bar.classList.remove('dom');
        }
      }
    }

    _updateBeat(map) {
      if (map.beat) {
        this.hudBeatDot.classList.remove('na');
        const since = performance.now() - this.lastBeatTime;
        if (since < BEAT_FLASH_MS) {
          this.hudBeatDot.classList.add('on');
          this.hudBeatDot.style.width = '100%';
        } else {
          this.hudBeatDot.classList.remove('on');
          this.hudBeatDot.style.width = '20%';
        }
      } else {
        this.hudBeatDot.classList.add('na');
        this.hudBeatDot.classList.remove('on');
        this.hudBeatDot.style.width = '100%';
      }
    }

    // ── Small helpers ──────────────────────────────────────────────────────

    // Show the real value when the module uses the feature, else "n/a".
    _setTextVal(el, used, realText) {
      if (used) {
        el.textContent = realText;
        el.classList.remove('na');
      } else {
        el.textContent = 'n/a';
        el.classList.add('na');
      }
    }

    // Bar fill: value is normalized to range, clipped to [0, 100] %.
    _setBarVal(el, used, value, range) {
      if (used) {
        const pct = Math.min(100, Math.max(0, (value / (range || 255)) * 100));
        el.style.width = pct.toFixed(0) + '%';
        el.classList.remove('na');
      } else {
        el.style.width = '100%';
        el.classList.add('na');
      }
    }
  }

  globalThis.DebugPanel = DebugPanel;
})();
