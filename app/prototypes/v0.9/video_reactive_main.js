// Modul 3 - Video Reactive (v0.9) - orchestrator
// Nacte 10 predpripravenych klipu (videos/clips/clip_01..10) a beat-synced
// se prepina mezi nima - simuluje VJ set co muze bezet donekonecna. Prvnich
// 6 jsou abstract vizualy z Pexels, 7-10 jsou public-domain kreslene grotesky
// (Betty Boop / Felix / Superman / Popeye) kvuli goofy cartoon vibe.
// Nad aktualnim klipem jede dvojice shaderu (primary + secondary) - namapovano
// v CLIP_TO_SHADER. Zdroje videi jsou v videos/SOURCES.md.
//
// Stavba modulu:
//   config.js          - staticka data (cesty, limity, mapy shaderu)
//   scrub_ring.js      - ring buffer pro tempo_scrub shader
//   debug_hud.js       - D klavesou togglovany HUD
//   render_pipeline.js - 6 render targetu + 4 materialy + multi-pass logika
//   tento soubor       - audio pipeline, klip switching, keyboard, main loop

import * as THREE from 'three';
import {
  CLIP_PATHS, MIN_CLIP_MS, MAX_CLIP_MS, TRANSITION_MS,
  MAX_BUFFER_WIDTH, MAX_BUFFER_HEIGHT,
  RING_SIZE, RING_W, RING_H,
  SHADER_FILES, SHADER_VARIANTS, CLIP_TO_SHADER,
} from './config.js';
import { ScrubRing }      from './scrub_ring.js';
import { DebugHud }       from './debug_hud.js';
import { RenderPipeline } from './render_pipeline.js';

// ---- DOM ----
const statusEl = document.getElementById('status');
const overlay  = document.getElementById('overlay');
const debugHud = new DebugHud(document.getElementById('debug'));

// ---- KLIPY ----
// video prvky drzime mimo DOM - Brave na AMD Renoir crashuje kdyz video jde primo
// do WebGL textury, takze jede workaround video -> 2D canvas -> CanvasTexture
const clips = CLIP_PATHS.map(path => {
  const videoEl = document.createElement('video');
  // crossOrigin musi byt PRED src, jinak by canvas2D byl "tainted" a WebGL
  // by pak nedovolil z nej cist (SecurityError v texSubImage2D)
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
// clip start time - od toho pocitame uClipTime pro shadery. Resetuje se
// ve finalizeTransition, takze kazdy novy klip startuje od 0.
let currentClipStartTime  = 0;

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

// ---- AUDIO ----
// AudioAnalyzer je globalni trida z classic scriptu v HTML
const audio = new AudioAnalyzer();

// EMA vyhlazene audio features pro shadery. Bass/mid/high jsou tri FFT pasma,
// centroid a flux jsou dost sumive raw, tak je taky filtrujeme. dominantNote
// a arousal uz maji vlastni smoothing ve svych modulech (HPCP, MoodMapper),
// takze je nerozeliasujem tady, pouzivame primo ze features.
const smooth = { bass: 0, mid: 0, high: 0, centroid: 0, flux: 0 };

// ---- BEAT EVENTS ----
// beatFlash: na onBeat skoci na 1, decay 0.88 per frame (~300ms viditelne).
// zoomPunch: event na rytmus, decay rychlejsi (0.7) aby to "fakt flashlo".
let beatFlash = 0;
let zoomPunch = 0;

// tempo-synced zoom - kazdy frame si spocitame beatInterval = 60000/BPM
// a kdyz od posledniho tiku uplynulo aspon jeden interval, rozhodneme se
// podle BPM - rychla hudba (>120) zoomuje na kazdy tik, pomala (<=120) jen
// na kazdy druhy tik at se to nevlece.
let lastTempoBeat  = 0;
let tempoTickCount = 0;


// ---- THREE.JS + PIPELINE ----
let renderer, pipeline, scrubRing;
let videoTexture, videoTextureNext;
let overlayEnabled = true;
let ready = false;

// hold mode - kdyz je zapnuty, klip se nikdy sam neprepne (ani beat-synced,
// ani fallback). Pouziva se na rucni testovani "ktery shader sedi na ktery klip"
let holdMode = false;

// sin oscilator pro tempo_scrub shader - bas zrychluje rotaci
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

function formatStatus() {
  const primaryName   = SHADER_VARIANTS[currentPrimaryIndex].name;
  const secondaryName = currentSecondaryIndex !== null
    ? SHADER_VARIANTS[currentSecondaryIndex].name
    : 'none';
  const holdLabel = holdMode ? ' | HOLD' : '';
  return `clip ${currentClipIndex + 1}/${clips.length} | ${primaryName} -> ${secondaryName}${holdLabel}`;
}

// vybere random dvojici z poolu daneho klipu. Kazdy klip ma svoje
// schvalene kombinace (viz CLIP_TO_SHADER v config.js).
function pickShaderPair(clipIndex) {
  const pool = CLIP_TO_SHADER[clipIndex];
  return pool[Math.floor(Math.random() * pool.length)];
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

// overlay klik je user gesture - bez toho prohlizec nepusti mikrofon ani video.play()
overlay.addEventListener('click', async () => {
  const micOk = await audio.start();
  if (!micOk) {
    statusEl.textContent = 'mic error';
    return;
  }

  audio.onBeat = () => {
    beatFlash = 1.0;

    // Drive resync tempa tady byl, ale kdyz onBeat trefi nepravidelne,
    // phase se stridave resetuje pred dokoncenim intervalu a zoom v loopu
    // nikdy nevystreli. Takze resync pryc - tempo tiku si v loopu jede podle
    // BPM nezavisle, onBeat dela jen beatFlash + clip switch.

    // beat-synced clip switch: kdyz uz uplynulo MIN_CLIP_MS a zadny prechod
    // nebezi, tenhle beat nastartuje crossfade. Hold mode to preskoci.
    if (ready && !holdMode && transition.clipIndex === -1 &&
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
  // pockat na aspon jeden dekodovany frame
  if (firstClip.readyState < 3) {
    await new Promise(resolve => {
      firstClip.addEventListener('loadeddata', resolve, { once: true });
    });
  }

  initThree(shaderSources);
  ready = true;
  lastSwitchTime = performance.now();
  currentClipStartTime = lastSwitchTime;
  overlay.classList.add('hidden');
  statusEl.textContent = formatStatus();
  loop();
});

function initThree(shaderSources) {
  const firstClip = clips[0];
  videoCanvas.width      = firstClip.videoWidth  || 1920;
  videoCanvas.height     = firstClip.videoHeight || 1080;
  videoCanvasNext.width  = videoCanvas.width;
  videoCanvasNext.height = videoCanvas.height;

  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  // CSS roztahne canvas pres cele okno, backbuffer drzi max rozliseni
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

// nastartuje crossfade. Stary klip nepauzujeme hned - hraje dokud transition
// nedojede, aby crossfade mel obe strany zivy.
function switchToClip(newIndex) {
  if (transition.clipIndex !== -1) return;        // uz bezi prechod - dalsi ignor
  if (newIndex === currentClipIndex) return;

  const newClip = clips[newIndex];
  newClip.currentTime = 0;
  newClip.play().catch(err => {
    statusEl.textContent = 'clip switch error: ' + err.message;
  });

  const pickedPair    = pickShaderPair(newIndex);
  transition.clipIndex       = newIndex;
  transition.primary    = pickedPair.primary;
  transition.secondary  = pickedPair.secondary;
  transition.startTime = performance.now();
  // random typ prechodu - 3 varianty (crossfade/glitch/luma wipe) v copy.glsl
  transition.type = Math.floor(Math.random() * 3);

  const primaryName   = SHADER_VARIANTS[transition.primary].name;
  const secondaryName = transition.secondary !== null
    ? SHADER_VARIANTS[transition.secondary].name
    : 'none';
  statusEl.textContent =
    `clip ${newIndex + 1}/${clips.length} | ${primaryName} -> ${secondaryName}`;
}

function finalizeTransition() {
  clips[currentClipIndex].pause();

  currentClipIndex      = transition.clipIndex;
  currentPrimaryIndex   = transition.primary;
  currentSecondaryIndex = transition.secondary;

  // svap canvas/ctx/texture reference - "next" se stane novym "current"
  [videoCanvas, videoCanvasNext]       = [videoCanvasNext, videoCanvas];
  [videoCtx, videoCtxNext]             = [videoCtxNext, videoCtx];
  [videoTexture, videoTextureNext]     = [videoTextureNext, videoTexture];

  transition.clipIndex        = -1;
  lastSwitchTime       = performance.now();
  // uClipTime bezi kontinualne od startu prechodu -> zadny skok
  currentClipStartTime = transition.startTime;

  // novy klip nesmi videt historii starych framu
  scrubRing.reset();
  scrubPhase = 0;
}

function switchToNextClip() { switchToClip((currentClipIndex + 1) % clips.length); }
function switchToPrevClip() { switchToClip((currentClipIndex - 1 + clips.length) % clips.length); }

// ---- KEYBOARD ----
// sipky prev/next, 1-9 = klip 1-9, 0 = klip 10, S = cyklus primary shaderu,
// A = cyklus secondary shaderu (vcetne "none"), H = hold (zamrazi auto-switch),
// G = toggle overlay, D = toggle debug HUD
window.addEventListener('keydown', (event) => {
  if (!ready) return;
  if (event.key === 'ArrowRight') {
    switchToNextClip();
  } else if (event.key === 'ArrowLeft') {
    switchToPrevClip();
  } else if (event.key === 's' || event.key === 'S') {
    // cyklus primary shader variant
    currentPrimaryIndex = (currentPrimaryIndex + 1) % SHADER_VARIANTS.length;
    statusEl.textContent = formatStatus();
  } else if (event.key === 'a' || event.key === 'A') {
    // cyklus secondary - 0..N-1 + "none". Pouzivam -1 jako sentinel pro none,
    // vsude jinde se to tvari jako null (kontrola `!== null` v pipelinu)
    if (currentSecondaryIndex === null) {
      currentSecondaryIndex = 0;
    } else if (currentSecondaryIndex >= SHADER_VARIANTS.length - 1) {
      currentSecondaryIndex = null;
    } else {
      currentSecondaryIndex = currentSecondaryIndex + 1;
    }
    statusEl.textContent = formatStatus();
  } else if (event.key === 'h' || event.key === 'H') {
    holdMode = !holdMode;
    // kdyz zapinam hold uprostred auto-timeru, resetnu lastSwitchTime at
    // po vypnuti hold neprepne to hned (jinak by byl timer uz pres MIN)
    if (!holdMode) lastSwitchTime = performance.now();
    statusEl.textContent = formatStatus();
  } else if (event.key === 'g' || event.key === 'G') {
    overlayEnabled = !overlayEnabled;
    statusEl.textContent = formatStatus() + (overlayEnabled ? ' | overlay ON' : ' | overlay OFF');
  } else if (event.key === 'd' || event.key === 'D') {
    debugHud.toggle();
  } else if (event.key === '0') {
    // '0' je specialni - znamena clip_10 (klavesnice nema cislo 10)
    if (clips.length >= 10) switchToClip(9);
  } else {
    const num = parseInt(event.key, 10);
    if (!isNaN(num) && num >= 1 && num <= 9 && num <= clips.length) {
      switchToClip(num - 1);
    }
  }
});

// ---- MAIN LOOP ----

function loop() {
  requestAnimationFrame(loop);

  // fallback switch pri tichu - normalne prepinaji beaty, kdyz ale do MAX_CLIP_MS
  // zadny nedorazil (ticho / detektor nic neviml), prepneme natvrdo.
  // Hold mode obe cesty vypina.
  if (!holdMode && transition.clipIndex === -1 && performance.now() - lastSwitchTime > MAX_CLIP_MS) {
    switchToNextClip();
  }

  // current klip -> canvas -> texture
  const currentClip = clips[currentClipIndex];
  const isScrubClip = SHADER_VARIANTS[currentPrimaryIndex].name === 'tempo_scrub';
  if (currentClip.readyState >= 2) {
    videoCtx.drawImage(currentClip, 0, 0, videoCanvas.width, videoCanvas.height);
    videoTexture.needsUpdate = true;
    // pro scrub klip taky ulozime downscaled snapshot do ringu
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

  // audio features + EMA vyhlazeni (bass rychlejsi nez mid/high, aby kopy byly prudke)
  const features = audio.getFeatures();
  smooth.bass += ((features.bass / 255) - smooth.bass) * 0.2;
  smooth.mid  += ((features.mid  / 255) - smooth.mid)  * 0.15;
  smooth.high += ((features.high / 255) - smooth.high) * 0.15;

  // centroid je v Hz, delime ~8kHz at se velka cast bezne hudby (0-8000)
  // namapovala do 0..1, pak clamp. Flux vystupuje nejak 0-50, divedeme 30
  // aby dobry transient sahl na 1.
  const normCentroid = Math.min(1, features.centroid / 8000);
  const normFlux     = Math.min(1, features.flux / 30);
  smooth.centroid += (normCentroid - smooth.centroid) * 0.1;
  // flux chceme RYCHLE (transient jinak nebude ostrey), takze skoro zadny smooth
  smooth.flux += (normFlux - smooth.flux) * 0.5;

  // tempo-synced zoom - tikame si sami podle BPM (60000/bpm ms na beat).
  // Kdyz BPM jeste detektor nema, zoom proste nejede. Pri rychle hudbe
  // (>120) jede na kazdy beat, pri pomale na kazdy druhy aby pomalu hrajici
  // skladba nevypadala jako klidna (zoom kazdou sekundu = lenivy feel).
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

  // decay flashi - kazdy frame o kousek klesnou
  beatFlash *= 0.88;
  zoomPunch *= 0.7;

  // scrub source - pro scrub klip sahnem do ringu, jinak live video.
  // Sin oscilace s frekvenci primo zavislou na BPM - cim rychlejsi skladba,
  // tim castejsi "tam a zpet". Multiplikator 1.5 natahuje pocit sviznosti,
  // aby i 120 BPM skladba mela vyrazny zig-zag. Bez BPM fallback 90.
  let currentSourceTexture = videoTexture;
  if (isScrubClip && scrubRing.fill >= 2) {
    const bpmForScrub     = features.bpm || 90;
    const cyclesPerSecond = (bpmForScrub / 60) * 1.5;
    // predpoklad 60 FPS - pri drop framu pohyb pomerove zpomali, nevadi
    scrubPhase += (2 * Math.PI * cyclesPerSecond) / 60;
    const phaseSin = Math.sin(scrubPhase) * 0.5 + 0.5;
    const offset   = Math.floor(phaseSin * (scrubRing.fill - 1));
    currentSourceTexture = scrubRing.read(offset);
  }

  const clipTime = (performance.now() - currentClipStartTime) / 1000;
  // bass/mid/high/centroid/flux bereme ze smooth objektu primo (spread),
  // arousal je -1..1 takze remap na 0..1. dominantNote je 0..11, delime 11
  // (ne 12) aby krajni nota B dosla az na 1.0 a shader mohl pouzit cely rozsah.
  const audioState = {
    ...smooth,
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
    // novy klip startuje od 0, shadery zacinaji svou dramaturgii cist znova
    const nextClipTime = (performance.now() - transition.startTime) / 1000;
    pipeline.renderEffectChain(
      transition.primary, transition.secondary,
      videoTextureNext, pipeline.targetB, audioState, nextClipTime
    );
    mixValue = Math.min(1, (performance.now() - transition.startTime) / TRANSITION_MS);
  }

  // 2. composite targetA + targetB -> targetC (typ prechodu se losoval pri switchi)
  pipeline.composite(mixValue, transition.type);

  // 3. overlay pass (kdyz zapnuty) - procedurálni dust nad targetC
  let postCompositeTexture = pipeline.targetC.texture;
  if (overlayEnabled) {
    pipeline.renderOverlay(audioState, clipTime);
    postCompositeTexture = pipeline.targetOverlay.texture;
  }

  // 4. polish pass -> obrazovka
  const events = { beatFlash, zoomPunch };
  pipeline.renderPolish(postCompositeTexture, audioState, events, clipTime);

  // 5. snapshot history (raw targetC) pro feedback_trails v dalsim framu
  pipeline.snapshotHistory();

  if (transition.clipIndex !== -1 && mixValue >= 1) {
    finalizeTransition();
  }

  // HUD - FPS tik bezi porad, update sam skipne DOM kdyz neni visible
  debugHud.tickFps();
  debugHud.update({
    features,
    clipIndex: currentClipIndex,
    clipCount: clips.length,
    primaryName: SHADER_VARIANTS[currentPrimaryIndex].name,
    secondaryName: currentSecondaryIndex !== null
      ? SHADER_VARIANTS[currentSecondaryIndex].name
      : 'none',
    overlayEnabled,
    zoomPunch,
  });
}
