/**
 * flowfield_main.js — Three.js GPGPU audioreactive particle sphere
 *
 * - GPUComputationRenderer for 262k particles (all physics on GPU)
 * - Particles constrained to a deformable sphere surface
 * - 3D curl noise flows tangentially (around the shape, not away)
 * - Audio deforms the sphere: bass = breathing, beat = pulse
 * - Mood quadrant → color (Russell circumplex bilerp)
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

// Modul bezi v iframe, audio pipeline je nastartovana v parentovi (v1.0/app.js).
// Sdilime AudioAnalyzer instanci pres window.parent.sharedAudio (same-origin).
// Kdyz nejsme v iframe (standalone debug), dame stub s nulami aby se to necralosti.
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
let sVal = 0, sAro = 0, sChordFlash = 0, lastChord = '';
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

/* ═══════════════════════════════════════════════════════════════════════════
   GLSL SHADERS - nacteme je asynchronne z ../../shaders/flow/*.glsl.
   Diky tomu, ze flow_main.js je module, muzeme pouzit top-level await.
   ═══════════════════════════════════════════════════════════════════════════ */

async function loadShader(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('nepovedlo se nacist shader: ' + path);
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
      // Wave plane particle — grid layout
      const wV = v * 2.0;
      posArr[k]   = (u - 0.5) * 8.0;
      posArr[k+1] = -1.2;
      posArr[k+2] = (wV - 0.5) * 8.0;
    } else {
      // Flow particle — spawn in a shell so they start across the flow field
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
    0.4,  // strength — subtle glow
    0.15, // radius — tight, no blur spread
    0.6   // threshold — only bright spots bloom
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
   DEBUG HUD
   ═══════════════════════════════════════════════════════════════════════════ */

// Debug HUD a mood override presety byly pro standalone debug - v v1.0 appce
// je debug v parentovi (v1.0/app.js) a presety tam delat nebudeme.
// Necham prazdnou funkci ktera se vola z animate() aby nepadlo.
let moodOverride = null;
function updateDebug(_f) { /* parent kresli vlastni HUD */ }

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN LOOP
   ═══════════════════════════════════════════════════════════════════════════ */

let fpsFrames = 0, fpsLast = performance.now(), fpsDisplay = '--';

function animate() {
  requestAnimationFrame(animate);
  fpsFrames++;
  const now = performance.now();
  if (now - fpsLast >= 500) {
    fpsDisplay = Math.round(fpsFrames / ((now - fpsLast) / 1000));
    fpsFrames = 0; fpsLast = now;
  }
  const f = audio.getFeatures();

  if (audio._analyser) extractBands(audio._analyser);

  // slider params z parent UI (v1.0/app.js). default 1/0.2/1 kdyby parent nic nedodal
  const params = (window.parent && window.parent.sharedParams) || { sensitivity: 1, smoothing: 0.2, intensity: 1 };
  // smoothing 0..1 -> alpha mezi 0.2 (rychle) a 0.02 (lene)
  const smoothAlpha = 0.2 - params.smoothing * 0.18;

  // sensitivity zesili/ztlumi bass/mid/high pred smoothingem
  const bassNorm = Math.min(f.bass/255 * params.sensitivity, 1.0);
  const midNorm  = Math.min(f.mid/255  * params.sensitivity, 1.0);
  const highNorm = Math.min(f.high/255 * params.sensitivity, 1.0);
  sBass += (bassNorm - sBass) * smoothAlpha;
  sMid  += (midNorm  - sMid)  * smoothAlpha;
  sHigh += (highNorm - sHigh) * smoothAlpha;
  sRms  += ((bassNorm*0.6 + midNorm*0.3 + highNorm*0.1) - sRms) * 0.05;

  const fluxNorm = Math.min(1, f.flux / 20);
  sFlux += (fluxNorm - sFlux) * 0.05;

  const energy = bassNorm * 0.6 + midNorm * 0.4;
  if (f.isBeat && energy > 0.12) sBeat = Math.min(sBeat + 0.3, 1.0);
  sBeat *= 0.95;

  if (moodOverride) {
    // Manual override: snap quickly to target
    sVal += (moodOverride.val - sVal) * 0.05;
    sAro += (moodOverride.aro - sAro) * 0.05;
  } else {
    // mood EMA respektuje smoothing slider taky - low smoothing = nalada se mention
    // s hudbou rychleji, high smoothing = drzi se par sekund i kdyz se hudba zmeni
    const moodSpeed = 0.005 + (1 - params.smoothing) * 0.045;
    sVal += (f.valence - sVal) * moodSpeed;
    sAro += (f.arousal - sAro) * moodSpeed;
  }

  if (f.chordIsStable && f.chord && f.chord !== lastChord) {
    lastChord = f.chord;
  }

  // Time advances based on arousal — power curve so mid-arousal is slow
  const aroNorm = (sAro + 1) * 0.5;
  noiseTime += 0.001 + aroNorm * aroNorm * aroNorm * 0.012;

  // Push only mood uniforms to GPU
  velocityUniforms.uTime.value = noiseTime;
  velocityUniforms.uAro.value  = sAro;
  velocityUniforms.uVal.value  = sVal;

  // Run GPU physics
  gpuCompute.compute();

  // Update particle render uniforms
  particleUniforms.texturePosition.value = gpuCompute.getCurrentRenderTarget(positionVariable).texture;
  particleUniforms.textureVelocity.value = gpuCompute.getCurrentRenderTarget(velocityVariable).texture;
  // intensity zesili amplitude beat pulzu castic - drive to delal jen bloom,
  // ted i samotne castice se rozptyluji vic kdyz mas intensitu nahore
  particleUniforms.uBeat.value = (aroNorm * 0.2 + sBeat * 0.5) * params.intensity;
  particleUniforms.uViewMode.value = viewMode;
  // Primary mood color + darker shade for depth variation (same hue)
  const c1 = moodColor(sVal, sAro);
  particleUniforms.uColor.value = c1;
  particleUniforms.uColor2.value = new THREE.Color(c1.r * 0.5, c1.g * 0.5, c1.b * 0.5);

  // Camera: close orbit that skims the particle cloud surface
  const camSpeed = 0.01 + aroNorm * 0.03;
  camAngle += camSpeed * 0.016;
  const t = camAngle;

  // Base orbit at distance 2.2 with wobble toward/away from shapes
  const baseDist = 2.2 + Math.sin(t * 0.07) * 0.4;
  const azimuth = t * 0.12 + Math.sin(t * 0.05) * 0.4;
  const inclination = Math.sin(t * 0.08) * 0.35;
  const cosIncl = Math.cos(inclination);

  camera.position.set(
    Math.sin(azimuth) * cosIncl * baseDist,
    Math.sin(inclination) * baseDist,
    Math.cos(azimuth) * cosIncl * baseDist
  );
  // Look slightly off-center for more cinematic feel
  const lookY = Math.sin(t * 0.06) * 0.3;
  camera.lookAt(0, lookY, 0);

  // intensity skaluje bloom - pri vyssi intensity castice vic "zari"
  bloomPass.strength = (0.4 + sAro * 0.15) * params.intensity;

  composer.render();
  updateDebug(f);
}

/* ═══════════════════════════════════════════════════════════════════════════
   START
   ═══════════════════════════════════════════════════════════════════════════ */

try {
  init();
} catch (err) {
  console.error('flow module failed to start:', err);
  // bubble to parent overlay (parent ma WebGL detection na AMD video decode bug)
  if (window.parent && typeof window.parent.showLoadError === 'function') {
    window.parent.showLoadError(err && err.message ? err.message : String(err));
  }
  throw err;
}

// Audio uz bezi v parentovi, takze zadne click-to-start overlay. Rovnou start.
if (audio) {
  audio.onBeat = () => { sBeat = 1.0; };
}
requestAnimationFrame(animate);
