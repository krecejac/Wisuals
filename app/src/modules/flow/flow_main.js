/**
 * flow_main.js. Three.js GPGPU audioreactive particle sphere.
 *
 * - GPUComputationRenderer for 262k particles (all physics on GPU)
 * - Particles constrained to a deformable sphere surface
 * - 3D curl noise flows tangentially (around the shape, not away)
 * - Audio deforms the sphere: bass = breathing, beat = pulse
 * - Mood quadrant maps to colour (Russell circumplex bilerp)
 * - UnrealBloomPass post-processing
 */

import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

/* ═══════════════════════════════════════════════════════════════════════════
   CONSTANTS
   ═══════════════════════════════════════════════════════════════════════════ */

const WIDTH = 512;
const NUM_PARTICLES = WIDTH * WIDTH;
const NUM_BANDS = 8;

/* ═══════════════════════════════════════════════════════════════════════════
   STATE
   ═══════════════════════════════════════════════════════════════════════════ */

let scene, camera, renderer, composer, bloomPass;
let gpuCompute, velocityVariable, positionVariable;
let velocityUniforms, positionUniforms, particleUniforms;

// Module runs in an iframe. The audio pipeline is started in the parent
// (v1.0/app.js). We share the AudioAnalyzer instance via window.parent.sharedAudio
// (same-origin). If we are not in an iframe (standalone debug), fall back to
// a stub of zeros so nothing crashes.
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
  _analyser: null,
  onBeat: null,
};
let sBass = 0, sMid = 0, sHigh = 0, sBeat = 0, sRms = 0, sFlux = 0;
// 0 = both, 1 = wave only, 2 = sphere only
let viewMode = 2;
let sVal = 0, sAro = 0;
let noiseTime = 0, camAngle = 0;

// 8-band equalizer
const bands = new Float32Array(NUM_BANDS);
const bandsRaw = new Float32Array(NUM_BANDS);
const bandRanges = [
  [1,4],[4,10],[10,24],[24,55],[55,128],[128,280],[280,512],[512,800]
];

function extractBands(analyser) {
  const N = analyser.frequencyBinCount;
  const spec = new Uint8Array(N);
  analyser.getByteFrequencyData(spec);
  for (let b = 0; b < NUM_BANDS; b++) {
    const [lo, hi] = bandRanges[b];
    let sum = 0, count = 0;
    for (let i = lo; i < Math.min(hi, N); i++) { sum += spec[i]; count++; }
    bandsRaw[b] = count > 0 ? (sum / count) / 255 : 0;
  }
  for (let b = 0; b < NUM_BANDS; b++) {
    const alpha = bandsRaw[b] > bands[b] ? 0.5 : 0.08;
    bands[b] += (bandsRaw[b] - bands[b]) * alpha;
  }
}

// Mood color
const MOOD = {
  happy: [1.0,  0.70, 0.0 ],  // pure golden
  angry: [1.0,  0.05, 0.10],  // pure red
  sad:   [0.05, 0.15, 1.0 ],  // pure blue
  calm:  [0.0,  0.85, 0.40],  // pure teal
};

function moodColor(val, aro) {
  const u = (val+1)*0.5, v = (aro+1)*0.5;
  const wH=v*u, wA=v*(1-u), wS=(1-v)*(1-u), wC=(1-v)*u;
  return new THREE.Color(
    MOOD.happy[0]*wH + MOOD.angry[0]*wA + MOOD.sad[0]*wS + MOOD.calm[0]*wC,
    MOOD.happy[1]*wH + MOOD.angry[1]*wA + MOOD.sad[1]*wS + MOOD.calm[1]*wC,
    MOOD.happy[2]*wH + MOOD.angry[2]*wA + MOOD.sad[2]*wS + MOOD.calm[2]*wC
  );
}

/* GLSL SHADERS. Load asynchronously from ../../shaders/flow/*.glsl.
   Because flow_main.js is a module we can use top-level await. */

async function loadShader(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('failed to load shader: ' + path);
  return await response.text();
}

const [
  computeVelocityShader,
  computePositionShader,
  particleVertexShader,
  particleFragmentShader,
] = await Promise.all([
  loadShader('../../shaders/flow/velocity.frag.glsl'),
  loadShader('../../shaders/flow/position.frag.glsl'),
  loadShader('../../shaders/flow/particle.vert.glsl'),
  loadShader('../../shaders/flow/particle.frag.glsl'),
]);


/* ═══════════════════════════════════════════════════════════════════════════
   INIT
   ═══════════════════════════════════════════════════════════════════════════ */

function init() {
  renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  document.body.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.05, 100);

  // GPGPU
  gpuCompute = new GPUComputationRenderer(WIDTH, WIDTH, renderer);

  const dtPos = gpuCompute.createTexture();
  const dtVel = gpuCompute.createTexture();
  const posArr = dtPos.image.data;
  const velArr = dtVel.image.data;

  // Bottom half (UV.y < 0.5) = wave plane, top half = sphere
  for (let k = 0; k < posArr.length; k += 4) {
    const idx = k / 4;
    const ix = idx % WIDTH;
    const iy = Math.floor(idx / WIDTH);
    const u = ix / (WIDTH - 1);
    const v = iy / (WIDTH - 1);

    if (v < 0.5) {
      // Wave plane particle, grid layout
      const wV = v * 2.0;
      posArr[k]   = (u - 0.5) * 8.0;
      posArr[k+1] = -1.2;
      posArr[k+2] = (wV - 0.5) * 8.0;
    } else {
      // Flow particle, spawn in a shell so they start across the flow field
      const phi = Math.random() * Math.PI * 2;
      const cosTheta = Math.random() * 2 - 1;
      const sinTheta = Math.sqrt(1 - cosTheta * cosTheta);
      const r = 0.3 + Math.random() * 0.8;
      posArr[k]   = r * sinTheta * Math.cos(phi);
      posArr[k+1] = r * cosTheta;
      posArr[k+2] = r * sinTheta * Math.sin(phi);
    }
    posArr[k+3] = Math.random();
    velArr[k] = 0; velArr[k+1] = 0; velArr[k+2] = 0; velArr[k+3] = 1;
  }

  velocityVariable = gpuCompute.addVariable('textureVelocity', computeVelocityShader, dtVel);
  positionVariable = gpuCompute.addVariable('texturePosition', computePositionShader, dtPos);
  gpuCompute.setVariableDependencies(velocityVariable, [positionVariable, velocityVariable]);
  gpuCompute.setVariableDependencies(positionVariable, [positionVariable, velocityVariable]);

  velocityUniforms = velocityVariable.material.uniforms;
  positionUniforms = positionVariable.material.uniforms;

  velocityUniforms.uTime = { value: 0 };
  velocityUniforms.uAro  = { value: 0 };
  velocityUniforms.uVal  = { value: 0 };

  const err = gpuCompute.init();
  if (err) console.error('GPGPU init error:', err);

  // Particle mesh
  const geo = new THREE.BufferGeometry();
  const uvs = new Float32Array(NUM_PARTICLES * 2);
  let p = 0;
  for (let j = 0; j < WIDTH; j++)
    for (let i = 0; i < WIDTH; i++) {
      uvs[p++] = i / (WIDTH - 1);
      uvs[p++] = j / (WIDTH - 1);
    }
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NUM_PARTICLES * 3), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  particleUniforms = {
    texturePosition: { value: null },
    textureVelocity: { value: null },
    uColor: { value: new THREE.Color(0.5, 0.3, 0.8) },
    uColor2: { value: new THREE.Color(0.2, 0.6, 0.9) },
    uBeat: { value: 0 },
    uViewMode: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms: particleUniforms,
    vertexShader: particleVertexShader,
    fragmentShader: particleFragmentShader,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcColorFactor,
    depthWrite: false, depthTest: false, transparent: true,
  });

  scene.add(new THREE.Points(geo, mat));

  // Post-processing
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.4,  // strength, subtle glow
    0.15, // radius, tight, no blur spread
    0.6   // threshold, only bright spots bloom
  );
  composer.addPass(bloomPass);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
  });
}

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN LOOP
   ═══════════════════════════════════════════════════════════════════════════ */

function animate() {
  requestAnimationFrame(animate);
  const f = audio.getFeatures();

  if (audio._analyser) extractBands(audio._analyser);

  // slider params from parent UI (v1.0/app.js). Fallback if parent gave us nothing.
  const params = (window.parent && window.parent.sharedParams) || { sensitivity: 1, responsiveness: 0.25, intensity: 1 };
  // responsiveness goes straight to alpha. Higher = snappier.
  const smoothAlpha = Math.max(0.02, Math.min(0.95, params.responsiveness));

  // sensitivity boosts/dampens bass/mid/high before smoothing
  const bassNorm = Math.min(f.bass/255 * params.sensitivity, 1.0);
  const midNorm  = Math.min(f.mid/255  * params.sensitivity, 1.0);
  const highNorm = Math.min(f.high/255 * params.sensitivity, 1.0);
  sBass += (bassNorm - sBass) * smoothAlpha;
  sMid  += (midNorm  - sMid)  * smoothAlpha;
  sHigh += (highNorm - sHigh) * smoothAlpha;
  // sRms / sFlux now follow the responsiveness slider too. Earlier they had
  // fixed alpha 0.05, so the slider had no effect on them.
  sRms  += ((bassNorm*0.6 + midNorm*0.3 + highNorm*0.1) - sRms) * smoothAlpha;

  const fluxNorm = Math.min(1, f.flux / 20);
  sFlux += (fluxNorm - sFlux) * smoothAlpha;

  // sBeat decay tied to responsiveness with a floor so beats do not
  // accumulate to a constant 1 when the slider is very low.
  const beatDecay = Math.max(0.05, smoothAlpha * 0.5);
  const energy = bassNorm * 0.6 + midNorm * 0.4;
  if (f.isBeat && energy > 0.12) sBeat = Math.min(sBeat + 0.3, 1.0);
  sBeat *= 1.0 - beatDecay;

  // Mood EMA respects the responsiveness slider. High = mood follows the
  // music faster, low = holds for several seconds. Mood is slow anyway so
  // we use a smaller range here, 0.005..0.05.
  const moodSpeed = 0.005 + params.responsiveness * 0.045;
  sVal += (f.valence - sVal) * moodSpeed;
  sAro += (f.arousal - sAro) * moodSpeed;

  // Intensity pushes the mood toward whatever corner it leans into.
  // Power curve with exponent < 1 always pulls magnitude toward 1
  // (output is closer to +/-1 than the input), so intensity never drags
  // mood back to neutral. Higher slider = smaller exponent = stronger
  // corner saturation. At intensity 0.3 push is mild, at 2.0 it is heavy.
  const moodPower = 1 / (1 + params.intensity);
  const sValOut = Math.sign(sVal) * Math.pow(Math.abs(sVal), moodPower);
  const sAroOut = Math.sign(sAro) * Math.pow(Math.abs(sAro), moodPower);

  // Time advances based on arousal. Cubic curve so mid arousal is still slow.
  const aroNorm = (sAroOut + 1) * 0.5;
  noiseTime += 0.001 + aroNorm * aroNorm * aroNorm * 0.012;

  // Push only mood uniforms to GPU. We use sValOut / sAroOut (intensity
  // clamped) so the slider really pushes the velocity field harder.
  velocityUniforms.uTime.value = noiseTime;
  velocityUniforms.uAro.value  = sAroOut;
  velocityUniforms.uVal.value  = sValOut;

  // Run GPU physics
  gpuCompute.compute();

  // Update particle render uniforms
  particleUniforms.texturePosition.value = gpuCompute.getCurrentRenderTarget(positionVariable).texture;
  particleUniforms.textureVelocity.value = gpuCompute.getCurrentRenderTarget(velocityVariable).texture;
  // Beat pulse on the particles. Intensity is no longer multiplied here
  // because intensity now drives mood (and mood already feeds aroNorm).
  // Adding it again would double-stamp.
  particleUniforms.uBeat.value = aroNorm * 0.2 + sBeat * 0.5;
  particleUniforms.uViewMode.value = viewMode;
  // Primary mood colour + darker shade for depth variation (same hue).
  // Use the intensity-clamped values so the colour really pops on max.
  const c1 = moodColor(sValOut, sAroOut);
  particleUniforms.uColor.value = c1;
  particleUniforms.uColor2.value = new THREE.Color(c1.r * 0.5, c1.g * 0.5, c1.b * 0.5);

  // Camera: close orbit that skims the particle cloud surface
  const camSpeed = 0.01 + aroNorm * 0.03;
  camAngle += camSpeed * 0.016;

  // Base orbit at distance 2.2 with wobble toward/away from shapes
  const baseDist    = 2.2 + Math.sin(camAngle * 0.07) * 0.4;
  const azimuth     = camAngle * 0.12 + Math.sin(camAngle * 0.05) * 0.4;
  const inclination = Math.sin(camAngle * 0.08) * 0.35;
  const cosIncl     = Math.cos(inclination);

  camera.position.set(
    Math.sin(azimuth) * cosIncl * baseDist,
    Math.sin(inclination) * baseDist,
    Math.cos(azimuth) * cosIncl * baseDist
  );
  // Look slightly off-centre for more cinematic feel
  const lookY = Math.sin(camAngle * 0.06) * 0.3;
  camera.lookAt(0, lookY, 0);

  // Bloom strength reads from arousal only. Intensity slider does not
  // multiply here directly, but it pushes sAroOut harder so on max
  // intensity bloom is naturally brighter when the music is energetic.
  bloomPass.strength = 0.4 + sAroOut * 0.15;

  composer.render();
}

/* ═══════════════════════════════════════════════════════════════════════════
   START
   ═══════════════════════════════════════════════════════════════════════════ */

try {
  init();
} catch (err) {
  console.error('flow module failed to start:', err);
  // bubble to parent overlay (parent has WebGL detection for the AMD video decode bug)
  if (window.parent && typeof window.parent.showLoadError === 'function') {
    window.parent.showLoadError(err && err.message ? err.message : String(err));
  }
  throw err;
}

// Audio is already running in the parent so no click-to-start overlay here.
// Just start.
if (audio) {
  audio.onBeat = () => { sBeat = 1.0; };
}
requestAnimationFrame(animate);

// tell the parent we are done initialising so the loading overlay hides
if (window.parent && window.parent !== window) {
  window.parent.postMessage({ type: 'wisuals:ready' }, '*');
}
