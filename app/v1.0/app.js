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
  const debugHud     = document.getElementById('featuresPanel');
  const landingError = document.getElementById('landingError');

  const btnTabShare   = document.getElementById('btnTabShare');
  const btnMic        = document.getElementById('btnMic');
  const btnLoopback   = document.getElementById('btnLoopback');
  const btnHw         = document.getElementById('btnHw');
  const btnLaunch     = document.getElementById('btnLaunch');
  const micPickerWrap = document.getElementById('micPickerWrap');
  const micDeviceSel  = document.getElementById('micDevice');
  const footPick      = document.getElementById('footPick');
  const srcCards      = document.querySelectorAll('.src-card');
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

  const hudBpm      = document.getElementById('hudBpm');
  const hudKey      = document.getElementById('hudKey');
  const hudChord    = document.getElementById('hudChord');
  const hudMood     = document.getElementById('hudMood');
  const hudMoodDot  = document.getElementById('hudMoodDot');
  const hudMoodNa   = document.getElementById('hudMoodNa');
  const hudBass     = document.getElementById('hudBass');
  const hudMid      = document.getElementById('hudMid');
  const hudHigh     = document.getElementById('hudHigh');
  const hudRms      = document.getElementById('hudRms');
  const hudFlux     = document.getElementById('hudFlux');
  const hudCentroid = document.getElementById('hudCentroid');
  const hudBeatDot  = document.getElementById('hudBeatDot');
  // chroma is rendered as 12 vertical bars sharing a parent
  const hudChroma   = Array.from(
    document.querySelectorAll('#hudChroma .chroma-bar')
  );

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
  // Pro kazdy modul transitive closure pouzitych priznaku - i nepris
  // pres mezivypocty:
  //   mood   = bpm + rms + centroid + key.isMajor + chord
  //   bpm    = pocita se ze spectral flux (novelty function)
  //   key    = korelace HPCP chroma vektoru s tonalitnimi profily
  //   chord  = stejny chroma proti 24 sablonam tridi
  // Kdyz modul cte cokoli odvozene, primo se zapocitavaji i upstream features.
  // false => "n/a" v panelu (sedy pruh) aby bylo videt ze modul tu vec neresi.
  const MODULE_FEATURES = {
    // retro: direct(bass, high, bpm, key, beat) -> +flux(via bpm) +chroma(via key)
    retro: { bpm: true, key: true, chord: false, mood: false, bass: true, mid: false, high: true, beat: true, rms: false, flux: true, centroid: false, chroma: true },
    // flow: pres mood + chord + flux primo -> ve vysledku vse krome mid? mid je primo. Vsechno.
    flow:  { bpm: true, key: true, chord: true,  mood: true,  bass: true, mid: true,  high: true, beat: true, rms: true,  flux: true, centroid: true,  chroma: true },
    // video: tempo_scrub bpm, kaleidoscope mood, colorshift key, primo flux+centroid -> taky vse
    video: { bpm: true, key: true, chord: true,  mood: true,  bass: true, mid: true,  high: true, beat: true, rms: true,  flux: true, centroid: true,  chroma: true },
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

  // Drzim si vybrany stream a zdroj dokud user neklikne SPUSTIT.
  // Kdyz user prepne na jinou kartu, predchozi stream zavru.
  let preparedStream = null;
  let preparedSource = null;

  function resetPrepared() {
    if (preparedStream) {
      preparedStream.getTracks().forEach(t => t.stop());
    }
    if (tabBoostCtx) {
      tabBoostCtx.close().catch(() => {});
      tabBoostCtx = null;
    }
    preparedStream = null;
    preparedSource = null;
    srcCards.forEach(c => {
      c.classList.remove('selected');
      const status = c.querySelector('.status');
      // hardware card uses 'idle' but its initial label is 'not detected';
      // re-derive from data-status so we restore the right string per card
      const ds = status.dataset.status;
      status.textContent =
        ds === 'setup' ? 'setup required' :
        c.dataset.source === 'hw' ? 'not detected' :
        'not set';
      status.classList.remove('status-ok');
    });
    footPick.textContent = 'nothing selected';
    btnLaunch.disabled = true;
  }

  function markCardReady(sourceKey, label) {
    srcCards.forEach(c => {
      const isSelected = c.dataset.source === sourceKey;
      c.classList.toggle('selected', isSelected);
      const status = c.querySelector('.status');
      if (isSelected) {
        status.textContent = 'OK';
        status.classList.add('status-ok');
      }
    });
    preparedSource = sourceKey;
    footPick.textContent = label;
    btnLaunch.disabled = false;
  }

  // Tab share — primarni cesta na Chromium, user vybira kartu + audio.
  async function handleTabShare() {
    hideError();
    resetPrepared();
    let displayStream;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,  // video je required aby Chrome nabidl picker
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
      showError('No audio in the shared stream — tick "Share tab audio" at the bottom of the dialog.');
      return;
    }

    displayStream.getVideoTracks().forEach((t) => t.stop());
    const audioOnlyStream = new MediaStream(audioTracks);

    // tab-capture mixer plaska transienty, zesilim to pred analyzou
    preparedStream = boostTabStream(audioOnlyStream);
    markCardReady('tab', 'shared tab');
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

  // Mic/loopback/hw - vsechny 3 pouzivaji getUserMedia + device picker.
  // Rozdil je jen v mesagingu na karte, tak je resim jednou funkci.
  async function handleDevicePick(sourceKey) {
    hideError();
    resetPrepared();
    try {
      // musim mit permission nez enumerateDevices, jinak devicy nemaji labely
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
      probe.getTracks().forEach(t => t.stop());

      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter(d => d.kind === 'audioinput');
      micDeviceSel.innerHTML = mics.map((m, i) =>
        `<option value="${m.deviceId}">${m.label || 'Vstup ' + (i + 1)}</option>`
      ).join('');

      // picker presunu do karty podle toho, na ktere se klikalo
      const targetCard = document.querySelector(`.src-card[data-source="${sourceKey}"]`);
      targetCard.querySelector('.src-body').appendChild(micPickerWrap);
      micPickerWrap.classList.remove('hidden');

      // rovnou otevru stream na vychozi (prvni v seznamu) device
      await openDeviceStream(sourceKey);
    } catch (err) {
      showError('Could not access the microphone. Check browser permissions.');
    }
  }

  async function openDeviceStream(sourceKey) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: micDeviceSel.value },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl:  false,
        },
        video: false,
      });
      preparedStream = stream;
      const label = micDeviceSel.options[micDeviceSel.selectedIndex].textContent;
      markCardReady(sourceKey, label);
    } catch (err) {
      showError('Could not open the selected input.');
    }
  }

  // kdyz user zmeni device v dropdownu, prepneme stream
  micDeviceSel.addEventListener('change', () => {
    if (preparedSource && preparedSource !== 'tab') {
      openDeviceStream(preparedSource);
    }
  });

  // finalni launch - az se klikne na SPUSTIT
  async function handleLaunch() {
    hideError();
    if (!preparedStream) {
      showError('Pick an audio source first.');
      return;
    }
    await startAudio(preparedStream);
  }

  async function startAudio(stream) {
    const analyzer = new AudioAnalyzer();
    const ok = await analyzer.start(stream);
    if (!ok) {
      showError('Audio failed to start. Check browser permissions.');
      return;
    }
    // Hook beat events directly on the BeatTracker callback. AudioAnalyzer
    // forwards beats to analyzer.onBeat, but moduly si ho prepisuji pro svoje
    // efekty (smoothBeat=1, atd.), takze HUD listener tam nevydrzi. Wrappujeme
    // to o uroven niz, aby HUD vzdy stihnul flash.
    if (analyzer._beatTracker) {
      const origBeatCallback = analyzer._beatTracker.onBeat;
      analyzer._beatTracker.onBeat = () => {
        lastBeatTime = performance.now();
        if (origBeatCallback) origBeatCallback();
      };
    }
    window.sharedAudio = analyzer;
    enterApp();
  }

  btnTabShare.addEventListener('click', handleTabShare);
  btnMic.addEventListener('click', () => handleDevicePick('mic'));
  btnLoopback.addEventListener('click', () => handleDevicePick('loopback'));
  btnHw.addEventListener('click', () => handleDevicePick('hw'));
  btnLaunch.addEventListener('click', handleLaunch);

  // ENTER v landingu = launch
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && landingView.classList.contains('active') && !btnLaunch.disabled) {
      handleLaunch();
    }
  });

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

  // ═══ load error overlay ════════════════════════════════════════════════
  // Modules call window.parent.showLoadError(msg) when their startup throws.
  // We detect WebGL-specific failures and surface the AMD video-decode flag
  // workaround, otherwise just show the raw error.
  const loadErrorEl    = document.getElementById('loadError');
  const loadErrorMsgEl = document.getElementById('loadErrorMsg');
  const loadErrorFixEl = document.getElementById('loadErrorFix');
  const loadErrorBack  = document.getElementById('loadErrorBack');

  window.showLoadError = (rawMessage) => {
    const isWebGL = /WebGL|webgl/.test(rawMessage || '');
    if (isWebGL) {
      loadErrorMsgEl.textContent =
        'The browser failed to create a WebGL context. ' +
        'Usually this means the GPU process crashed.';
      loadErrorFixEl.innerHTML =
        'Likely cause: <strong>Hardware-accelerated video decode</strong> is enabled ' +
        'and your GPU does not like it (typical on AMD Ryzen with Vega graphics).<br><br>' +
        'Fix: open <code>chrome://flags</code> (or <code>brave://flags</code>), search ' +
        '"video decode", set it to <strong>Disabled</strong>, relaunch the browser, ' +
        'reload this page.';
    } else {
      loadErrorMsgEl.textContent = 'Module failed to start: ' + (rawMessage || 'unknown error');
      loadErrorFixEl.textContent = '';
    }
    loadErrorEl.classList.remove('hidden');
  };

  loadErrorBack.addEventListener('click', () => {
    loadErrorEl.classList.add('hidden');
    exitApp();
  });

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

  // ─── flux sparkline (scrolling history) ──────────────────────────────────
  // ring buffer of recent flux samples; drawn into hudFlux canvas
  const FLUX_HISTORY_LEN = 90;
  const fluxHistory = new Float32Array(FLUX_HISTORY_LEN);
  let fluxHead = 0;
  const fluxCtx = hudFlux ? hudFlux.getContext('2d') : null;
  // student note: flux je orientacne 0..30, ale na klidu casto 0..3,
  // takze mam dynamicky max - bere to nejvetsi z poslednich par hodnot
  let fluxMaxRecent = 1;

  function pushFlux(value) {
    fluxHistory[fluxHead] = value;
    fluxHead = (fluxHead + 1) % FLUX_HISTORY_LEN;
    // adaptive scaling: max from history with floor 1, decays slowly
    let m = 1;
    for (let i = 0; i < FLUX_HISTORY_LEN; i++) {
      if (fluxHistory[i] > m) m = fluxHistory[i];
    }
    fluxMaxRecent = fluxMaxRecent * 0.95 + m * 0.05;
  }

  function drawFluxSpark() {
    if (!fluxCtx) return;
    const w = hudFlux.width;
    const h = hudFlux.height;
    fluxCtx.clearRect(0, 0, w, h);
    fluxCtx.fillStyle = '#d266ff';
    const barW = w / FLUX_HISTORY_LEN;
    for (let i = 0; i < FLUX_HISTORY_LEN; i++) {
      // start oldest at left, newest on right
      const idx = (fluxHead + i) % FLUX_HISTORY_LEN;
      const v = fluxHistory[idx] / Math.max(1, fluxMaxRecent);
      const barH = Math.max(1, v * h);
      fluxCtx.fillRect(i * barW, h - barH, barW - 0.5, barH);
    }
  }

  function drawFluxNa() {
    if (!fluxCtx) return;
    const w = hudFlux.width;
    const h = hudFlux.height;
    fluxCtx.clearRect(0, 0, w, h);
    fluxCtx.fillStyle = '#1c1c22';
    fluxCtx.fillRect(0, 0, w, h);
    fluxCtx.fillStyle = '#555';
    fluxCtx.font = 'italic 10px ui-monospace, monospace';
    fluxCtx.textAlign = 'center';
    fluxCtx.textBaseline = 'middle';
    fluxCtx.fillText('n/a', w / 2, h / 2);
  }

  // beat indicator: timestamp of last detected beat
  // (analyzer.onBeat callback updates this; HUD reads it each frame)
  let lastBeatTime = 0;
  const BEAT_FLASH_MS = 150;

  // bar fill: value is normalized to range, clipped to [0, 100] %
  function setBarVal(el, used, value, range = 255) {
    if (used) {
      const pct = Math.min(100, Math.max(0, (value / range) * 100));
      el.style.width = pct.toFixed(0) + '%';
      el.classList.remove('na');
    } else {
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

      setBarVal(hudBass, map.bass, features.bass, 255);
      setBarVal(hudMid,  map.mid,  features.mid,  255);
      setBarVal(hudHigh, map.high, features.high, 255);

      // RMS: 0..1 range, computed from band averages
      const rms = (features.bass + features.mid + features.high) / (3 * 255);
      setBarVal(hudRms, map.rms, rms, 1);

      // Centroid: position dot on low<->high scale (centroid in Hz / 5000)
      if (hudCentroid) {
        if (map.centroid) {
          hudCentroid.classList.remove('na');
          const cFreq = features.centroid || 0;
          const pct = Math.min(100, Math.max(0, (cFreq / 5000) * 100));
          hudCentroid.style.left = pct.toFixed(1) + '%';
        } else {
          hudCentroid.classList.add('na');
          hudCentroid.style.left = '50%';
        }
      }

      // Flux: scrolling sparkline if used, n/a placeholder otherwise
      if (map.flux) {
        hudFlux.classList.remove('na');
        pushFlux(features.flux || 0);
        drawFluxSpark();
      } else {
        hudFlux.classList.add('na');
        drawFluxNa();
      }

      // Chroma: 12 vertical bars, dominant note highlighted; n/a => gray
      if (map.chroma && features.chroma && hudChroma.length === 12) {
        let maxIdx = 0, maxVal = 0;
        for (let i = 0; i < 12; i++) {
          if (features.chroma[i] > maxVal) { maxVal = features.chroma[i]; maxIdx = i; }
        }
        for (let i = 0; i < 12; i++) {
          const v = Math.min(1, Math.max(0, features.chroma[i] || 0));
          hudChroma[i].style.height = (v * 100).toFixed(0) + '%';
          hudChroma[i].classList.toggle('dom', i === maxIdx && maxVal > 0.05);
          hudChroma[i].classList.remove('na');
        }
      } else {
        for (const bar of hudChroma) {
          bar.style.height = '20%';
          bar.classList.add('na');
          bar.classList.remove('dom');
        }
      }

      // Beat indicator - flashes for BEAT_FLASH_MS after each detected beat.
      // We use lastBeatTime (set by analyzer.onBeat) instead of features.isBeat
      // because the polling read can miss the one-frame flag.
      if (map.beat) {
        hudBeatDot.classList.remove('na');
        const since = performance.now() - lastBeatTime;
        if (since < BEAT_FLASH_MS) {
          hudBeatDot.classList.add('on');
          hudBeatDot.style.width = '100%';
        } else {
          hudBeatDot.classList.remove('on');
          hudBeatDot.style.width = '20%';
        }
      } else {
        hudBeatDot.classList.add('na');
        hudBeatDot.classList.remove('on');
        hudBeatDot.style.width = '100%';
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
