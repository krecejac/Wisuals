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
  const btnFullscreen    = document.getElementById('btnFullscreen');
  const btnExit          = document.getElementById('btnExit');

  const modButtons = document.querySelectorAll('.mod-btn');

  const sldSensitivity    = document.getElementById('sldSensitivity');
  const sldResponsiveness = document.getElementById('sldResponsiveness');
  const sldIntensity      = document.getElementById('sldIntensity');
  const valSensitivity    = document.getElementById('valSensitivity');
  const valResponsiveness = document.getElementById('valResponsiveness');
  const valIntensity      = document.getElementById('valIntensity');

  // The debug HUD (every hud* element + flux + chroma + tick loop) lives
  // in debug_panel.js. We just construct it and call methods on it.
  const debugPanel = new DebugPanel();

  const shaderPicker = document.getElementById('shaderPicker');
  const selPrimary   = document.getElementById('selPrimary');
  const selSecondary = document.getElementById('selSecondary');
  const retroPicker  = document.getElementById('retroPicker');
  const selScenery   = document.getElementById('selScenery');

  // Module-2 extras (in the top bar, flow-only)
  const flowPicker      = document.getElementById('flowPicker');
  const sldBrightness   = document.getElementById('sldBrightness');
  const sldContrast     = document.getElementById('sldContrast');
  const valBrightness   = document.getElementById('valBrightness');
  const valContrast     = document.getElementById('valContrast');

  // Module-3 extras (in the top bar, video-only)
  const sldClipDuration = document.getElementById('sldClipDuration');
  const valClipDuration = document.getElementById('valClipDuration');
  const btnClips        = document.getElementById('btnClips');
  const clipPopover     = document.getElementById('clipPopover');
  const clipListEl      = document.getElementById('clipList');

  // Cog (settings panel: audio source swap)
  const btnSettings    = document.getElementById('btnSettings');
  const settingsPanel  = document.getElementById('settingsPanel');
  const setSourceLabel = document.getElementById('setSourceLabel');
  const setSourceConnectRow = document.getElementById('setSourceConnectRow');
  const setSourceTabRow     = document.getElementById('setSourceTabRow');
  const setDeviceSelect     = document.getElementById('setDeviceSelect');
  const btnReshareTab       = document.getElementById('btnReshareTab');
  const setSourceMsg        = document.getElementById('setSourceMsg');

  // Module 3 clip names. Ordered the same as CLIP_PATHS in
  // modules/video/config.js so an index here matches an index there. If a
  // clip is added there, add a name here.
  const VIDEO_CLIP_NAMES = [
    'Clouds',
    'Ink drops',
    'Lines',
    'Mandelbrot',
    'Sea',
    'Timelapse',
    'Betty Boop',
    'Felix the Cat',
    'Superman',
    'Steamboat Willie',
  ];
  // single global duration for all clips. Mentor wanted per-clip but we
  // dropped it once the UI got too crowded - one slider in the top bar
  // covers the same need.
  const DEFAULT_CLIP_DURATION_MS = 15000;

  // shared state with the iframe modules. Iframes read these via
  // window.parent.sharedAudio / sharedParams (same-origin).
  window.sharedAudio  = null;
  window.sharedParams = {
    sensitivity:    parseFloat(sldSensitivity.value),
    responsiveness: parseFloat(sldResponsiveness.value),
    intensity:      parseFloat(sldIntensity.value),
    scenery:        selScenery.value,   // 'auto' | 'mountains' | 'city' | 'palms'
    // Module 2 image filters (projector mode). Defaults boosted slightly
    // because projector output usually washes out colours, so the user
    // already sees a punchier image without touching the sliders.
    brightness:     1.2,
    contrast:       1.2,
    // Module 3: which clips may play + how long each clip stays before
    // a switch. clipDuration is a single value used for all clips (mentor
    // approved this simplification). The video module reads both via
    // window.parent.sharedParams every loop iteration.
    clipEnabled:    VIDEO_CLIP_NAMES.map(() => true),
    clipDuration:   DEFAULT_CLIP_DURATION_MS,
  };

  const MODULE_PATHS = {
    retro: 'modules/retro/retro.html',
    flow:  'modules/flow/flow.html',
    video: 'modules/video/video.html',
  };
  const DEFAULT_MODULE = 'retro';
  const HIDE_DELAY_MS  = 3000;

  let currentModule = null;
  let hideTimer     = null;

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

  // INPUT PROXY.
  // The AudioAnalyzer reads from a single MediaStream we hand it at
  // start. Without a proxy, switching the microphone or re-sharing a tab
  // would force us to rebuild the analyzer (and lose BPM history etc.) or
  // restart the iframe modules (they cache the analyzer reference).
  //
  // Instead I create a "virtual" stream up front: an AudioContext +
  // MediaStreamDestination. Whatever real input the user picks (mic, line-
  // in, shared tab) connects into that destination, and the analyzer just
  // listens to the destination's stream forever. To swap, we disconnect
  // the old MediaStreamSource and connect a new one - the analyzer never
  // notices.
  let inputProxyCtx    = null;
  let inputProxySource = null;
  let inputProxyDest   = null;

  function ensureInputProxy() {
    if (inputProxyCtx) return;
    inputProxyCtx  = new AudioContext();
    inputProxyDest = inputProxyCtx.createMediaStreamDestination();
  }

  function feedProxyFrom(stream) {
    ensureInputProxy();
    if (inputProxySource) {
      try { inputProxySource.disconnect(); } catch (err) { /* already disconnected */ }
    }
    inputProxySource = inputProxyCtx.createMediaStreamSource(stream);
    inputProxySource.connect(inputProxyDest);
  }

  async function startAudio(stream) {
    feedProxyFrom(stream);
    const analyzer = new AudioAnalyzer();
    // analyzer pulls from the proxy stream, not the raw input - so future
    // input swaps don't need to touch the analyzer
    const ok = await analyzer.start(inputProxyDest.stream);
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
        debugPanel.pulseBeat();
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
    debugPanel.start(() => appView.classList.contains('active'));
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
    debugPanel.hide();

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
    debugPanel.setModule(name);
    showLoader(name);
    moduleFrame.src = MODULE_PATHS[name];
    for (const btn of modButtons) {
      btn.classList.toggle('active', btn.dataset.module === name);
    }
    // shader picker (primary/secondary + clip duration + Clips button) - video only
    shaderPicker.classList.toggle('hidden', name !== 'video');
    // scenery picker only for the retro module
    retroPicker.classList.toggle('hidden', name !== 'retro');
    // brightness/contrast picker only for the flow (particle) module
    flowPicker.classList.toggle('hidden',  name !== 'flow');

    // close the clip popover whenever we leave the video module
    if (name !== 'video') clipPopover.classList.add('hidden');

    // Brightness/contrast is a CSS filter on the iframe. Mentor said the
    // particle module looks washed out on projectors, so the user can dial
    // it in. We only apply the filter when on module 2, so it does not
    // mess with the other modules.
    applyImageFilter();
  }

  function applyImageFilter() {
    if (currentModule === 'flow') {
      const brightness = window.sharedParams.brightness;
      const contrast   = window.sharedParams.contrast;
      moduleFrame.style.filter = `brightness(${brightness}) contrast(${contrast})`;
    } else {
      moduleFrame.style.filter = '';
    }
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

  // default values, used by the reset feature (double-click on a slider).
  // I keep them in one place so I don't accidentally drift from the values
  // baked into the HTML "value" attributes.
  const SLIDER_DEFAULTS = {
    sensitivity:    1.0,
    responsiveness: 0.25,
    intensity:      1.0,
    // module 2 image filters. Bumped above 1.0 so projectors still look
    // OK before the user touches anything.
    brightness:     1.2,
    contrast:       1.2,
  };

  // Optional onChange runs after the value lands in sharedParams. Used by
  // the brightness/contrast sliders to refresh the iframe CSS filter.
  function wireSlider(slider, valEl, key, onChange) {
    const update = () => {
      const value = parseFloat(slider.value);
      window.sharedParams[key] = value;
      valEl.textContent = value.toFixed(2);
      if (onChange) onChange(value);
    };

    // grey tick on the slider track at the default position. Computed once
    // at startup and exposed as a CSS variable (--default-pos) so the
    // gradient in app.css can paint a thin marker there.
    const sliderMin = parseFloat(slider.min);
    const sliderMax = parseFloat(slider.max);
    const defaultValue = SLIDER_DEFAULTS[key];
    const defaultPercent = ((defaultValue - sliderMin) / (sliderMax - sliderMin)) * 100;
    slider.style.setProperty('--default-pos', defaultPercent + '%');
    slider.title = 'Double-click to reset to default';

    // double-click resets to the default value. Mentor wanted a quick way
    // back to "normal" without the user having to remember the number.
    slider.addEventListener('dblclick', () => {
      slider.value = String(defaultValue);
      update();
    });

    slider.addEventListener('input', update);
    update();
  }

  wireSlider(sldSensitivity,    valSensitivity,    'sensitivity');
  wireSlider(sldResponsiveness, valResponsiveness, 'responsiveness');
  wireSlider(sldIntensity,      valIntensity,      'intensity');

  // Module 2 sliders. Same wiring as the audio sliders but pass a callback
  // so the iframe's CSS filter updates whenever brightness/contrast change.
  wireSlider(sldBrightness, valBrightness, 'brightness', applyImageFilter);
  wireSlider(sldContrast,   valContrast,   'contrast',   applyImageFilter);

  // Module 3 single clip duration slider. Display in seconds, store in ms.
  SLIDER_DEFAULTS.clipDuration = DEFAULT_CLIP_DURATION_MS;
  const fmtDuration = (ms) => (ms / 1000).toFixed(1) + ' s';
  function wireClipDuration() {
    const sliderMin = parseFloat(sldClipDuration.min);
    const sliderMax = parseFloat(sldClipDuration.max);
    const defPct = ((DEFAULT_CLIP_DURATION_MS - sliderMin) / (sliderMax - sliderMin)) * 100;
    sldClipDuration.style.setProperty('--default-pos', defPct + '%');
    sldClipDuration.title = 'Double-click to reset to default';
    const update = () => {
      const value = parseInt(sldClipDuration.value, 10);
      window.sharedParams.clipDuration = value;
      valClipDuration.textContent = fmtDuration(value);
    };
    sldClipDuration.addEventListener('input', update);
    sldClipDuration.addEventListener('dblclick', () => {
      sldClipDuration.value = String(DEFAULT_CLIP_DURATION_MS);
      update();
    });
    update();
  }
  wireClipDuration();

  // The three right-side panels (Features, Settings, Clips) are mutually
  // exclusive - opening one closes the others. User feedback was that
  // stacking them looked bad, so we just kick the others out instead.
  const featuresPanelEl = document.getElementById('featuresPanel');

  function closeClipPopover() {
    clipPopover.classList.add('hidden');
    btnClips.classList.remove('active');
  }
  function closeSettings() {
    settingsPanel.classList.add('hidden');
    btnSettings.classList.remove('active');
  }

  btnSettings.addEventListener('click', () => {
    closeClipPopover();
    if (debugPanel.visible) debugPanel.hide();
    settingsPanel.classList.toggle('hidden');
    btnSettings.classList.toggle('active', !settingsPanel.classList.contains('hidden'));
    if (!settingsPanel.classList.contains('hidden')) {
      refreshSourcePanel();
    }
  });

  btnClips.addEventListener('click', () => {
    closeSettings();
    if (debugPanel.visible) debugPanel.hide();
    clipPopover.classList.toggle('hidden');
    btnClips.classList.toggle('active', !clipPopover.classList.contains('hidden'));
  });

  // Features panel is toggled by debug_panel.js, which we don't own. Watch
  // its class so we can also close the others when features opens.
  new MutationObserver(() => {
    if (!featuresPanelEl.classList.contains('hidden')) {
      closeSettings();
      closeClipPopover();
    }
  }).observe(featuresPanelEl, { attributes: true, attributeFilter: ['class'] });

  // Refresh the source-swap UI to match the current source mode. Called
  // every time the panel opens so the device list stays fresh (devices
  // can be plugged/unplugged while the app is running).
  async function refreshSourcePanel() {
    setSourceLabel.textContent = footPick.textContent || '-';
    setSourceMsg.classList.add('hidden');
    setSourceMsg.textContent = '';
    setSourceMsg.classList.remove('error');

    // Show the row that matches the current source mode. The other row
    // is hidden so the user only sees the action that makes sense for
    // their setup.
    setSourceConnectRow.classList.toggle('hidden', preparedSource !== 'connect');
    setSourceTabRow.classList.toggle('hidden',     preparedSource !== 'tab');

    if (preparedSource === 'connect') {
      // Re-enumerate devices on every open. The user may have plugged in
      // a USB interface since the last refresh.
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const inputs  = devices.filter(d => d.kind === 'audioinput');
        const currentId = audioDeviceSel.value;
        setDeviceSelect.innerHTML = inputs.map((d, idx) =>
          `<option value="${d.deviceId}"${d.deviceId === currentId ? ' selected' : ''}>${d.label || 'Input ' + (idx + 1)}</option>`
        ).join('');
      } catch (err) {
        showSourceMessage('Could not list inputs.', true);
      }
    }
  }

  function showSourceMessage(text, isError) {
    setSourceMsg.textContent = text;
    setSourceMsg.classList.remove('hidden');
    setSourceMsg.classList.toggle('error', !!isError);
  }

  // SOURCE SWAP - microphone / line-in.
  // User picked a different device in the dropdown. Open the new stream,
  // route it through the proxy, then stop the tracks of the old stream.
  // The AudioAnalyzer keeps running through all of this.
  setDeviceSelect.addEventListener('change', async () => {
    const newId = setDeviceSelect.value;
    let newStream;
    try {
      newStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: newId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl:  false,
        },
        video: false,
      });
    } catch (err) {
      showSourceMessage('Could not open that input.', true);
      return;
    }
    feedProxyFrom(newStream);
    if (preparedStream) {
      preparedStream.getTracks().forEach(t => t.stop());
    }
    preparedStream = newStream;
    const label = setDeviceSelect.options[setDeviceSelect.selectedIndex].textContent;
    footPick.textContent = label;
    setSourceLabel.textContent = label;
    showSourceMessage('Switched.');
    // also keep the landing-page select in sync so a later Exit + relaunch
    // shows the right device pre-selected
    audioDeviceSel.value = newId;
  });

  // SOURCE SWAP - shared browser tab.
  // User wants to share a different tab than the one they originally
  // picked. Same getDisplayMedia flow as the landing page; on success we
  // route the new stream into the proxy and tear down the old one.
  btnReshareTab.addEventListener('click', async () => {
    let displayStream;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,  // Chrome requires video to be requested for the picker
        audio: true,
      });
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        showSourceMessage('Sharing failed.', true);
      }
      return;
    }
    const audioTracks = displayStream.getAudioTracks();
    if (audioTracks.length === 0) {
      displayStream.getTracks().forEach(t => t.stop());
      showSourceMessage('No audio in that tab. Tick "Share tab audio".', true);
      return;
    }
    displayStream.getVideoTracks().forEach(t => t.stop());
    const audioOnlyStream = new MediaStream(audioTracks);

    // boost like the landing-page path does (compresion compensation).
    // Replaces the old tab booster context if any.
    if (tabBoostCtx) { tabBoostCtx.close().catch(() => {}); tabBoostCtx = null; }
    const boosted = boostTabStream(audioOnlyStream);

    feedProxyFrom(boosted);
    if (preparedStream) {
      preparedStream.getTracks().forEach(t => t.stop());
    }
    preparedStream = boosted;
    footPick.textContent = 'shared browser tab';
    setSourceLabel.textContent = 'shared browser tab';
    showSourceMessage('Switched to a new tab.');
  });

  // Build module 3 clip list once. Each row is a single checkbox + label;
  // the per-clip duration sliders are gone, replaced by one global slider
  // in the top bar.
  function buildClipList() {
    clipListEl.innerHTML = '';
    VIDEO_CLIP_NAMES.forEach((clipName, clipIndex) => {
      const row = document.createElement('div');
      row.className = 'clip-row';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'clip-checkbox';
      checkbox.checked = window.sharedParams.clipEnabled[clipIndex];
      checkbox.id = 'clipChk' + clipIndex;

      const label = document.createElement('label');
      label.className = 'clip-name';
      label.htmlFor = checkbox.id;
      label.textContent = (clipIndex + 1) + '. ' + clipName;

      checkbox.addEventListener('change', () => {
        // need at least one enabled clip - if the user is about to disable
        // the last one, undo the change.
        const enabled = window.sharedParams.clipEnabled.slice();
        enabled[clipIndex] = checkbox.checked;
        if (!enabled.some(Boolean)) {
          checkbox.checked = true;
          return;
        }
        window.sharedParams.clipEnabled[clipIndex] = checkbox.checked;
        row.classList.toggle('disabled', !checkbox.checked);
      });

      row.appendChild(checkbox);
      row.appendChild(label);
      clipListEl.appendChild(row);
    });
  }
  buildClipList();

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
