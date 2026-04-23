/*
 * app.js (v1.0) — top-level orchestration for the whole app
 *
 * What we do here:
 *  - on start we keep the landing view up so the user can pick an audio source
 *  - once audio begins, we switch to the app view and load a module iframe
 *  - shared audio + params live on window.* so the iframe can read them
 *  - top bar auto-hides after 3s of inactivity (cursor too); mouse wakes it
 *  - debug HUD is only rendered when toggled on (HUD button)
 */

(function () {
  'use strict';

  // ── DOM refs ───────────────────────────────────────────────────────────
  const landingView  = document.getElementById('landing');
  const appView      = document.getElementById('app');
  const moduleFrame  = document.getElementById('moduleFrame');
  const topBar       = document.getElementById('topBar');
  const debugHud     = document.getElementById('debugHud');
  const landingError = document.getElementById('landingError');

  const btnTabShare   = document.getElementById('btnTabShare');
  const btnMic        = document.getElementById('btnMic');
  const btnDebug      = document.getElementById('btnDebug');
  const btnFullscreen = document.getElementById('btnFullscreen');
  const btnExit       = document.getElementById('btnExit');

  const modButtons = document.querySelectorAll('.mod-btn');

  const sldSensitivity = document.getElementById('sldSensitivity');
  const sldSmoothing   = document.getElementById('sldSmoothing');
  const sldIntensity   = document.getElementById('sldIntensity');
  const valSensitivity = document.getElementById('valSensitivity');
  const valSmoothing   = document.getElementById('valSmoothing');
  const valIntensity   = document.getElementById('valIntensity');

  const hudBpm     = document.getElementById('hudBpm');
  const hudKey     = document.getElementById('hudKey');
  const hudChord   = document.getElementById('hudChord');
  const hudMood    = document.getElementById('hudMood');
  const hudMoodDot = document.getElementById('hudMoodDot');
  const hudMoodNa  = document.getElementById('hudMoodNa');
  const hudBass    = document.getElementById('hudBass');
  const hudMid     = document.getElementById('hudMid');
  const hudHigh    = document.getElementById('hudHigh');
  const hudBeatDot = document.getElementById('hudBeatDot');

  const shaderPicker = document.getElementById('shaderPicker');
  const selPrimary   = document.getElementById('selPrimary');
  const selSecondary = document.getElementById('selSecondary');

  // ── shared state with the iframe modules ──────────────────────────────
  // iframes read these via window.parent.sharedAudio / sharedParams
  window.sharedAudio  = null;
  window.sharedParams = {
    sensitivity: parseFloat(sldSensitivity.value),
    smoothing:   parseFloat(sldSmoothing.value),
    intensity:   parseFloat(sldIntensity.value),
  };

  const MODULE_PATHS = {
    retro: 'modules/retro/retro.html',
    flow:  'modules/flow/flow.html',
    video: 'modules/video/video.html',
  };
  const DEFAULT_MODULE = 'retro';
  const HIDE_DELAY_MS  = 3000;

  // which audio features each module actually visualises. features not used
  // by the active module show up as "n/a" in the HUD so it's clear the viz
  // isn't reacting to them (instead of a lifeless real value that does nothing)
  const MODULE_FEATURES = {
    retro: { bpm: true,  key: true,  chord: false, mood: false, bass: true,  mid: false, high: true,  beat: true  },
    flow:  { bpm: false, key: false, chord: true,  mood: true,  bass: true,  mid: true,  high: true,  beat: true  },
    // video modul: tempo_scrub chce BPM, kaleidoscope arousal (z mood), colorshift
    // dominantNote (z key), beat pouzivame na clip switch + polish flash
    video: { bpm: true,  key: true,  chord: false, mood: true,  bass: true,  mid: true,  high: true,  beat: true  },
  };

  let currentModule = null;
  let hideTimer     = null;
  let debugVisible  = false;

  // ═══ audio start handlers ════════════════════════════════════════════════

  function showError(msg) {
    landingError.textContent = msg;
    landingError.classList.remove('hidden');
  }

  function hideError() {
    landingError.classList.add('hidden');
    landingError.textContent = '';
  }

  // Tab share — the primary path on Chromium browsers.
  // Uses getDisplayMedia; user picks a tab and has to tick "share tab audio".
  async function handleTabShare() {
    hideError();
    let displayStream;
    try {
      // we must ask for video too even though we only care about audio —
      // otherwise getDisplayMedia won't even offer the tab picker
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        showError('Sharing failed: ' + err.message);
      }
      return;
    }

    const audioTracks = displayStream.getAudioTracks();
    if (audioTracks.length === 0) {
      displayStream.getTracks().forEach((t) => t.stop());
      showError('No audio in the share dialog — tick "Also share tab audio" at the bottom and try again.');
      return;
    }

    // we don't need the video track, just wastes GPU. stop it.
    displayStream.getVideoTracks().forEach((t) => t.stop());
    const audioOnlyStream = new MediaStream(audioTracks);

    // Tab audio ide pres Chromium tab-capture mixer ktery zplacne transienty.
    // Prozenu stream pres gain + high-shelf pre-emphasis, at detektory vidi
    // urovne podobne micu. Delam to tady, at AudioAnalyzer zustane stejny.
    const boostedStream = boostTabStream(audioOnlyStream);

    await startAudio(boostedStream);
  }

  // Tab-share only. Gain zvedne uroven, highshelf vytahne vysoke frekvence
  // (transienty a percussion), dohromady to counter-uje tab mixer kompresi.
  // Kontext si drzim v closure, aby ho GC nezahodil dokud hraje audio.
  let tabBoostCtx = null;
  function boostTabStream(stream) {
    tabBoostCtx = new AudioContext();
    const source = tabBoostCtx.createMediaStreamSource(stream);

    const gain = tabBoostCtx.createGain();
    gain.gain.value = 2.5;

    const preEmphasis = tabBoostCtx.createBiquadFilter();
    preEmphasis.type = 'highshelf';
    preEmphasis.frequency.value = 3000;  // nad touto frekvenci zesiluje
    preEmphasis.gain.value = 3;           // +3 dB na transienty (vic prepaluje highs)

    const destination = tabBoostCtx.createMediaStreamDestination();
    source.connect(gain).connect(preEmphasis).connect(destination);
    return destination.stream;
  }

  // Mic path — AudioAnalyzer calls getUserMedia on its own
  async function handleMic() {
    hideError();
    await startAudio(null);
  }

  async function startAudio(stream) {
    const analyzer = new AudioAnalyzer();
    const ok = await analyzer.start(stream);
    if (!ok) {
      showError('Audio failed to start. Check browser permissions.');
      return;
    }
    window.sharedAudio = analyzer;
    enterApp();
  }

  btnTabShare.addEventListener('click', handleTabShare);
  btnMic.addEventListener('click', handleMic);

  // ═══ view switching ══════════════════════════════════════════════════════

  function enterApp() {
    landingView.classList.remove('active');
    appView.classList.add('active');
    loadModule(DEFAULT_MODULE);
    startAutoHide();
    startHudLoop();
  }

  function exitApp() {
    // close the audio context — stops every detector that was feeding from it
    if (window.sharedAudio && window.sharedAudio.audioCtx) {
      window.sharedAudio.audioCtx.close().catch(() => {});
    }
    if (tabBoostCtx) {
      tabBoostCtx.close().catch(() => {});
      tabBoostCtx = null;
    }
    window.sharedAudio = null;

    // blank the iframe so the WebGL context gets released
    moduleFrame.src = 'about:blank';
    currentModule = null;

    stopAutoHide();
    hideDebug();

    appView.classList.remove('active');
    landingView.classList.add('active');
  }

  btnExit.addEventListener('click', exitApp);

  // ═══ modules ═════════════════════════════════════════════════════════════

  function loadModule(name) {
    if (!MODULE_PATHS[name] || name === currentModule) return;
    currentModule = name;
    moduleFrame.src = MODULE_PATHS[name];
    for (const btn of modButtons) {
      btn.classList.toggle('active', btn.dataset.module === name);
    }
    // shader picker jen pro moduly ktere expozuji videoModule API (ted jen video)
    shaderPicker.classList.toggle('hidden', name !== 'video');
  }

  // Iframe swallows mousemove events; the parent document never sees them, so
  // the top bar would stay hidden forever. Modules are same-origin, so we can
  // attach listeners directly to the iframe document and forward to showBar().
  moduleFrame.addEventListener('load', () => {
    try {
      const doc = moduleFrame.contentDocument;
      if (!doc) return;
      doc.addEventListener('mousemove', showBar);
      doc.addEventListener('click', showBar);
      doc.addEventListener('keydown', showBar);
    } catch (err) {
      console.warn('autohide listener attach failed:', err);
    }
    // pro video modul pockame az se videoModule API zaregistruje a pak naplnime
    // dropdowny nazvy shaderu. Modul API neni hned po "load" eventu - start()
    // je async (fetch shaderu, video play) - takze pollujeme par ms.
    if (currentModule === 'video') {
      populateShaderDropdowns();
    }
  });

  for (const btn of modButtons) {
    btn.addEventListener('click', () => loadModule(btn.dataset.module));
  }

  // ═══ sliders ═════════════════════════════════════════════════════════════

  function wireSlider(sld, valEl, key) {
    const update = () => {
      const v = parseFloat(sld.value);
      window.sharedParams[key] = v;
      valEl.textContent = v.toFixed(2);
    };
    sld.addEventListener('input', update);
    update();
  }

  wireSlider(sldSensitivity, valSensitivity, 'sensitivity');
  wireSlider(sldSmoothing,   valSmoothing,   'smoothing');
  wireSlider(sldIntensity,   valIntensity,   'intensity');

  // ═══ shader picker (video modul) ══════════════════════════════════════════

  // naplni oba dropdowny nazvy shaderu z videoModule.getShaderList().
  // Volam az po load event + kratky polling, protoze videoModule API se
  // registruje az po async fetch shaderu v iframu.
  function populateShaderDropdowns() {
    const tryPopulate = (attempt) => {
      const mod = moduleFrame.contentWindow && moduleFrame.contentWindow.videoModule;
      if (!mod) {
        // jeste se nenaregistrovalo - zkusime jeste par krat
        if (attempt < 20) setTimeout(() => tryPopulate(attempt + 1), 100);
        return;
      }
      const shaderNames = mod.getShaderList();

      // Primary: Auto + shadery. Value 'auto' = auto, jinak string indexu.
      selPrimary.innerHTML = '';
      const autoPrim = document.createElement('option');
      autoPrim.value = 'auto';
      autoPrim.textContent = 'auto';
      selPrimary.appendChild(autoPrim);
      shaderNames.forEach((name, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = name;
        selPrimary.appendChild(opt);
      });

      // Secondary: Auto + None + shadery. Value 'auto'/'none' nebo string indexu.
      selSecondary.innerHTML = '';
      const autoSec = document.createElement('option');
      autoSec.value = 'auto';
      autoSec.textContent = 'auto';
      selSecondary.appendChild(autoSec);
      const noneSec = document.createElement('option');
      noneSec.value = 'none';
      noneSec.textContent = 'none';
      selSecondary.appendChild(noneSec);
      shaderNames.forEach((name, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = name;
        selSecondary.appendChild(opt);
      });

      selPrimary.value   = 'auto';
      selSecondary.value = 'auto';
      selPrimary.classList.remove('locked');
      selSecondary.classList.remove('locked');
    };
    tryPopulate(0);
  }

  selPrimary.addEventListener('change', () => {
    const mod = moduleFrame.contentWindow && moduleFrame.contentWindow.videoModule;
    if (!mod) return;
    const val = selPrimary.value;
    mod.setPrimary(val === 'auto' ? 'auto' : parseInt(val, 10));
    selPrimary.classList.toggle('locked', val !== 'auto');
  });

  selSecondary.addEventListener('change', () => {
    const mod = moduleFrame.contentWindow && moduleFrame.contentWindow.videoModule;
    if (!mod) return;
    const val = selSecondary.value;
    if      (val === 'auto') mod.setSecondary('auto');
    else if (val === 'none') mod.setSecondary('none');
    else                     mod.setSecondary(parseInt(val, 10));
    selSecondary.classList.toggle('locked', val !== 'auto');
  });

  // ═══ auto-hide of the bar + cursor ═══════════════════════════════════════

  function showBar() {
    topBar.classList.remove('hidden');
    document.body.classList.remove('cursor-hidden');
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(hideBar, HIDE_DELAY_MS);
  }

  function hideBar() {
    topBar.classList.add('hidden');
    document.body.classList.add('cursor-hidden');
    hideTimer = null;
  }

  function onMouseMove() {
    showBar();
  }

  function startAutoHide() {
    document.addEventListener('mousemove', onMouseMove);
    showBar();
  }

  function stopAutoHide() {
    document.removeEventListener('mousemove', onMouseMove);
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    topBar.classList.remove('hidden');
    document.body.classList.remove('cursor-hidden');
  }

  // ═══ debug HUD ═══════════════════════════════════════════════════════════

  function showDebug() {
    debugVisible = true;
    debugHud.classList.remove('hidden');
    btnDebug.classList.add('active');
  }

  function hideDebug() {
    debugVisible = false;
    debugHud.classList.add('hidden');
    btnDebug.classList.remove('active');
  }

  btnDebug.addEventListener('click', () => {
    if (debugVisible) hideDebug();
    else              showDebug();
  });

  // helper: show real value when the module uses the feature, else "n/a"
  function setTextVal(el, used, realText) {
    if (used) {
      el.textContent = realText;
      el.classList.remove('na');
    } else {
      el.textContent = 'n/a';
      el.classList.add('na');
    }
  }

  function setBarVal(el, used, raw255) {
    if (used) {
      el.style.width = Math.min(100, (raw255 / 255) * 100).toFixed(0) + '%';
      el.classList.remove('na');
    } else {
      // full-width grey strip so the "n/a" label printed via CSS can sit centered
      el.style.width = '100%';
      el.classList.add('na');
    }
  }

  function startHudLoop() {
    const tick = () => {
      // stop rendering once we leave app view (e.g. after exit)
      if (!appView.classList.contains('active')) return;
      requestAnimationFrame(tick);

      if (!debugVisible || !window.sharedAudio) return;

      const features = window.sharedAudio.getFeatures();
      const map = MODULE_FEATURES[currentModule] || {};

      setTextVal(hudBpm, map.bpm,
        features.bpm ? Math.round(features.bpm) : '-');
      setTextVal(hudKey, map.key,
        features.key || '-');
      setTextVal(hudChord, map.chord,
        features.chord || '-');

      if (map.mood) {
        // quadrant() returns "happy / excited" etc. Show just the first word.
        const qShort = (features.quadrant || '').split(' / ')[0] || '-';
        const moodClass = qShort.replace(/[^a-z]/gi, '').toLowerCase() || 'none';
        hudMood.textContent = qShort;
        hudMood.className = 'dbg-val mood-' + moodClass;

        // 2D Russell plot: valence/arousal are in [-1, 1]. Map valence to x
        // (0..100%), arousal to y with flipped axis (top = high arousal).
        const val = features.valence || 0;
        const aro = features.arousal || 0;
        hudMoodDot.style.left = ((val + 1) * 50).toFixed(1) + '%';
        hudMoodDot.style.top  = ((1 - aro) * 50).toFixed(1) + '%';
        hudMoodDot.className  = 'mood-dot mood-' + moodClass;
        hudMoodDot.style.opacity = '1';
        hudMoodNa.classList.add('hidden');
      } else {
        // mood is unused by this module — show a clear "not designed" overlay
        // across the whole plot, so the user knows the blank plot isn't a bug.
        hudMood.textContent = 'n/a';
        hudMood.className = 'dbg-val na';
        hudMoodDot.style.opacity = '0';
        hudMoodNa.classList.remove('hidden');
      }

      setBarVal(hudBass, map.bass, features.bass);
      setBarVal(hudMid,  map.mid,  features.mid);
      setBarVal(hudHigh, map.high, features.high);

      if (map.beat) {
        hudBeatDot.classList.remove('na');
        hudBeatDot.classList.toggle('on', !!features.isBeat);
      } else {
        hudBeatDot.classList.add('na');
        hudBeatDot.classList.remove('on');
      }
    };
    tick();
  }

  // ═══ fullscreen ══════════════════════════════════════════════════════════

  btnFullscreen.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      document.documentElement.requestFullscreen().catch((err) => {
        console.warn('Fullscreen failed:', err);
      });
    }
  });

  // ═══ cleanup when the user closes the tab ═══════════════════════════════

  window.addEventListener('beforeunload', () => {
    if (window.sharedAudio && window.sharedAudio.audioCtx) {
      window.sharedAudio.audioCtx.close().catch(() => {});
    }
  });

})();
