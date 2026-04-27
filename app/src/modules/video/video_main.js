// Modul 3 - Video Reactive (v1.0 iframe verze)
// Orchestrator. Audio pipeline bezi v parentovi (app.js) - sdilim si AudioAnalyzer
// instanci pres window.parent.sharedAudio. Bez parent = stub s nulami
// (kdyby nekdo otevrel video.html primo, at nic nespadne).
//
// UI v parent top-baru muze zamknout/odemknout shadery pres window.videoModule:
//   setPrimary(idx | 'auto')     - lock primarniho shaderu (nebo auto - CLIP_TO_SHADER)
//   setSecondary(idx | 'auto' | 'none') - lock secondary (none = zadny stacking)
//   getShaderList()              - seznam nazvu pro vyplneni dropdownu
//   getCurrentShaders()          - { primary, secondary, primaryLocked, secondaryLocked }
//
// Stavba modulu:
//   config.js          - staticka data (cesty, limity, mapy shaderu)
//   scrub_ring.js      - ring buffer pro tempo_scrub shader
//   render_pipeline.js - 6 render targetu + 4 materialy + multi-pass logika
//   tento soubor       - klip switching, keyboard, main loop

import * as THREE from 'three';
import {
  CLIP_PATHS, MIN_CLIP_MS, MAX_CLIP_MS, TRANSITION_MS,
  MAX_BUFFER_WIDTH, MAX_BUFFER_HEIGHT,
  RING_SIZE, RING_W, RING_H,
  SHADER_FILES, SHADER_VARIANTS, CLIP_TO_SHADER,
} from './config.js';
import { ScrubRing }      from './scrub_ring.js';
import { RenderPipeline } from './render_pipeline.js';

// ---- DOM ----
const statusEl = document.getElementById('status');

// ---- PARENT AUDIO ----
// Kdyz tohle bezi v iframe (normalne) , parent nam strcil AudioAnalyzer
// do window.parent.sharedAudio. Kdyby nekdo otevrel tenhle soubor samostatne,
// dame stub s nulami - aspon to nespadne na null pri prvnim frame.
const ZERO_FEATURES = {
  bpm: 0, isBeat: false, flux: 0,
  bass: 0, mid: 0, high: 0, centroid: 0,
  chroma: new Float32Array(12),
  key: '-', keyIsStable: false, isMajor: true, dominantNote: 0,
  chord: '-', chordIsStable: false,
  valence: 0, arousal: 0, quadrant: '-',
  majorRatio: 0.5, modeDynamic: 0,
};
const audio = window.parent.sharedAudio || {
  getFeatures: () => ZERO_FEATURES,
  onBeat: null,
};

// ---- KLIPY ----
// video prvky drzime mimo DOM - Brave na AMD Renoir crashuje kdyz video jde primo
// do WebGL textury, takze jede workaround video -> 2D canvas -> CanvasTexture
const clips = CLIP_PATHS.map(path => {
  const videoEl = document.createElement('video');
  videoEl.crossOrigin = 'anonymous';
  videoEl.src         = path;
  videoEl.muted       = true;
  videoEl.playsInline = true;
  videoEl.loop        = true;
  videoEl.preload     = 'auto';
  return videoEl;
});

let currentClipIndex      = 0;
// opener - prvni entry poolu klipu 0 pri startu. Zbytek poolu uz jde random
// az pri dalsich prepnutich v pickShaderPair().
let currentPrimaryIndex   = CLIP_TO_SHADER[0][0].primary;
let currentSecondaryIndex = CLIP_TO_SHADER[0][0].secondary;
let lastSwitchTime        = 0;
let currentClipStartTime  = 0;

// User locks z parent UI. null = auto, jinak fixni index shaderu.
// Pro secondary slot je navic 'none' - znamena zadny stacking (jen primary).
let primaryLock   = null;
let secondaryLock = null;

// Transition state - clipIndex === -1 mimo prechod. Typ prechodu (0=crossfade,
// 1=glitch, 2=luma wipe) losujeme v switchToClip, at kazdy switch nevypada stejne.
const transition = {
  clipIndex: -1,
  primary:   0,
  secondary: 0,
  startTime: 0,
  type:      0,
};

// dva canvasy - current + next klip. Mimo prechod kreslime jen do current,
// behem prechodu do obou. Pri finalizeTransition svap referenci.
let videoCanvas     = document.createElement('canvas');
let videoCtx        = videoCanvas.getContext('2d');
let videoCanvasNext = document.createElement('canvas');
let videoCtxNext    = videoCanvasNext.getContext('2d');

// ---- AUDIO SMOOTH ----
// EMA vyhlazene audio features pro shadery. Bass/mid/high jsou tri FFT pasma,
// centroid a flux jsou dost sumive raw, tak je taky filtrujeme.
const smooth = { bass: 0, mid: 0, high: 0, centroid: 0, flux: 0 };

// ---- BEAT EVENTS ----
let beatFlash = 0;
let zoomPunch = 0;

// tempo-synced zoom tiky - nezavisle na onBeat detektoru, podle BPM
let lastTempoBeat  = 0;
let tempoTickCount = 0;

// ---- THREE.JS + PIPELINE ----
let renderer, pipeline, scrubRing;
let videoTexture, videoTextureNext;
let overlayEnabled = true;
let ready = false;

// sin oscilator pro tempo_scrub shader
let scrubPhase = 0;

// ---- HELPERS ----

async function loadShaders() {
  const entries = await Promise.all(
    Object.entries(SHADER_FILES).map(async ([name, path]) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}`);
      return [name, await response.text()];
    })
  );
  return Object.fromEntries(entries);
}

// vybere dvojici z poolu daneho klipu, pak aplikuje user locks.
// Primary lock = nastav primary. Secondary lock = nastav secondary (nebo null pro 'none').
function pickShaderPair(clipIndex) {
  const pool = CLIP_TO_SHADER[clipIndex];
  const pick = pool[Math.floor(Math.random() * pool.length)];
  return {
    primary:   primaryLock   !== null ? primaryLock   : pick.primary,
    secondary: secondaryLock === 'none' ? null
             : secondaryLock !== null ? secondaryLock
             : pick.secondary,
  };
}

// aplikuje user lock hned, bez cekani na dalsi clip switch - kdyz user vybere
// shader, chce ho videt ted ne za 12 sekund
function applyLocksNow() {
  if (primaryLock !== null) {
    currentPrimaryIndex = primaryLock;
  }
  if (secondaryLock === 'none') {
    currentSecondaryIndex = null;
  } else if (secondaryLock !== null) {
    currentSecondaryIndex = secondaryLock;
  }
}

// spocita rozmery render bufferu - zachova aspect okna ale capuje na MAX_BUFFER_*
function computeBufferSize() {
  const windowWidth  = window.innerWidth;
  const windowHeight = window.innerHeight;
  const scale = Math.min(MAX_BUFFER_WIDTH / windowWidth, MAX_BUFFER_HEIGHT / windowHeight, 1);
  return {
    width:  Math.max(1, Math.floor(windowWidth  * scale)),
    height: Math.max(1, Math.floor(windowHeight * scale)),
  };
}

// ---- START ----
// V iframe pouzivame parent sharedAudio, ten uz bezi. Takze spustime rovnou
// bez overlay klik. Jen pockame na shadery + prvni video frame.

async function start() {
  // onBeat callback: pri kazdem beatu blikneme + potencialne zahajime clip switch.
  // Kdyz uz parent drive registroval sveho listenera (jiny modul), tak ten
  // nechame a pripojime si vlastniho pres wrapper.
  const prevOnBeat = audio.onBeat;
  audio.onBeat = () => {
    if (prevOnBeat) prevOnBeat();
    beatFlash = 1.0;
    if (ready && transition.clipIndex === -1 &&
        performance.now() - lastSwitchTime > MIN_CLIP_MS) {
      switchToNextClip();
    }
  };

  let shaderSources;
  try {
    shaderSources = await loadShaders();
  } catch (err) {
    statusEl.textContent = 'shader load error: ' + err.message;
    return;
  }

  const firstClip = clips[0];
  try {
    await firstClip.play();
  } catch (err) {
    statusEl.textContent = 'video play error: ' + err.message;
    return;
  }
  if (firstClip.readyState < 3) {
    await new Promise(resolve => {
      firstClip.addEventListener('loadeddata', resolve, { once: true });
    });
  }

  initThree(shaderSources);
  ready = true;
  lastSwitchTime = performance.now();
  currentClipStartTime = lastSwitchTime;
  statusEl.textContent = '';
  statusEl.style.display = 'none';
  loop();
}

function initThree(shaderSources) {
  const firstClip = clips[0];
  videoCanvas.width      = firstClip.videoWidth  || 1920;
  videoCanvas.height     = firstClip.videoHeight || 1080;
  videoCanvasNext.width  = videoCanvas.width;
  videoCanvasNext.height = videoCanvas.height;

  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  canvas.style.width  = '100vw';
  canvas.style.height = '100vh';

  renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  const bufferSize = computeBufferSize();
  renderer.setSize(bufferSize.width, bufferSize.height, false);
  renderer.setPixelRatio(1);

  videoTexture = new THREE.CanvasTexture(videoCanvas);
  videoTexture.minFilter = THREE.LinearFilter;
  videoTexture.magFilter = THREE.LinearFilter;

  videoTextureNext = new THREE.CanvasTexture(videoCanvasNext);
  videoTextureNext.minFilter = THREE.LinearFilter;
  videoTextureNext.magFilter = THREE.LinearFilter;

  scrubRing = new ScrubRing(RING_SIZE, RING_W, RING_H);
  pipeline  = new RenderPipeline(renderer, shaderSources, bufferSize);
}

window.addEventListener('resize', () => {
  if (!renderer) return;
  pipeline.setSize(computeBufferSize());
});

// ---- CLIP SWITCHING ----

function switchToClip(newIndex) {
  if (transition.clipIndex !== -1) return;
  if (newIndex === currentClipIndex) return;

  const newClip = clips[newIndex];
  newClip.currentTime = 0;
  newClip.play().catch(() => {});

  const pickedPair    = pickShaderPair(newIndex);
  transition.clipIndex = newIndex;
  transition.primary   = pickedPair.primary;
  transition.secondary = pickedPair.secondary;
  transition.startTime = performance.now();
  transition.type      = Math.floor(Math.random() * 3);
}

function finalizeTransition() {
  clips[currentClipIndex].pause();

  currentClipIndex      = transition.clipIndex;
  currentPrimaryIndex   = transition.primary;
  currentSecondaryIndex = transition.secondary;

  [videoCanvas, videoCanvasNext]   = [videoCanvasNext, videoCanvas];
  [videoCtx, videoCtxNext]         = [videoCtxNext, videoCtx];
  [videoTexture, videoTextureNext] = [videoTextureNext, videoTexture];

  transition.clipIndex = -1;
  lastSwitchTime       = performance.now();
  currentClipStartTime = transition.startTime;

  scrubRing.reset();
  scrubPhase = 0;
}

function switchToNextClip() { switchToClip((currentClipIndex + 1) % clips.length); }
function switchToPrevClip() { switchToClip((currentClipIndex - 1 + clips.length) % clips.length); }

// ---- KEYBOARD ----
// sipky prev/next, 1-9 = klip 1-9, 0 = klip 10, G = toggle overlay.
// Shader prepinani uz neni na klavesnici - to dela UI v parent top-baru.
window.addEventListener('keydown', (event) => {
  if (!ready) return;
  if (event.key === 'ArrowRight') {
    switchToNextClip();
  } else if (event.key === 'ArrowLeft') {
    switchToPrevClip();
  } else if (event.key === 'g' || event.key === 'G') {
    overlayEnabled = !overlayEnabled;
  } else if (event.key === '0') {
    if (clips.length >= 10) switchToClip(9);
  } else {
    const num = parseInt(event.key, 10);
    if (!isNaN(num) && num >= 1 && num <= 9 && num <= clips.length) {
      switchToClip(num - 1);
    }
  }
});

// ---- PARENT API ----
// Parent top-bar UI muze zamknout shader sloty. null = auto (CLIP_TO_SHADER pool).
window.videoModule = {
  setPrimary(value) {
    // 'auto' nebo null -> auto mode, jinak ocekavame index do SHADER_VARIANTS
    primaryLock = (value === 'auto' || value == null) ? null : value;
    applyLocksNow();
  },
  setSecondary(value) {
    // 'auto' -> auto mode, 'none' -> zadny secondary, jinak index
    if (value === 'auto' || value == null) secondaryLock = null;
    else if (value === 'none')             secondaryLock = 'none';
    else                                   secondaryLock = value;
    applyLocksNow();
  },
  getShaderList() {
    return SHADER_VARIANTS.map(v => v.name);
  },
  getCurrentShaders() {
    return {
      primary:         currentPrimaryIndex,
      secondary:       currentSecondaryIndex,
      primaryLocked:   primaryLock,
      secondaryLocked: secondaryLock,
    };
  },
};

// ---- MAIN LOOP ----

function loop() {
  requestAnimationFrame(loop);

  // fallback switch pri tichu - normalne prepinaji beaty, kdyz ale do MAX_CLIP_MS
  // zadny nedorazil (ticho / detektor nic neviml), prepneme natvrdo.
  if (transition.clipIndex === -1 && performance.now() - lastSwitchTime > MAX_CLIP_MS) {
    switchToNextClip();
  }

  // current klip -> canvas -> texture
  const currentClip = clips[currentClipIndex];
  const isScrubClip = SHADER_VARIANTS[currentPrimaryIndex].name === 'tempo_scrub';
  if (currentClip.readyState >= 2) {
    videoCtx.drawImage(currentClip, 0, 0, videoCanvas.width, videoCanvas.height);
    videoTexture.needsUpdate = true;
    if (isScrubClip) scrubRing.write(videoCanvas);
  }

  // next klip jen behem prechodu
  if (transition.clipIndex !== -1) {
    const nextClip = clips[transition.clipIndex];
    if (nextClip.readyState >= 2) {
      videoCtxNext.drawImage(nextClip, 0, 0, videoCanvasNext.width, videoCanvasNext.height);
      videoTextureNext.needsUpdate = true;
    }
  }

  // audio features + EMA vyhlazeni. Sensitivity z parent UI nasobi bass/mid/high,
  // aby tise skladby taky hnuly obrazem. Responsiveness slider ide primo na EMA alpha.
  const features = audio.getFeatures();
  const params = window.parent.sharedParams || { sensitivity: 1, responsiveness: 0.25, intensity: 1 };
  const sens = params.sensitivity;
  // responsiveness 0..1 primo jako alpha, jen orizle na 0.02..0.95
  const alpha = Math.max(0.02, Math.min(0.95, params.responsiveness));

  smooth.bass += (Math.min(1, (features.bass / 255) * sens) - smooth.bass) * alpha;
  smooth.mid  += (Math.min(1, (features.mid  / 255) * sens) - smooth.mid)  * alpha;
  smooth.high += (Math.min(1, (features.high / 255) * sens) - smooth.high) * alpha;

  const normCentroid = Math.min(1, features.centroid / 8000);
  const normFlux     = Math.min(1, features.flux / 30);
  smooth.centroid += (normCentroid - smooth.centroid) * 0.1;
  smooth.flux += (normFlux - smooth.flux) * 0.5;

  // tempo-synced zoom - tikame si sami podle BPM (60000/bpm ms na beat).
  if (features.bpm && features.bpm > 0) {
    const beatInterval = 60000 / features.bpm;
    const nowMs = performance.now();
    if (lastTempoBeat === 0) lastTempoBeat = nowMs;
    while (nowMs - lastTempoBeat >= beatInterval) {
      lastTempoBeat += beatInterval;
      tempoTickCount++;
      const fireEveryTick = features.bpm > 120;
      if (fireEveryTick || tempoTickCount % 2 === 0) {
        zoomPunch = 1.0;
      }
    }
  }

  beatFlash *= 0.88;
  zoomPunch *= 0.7;

  // scrub source - pro scrub klip sahnem do ringu, jinak live video.
  let currentSourceTexture = videoTexture;
  if (isScrubClip && scrubRing.fill >= 2) {
    const bpmForScrub     = features.bpm || 90;
    const cyclesPerSecond = (bpmForScrub / 60) * 1.5;
    scrubPhase += (2 * Math.PI * cyclesPerSecond) / 60;
    const phaseSin = Math.sin(scrubPhase) * 0.5 + 0.5;
    const offset   = Math.floor(phaseSin * (scrubRing.fill - 1));
    currentSourceTexture = scrubRing.read(offset);
  }

  const clipTime = (performance.now() - currentClipStartTime) / 1000;
  // intensity nasobi audio amplitudy ktere jdou do shaderu - pri vyssi
  // intensite kaleidoscope/posterize/colorshift fakt skacou, ne jen bloom.
  // clamp na 1.5 aby pri max sens+max intensity neslo pres rozsah co shader
  // ocekava (vetsina je clamp(x, 0, 1) a pak by saturoval do bila)
  const intensity = params.intensity;
  const audioState = {
    ...smooth,
    bass: Math.min(1.5, smooth.bass * intensity),
    mid:  Math.min(1.5, smooth.mid  * intensity),
    high: Math.min(1.5, smooth.high * intensity),
    flux: Math.min(1.5, smooth.flux * intensity),
    dominantNote: features.dominantNote / 11,
    arousal:      (features.arousal + 1) * 0.5,
  };

  // 1. current klip -> primary [-> secondary] -> targetA
  pipeline.renderEffectChain(
    currentPrimaryIndex, currentSecondaryIndex,
    currentSourceTexture, pipeline.targetA, audioState, clipTime
  );

  // 1b. behem prechodu next klip -> targetB a spocitame mix value
  let mixValue = 0;
  if (transition.clipIndex !== -1) {
    const nextClipTime = (performance.now() - transition.startTime) / 1000;
    pipeline.renderEffectChain(
      transition.primary, transition.secondary,
      videoTextureNext, pipeline.targetB, audioState, nextClipTime
    );
    mixValue = Math.min(1, (performance.now() - transition.startTime) / TRANSITION_MS);
  }

  // 2. composite targetA + targetB -> targetC
  pipeline.composite(mixValue, transition.type);

  // 3. overlay pass (procedurální dust)
  let postCompositeTexture = pipeline.targetC.texture;
  if (overlayEnabled) {
    pipeline.renderOverlay(audioState, clipTime);
    postCompositeTexture = pipeline.targetOverlay.texture;
  }

  // 4. polish pass -> obrazovka. Intensity nasobi beatFlash/zoomPunch
  // (intensity uz je definovana vyse pro audioState, takze se neopakuje let)
  const events = { beatFlash: beatFlash * intensity, zoomPunch: zoomPunch * intensity };
  pipeline.renderPolish(postCompositeTexture, audioState, events, clipTime);

  // 5. snapshot history (raw targetC) pro feedback_trails
  pipeline.snapshotHistory();

  if (transition.clipIndex !== -1 && mixValue >= 1) {
    finalizeTransition();
  }
}

// async start - kdyby WebGL nelo nebo neco jineho selhalo, posleme hlasku
// parentovi aby ukazal overlay s fix navodem (typicky AMD video decode bug)
start().catch((err) => {
  console.error('video module failed to start:', err);
  if (window.parent && typeof window.parent.showLoadError === 'function') {
    window.parent.showLoadError(err && err.message ? err.message : String(err));
  }
});
