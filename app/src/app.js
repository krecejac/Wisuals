/*
 * app.js (v1.0). Top-level glue for the whole app.
 *
 * What happens here:
 *  - on start we keep the landing view up so the user can pick an audio source
 *  - once audio begins, we switch to the app view and load a module iframe
 *  - shared audio + params live on window.* so the iframe can read them
 *  - top bar auto-hides after 3s of inactivity (cursor too), mouse wakes it
 *  - debug HUD is only rendered when toggled on (HUD button)
 */

(function () {
  'use strict';

  // DOM refs
  const landingView  = document.getElementById('landing');
  const appView      = document.getElementById('app');
  const moduleFrame  = document.getElementById('moduleFrame');
  const topBar       = document.getElementById('topBar');
  const debugHud     = document.getElementById('featuresPanel');
  const landingError = document.getElementById('landingError');

  const btnTabShare      = document.getElementById('btnTabShare');
  const btnConnectAudio  = document.getElementById('btnConnectAudio');
  const btnLaunch        = document.getElementById('btnLaunch');
  const footPick         = document.getElementById('footPick');
  const connectStatus    = document.getElementById('connectStatus');
  const tabStatus        = document.getElementById('tabStatus');
  const audioDeviceSel   = document.getElementById('audioDevice');
  const connectPicker    = document.getElementById('connectPicker');
  const btnHelp          = document.getElementById('btnHelp');
  const helpPanel        = document.getElementById('helpPanel');
  const btnDebug         = document.getElementById('btnDebug');
  const btnFullscreen    = document.getElementById('btnFullscreen');
  const btnExit          = document.getElementById('btnExit');

  const modButtons = document.querySelectorAll('.mod-btn');

  const sldSensitivity    = document.getElementById('sldSensitivity');
  const sldResponsiveness = document.getElementById('sldResponsiveness');
  const sldIntensity      = document.getElementById('sldIntensity');
  const valSensitivity    = document.getElementById('valSensitivity');
  const valResponsiveness = document.getElementById('valResponsiveness');
  const valIntensity      = document.getElementById('valIntensity');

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
  const hudChroma = Array.from(
    document.querySelectorAll('#hudChroma .chroma-bar')
  );

  const shaderPicker = document.getElementById('shaderPicker');
  const selPrimary   = document.getElementById('selPrimary');
  const selSecondary = document.getElementById('selSecondary');
  const retroPicker  = document.getElementById('retroPicker');
  const selScenery   = document.getElementById('selScenery');

  // shared state with the iframe modules. Iframes read these via
  // window.parent.sharedAudio / sharedParams (same-origin).
  window.sharedAudio  = null;
  window.sharedParams = {
    sensitivity:    parseFloat(sldSensitivity.value),
    responsiveness: parseFloat(sldResponsiveness.value),
    intensity:      parseFloat(sldIntensity.value),
    scenery:        selScenery.value,   // 'auto' | 'mountains' | 'city' | 'palms'
  };

  const MODULE_PATHS = {
    retro: 'modules/retro/retro.html',
    flow:  'modules/flow/flow.html',
    video: 'modules/video/video.html',
  };
  const DEFAULT_MODULE = 'retro';
  const HIDE_DELAY_MS  = 3000;

  // Per-module transitive closure of features used. Even features used
  // through intermediate steps count (mood needs bpm+rms+centroid+chord,
  // so a module that reads mood also has those flagged).
  // false means "n/a" in the panel (grey bar) so the user sees the module
  // does not use that feature.
  const MODULE_FEATURES = {
    // retro: bass/high/bpm/key/beat directly, flux via bpm, chroma via key
    retro: { bpm: true, key: true, chord: false, mood: false, bass: true, mid: false, high: true, beat: true, rms: false, flux: true, centroid: false, chroma: true },
    // flow uses everything (mood + harmonic too)
    flow:  { bpm: true, key: true, chord: true,  mood: true,  bass: true, mid: true,  high: true, beat: true, rms: true,  flux: true, centroid: true,  chroma: true },
    // video uses everything except mood and harmonic (chord/key/chroma)
    video: { bpm: true, key: false, chord: false, mood: false, bass: true, mid: true,  high: true, beat: true, rms: true,  flux: true, centroid: true,  chroma: false },
  };

  let currentModule = null;
  let hideTimer     = null;
  let debugVisible  = false;

  // audio start handlers

  function showError(msg) {
    landingError.textContent = msg;
    landingError.classList.remove('hidden');
  }

  function hideError() {
    landingError.classList.add('hidden');
    landingError.textContent = '';
  }

  // Pre-prepared audio stream + which source put it there. Both connect
  // audio and tab share write to this; LAUNCH picks it up.
  let preparedStream = null;
  let preparedSource = null;

  function markReady(source, label) {
    preparedSource = source;
    footPick.textContent = label;
    btnLaunch.disabled = false;
    if (source === 'connect') {
      connectStatus.textContent = 'OK';
      connectStatus.classList.add('status-ok');
      tabStatus.textContent = 'not set';
      tabStatus.classList.remove('status-ok');
    } else {
      tabStatus.textContent = 'OK';
      tabStatus.classList.add('status-ok');
      connectStatus.textContent = 'not set';
      connectStatus.classList.remove('status-ok');
    }
  }

  // Tab share. Primary path on Chromium, user picks a tab + audio.
  async function handleTabShare() {
    hideError();
    if (preparedStream) preparedStream.getTracks().forEach(t => t.stop());
    if (tabBoostCtx) { tabBoostCtx.close().catch(() => {}); tabBoostCtx = null; }

    let displayStream;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,  // video is required for Chrome to show the picker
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
      showError('No audio in the shared stream. Tick "Share tab audio" at the bottom of the dialog.');
      return;
    }

    displayStream.getVideoTracks().forEach((t) => t.stop());
    const audioOnlyStream = new MediaStream(audioTracks);

    // tab-capture mixer flattens transients, boost it before analysis
    preparedStream = boostTabStream(audioOnlyStream);
    markReady('tab', 'shared browser tab');
  }

  // Tab-share only. Gain raises the level, highshelf pulls up the high
  // frequencies (transients and percussion). Together they counter the
  // tab mixer compression. We hold the context in a closure so GC doesn't
  // drop it while audio is playing.
  let tabBoostCtx = null;
  function boostTabStream(stream) {
    tabBoostCtx = new AudioContext();
    const source = tabBoostCtx.createMediaStreamSource(stream);

    const gain = tabBoostCtx.createGain();
    gain.gain.value = 2.5;

    const preEmphasis = tabBoostCtx.createBiquadFilter();
    preEmphasis.type = 'highshelf';
    preEmphasis.frequency.value = 3000;  // boost above this frequency
    preEmphasis.gain.value = 3;           // +3 dB on transients (more punch on highs)

    const destination = tabBoostCtx.createMediaStreamDestination();
    source.connect(gain).connect(preEmphasis).connect(destination);
    return destination.stream;
  }

  // Two-step audio connect:
  // 1. ask for mic permission, then enumerate devices and show our own
  //    dropdown. Browsers do not expose device labels until permission
  //    is granted, so we probe first.
  // 2. picking a device from the dropdown pre-opens the stream so the
  //    LAUNCH button below the cards can fire it instantly.
  async function handleConnectAudio() {
    hideError();
    try {
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
      probe.getTracks().forEach(track => track.stop());
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        showError('Could not access audio. Check browser permissions.');
      }
      return;
    }

    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs  = devices.filter(device => device.kind === 'audioinput');
    audioDeviceSel.innerHTML = inputs.map((device, idx) =>
      `<option value="${device.deviceId}">${device.label || 'Input ' + (idx + 1)}</option>`
    ).join('');

    connectPicker.classList.remove('hidden');
    btnConnectAudio.disabled = true;
    btnConnectAudio.textContent = 'granted';

    await openDeviceStream();
  }

  async function openDeviceStream() {
    try {
      if (preparedStream && preparedSource === 'connect') {
        preparedStream.getTracks().forEach(track => track.stop());
      }
      preparedStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: audioDeviceSel.value },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl:  false,
        },
        video: false,
      });
      const label = audioDeviceSel.options[audioDeviceSel.selectedIndex].textContent;
      markReady('connect', label);
    } catch (err) {
      preparedStream = null;
      showError('Could not open the selected input.');
    }
  }

  // when user changes the dropdown, swap the stream so Launch picks it up
  audioDeviceSel.addEventListener('change', openDeviceStream);

  async function handleLaunch() {
    hideError();
    if (!preparedStream) {
      showError('Pick an audio source first.');
      return;
    }
    await startAudio(preparedStream);
  }

  // Help panel toggle. Click ? to open, click ? again or click outside
  // to close. Closes itself on Escape too.
  function setHelpOpen(open) {
    helpPanel.classList.toggle('hidden', !open);
    btnHelp.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  btnHelp.addEventListener('click', (event) => {
    event.stopPropagation();
    setHelpOpen(helpPanel.classList.contains('hidden'));
  });
  document.addEventListener('click', (event) => {
    if (!helpPanel.classList.contains('hidden')
        && !helpPanel.contains(event.target)
        && event.target !== btnHelp) {
      setHelpOpen(false);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !helpPanel.classList.contains('hidden')) {
      setHelpOpen(false);
    }
  });

  async function startAudio(stream) {
    const analyzer = new AudioAnalyzer();
    const ok = await analyzer.start(stream);
    if (!ok) {
      showError('Audio failed to start. Check browser permissions.');
      return;
    }
    // Hook beat events directly on the BeatTracker callback. AudioAnalyzer
    // forwards beats to analyzer.onBeat, but the modules overwrite that for
    // their own effects (smoothBeat=1 etc.), so a HUD listener there would
    // not survive. Wrap one level lower so the HUD flash always fires.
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

  btnConnectAudio.addEventListener('click', handleConnectAudio);
  btnLaunch.addEventListener('click', handleLaunch);
  btnTabShare.addEventListener('click', handleTabShare);

  // ENTER on the landing page launches if a stream is ready, otherwise
  // it triggers the connect audio flow as a shortcut for keyboard users.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && landingView.classList.contains('active')) {
      if (preparedStream) handleLaunch();
      else handleConnectAudio();
    }
  });

  // view switching

  function enterApp() {
    landingView.classList.remove('active');
    appView.classList.add('active');
    loadModule(DEFAULT_MODULE);
    startAutoHide();
    startHudLoop();
  }

  function exitApp() {
    // close the audio context. This stops every detector feeding from it.
    if (window.sharedAudio && window.sharedAudio.audioCtx) {
      window.sharedAudio.audioCtx.close().catch(() => {});
    }
    if (tabBoostCtx) {
      tabBoostCtx.close().catch(() => {});
      tabBoostCtx = null;
    }
    if (preparedStream) {
      preparedStream.getTracks().forEach(track => track.stop());
      preparedStream = null;
    }
    window.sharedAudio = null;

    // blank the iframe so the WebGL context gets released
    moduleFrame.src = 'about:blank';
    currentModule = null;
    hideLoader();

    // reset both cards to their starting state
    connectPicker.classList.add('hidden');
    btnConnectAudio.disabled = false;
    btnConnectAudio.textContent = 'Allow';
    audioDeviceSel.innerHTML = '';
    connectStatus.textContent = 'not set';
    connectStatus.classList.remove('status-ok');
    tabStatus.textContent = 'not set';
    tabStatus.classList.remove('status-ok');
    footPick.textContent = 'nothing selected';
    btnLaunch.disabled = true;
    preparedSource = null;

    stopAutoHide();
    hideDebug();

    appView.classList.remove('active');
    landingView.classList.add('active');
  }

  btnExit.addEventListener('click', exitApp);

  // load error overlay.
  // Modules call window.parent.showLoadError(msg) when startup throws.
  // We detect WebGL-specific failures and show the AMD video-decode flag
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

  // modules

  const moduleLoader = document.getElementById('moduleLoader');
  const loaderModuleLabel = document.getElementById('loaderModule');
  const MODULE_LABELS = { retro: 'retro', flow: 'flow', video: 'video' };

  function showLoader(name) {
    loaderModuleLabel.textContent = MODULE_LABELS[name] || 'module';
    moduleLoader.classList.remove('hidden');
  }
  function hideLoader() {
    moduleLoader.classList.add('hidden');
  }

  // Modules postMessage 'wisuals:ready' once their init is done so we can
  // hide the loading overlay. If a module never reports ready (older code
  // path or load failure) the load-error overlay handles it instead.
  window.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'wisuals:ready') hideLoader();
  });

  function loadModule(name) {
    if (!MODULE_PATHS[name] || name === currentModule) return;
    currentModule = name;
    showLoader(name);
    moduleFrame.src = MODULE_PATHS[name];
    for (const btn of modButtons) {
      btn.classList.toggle('active', btn.dataset.module === name);
    }
    // shader picker only for modules exposing the videoModule API (video for now)
    shaderPicker.classList.toggle('hidden', name !== 'video');
    // scenery picker only for the retro module
    retroPicker.classList.toggle('hidden', name !== 'retro');
  }

  selScenery.addEventListener('change', () => {
    window.sharedParams.scenery = selScenery.value;
  });

  // Iframe swallows mousemove events, the parent document never sees them, so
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
    // For the video module wait until the videoModule API registers and then
    // fill the dropdown with shader names. The API does not exist right after
    // the "load" event because start() is async (shader fetch, video play),
    // so we poll for a few ms.
    if (currentModule === 'video') {
      populateShaderDropdowns();
    }
  });

  for (const btn of modButtons) {
    btn.addEventListener('click', () => loadModule(btn.dataset.module));
  }

  // sliders

  function wireSlider(slider, valEl, key) {
    const update = () => {
      const value = parseFloat(slider.value);
      window.sharedParams[key] = value;
      valEl.textContent = value.toFixed(2);
    };
    slider.addEventListener('input', update);
    update();
  }

  wireSlider(sldSensitivity,    valSensitivity,    'sensitivity');
  wireSlider(sldResponsiveness, valResponsiveness, 'responsiveness');
  wireSlider(sldIntensity,      valIntensity,      'intensity');

  // shader picker (video module)

  // Fills both dropdowns with shader names from videoModule.getShaderList().
  // Called after the load event with short polling, because the videoModule
  // API only registers after async shader fetch inside the iframe.
  function populateShaderDropdowns() {
    const tryPopulate = (attempt) => {
      const mod = moduleFrame.contentWindow && moduleFrame.contentWindow.videoModule;
      if (!mod) {
        // not registered yet, try a few more times
        if (attempt < 20) setTimeout(() => tryPopulate(attempt + 1), 100);
        return;
      }
      const shaderNames = mod.getShaderList();

      // Primary: Auto + shaders. Value 'auto' or stringified index.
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

      // Secondary: Auto + None + shaders. Value 'auto' / 'none' or stringified index.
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

  // auto-hide of the bar + cursor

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

  // debug HUD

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

  // flux sparkline (scrolling history).
  // Ring buffer of recent flux samples drawn into the hudFlux canvas.
  const FLUX_HISTORY_LEN = 90;
  const fluxHistory = new Float32Array(FLUX_HISTORY_LEN);
  let fluxHead = 0;
  const fluxCtx = hudFlux ? hudFlux.getContext('2d') : null;
  // flux is roughly 0..30 but in calm parts often 0..3, so we keep a
  // dynamic max from the recent history instead of a fixed scale
  let fluxMaxRecent = 1;

  function pushFlux(value) {
    fluxHistory[fluxHead] = value;
    fluxHead = (fluxHead + 1) % FLUX_HISTORY_LEN;
    // adaptive max from history, floor 1, slow decay
    let peak = 1;
    for (let i = 0; i < FLUX_HISTORY_LEN; i++) {
      if (fluxHistory[i] > peak) peak = fluxHistory[i];
    }
    fluxMaxRecent = fluxMaxRecent * 0.95 + peak * 0.05;
  }

  function drawFluxSpark() {
    if (!fluxCtx) return;
    const width  = hudFlux.width;
    const height = hudFlux.height;
    fluxCtx.clearRect(0, 0, width, height);
    fluxCtx.fillStyle = '#d266ff';
    const barW = width / FLUX_HISTORY_LEN;
    for (let i = 0; i < FLUX_HISTORY_LEN; i++) {
      // oldest sample on the left, newest on the right
      const ringIdx = (fluxHead + i) % FLUX_HISTORY_LEN;
      const norm    = fluxHistory[ringIdx] / Math.max(1, fluxMaxRecent);
      const barH    = Math.max(1, norm * height);
      fluxCtx.fillRect(i * barW, height - barH, barW - 0.5, barH);
    }
  }

  function drawFluxNa() {
    if (!fluxCtx) return;
    const width  = hudFlux.width;
    const height = hudFlux.height;
    fluxCtx.clearRect(0, 0, width, height);
    fluxCtx.fillStyle = '#1c1c22';
    fluxCtx.fillRect(0, 0, width, height);
    fluxCtx.fillStyle = '#555';
    fluxCtx.font = 'italic 10px ui-monospace, monospace';
    fluxCtx.textAlign = 'center';
    fluxCtx.textBaseline = 'middle';
    fluxCtx.fillText('n/a', width / 2, height / 2);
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
        // mood is unused by this module. Show a clear "not designed" overlay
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

      // Chroma: 12 vertical bars, dominant note highlighted, n/a means greyed
      if (map.chroma && features.chroma && hudChroma.length === 12) {
        let dominantIdx = 0, dominantVal = 0;
        for (let i = 0; i < 12; i++) {
          if (features.chroma[i] > dominantVal) { dominantVal = features.chroma[i]; dominantIdx = i; }
        }
        for (let i = 0; i < 12; i++) {
          const norm = Math.min(1, Math.max(0, features.chroma[i] || 0));
          hudChroma[i].style.height = (norm * 100).toFixed(0) + '%';
          hudChroma[i].classList.toggle('dom', i === dominantIdx && dominantVal > 0.05);
          hudChroma[i].classList.remove('na');
        }
      } else {
        for (const bar of hudChroma) {
          bar.style.height = '20%';
          bar.classList.add('na');
          bar.classList.remove('dom');
        }
      }

      // Beat indicator. Flashes for BEAT_FLASH_MS after each detected beat.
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

  // fullscreen

  btnFullscreen.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      document.documentElement.requestFullscreen().catch((err) => {
        console.warn('Fullscreen failed:', err);
      });
    }
  });

  // cleanup when the user closes the tab

  window.addEventListener('beforeunload', () => {
    if (window.sharedAudio && window.sharedAudio.audioCtx) {
      window.sharedAudio.audioCtx.close().catch(() => {});
    }
  });

})();
