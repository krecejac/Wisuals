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
import { computeVelocityShader, computePositionShader } from './shaders/flowfield_compute.js';
import { particleVertexShader, particleFragmentShader } from './shaders/flowfield_render.js';

/* ═══════════════════════════════════════════════════════════════════════════
   CONSTANTS
   ═══════════════════════════════════════════════════════════════════════════ */

// 512x512 RGBA texture = 262144 castic. Kazdy pixel je jedna castice
// (R,G,B = xyz, A = life). Compute shader updatuje vsechny naraz na GPU.
const WIDTH = 512;
const NUM_PARTICLES = WIDTH * WIDTH;

/* ═══════════════════════════════════════════════════════════════════════════
   STATE
   ═══════════════════════════════════════════════════════════════════════════ */

let scene, camera, renderer, composer, bloomPass;
let gpuCompute, velocityVariable, positionVariable;
let velocityUniforms, positionUniforms, particleUniforms;

const audio = new AudioAnalyzer();
// 0 = both, 1 = wave only, 2 = sphere only
let viewMode = 2;
let smoothedValence = 0, smoothedArousal = 0;
let noiseTime = 0, camAngle = 0;

// Barvy pro 4 kvadranty Russellova kruhu (valence x arousal):
//   happy = vysoka valence + vysoka arousal (radostna rychla hudba)
//   angry = nizka valence + vysoka arousal (agresivni rychla hudba)
//   sad   = nizka valence + nizka arousal  (smutna pomala hudba)
//   calm  = vysoka valence + nizka arousal (klidna pomala hudba)
const MOOD = {
  happy: [1.0,  0.70, 0.0 ],  // pure golden
  angry: [1.0,  0.05, 0.10],  // pure red
  sad:   [0.05, 0.15, 1.0 ],  // pure blue
  calm:  [0.0,  0.85, 0.40],  // pure teal
};

// Bilinearni mix 4 rohovych barev podle (val, aro). Soucet vah je vzdy 1.
function moodColor(valence, arousal) {
  // Remap [-1, +1] to [0, 1] for bilinear weighting
  const valenceAxis = (valence + 1) * 0.5;
  const arousalAxis = (arousal + 1) * 0.5;
  const happyWeight = arousalAxis * valenceAxis;
  const angryWeight = arousalAxis * (1 - valenceAxis);
  const sadWeight   = (1 - arousalAxis) * (1 - valenceAxis);
  const calmWeight  = (1 - arousalAxis) * valenceAxis;
  return new THREE.Color(
    MOOD.happy[0]*happyWeight + MOOD.angry[0]*angryWeight + MOOD.sad[0]*sadWeight + MOOD.calm[0]*calmWeight,
    MOOD.happy[1]*happyWeight + MOOD.angry[1]*angryWeight + MOOD.sad[1]*sadWeight + MOOD.calm[1]*calmWeight,
    MOOD.happy[2]*happyWeight + MOOD.angry[2]*angryWeight + MOOD.sad[2]*sadWeight + MOOD.calm[2]*calmWeight
  );
}

// shadery jsou ted v ./shaders/ - importovane nahore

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

  const posTexture = gpuCompute.createTexture();
  const velTexture = gpuCompute.createTexture();
  const positionData = posTexture.image.data;
  const velocityData = velTexture.image.data;

  // Bottom half (UV.y < 0.5) = wave plane, top half = sphere
  for (let k = 0; k < positionData.length; k += 4) {
    const idx = k / 4;
    const ix = idx % WIDTH;
    const iy = Math.floor(idx / WIDTH);
    const u = ix / (WIDTH - 1);
    const v = iy / (WIDTH - 1);

    if (v < 0.5) {
      // Wave plane particle — grid layout. Remap bottom half [0,0.5] to [0,1].
      const waveV = v * 2.0;
      positionData[k]   = (u - 0.5) * 8.0;
      positionData[k+1] = -1.2;
      positionData[k+2] = (waveV - 0.5) * 8.0;
    } else {
      // Flow particle — spawn in a shell so they start across the flow field
      const phi = Math.random() * Math.PI * 2;
      const cosTheta = Math.random() * 2 - 1;
      const sinTheta = Math.sqrt(1 - cosTheta * cosTheta);
      const r = 0.3 + Math.random() * 0.8;
      positionData[k]   = r * sinTheta * Math.cos(phi);
      positionData[k+1] = r * cosTheta;
      positionData[k+2] = r * sinTheta * Math.sin(phi);
    }
    positionData[k+3] = Math.random();
    velocityData[k] = 0; velocityData[k+1] = 0; velocityData[k+2] = 0; velocityData[k+3] = 1;
  }

  // add shaders for the GPGPU computation.
  velocityVariable = gpuCompute.addVariable('textureVelocity', computeVelocityShader, velTexture);
  positionVariable = gpuCompute.addVariable('texturePosition', computePositionShader, posTexture);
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

const debugEl = document.getElementById('debug');
let debugVisible = false;

// Draw Russell color map on canvas — same bilinear math as moodColor()
(function drawRussellMap() {
  const canvas = document.getElementById('dbg-russell-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const width = canvas.width, height = canvas.height;
  const imageData = ctx.createImageData(width, height);
  for (let pixelY = 0; pixelY < height; pixelY++) {
    for (let pixelX = 0; pixelX < width; pixelX++) {
      const valenceAxis = pixelX / (width - 1);         // 0=left(-1) to 1=right(+1)
      const arousalAxis = 1 - pixelY / (height - 1);    // 0=bottom(-1) to 1=top(+1)
      const happyWeight = arousalAxis * valenceAxis;
      const angryWeight = arousalAxis * (1 - valenceAxis);
      const sadWeight   = (1 - arousalAxis) * (1 - valenceAxis);
      const calmWeight  = (1 - arousalAxis) * valenceAxis;
      const red   = MOOD.happy[0]*happyWeight + MOOD.angry[0]*angryWeight + MOOD.sad[0]*sadWeight + MOOD.calm[0]*calmWeight;
      const green = MOOD.happy[1]*happyWeight + MOOD.angry[1]*angryWeight + MOOD.sad[1]*sadWeight + MOOD.calm[1]*calmWeight;
      const blue  = MOOD.happy[2]*happyWeight + MOOD.angry[2]*angryWeight + MOOD.sad[2]*sadWeight + MOOD.calm[2]*calmWeight;
      const pixelOffset = (pixelY * width + pixelX) * 4;
      imageData.data[pixelOffset]     = red * 255;
      imageData.data[pixelOffset + 1] = green * 255;
      imageData.data[pixelOffset + 2] = blue * 255;
      imageData.data[pixelOffset + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
})();
const modeNames = ['BOTH', 'WAVE', 'SPHERE'];

// Manual mood override: 1=happy, 2=angry, 3=sad, 4=calm, 0=audio
let moodOverride = null;
const MOOD_PRESETS = {
  '1': { val:  0.85, aro:  0.85, name: 'HAPPY (fast+twirly)' },
  '2': { val: -0.85, aro:  0.85, name: 'ANGRY (fast+straight)' },
  '3': { val: -0.85, aro: -0.85, name: 'SAD (slow+straight)' },
  '4': { val:  0.85, aro: -0.85, name: 'CALM (slow+twirly)' },
};

document.addEventListener('keydown', (e) => {
  if (e.key === 'd' || e.key === 'D') {
    debugVisible = !debugVisible;
    debugEl.classList.toggle('visible', debugVisible);
  }
  if (e.key === 'm' || e.key === 'M') {
    viewMode = (viewMode + 1) % 3;
    console.log('View mode:', modeNames[viewMode]);
  }
  if (MOOD_PRESETS[e.key]) {
    moodOverride = MOOD_PRESETS[e.key];
    console.log('Mood override:', moodOverride.name);
  }
  if (e.key === '0') {
    moodOverride = null;
    console.log('Mood override: OFF (back to audio)');
  }
});

function updateDebug(features) {
  if (!debugVisible) return;
  document.getElementById('dbg-bpm').textContent  = features.bpm ? Math.round(features.bpm) : '—';
  document.getElementById('dbg-key').textContent   = features.key || '—';
  document.getElementById('dbg-cent').textContent  = Math.round(features.centroid) + ' Hz';
  document.getElementById('dbg-bass').style.width  = (features.bass/255*100) + '%';
  document.getElementById('dbg-mid').style.width   = (features.mid/255*100) + '%';
  document.getElementById('dbg-high').style.width  = (features.high/255*100) + '%';
  const beatDot = document.getElementById('dbg-beat');
  if (features.isBeat) beatDot.classList.add('on'); else beatDot.classList.remove('on');
  const chordEl = document.getElementById('dbg-chord');
  chordEl.textContent = features.chord || '—';
  chordEl.classList.toggle('dim', !features.chordIsStable);
  const quadColors = { 'happy / excited':'#ffd700','angry / tense':'#ff4a4a','sad / tender':'#4a8eff','calm / serene':'#4affa8' };
  const quadrantColor = quadColors[features.quadrant] || '#555';
  document.getElementById('dbg-quad').textContent = (features.quadrant||'—').toUpperCase();
  document.getElementById('dbg-quad').style.color = quadrantColor;
  const moodDot = document.getElementById('dbg-dot');
  moodDot.style.left = (50 + features.valence*45) + '%';
  moodDot.style.top  = (50 - features.arousal*45) + '%';
  moodDot.style.background = quadrantColor;
  moodDot.style.color = quadrantColor;
  document.getElementById('dbg-val').textContent  = features.valence.toFixed(2);
  document.getElementById('dbg-aro').textContent  = features.arousal.toFixed(2);
  document.getElementById('dbg-majr').textContent = (features.majorRatio*100).toFixed(0) + '%';
  document.getElementById('dbg-dyn').textContent  = features.modeDynamic.toFixed(2);
  if (fpsDisplay !== undefined) document.getElementById('dbg-fps').textContent = fpsDisplay;
}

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
  const features = audio.getFeatures();

  if (moodOverride) {
    // Manual override: snap quickly to target
    smoothedValence += (moodOverride.val - smoothedValence) * 0.05;
    smoothedArousal += (moodOverride.aro - smoothedArousal) * 0.05;
  } else {
    smoothedValence += (features.valence - smoothedValence) * 0.02;
    smoothedArousal += (features.arousal - smoothedArousal) * 0.02;
  }

  // Time advances based on arousal — power curve so mid-arousal is slow
  const arousalNormalized = (smoothedArousal + 1) * 0.5;
  noiseTime += 0.001 + arousalNormalized * arousalNormalized * arousalNormalized * 0.012;

  // Push only mood uniforms to GPU
  velocityUniforms.uTime.value = noiseTime;
  velocityUniforms.uAro.value  = smoothedArousal;
  velocityUniforms.uVal.value  = smoothedValence;

  // Run GPU physics
  gpuCompute.compute();

  // Update particle render uniforms
  particleUniforms.texturePosition.value = gpuCompute.getCurrentRenderTarget(positionVariable).texture;
  particleUniforms.textureVelocity.value = gpuCompute.getCurrentRenderTarget(velocityVariable).texture;
  particleUniforms.uBeat.value = arousalNormalized * 0.2;
  particleUniforms.uViewMode.value = viewMode;
  // Primary mood color + darker shade for depth variation (same hue)
  const mainMoodColor = moodColor(smoothedValence, smoothedArousal);
  particleUniforms.uColor.value = mainMoodColor;
  particleUniforms.uColor2.value = new THREE.Color(
    mainMoodColor.r * 0.5,
    mainMoodColor.g * 0.5,
    mainMoodColor.b * 0.5
  );

  // Camera: close orbit that skims the particle cloud surface
  const camSpeed = 0.01 + arousalNormalized * 0.03;
  camAngle += camSpeed * 0.016;
  const t = camAngle;

  // Base orbit at distance 2.2 with wobble toward/away from shapes
  const baseDist = 2.2 + Math.sin(t * 0.07) * 0.4;
  const azimuth = t * 0.12 + Math.sin(t * 0.05) * 0.4;
  const inclination = Math.sin(t * 0.08) * 0.35;
  const cosInclination = Math.cos(inclination);

  camera.position.set(
    Math.sin(azimuth) * cosInclination * baseDist,
    Math.sin(inclination) * baseDist,
    Math.cos(azimuth) * cosInclination * baseDist
  );
  // Look slightly off-center for more cinematic feel
  const lookY = Math.sin(t * 0.06) * 0.3;
  camera.lookAt(0, lookY, 0);

  bloomPass.strength = 0.4 + smoothedArousal * 0.15;

  composer.render();
  updateDebug(features);
}

/* ═══════════════════════════════════════════════════════════════════════════
   START
   ═══════════════════════════════════════════════════════════════════════════ */

init();

const overlay = document.getElementById('overlay');
overlay.addEventListener('click', async () => {
  overlay.classList.add('hidden');
  const ok = await audio.start();
  if (!ok) {
    overlay.classList.remove('hidden');
    overlay.querySelector('p').textContent = 'MICROPHONE ACCESS REQUIRED';
    return;
  }
  requestAnimationFrame(animate);
});
