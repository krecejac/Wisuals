// Module 3, Video Reactive (v1.0 iframe version).
// Orchestrator. Audio pipeline runs in the parent (app.js), we share the
// AudioAnalyzer instance via window.parent.sharedAudio. Without the parent
// we fall back to a stub of zeros (so nothing crashes if someone opens
// video.html directly).
//
// UI in the parent top-bar can lock/unlock shaders via window.videoModule:
//   setPrimary(idx | 'auto')            - lock primary shader (or auto = CLIP_TO_SHADER)
//   setSecondary(idx | 'auto' | 'none') - lock secondary (none = no stacking)
//   getShaderList()                     - names list for filling the dropdown
//   getCurrentShaders()                 - { primary, secondary, primaryLocked, secondaryLocked }
//
// Module layout:
//   config.js          - static data (paths, limits, shader maps)
//   scrub_ring.js      - ring buffer for tempo_scrub shader
//   render_pipeline.js - 5 render targets + 3 materials + multi-pass logic
//   this file          - clip switching, main loop

import * as THREE from 'three';
import {
  CLIP_PATHS, TRANSITION_MS,
  MAX_BUFFER_WIDTH, MAX_BUFFER_HEIGHT,
  RING_SIZE, RING_W, RING_H,
  SHADER_FILES, SHADER_VARIANTS, CLIP_TO_SHADER,
} from './config.js';

// extra ms after the per-clip target duration before we force a switch
// when no beat arrives. Without this the picture would freeze on silence.
const SILENCE_GRACE_MS = 6000;
import { ScrubRing }      from './scrub_ring.js';
import { RenderPipeline } from './render_pipeline.js';

// DOM
const statusEl = document.getElementById('status');

// PARENT AUDIO.
// When this runs in an iframe (normal case) the parent has put the
// AudioAnalyzer on window.parent.sharedAudio. If someone opens this file
// standalone we use a stub of zeros so nothing trips on a null first frame.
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

// CLIPS.
// We keep video elements out of the DOM. Brave on AMD Renoir crashes when
// video goes straight to a WebGL texture, so we use the workaround
// video -> 2D canvas -> CanvasTexture instead.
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
// Opener: first entry of clip 0's pool on startup. Subsequent switches
// go random via pickShaderPair().
let currentPrimaryIndex   = CLIP_TO_SHADER[0][0].primary;
let currentSecondaryIndex = CLIP_TO_SHADER[0][0].secondary;
let lastSwitchTime        = 0;
let currentClipStartTime  = 0;

// User locks from parent UI. null = auto, otherwise a fixed shader index.
// The secondary slot also has 'none' which means no stacking (primary only).
let primaryLock   = null;
let secondaryLock = null;

// Transition state. clipIndex === -1 means we are not in a transition.
// Transition type (0=crossfade, 1=glitch, 2=luma wipe) is rolled in
// switchToClip so each switch looks a bit different.
const transition = {
  clipIndex: -1,
  primary:   0,
  secondary: 0,
  startTime: 0,
  type:      0,
};

// two canvases: current + next clip. Outside a transition we draw only
// to current, during a transition to both. finalizeTransition swaps refs.
let videoCanvas     = document.createElement('canvas');
let videoCtx        = videoCanvas.getContext('2d');
let videoCanvasNext = document.createElement('canvas');
let videoCtxNext    = videoCanvasNext.getContext('2d');

// AUDIO SMOOTH.
// EMA-smoothed audio features for shaders. Bass/mid/high are three FFT
// bands, centroid and flux are noisy raw, so they get filtered too.
const smooth = { bass: 0, mid: 0, high: 0, centroid: 0, flux: 0, loudness: 0 };

// BEAT EVENTS
let beatFlash = 0;
let zoomPunch = 0;

// tempo-synced zoom ticks. Independent of onBeat detector, driven by BPM.
let lastTempoBeat  = 0;
let tempoTickCount = 0;

// activeBlend = 1 when music is playing, 0 on silence. Mentor wanted the
// module to chill out on silence (no zoom, no scrub, no tempo punches).
// Fade in fast (~0.5s) and out slower (~2.5s) so a brief gap doesn't kill
// momentum mid-track.
let activeBlend = 1.0;

// THREE.JS + PIPELINE
let renderer, pipeline, scrubRing;
let videoTexture, videoTextureNext;
let ready = false;

// sin oscillator for tempo_scrub shader
let scrubPhase = 0;

// HELPERS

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

// Read the parent sharedParams. The video iframe runs same-origin so this
// always works when launched from app.html. Standalone fallback returns
// undefined and callers default to "all clips on, 15s each".
function getParentParams() {
  return (window.parent && window.parent.sharedParams) || null;
}

// Returns the user-set clip duration (ms). Single global value (mentor
// approved this simpler version), 15s default in standalone mode.
function clipDurationMs() {
  const params = getParentParams();
  if (params && typeof params.clipDuration === 'number') {
    return params.clipDuration;
  }
  return 15000;
}

// True if the user kept this clip enabled in the settings panel. Default
// true so the standalone case still plays everything.
function clipEnabled(clipIndex) {
  const params = getParentParams();
  if (params && Array.isArray(params.clipEnabled) &&
      typeof params.clipEnabled[clipIndex] === 'boolean') {
    return params.clipEnabled[clipIndex];
  }
  return true;
}

// Pick a pair from the clip's pool, then apply user locks.
// Primary lock overrides primary. Secondary lock overrides secondary
// (or sets it to null for 'none').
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

// Apply user lock right away without waiting for the next clip switch.
// When user picks a shader they want to see it now, not in 12 seconds.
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

// Compute render buffer size. Keeps window aspect but caps to MAX_BUFFER_*.
function computeBufferSize() {
  const windowWidth  = window.innerWidth;
  const windowHeight = window.innerHeight;
  const scale = Math.min(MAX_BUFFER_WIDTH / windowWidth, MAX_BUFFER_HEIGHT / windowHeight, 1);
  return {
    width:  Math.max(1, Math.floor(windowWidth  * scale)),
    height: Math.max(1, Math.floor(windowHeight * scale)),
  };
}

// START.
// In the iframe we use parent sharedAudio which is already running, so we
// start directly without a click-to-start overlay. We only wait for shaders
// + the first video frame.

async function start() {
  // onBeat callback: flash on every beat + potentially trigger a clip switch.
  // If the parent already registered a listener (another module), keep it
  // and chain ours on top via a wrapper.
  const prevOnBeat = audio.onBeat;
  audio.onBeat = () => {
    if (prevOnBeat) prevOnBeat();
    beatFlash = 1.0;
    // user-set clip duration from the top bar
    if (ready && transition.clipIndex === -1 &&
        performance.now() - lastSwitchTime > clipDurationMs()) {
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

  // tell the parent we are done initialising so the loading overlay hides
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'wisuals:ready' }, '*');
  }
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

// CLIP SWITCHING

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

// Find the next enabled clip after currentClipIndex (wrap around). Skips
// any clips the user turned off in the settings panel. Falls back to
// staying on the current clip if all the others are disabled (the panel
// already prevents zero-enabled, so this branch is only a safety net).
function nextEnabledClipIndex() {
  for (let step = 1; step <= clips.length; step++) {
    const candidate = (currentClipIndex + step) % clips.length;
    if (clipEnabled(candidate)) return candidate;
  }
  return currentClipIndex;
}

function switchToNextClip() { switchToClip(nextEnabledClipIndex()); }

// PARENT API.
// Parent top-bar UI can lock shader slots. null = auto (CLIP_TO_SHADER pool).
window.videoModule = {
  setPrimary(value) {
    // 'auto' or null -> auto mode, otherwise we expect a SHADER_VARIANTS index
    primaryLock = (value === 'auto' || value == null) ? null : value;
    applyLocksNow();
  },
  setSecondary(value) {
    // 'auto' -> auto mode, 'none' -> no secondary, otherwise an index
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
  getCurrentClipIndex() { return currentClipIndex; },
};

// MAIN LOOP

function loop() {
  requestAnimationFrame(loop);

  // If the user just unticked the currently playing clip in the parent
  // settings, jump to the next enabled clip right away. Without this the
  // disabled clip would keep playing until the regular duration timer
  // fired - the user would think the toggle was broken.
  if (ready && transition.clipIndex === -1 && !clipEnabled(currentClipIndex)) {
    switchToNextClip();
  }

  // Fallback switch on silence. Beats normally drive switches, but if no
  // beat arrives within "duration + grace" (silence, or detector missed
  // it), force a switch.
  const silenceLimit = clipDurationMs() + SILENCE_GRACE_MS;
  if (transition.clipIndex === -1 && performance.now() - lastSwitchTime > silenceLimit) {
    switchToNextClip();
  }

  // current clip -> canvas -> texture
  const currentClip = clips[currentClipIndex];
  const isScrubClip = SHADER_VARIANTS[currentPrimaryIndex].name === 'tempo_scrub';
  if (currentClip.readyState >= 2) {
    videoCtx.drawImage(currentClip, 0, 0, videoCanvas.width, videoCanvas.height);
    videoTexture.needsUpdate = true;
    if (isScrubClip) scrubRing.write(videoCanvas);
  }

  // next clip only during a transition
  if (transition.clipIndex !== -1) {
    const nextClip = clips[transition.clipIndex];
    if (nextClip.readyState >= 2) {
      videoCtxNext.drawImage(nextClip, 0, 0, videoCanvasNext.width, videoCanvasNext.height);
      videoTextureNext.needsUpdate = true;
    }
  }

  // Audio features + EMA smoothing. Sensitivity from parent UI multiplies
  // bass/mid/high so quieter tracks still move the image. Responsiveness
  // slider goes straight to the EMA alpha.
  const features = audio.getFeatures();
  const params = window.parent.sharedParams || { sensitivity: 1, responsiveness: 0.25, intensity: 1 };
  const sens = params.sensitivity;
  // responsiveness 0..1 used directly as alpha, just clamped to 0.02..0.95
  const alpha = Math.max(0.02, Math.min(0.95, params.responsiveness));

  smooth.bass += (Math.min(1, (features.bass / 255) * sens) - smooth.bass) * alpha;
  smooth.mid  += (Math.min(1, (features.mid  / 255) * sens) - smooth.mid)  * alpha;
  smooth.high += (Math.min(1, (features.high / 255) * sens) - smooth.high) * alpha;
  // loudness proxy spocitana stejne jako v AudioAnalyzeru (band-energy
  // prumer). AudioAnalyzer si ji drzi interne pro mood mapper a ven ji
  // neposila, takze tady musime spocitat svoji.
  const loudnessRaw = (features.bass + features.mid + features.high) / (3 * 255);
  smooth.loudness += (Math.min(1, loudnessRaw * sens) - smooth.loudness) * alpha;

  // centroid and flux also follow the responsiveness alpha, same as
  // bass/mid/high. They used to have fixed alphas (0.1 and 0.5) so the
  // responsiveness slider had no effect on them.
  const normCentroid = Math.min(1, features.centroid / 8000);
  const normFlux     = Math.min(1, features.flux / 30);
  smooth.centroid += (normCentroid - smooth.centroid) * alpha;
  smooth.flux     += (normFlux     - smooth.flux)     * alpha;

  // Idle detector. Raw loudness bez sensitivity, aby ho gain slider
  // nemohl neumyslne drzet mimo idle. Fade up rychle, fade down pomalu.
  const rawLoudness = (features.bass + features.mid + features.high) / (3 * 255);
  const targetActive = rawLoudness > 0.04 ? 1.0 : 0.0;
  const idleAlpha = targetActive > activeBlend ? 0.06 : 0.012;
  activeBlend += (targetActive - activeBlend) * idleAlpha;

  // tempo-synced zoom. We tick ourselves from BPM (60000/bpm ms per beat).
  // Only fire when activeBlend is mostly up so silence really is silent.
  if (features.bpm && features.bpm > 0 && activeBlend > 0.5) {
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
  } else if (activeBlend <= 0.5) {
    // reset the timer when we drift back to idle so we don't fire a burst
    // of catch-up ticks the instant the music comes back
    lastTempoBeat = 0;
  }

  // beatFlash + zoomPunch decay scales with responsiveness. Smaller multi
  // for flash (holds longer), bigger for zoom punch (sharper kick). Default
  // slider (0.25) gives the original values 0.88 / 0.7. Floor stops the
  // values from piling up to a constant 1 at very low responsiveness.
  const beatFlashDecay = Math.max(0.05, alpha * 0.5);
  const zoomPunchDecay = Math.min(1, Math.max(0.15, alpha * 1.2));
  beatFlash *= 1.0 - beatFlashDecay;
  zoomPunch *= 1.0 - zoomPunchDecay;

  // Scrub source. For the scrub clip read from the ring, otherwise live video.
  // Scrub speed scales with activeBlend - on silence the scrub almost stops
  // instead of cycling at its idle BPM (90).
  let currentSourceTexture = videoTexture;
  if (isScrubClip && scrubRing.fill >= 2) {
    const bpmForScrub     = features.bpm || 90;
    const cyclesPerSecond = (bpmForScrub / 60) * 1.5 * activeBlend;
    scrubPhase += (2 * Math.PI * cyclesPerSecond) / 60;
    const phaseSin = Math.sin(scrubPhase) * 0.5 + 0.5;
    const offset   = Math.floor(phaseSin * (scrubRing.fill - 1));
    currentSourceTexture = scrubRing.read(offset);
  }

  const clipTime = (performance.now() - currentClipStartTime) / 1000;
  // intensity scales the audio amplitudes going into the shaders, clamp 1.5
  // so shader uniforms do not blow past their useful range. This module
  // does not use mood or harmonic features. No chord/key/chroma/mood is
  // sent to the shaders.
  const intensity = params.intensity;
  const audioState = {
    ...smooth,
    bass: Math.min(1.5, smooth.bass * intensity),
    mid:  Math.min(1.5, smooth.mid  * intensity),
    high: Math.min(1.5, smooth.high * intensity),
    flux:     Math.min(1.5, smooth.flux     * intensity),
    loudness: Math.min(1.5, smooth.loudness * intensity),
  };

  // 1. current clip -> primary [-> secondary] -> targetA
  pipeline.renderEffectChain(
    currentPrimaryIndex, currentSecondaryIndex,
    currentSourceTexture, pipeline.targetA, audioState, clipTime
  );

  // 1b. during a transition: next clip -> targetB and compute mix value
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

  // 3. polish pass -> screen. Intensity has two roles here:
  //   1) multiplies beatFlash/zoomPunch events (music-driven pulses)
  //   2) as the uIntensity uniform it drives the static look (saturation
  //      + vignette), so the user sees a change from the slider even on
  //      silence
  // activeBlend scales the music-driven events (zoom punch, beat flash)
  // so the polish shader knows when we are in idle and can damp the
  // brightness breathing on top of that.
  const events = {
    beatFlash: beatFlash * intensity * activeBlend,
    zoomPunch: zoomPunch * intensity * activeBlend,
    intensity,
    activeBlend,
  };
  pipeline.renderPolish(pipeline.targetC.texture, audioState, events, clipTime);

  // 4. snapshot history (raw targetC) for feedback_trails
  pipeline.snapshotHistory();

  if (transition.clipIndex !== -1 && mixValue >= 1) {
    finalizeTransition();
  }
}

// Async start. If WebGL fails or anything else trips, send the message to
// the parent so it can show the overlay with the fix (typically AMD video
// decode bug).
start().catch((err) => {
  console.error('video module failed to start:', err);
  if (window.parent && typeof window.parent.showLoadError === 'function') {
    window.parent.showLoadError(err && err.message ? err.message : String(err));
  }
});
