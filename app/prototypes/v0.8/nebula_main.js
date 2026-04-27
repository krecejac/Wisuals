/**
 * nebula_main.js — v0.8 Nebula visualization
 *
 * Energy ribbons (curl-noise driven trails) + star-dust particles
 * with UnrealBloom post-processing, all reactive to audio features.
 */

import * as THREE from 'three';
import { EffectComposer }   from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }       from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass }  from 'three/addons/postprocessing/UnrealBloomPass.js';

/* ═══════════════════════════════════════════════════════════════════════════
   0.  SIMPLEX  NOISE  (compact 3D implementation)
   ═══════════════════════════════════════════════════════════════════════════ */

// Permutation table
const _p = new Uint8Array(512);
{
  const src = [151,160,137,91,90,15,131,13,201,95,96,53,194,233,7,225,140,36,
    103,30,69,142,8,99,37,240,21,10,23,190,6,148,247,120,234,75,0,26,197,62,
    94,252,219,203,117,35,11,32,57,177,33,88,237,149,56,87,174,20,125,136,171,
    168,68,175,74,165,71,134,139,48,27,166,77,146,158,231,83,111,229,122,60,
    211,133,230,220,105,92,41,55,46,245,40,244,102,143,54,65,25,63,161,1,216,
    80,73,209,76,132,187,208,89,18,169,200,196,135,130,116,188,159,86,164,100,
    109,198,173,186,3,64,52,217,226,250,124,123,5,202,38,147,118,126,255,82,
    85,212,207,206,59,227,47,16,58,17,182,189,28,42,223,183,170,213,119,248,
    152,2,44,154,163,70,221,153,101,155,167,43,172,9,129,22,39,253,19,98,108,
    110,79,113,224,232,178,185,112,104,218,246,97,228,251,34,242,193,238,210,
    144,12,191,179,162,241,81,51,145,235,249,14,239,107,49,192,214,31,181,199,
    106,157,184,84,204,176,115,121,50,45,127,4,150,254,138,236,205,93,222,114,
    67,29,24,72,243,141,128,195,78,66,215,61,156,180];
  for (let i = 0; i < 256; i++) { _p[i] = src[i]; _p[256 + i] = src[i]; }
}

const _G3 = [
  [1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],
  [1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],
  [0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1],
];

function _dot3(g, x, y, z) { return g[0]*x + g[1]*y + g[2]*z; }

function simplex3(x, y, z) {
  const F3 = 1/3, G3 = 1/6;
  const s = (x+y+z)*F3;
  const i = Math.floor(x+s), j = Math.floor(y+s), k = Math.floor(z+s);
  const t = (i+j+k)*G3;
  const X0 = i-t, Y0 = j-t, Z0 = k-t;
  const x0 = x-X0, y0 = y-Y0, z0 = z-Z0;

  let i1,j1,k1,i2,j2,k2;
  if (x0>=y0) {
    if (y0>=z0)      { i1=1;j1=0;k1=0;i2=1;j2=1;k2=0; }
    else if (x0>=z0) { i1=1;j1=0;k1=0;i2=1;j2=0;k2=1; }
    else             { i1=0;j1=0;k1=1;i2=1;j2=0;k2=1; }
  } else {
    if (y0<z0)       { i1=0;j1=0;k1=1;i2=0;j2=1;k2=1; }
    else if (x0<z0)  { i1=0;j1=1;k1=0;i2=0;j2=1;k2=1; }
    else             { i1=0;j1=1;k1=0;i2=1;j2=1;k2=0; }
  }

  const x1=x0-i1+G3, y1=y0-j1+G3, z1=z0-k1+G3;
  const x2=x0-i2+2*G3, y2=y0-j2+2*G3, z2=z0-k2+2*G3;
  const x3=x0-1+3*G3, y3=y0-1+3*G3, z3=z0-1+3*G3;

  const ii=i&255, jj=j&255, kk=k&255;

  let n0=0, n1=0, n2=0, n3=0;
  let t0 = 0.6-x0*x0-y0*y0-z0*z0;
  if (t0>0) { t0*=t0; n0 = t0*t0*_dot3(_G3[_p[ii+_p[jj+_p[kk]]]%12], x0,y0,z0); }
  let t1 = 0.6-x1*x1-y1*y1-z1*z1;
  if (t1>0) { t1*=t1; n1 = t1*t1*_dot3(_G3[_p[ii+i1+_p[jj+j1+_p[kk+k1]]]%12], x1,y1,z1); }
  let t2 = 0.6-x2*x2-y2*y2-z2*z2;
  if (t2>0) { t2*=t2; n2 = t2*t2*_dot3(_G3[_p[ii+i2+_p[jj+j2+_p[kk+k2]]]%12], x2,y2,z2); }
  let t3 = 0.6-x3*x3-y3*y3-z3*z3;
  if (t3>0) { t3*=t3; n3 = t3*t3*_dot3(_G3[_p[ii+1+_p[jj+1+_p[kk+1]]]%12], x3,y3,z3); }

  return 32 * (n0+n1+n2+n3);
}

/** Curl noise — divergence-free 3D vector field from simplex noise */
function curlNoise(x, y, z) {
  const e = 0.0001;
  // partial derivatives via finite differences
  const dx_dy = (simplex3(x,y+e,z) - simplex3(x,y-e,z)) / (2*e);
  const dx_dz = (simplex3(x,y,z+e) - simplex3(x,y,z-e)) / (2*e);

  const dy_dx = (simplex3(x+e,y,z) - simplex3(x-e,y,z)) / (2*e);
  const dy_dz = (simplex3(x,y,z+e) - simplex3(x,y,z-e)) / (2*e);

  const dz_dx = (simplex3(x+e,y,z) - simplex3(x-e,y,z)) / (2*e);
  const dz_dy = (simplex3(x,y+e,z) - simplex3(x,y-e,z)) / (2*e);

  // Use different noise octaves for each component to get proper curl
  const n2_dy = (simplex3(x+37,y+e,z+17) - simplex3(x+37,y-e,z+17)) / (2*e);
  const n2_dz = (simplex3(x+37,y,z+17+e) - simplex3(x+37,y,z+17-e)) / (2*e);
  const n3_dx = (simplex3(x+e+71,y+53,z+31) - simplex3(x-e+71,y+53,z+31)) / (2*e);
  const n3_dy = (simplex3(x+71,y+e+53,z+31) - simplex3(x+71,y-e+53,z+31)) / (2*e);

  return [
    n2_dy - dx_dz,   // curl.x = dFz/dy - dFy/dz
    dy_dz - n2_dz,   // curl.y = dFx/dz - dFz/dx  (using offset noise)
    n3_dx - n3_dy,    // curl.z = dFy/dx - dFx/dy  (using offset noise)
  ];
}


/* ═══════════════════════════════════════════════════════════════════════════
   1.  CONSTANTS
   ═══════════════════════════════════════════════════════════════════════════ */

const RIBBON_COUNT     = 36;        // number of energy ribbons
const RIBBON_LENGTH    = 200;       // vertices per ribbon trail
const PARTICLE_COUNT   = 4000;      // background starfield
const PARTICLE_SPREAD  = 60;        // spatial extent of starfield

// Noise field parameters
const NOISE_SCALE      = 0.015;     // spatial frequency of curl noise
const BASE_SPEED       = 0.32;      // base ribbon advection speed
const TIME_SCALE       = 0.08;      // noise evolution rate
const ORBIT_STRENGTH   = 0.25;      // tangential swirl around center

// Bloom defaults (audio will modulate these)
const BLOOM_STRENGTH   = 0.9;
const BLOOM_RADIUS     = 0.5;
const BLOOM_THRESHOLD  = 0.05;

// Color palette (HSL hues) — purple/pink/cyan/blue (fallback when mood is uninitialized)
const PALETTE = [0.78, 0.83, 0.90, 0.55, 0.60, 0.70, 0.75, 0.85];

// Mood quadrant reference colors (Russell 2D → HSL)
//   happy/excited (V+, A+) → gold/amber
//   angry/tense   (V-, A+) → magenta-red
//   sad/tender    (V-, A-) → deep indigo
//   calm/serene   (V+, A-) → teal/cyan
const MOOD_COLORS = {
  happy: { h: 0.13, s: 0.95, l: 0.58 },   // gold
  angry: { h: 0.95, s: 0.90, l: 0.52 },   // magenta/red
  sad:   { h: 0.62, s: 0.75, l: 0.38 },   // deep blue
  calm:  { h: 0.48, s: 0.70, l: 0.46 },   // teal/cyan
};

// Precompute quadrant RGB colors once (reused every frame)
const _moodRGB = {};
for (const [k, v] of Object.entries(MOOD_COLORS)) {
  _moodRGB[k] = new THREE.Color().setHSL(v.h, v.s, v.l);
}

/**
 * Bilerp the four quadrant RGB colors by (valence, arousal) ∈ [-1,+1].
 * Returns a fresh THREE.Color.
 *
 *   w_calm  = (1-a) * (1+v) / 4   V+, A-
 *   w_sad   = (1-a) * (1-v) / 4   V-, A-
 *   w_happy = (1+a) * (1+v) / 4   V+, A+
 *   w_angry = (1+a) * (1-v) / 4   V-, A+
 */
function moodColor(valence, arousal, out) {
  const u = (valence + 1) * 0.5;   // 0..1
  const v = (arousal + 1) * 0.5;   // 0..1
  const wHap = v * u;
  const wAng = v * (1 - u);
  const wSad = (1 - v) * (1 - u);
  const wCal = (1 - v) * u;
  const H = _moodRGB.happy, A = _moodRGB.angry, S = _moodRGB.sad, C = _moodRGB.calm;
  out = out || new THREE.Color();
  out.r = H.r * wHap + A.r * wAng + S.r * wSad + C.r * wCal;
  out.g = H.g * wHap + A.g * wAng + S.g * wSad + C.g * wCal;
  out.b = H.b * wHap + A.b * wAng + S.b * wSad + C.b * wCal;
  return out;
}

/* ═══════════════════════════════════════════════════════════════════════════
   2.  RENDERER, SCENE, CAMERA
   ═══════════════════════════════════════════════════════════════════════════ */

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
document.body.appendChild(renderer.domElement);

const scene  = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x000000, 0.007);

const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 300);
camera.position.set(0, 0, 55);

window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});

/* ═══════════════════════════════════════════════════════════════════════════
   3.  POST-PROCESSING (UnrealBloom)
   ═══════════════════════════════════════════════════════════════════════════ */

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(innerWidth, innerHeight),
  BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD,
);
composer.addPass(bloomPass);

/* ═══════════════════════════════════════════════════════════════════════════
   4.  ENERGY RIBBONS (curl-noise trails)
   ═══════════════════════════════════════════════════════════════════════════ */

class Ribbon {
  constructor(index) {
    this.index = index;

    // Assign a base hue from the palette
    this.baseHue = PALETTE[index % PALETTE.length];

    // Initialize head position randomly in a sphere
    const phi   = Math.random() * Math.PI * 2;
    const theta = Math.acos(2 * Math.random() - 1);
    const r     = 5 + Math.random() * 15;
    this.head = new THREE.Vector3(
      r * Math.sin(theta) * Math.cos(phi),
      r * Math.sin(theta) * Math.sin(phi),
      r * Math.cos(theta),
    );

    // Trail positions (ring buffer stored flat in geometry)
    const positions = new Float32Array(RIBBON_LENGTH * 3);
    const colors    = new Float32Array(RIBBON_LENGTH * 3);
    for (let i = 0; i < RIBBON_LENGTH; i++) {
      positions[i*3]   = this.head.x;
      positions[i*3+1] = this.head.y;
      positions[i*3+2] = this.head.z;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color',    new THREE.BufferAttribute(colors, 3));

    this.material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent:  true,
      opacity:      0.9,
      linewidth:    1,        // WebGL limitation — always 1px; bloom makes it glow thick
      blending:     THREE.AdditiveBlending,
      depthWrite:   false,
    });

    this.line = new THREE.Line(geom, this.material);
    scene.add(this.line);

    this.posAttr = geom.getAttribute('position');
    this.colAttr = geom.getAttribute('color');
  }

  update(dt, noiseTime, speedMul, moodCol, valence, beatPulse, orbitDir) {
    // Advect head through curl noise field
    const s  = NOISE_SCALE;
    const curl = curlNoise(
      this.head.x * s + noiseTime,
      this.head.y * s + noiseTime * 0.7,
      this.head.z * s + noiseTime * 0.5,
    );

    const speed = BASE_SPEED * speedMul * dt * 60;
    this.head.x += curl[0] * speed;
    this.head.y += curl[1] * speed;
    this.head.z += curl[2] * speed;

    // Tangential swirl around Y axis — makes ribbons actually orbit
    // (rotates head by small angle each frame, direction = orbitDir ± per-ribbon sign)
    const ribbonSign = (this.index & 1) ? 1 : -1;      // alternate CW/CCW
    const omega = ORBIT_STRENGTH * speedMul * orbitDir * ribbonSign * dt * 60;
    const cosO = Math.cos(omega), sinO = Math.sin(omega);
    const nx =  this.head.x * cosO + this.head.z * sinO;
    const nz = -this.head.x * sinO + this.head.z * cosO;
    this.head.x = nx;
    this.head.z = nz;

    // Slow Y drift with per-ribbon phase for vertical structure
    this.head.y += Math.sin(noiseTime * 0.5 + this.index) * 0.015 * speed;

    // Soft bounds — push back toward center if too far
    const dist = this.head.length();
    if (dist > 28) {
      const pullback = 0.03 * (dist - 28);
      this.head.multiplyScalar(1 - pullback * dt);
    }
    // Also avoid collapse to origin
    if (dist < 3) {
      this.head.multiplyScalar(1 + 0.08 * dt * 60);
    }

    // Shift trail: move every vertex one slot back, put head at the end
    const pos = this.posAttr.array;
    const col = this.colAttr.array;

    // Shift old positions forward (drop oldest)
    pos.copyWithin(0, 3);
    // Write new head at the tail
    const last = (RIBBON_LENGTH - 1) * 3;
    pos[last]     = this.head.x;
    pos[last + 1] = this.head.y;
    pos[last + 2] = this.head.z;

    // Color: blend mood color with per-ribbon variation
    // Valence biases brightness; negative valence → darker, positive → brighter
    // Each ribbon gets a small hue offset so the bundle isn't monochromatic
    const variation = ((this.index * 0.137) % 1) - 0.5;  // [-0.5, +0.5] per-ribbon stagger
    const hueJitter = variation * 0.08;                   // ±0.04 hue around mood
    const valBright = 0.5 + valence * 0.25;               // 0.25..0.75
    const tmp = new THREE.Color();
    for (let i = 0; i < RIBBON_LENGTH; i++) {
      const t = i / (RIBBON_LENGTH - 1);  // 0 = tail, 1 = head
      const fade = t * t;                  // quadratic fade
      // Start from mood color, apply per-ribbon hue jitter + per-vertex brightness
      tmp.copy(moodCol);
      // Cheap hue shift by rotating in HSL
      const hsl = { h: 0, s: 0, l: 0 };
      tmp.getHSL(hsl);
      tmp.setHSL(
        (hsl.h + hueJitter + t * 0.04 + 1) % 1,
        Math.min(1, hsl.s * (0.75 + fade * 0.35)),
        (0.10 + fade * valBright) * (1 + beatPulse * 0.6),
      );
      col[i*3]   = tmp.r;
      col[i*3+1] = tmp.g;
      col[i*3+2] = tmp.b;
    }

    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }
}

const ribbons = [];
for (let i = 0; i < RIBBON_COUNT; i++) {
  ribbons.push(new Ribbon(i));
}

/* ═══════════════════════════════════════════════════════════════════════════
   5.  STAR DUST (particle system)
   ═══════════════════════════════════════════════════════════════════════════ */

const dustGeom = new THREE.BufferGeometry();
const dustPos  = new Float32Array(PARTICLE_COUNT * 3);
const dustCol  = new Float32Array(PARTICLE_COUNT * 3);
const dustSizes = new Float32Array(PARTICLE_COUNT);
const dustVel  = new Float32Array(PARTICLE_COUNT * 3);  // per-particle drift velocity

for (let i = 0; i < PARTICLE_COUNT; i++) {
  const i3 = i * 3;
  dustPos[i3]     = (Math.random() - 0.5) * PARTICLE_SPREAD * 2;
  dustPos[i3 + 1] = (Math.random() - 0.5) * PARTICLE_SPREAD * 2;
  dustPos[i3 + 2] = (Math.random() - 0.5) * PARTICLE_SPREAD * 2;

  // Random drift
  dustVel[i3]     = (Math.random() - 0.5) * 0.02;
  dustVel[i3 + 1] = (Math.random() - 0.5) * 0.02;
  dustVel[i3 + 2] = (Math.random() - 0.5) * 0.02;

  // Initial size
  dustSizes[i] = 0.4 + Math.random() * 1.2;

  // Color from palette
  const hue = PALETTE[Math.floor(Math.random() * PALETTE.length)];
  const c = new THREE.Color().setHSL(hue, 0.7, 0.4 + Math.random() * 0.3);
  dustCol[i3]     = c.r;
  dustCol[i3 + 1] = c.g;
  dustCol[i3 + 2] = c.b;
}

dustGeom.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
dustGeom.setAttribute('color',    new THREE.BufferAttribute(dustCol, 3));
dustGeom.setAttribute('size',     new THREE.BufferAttribute(dustSizes, 1));

// Custom shader material for point size attenuation + glow
const dustMaterial = new THREE.ShaderMaterial({
  uniforms: {
    uTime:       { value: 0 },
    uDispersion: { value: 1.0 },
  },
  vertexShader: /* glsl */`
    attribute float size;
    attribute vec3 color;
    varying vec3 vColor;
    varying float vAlpha;
    uniform float uTime;
    uniform float uDispersion;

    void main() {
      vColor = color;
      vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
      float dist = -mvPos.z;
      // Size attenuation + audio dispersion
      gl_PointSize = size * uDispersion * (160.0 / dist);
      gl_PointSize = clamp(gl_PointSize, 0.4, 12.0);
      // Fade distant particles
      vAlpha = smoothstep(120.0, 20.0, dist);
      gl_Position = projectionMatrix * mvPos;
    }
  `,
  fragmentShader: /* glsl */`
    varying vec3 vColor;
    varying float vAlpha;

    void main() {
      // Soft circular point with glow falloff
      vec2 uv = gl_PointCoord - 0.5;
      float d = length(uv);
      if (d > 0.5) discard;
      float glow = exp(-d * 6.0);   // soft gaussian-ish glow
      float core = smoothstep(0.15, 0.0, d);
      vec3 col = vColor * (glow * 0.6 + core * 1.5);
      gl_FragColor = vec4(col, (glow + core) * vAlpha);
    }
  `,
  transparent:  true,
  depthWrite:   false,
  blending:     THREE.AdditiveBlending,
});

const dustPoints = new THREE.Points(dustGeom, dustMaterial);
scene.add(dustPoints);

/* ═══════════════════════════════════════════════════════════════════════════
   7.  AUDIO  SETUP
   ═══════════════════════════════════════════════════════════════════════════ */

const audio = new AudioAnalyzer();

// Circle-of-fifths hue mapping (same as v0.7 for consistency)
const COF_HUE = [0, 7/12, 2/12, 9/12, 4/12, 11/12, 6/12, 1/12, 8/12, 3/12, 10/12, 5/12];

// Smoothed audio values
let sBass    = 0;
let sMid     = 0;
let sHigh    = 0;
let sBeat    = 0;      // decays after each beat
let sKeyHue  = 0.78;   // start purple
let sMajor   = 0.5;
let sFlux    = 0;

// Smoothed mood values (Russell 2D)
let sVal        = 0;          // smoothed valence ∈ [-1, +1]
let sAro        = 0;          // smoothed arousal ∈ [-1, +1]
let sChordFlash = 0;          // decays after chord change
let lastChord   = '';         // previous stable chord name
const sMoodColor = new THREE.Color(0.5, 0.5, 0.8);   // smoothed mood tint

/* ═══════════════════════════════════════════════════════════════════════════
   8.  DEBUG  HUD
   ═══════════════════════════════════════════════════════════════════════════ */

const debugEl = document.getElementById('debug');
let debugVisible = false;

document.addEventListener('keydown', (e) => {
  if (e.key === 'd' || e.key === 'D') {
    debugVisible = !debugVisible;
    debugEl.classList.toggle('visible', debugVisible);
  }
});

function updateDebug(f) {
  if (!debugVisible) return;
  document.getElementById('dbg-bpm').textContent  = f.bpm ? Math.round(f.bpm) : '—';
  document.getElementById('dbg-key').textContent   = f.key || '—';
  document.getElementById('dbg-cent').textContent  = Math.round(f.centroid) + ' Hz';
  document.getElementById('dbg-bass').style.width  = (f.bass / 255 * 100) + '%';
  document.getElementById('dbg-mid').style.width   = (f.mid  / 255 * 100) + '%';
  document.getElementById('dbg-high').style.width  = (f.high / 255 * 100) + '%';

  const beatDot = document.getElementById('dbg-beat');
  if (f.isBeat) beatDot.classList.add('on');
  else beatDot.classList.remove('on');

  const keyDot = document.getElementById('dbg-key-color');
  const hc = new THREE.Color().setHSL(sKeyHue, 0.8, 0.5);
  keyDot.style.background = '#' + hc.getHexString();
  keyDot.style.boxShadow  = `0 0 6px #${hc.getHexString()}`;

  // ── Mood / Russell 2D ────────────────────────────────────────────────
  const chordEl = document.getElementById('dbg-chord');
  chordEl.textContent = f.chord || '—';
  chordEl.classList.toggle('dim', !f.chordIsStable);

  const quadColors = {
    'happy / excited': '#ffd700',
    'angry / tense':   '#ff4a4a',
    'sad / tender':    '#4a8eff',
    'calm / serene':   '#4affa8',
  };
  const qColor = quadColors[f.quadrant] || '#555';
  const quadEl = document.getElementById('dbg-quad');
  quadEl.textContent = (f.quadrant || '—').toUpperCase();
  quadEl.style.color = qColor;

  const dot = document.getElementById('dbg-dot');
  dot.style.left = (50 + f.valence * 45) + '%';
  dot.style.top  = (50 - f.arousal * 45) + '%';
  dot.style.background = qColor;
  dot.style.color = qColor;   // drives the shadow

  document.getElementById('dbg-val').textContent  = f.valence.toFixed(2);
  document.getElementById('dbg-aro').textContent  = f.arousal.toFixed(2);
  document.getElementById('dbg-majr').textContent = (f.majorRatio * 100).toFixed(0) + '%';
  document.getElementById('dbg-dyn').textContent  = f.modeDynamic.toFixed(2);
}

/* ═══════════════════════════════════════════════════════════════════════════
   9.  ANIMATION  LOOP
   ═══════════════════════════════════════════════════════════════════════════ */

let prevTime = 0;
let noiseTime = 0;
let cameraAngle = 0;

function animate(time) {
  requestAnimationFrame(animate);

  const t  = time * 0.001;
  const dt = Math.min(t - prevTime, 0.1);  // cap delta to avoid huge jumps
  prevTime = t;

  // ── Read audio features ───────────────────────────────────────────────
  const f = audio.getFeatures();

  // Smooth audio values
  const bassNorm = f.bass / 255;
  const midNorm  = f.mid  / 255;
  const highNorm = f.high / 255;

  sBass = sBass + (bassNorm - sBass) * 0.15;
  sMid  = sMid  + (midNorm  - sMid)  * 0.12;
  sHigh = sHigh + (highNorm - sHigh) * 0.12;

  // Beat impulse — snap up on beat, decay quickly
  // Gate: ignore beats when the signal is quiet (prevents false BPM on silence)
  const energy = bassNorm * 0.6 + midNorm * 0.4;
  if (f.isBeat && energy > 0.12) sBeat = 1.0;
  sBeat *= 0.85;   // faster decay so stray beats don't linger

  // Key hue — slow circular interpolation
  if (f.keyIsStable) {
    const target = COF_HUE[f.dominantNote] || 0;
    let diff = target - sKeyHue;
    if (diff > 0.5) diff -= 1;
    if (diff < -0.5) diff += 1;
    sKeyHue += diff * 0.008;
    if (sKeyHue < 0) sKeyHue += 1;
    if (sKeyHue > 1) sKeyHue -= 1;
  }

  sMajor += ((f.isMajor ? 1 : 0) - sMajor) * 0.005;

  // ── Mood smoothing (Russell 2D) ───────────────────────────────────────
  // Valence/arousal change slowly; gentle low-pass keeps the palette stable
  sVal += (f.valence - sVal) * 0.04;
  sAro += (f.arousal - sAro) * 0.04;

  // Compute target mood color from (valence, arousal) and blend toward it
  const tgt = moodColor(sVal, sAro);
  sMoodColor.r += (tgt.r - sMoodColor.r) * 0.05;
  sMoodColor.g += (tgt.g - sMoodColor.g) * 0.05;
  sMoodColor.b += (tgt.b - sMoodColor.b) * 0.05;

  // Chord-change flash: short pulse whenever the stable chord name flips
  if (f.chordIsStable && f.chord && f.chord !== lastChord) {
    if (lastChord !== '') sChordFlash = 1.0;
    lastChord = f.chord;
  }
  sChordFlash *= 0.88;

  // ── Arousal drives motion speed (on top of transient beat energy) ─────
  // aro=-1 → 0.6×, aro=0 → 1.0×, aro=+1 → 1.5×
  const arousalMul = 1.0 + sAro * 0.5;
  const speedMultiplier = Math.min(4.0,
    arousalMul * (1.0 + sBass * 1.0 + sBeat * 1.2));
  noiseTime += dt * TIME_SCALE * speedMultiplier;

  // Combined pulse: beat + chord flash
  const pulse = sBeat + sChordFlash * 0.7;

  // ── Update ribbons — colored by mood, beat-pulsed ─────────────────────
  // Orbit direction slowly oscillates so swirls breathe in/out
  const orbitDir = Math.sin(t * 0.05) * 0.6 + 0.8;   // ∈ [0.2, 1.4]
  for (const ribbon of ribbons) {
    ribbon.update(dt, noiseTime, speedMultiplier, sMoodColor, sVal, pulse, orbitDir);
    // Opacity breathes with arousal + beat
    ribbon.material.opacity = 0.55 + Math.max(0, sAro) * 0.2 + pulse * 0.25;
  }

  // ── Update star dust ──────────────────────────────────────────────────
  const dPos  = dustGeom.getAttribute('position');
  const dSize = dustGeom.getAttribute('size');
  const dCol  = dustGeom.getAttribute('color');
  const pa = dPos.array;
  const sa = dSize.array;
  const ca = dCol.array;

  // Dispersion: gentle beat/arousal pulsing (kept subtle — stars, not dust)
  dustMaterial.uniforms.uDispersion.value =
    1.0 + Math.max(0, sAro) * 0.3 + pulse * 0.35;
  dustMaterial.uniforms.uTime.value = t;

  // Dust drift scales with arousal — calm tracks drift slowly, tense agitates
  const driftMul = (0.5 + arousalMul * 0.6) * (1 + sBass * 2);

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const i3 = i * 3;

    // Drift + gentle noise-based movement
    pa[i3]     += dustVel[i3]     * driftMul * dt * 60;
    pa[i3 + 1] += dustVel[i3 + 1] * driftMul * dt * 60;
    pa[i3 + 2] += dustVel[i3 + 2] * driftMul * dt * 60;

    // Wrap around — particles that drift too far reappear on the other side
    for (let j = 0; j < 3; j++) {
      if (pa[i3+j] > PARTICLE_SPREAD)  pa[i3+j] -= PARTICLE_SPREAD * 2;
      if (pa[i3+j] < -PARTICLE_SPREAD) pa[i3+j] += PARTICLE_SPREAD * 2;
    }

    // Gentle twinkle on beat (stars, not flashing dust)
    sa[i] = (0.4 + Math.random() * 0.8) * (1 + pulse * 0.4);

    // Color: blend mood tint with per-particle jitter. Update a subset each frame.
    if (i % 60 === (((t * 60) | 0) % 60)) {
      const jitter = ((i * 0.0137) % 1) - 0.5;   // stable per-particle offset
      // Start from smoothed mood color, shift lightness and apply tiny hue jitter
      const c = new THREE.Color().copy(sMoodColor);
      const hsl = { h: 0, s: 0, l: 0 };
      c.getHSL(hsl);
      c.setHSL(
        (hsl.h + jitter * 0.12 + 1) % 1,
        hsl.s * 0.85,
        Math.min(0.85, hsl.l * (0.5 + Math.random() * 0.9) + pulse * 0.2),
      );
      ca[i3]     = c.r;
      ca[i3 + 1] = c.g;
      ca[i3 + 2] = c.b;
    }
  }
  dPos.needsUpdate  = true;
  dSize.needsUpdate = true;
  dCol.needsUpdate  = true;

  // ── Bloom — arousal drives strength, valence drives radius ────────────
  // High arousal + negative valence (angry/tense) → intense glow
  // High arousal + positive valence (happy)       → bright, spread-out glow
  // Low arousal  + positive valence (calm)        → soft, wide halo
  // Low arousal  + negative valence (sad)         → dim, tight glow
  const aroPos = Math.max(0, sAro), aroNeg = Math.max(0, -sAro);
  const valPos = Math.max(0, sVal);
  bloomPass.strength = BLOOM_STRENGTH
    + aroPos * 0.6               // excited → brighter (was 1.4)
    - aroNeg * 0.3               // calm/sad → dimmer
    + sBass * 0.6 + pulse * 0.5;
  bloomPass.radius = BLOOM_RADIUS
    + valPos * 0.2               // happy/calm → softer halo
    + pulse * 0.15;

  // ── Camera — orbit rate scales with arousal, height breathes with valence ──
  // Base radius 52 keeps the camera outside the r≈28 ribbon swarm.
  // Bass / excited arousal pull the camera closer for impact, but never
  // closer than ~36 so we never clip through the swarm.
  const orbitSpeed = 0.03 + arousalMul * 0.05;
  cameraAngle += dt * orbitSpeed;
  const camRadius = 52 - sBass * 8 - aroPos * 6;
  const camHeight = Math.sin(cameraAngle * 0.4) * (10 + sVal * 6);
  camera.position.x = Math.sin(cameraAngle) * camRadius;
  camera.position.y = camHeight;
  camera.position.z = Math.cos(cameraAngle) * camRadius;
  camera.lookAt(0, 0, 0);

  // ── Render ────────────────────────────────────────────────────────────
  composer.render();

  // ── Debug HUD ─────────────────────────────────────────────────────────
  updateDebug(f);
}

/* ═══════════════════════════════════════════════════════════════════════════
   10.  START
   ═══════════════════════════════════════════════════════════════════════════ */

const overlay = document.getElementById('overlay');

overlay.addEventListener('click', async () => {
  overlay.classList.add('hidden');

  const ok = await audio.start();
  if (!ok) {
    overlay.classList.remove('hidden');
    overlay.querySelector('p').textContent = 'MICROPHONE ACCESS REQUIRED';
    return;
  }

  // Set up beat callback for instant visual response
  audio.onBeat = () => {
    sBeat = 1.0;
  };

  requestAnimationFrame(animate);
});
