/**
 * flowfield2d_main.js — Fullscreen liquid marble shader, audioreactive
 *
 * Uses domain warping (noise fed into noise) to create a swirling
 * liquid/marble effect. Audio drives animation speed, warp intensity,
 * and color palette via mood system.
 *
 * Technique: Inigo Quilez's domain warping
 *   q = noise(p + time)
 *   r = noise(p + scale*q + time)
 *   f = noise(p + scale*r)
 * This creates the paint-in-water swirl look.
 */

/* ═══════════════════════════════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════════════════════════════ */

function createShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(s)); gl.deleteShader(s); return null;
  }
  return s;
}

function createProgram(gl, vsSrc, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, createShader(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, createShader(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(p)); return null; }
  return p;
}

/* ═══════════════════════════════════════════════════════════════════════════
   CANVAS + GL
   ═══════════════════════════════════════════════════════════════════════════ */

const canvas = document.getElementById('flowfield');
const gl = canvas.getContext('webgl', { alpha: false, antialias: false });

let W, H;

function resize() {
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = W; canvas.height = H;
  gl.viewport(0, 0, W, H);
}

/* ═══════════════════════════════════════════════════════════════════════════
   FULL-SCREEN QUAD
   ═══════════════════════════════════════════════════════════════════════════ */

const quadBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);

function drawQuad(aPos) {
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/* ═══════════════════════════════════════════════════════════════════════════
   SHADERS
   ═══════════════════════════════════════════════════════════════════════════ */

const quadVS = `
  attribute vec2 aPos;
  varying vec2 vUV;
  void main() {
    vUV = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }
`;

// The liquid marble shader — domain warping with simplex noise
const liquidFS = `
  precision highp float;
  varying vec2 vUV;

  uniform float uTime;
  uniform float uBass;
  uniform float uMid;
  uniform float uHigh;
  uniform float uBeat;
  uniform float uFlux;
  uniform float uAro;
  uniform float uVal;
  uniform vec2 uResolution;
  uniform vec3 uColor1;
  uniform vec3 uColor2;
  uniform vec3 uColor3;

  // ── 2D Simplex noise (Ashima) ──
  vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec3 permute(vec3 x) { return mod289(((x * 34.0) + 1.0) * x); }

  float snoise(vec2 v) {
    const vec4 C = vec4(
      0.211324865405187,   // (3.0-sqrt(3.0))/6.0
      0.366025403784439,   // 0.5*(sqrt(3.0)-1.0)
      -0.577350269189626,  // -1.0 + 2.0 * C.x
      0.024390243902439    // 1.0 / 41.0
    );
    // First corner
    vec2 i = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);

    // Other corners
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;

    // Permutations
    i = mod289(i);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));

    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
    m = m * m;
    m = m * m;

    // Gradients
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);

    // Compute final noise value at P
    vec3 g;
    g.x = a0.x * x0.x + h.x * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
  }

  // Fractional brownian motion — layered noise for richer detail
  float fbm(vec2 p) {
    float f = 0.0;
    f += 0.5000 * snoise(p); p *= 2.01;
    f += 0.2500 * snoise(p); p *= 2.02;
    f += 0.1250 * snoise(p); p *= 2.03;
    f += 0.0625 * snoise(p);
    return f;
  }

  void main() {
    // Aspect-correct UV so the pattern isn't stretched
    vec2 uv = vUV;
    float aspect = uResolution.x / uResolution.y;
    vec2 p = vec2(uv.x * aspect, uv.y) * 3.0;

    // Audio-driven parameters
    float aroNorm = clamp((uAro + 1.0) * 0.5, 0.0, 1.0);
    float speed = 0.04 + aroNorm * 0.08 + uBass * 0.02;
    float warpAmount = 4.0 + uBass * 1.5 + uBeat * 2.0;
    float detail = 0.3 + uHigh * 0.5 + uFlux * 0.4;

    // ── Domain warping level 1 ──
    // q = two noise values sampled at different offsets
    vec2 q = vec2(
      fbm(p + vec2(0.0, 0.0) + uTime * speed),
      fbm(p + vec2(5.2, 1.3) + uTime * speed * 1.1)
    );

    // ── Domain warping level 2 ──
    // r = noise of (original pos + warped pos)
    vec2 r = vec2(
      fbm(p + warpAmount * q + vec2(1.7, 9.2) + uTime * speed * 0.5),
      fbm(p + warpAmount * q + vec2(8.3, 2.8) + uTime * speed * 0.6)
    );

    // ── Final noise value ──
    float f = fbm(p + warpAmount * r);

    // ── Color mixing ──
    // Three colors blend based on warp pattern and noise value
    // This creates the multi-color liquid marble look
    float qLen = length(q);
    float rLen = length(r);

    // Map noise to 0..1 range
    float t1 = clamp(f * 0.5 + 0.5, 0.0, 1.0);
    float t2 = clamp(qLen * 0.8, 0.0, 1.0);
    float t3 = clamp(rLen * 0.6, 0.0, 1.0);

    // Blend the three mood-driven colors
    vec3 col = mix(uColor1, uColor2, t1);
    col = mix(col, uColor3, t3 * 0.6);

    // Add highlights where the warp bends sharply — gives a wet/shiny look
    float edge = abs(dFdx(f)) + abs(dFdy(f));
    // fallback: use manual gradient since dFdx may not be available
    float highlight = smoothstep(0.4, 1.5, edge * 15.0 + detail);
    col += highlight * 0.15;

    // Darken the valleys for depth
    float shadow = smoothstep(-0.4, 0.3, f);
    col *= 0.3 + 0.7 * shadow;

    // Beat flash — subtle brightness pulse
    col *= 1.0 + uBeat * 0.2;

    // Slight vignette
    float vig = 1.0 - 0.3 * length(uv - 0.5);
    col *= vig;

    gl_FragColor = vec4(col, 1.0);
  }
`;

// fallback if OES_standard_derivatives not available — same shader without dFdx
const liquidFS_noderiv = liquidFS.replace(
  'float edge = abs(dFdx(f)) + abs(dFdy(f));',
  'float edge = abs(f - fbm(p + warpAmount * r + vec2(0.01, 0.0)));'
);

/* ═══════════════════════════════════════════════════════════════════════════
   COMPILE + LOCATIONS
   ═══════════════════════════════════════════════════════════════════════════ */

// Try to enable derivatives for the highlight effect
const derivExt = gl.getExtension('OES_standard_derivatives');

let shaderSource = liquidFS;
if (derivExt) {
  // Prepend the extension enable
  shaderSource = liquidFS.replace(
    'precision highp float;',
    '#extension GL_OES_standard_derivatives : enable\nprecision highp float;'
  );
} else {
  shaderSource = liquidFS_noderiv;
}

const liquidProg = createProgram(gl, quadVS, shaderSource);

const loc = {
  aPos:   gl.getAttribLocation(liquidProg, 'aPos'),
  uTime:  gl.getUniformLocation(liquidProg, 'uTime'),
  uBass:  gl.getUniformLocation(liquidProg, 'uBass'),
  uMid:   gl.getUniformLocation(liquidProg, 'uMid'),
  uHigh:  gl.getUniformLocation(liquidProg, 'uHigh'),
  uBeat:  gl.getUniformLocation(liquidProg, 'uBeat'),
  uFlux:  gl.getUniformLocation(liquidProg, 'uFlux'),
  uAro:   gl.getUniformLocation(liquidProg, 'uAro'),
  uVal:   gl.getUniformLocation(liquidProg, 'uVal'),
  uRes:   gl.getUniformLocation(liquidProg, 'uResolution'),
  uColor1: gl.getUniformLocation(liquidProg, 'uColor1'),
  uColor2: gl.getUniformLocation(liquidProg, 'uColor2'),
  uColor3: gl.getUniformLocation(liquidProg, 'uColor3'),
};

/* ═══════════════════════════════════════════════════════════════════════════
   MOOD COLORS — three colors for the liquid palette
   ═══════════════════════════════════════════════════════════════════════════ */

// Base mood colors (same Russell circumplex as before)
const MOOD = {
  happy: [0.95, 0.65, 0.05],
  angry: [0.85, 0.10, 0.20],
  sad:   [0.15, 0.25, 0.75],
  calm:  [0.10, 0.70, 0.50],
};

function moodColor(val, aro) {
  const u = (val + 1) * 0.5, v = (aro + 1) * 0.5;
  const wH = v * u, wA = v * (1 - u), wS = (1 - v) * (1 - u), wC = (1 - v) * u;
  return [
    MOOD.happy[0]*wH + MOOD.angry[0]*wA + MOOD.sad[0]*wS + MOOD.calm[0]*wC,
    MOOD.happy[1]*wH + MOOD.angry[1]*wA + MOOD.sad[1]*wS + MOOD.calm[1]*wC,
    MOOD.happy[2]*wH + MOOD.angry[2]*wA + MOOD.sad[2]*wS + MOOD.calm[2]*wC,
  ];
}

/* ═══════════════════════════════════════════════════════════════════════════
   AUDIO
   ═══════════════════════════════════════════════════════════════════════════ */

const audio = new AudioAnalyzer();
let sBass = 0, sMid = 0, sHigh = 0, sBeat = 0, sRms = 0, sFlux = 0;
let sVal = 0, sAro = 0, lastChord = '';
let time = 0;

/* ═══════════════════════════════════════════════════════════════════════════
   DEBUG HUD
   ═══════════════════════════════════════════════════════════════════════════ */

let fpsFrames = 0, fpsLast = performance.now(), fpsDisplay = '--';
let debugVisible = false;

document.addEventListener('keydown', (e) => {
  if (e.key === 'd' || e.key === 'D') {
    debugVisible = !debugVisible;
    document.getElementById('debug').classList.toggle('visible', debugVisible);
  }
});

function updateDebug(f) {
  if (!debugVisible) return;
  document.getElementById('dbg-bpm').textContent = f.bpm ? Math.round(f.bpm) : '—';
  document.getElementById('dbg-key').textContent = f.key || '—';
  document.getElementById('dbg-cent').textContent = Math.round(f.centroid) + ' Hz';
  document.getElementById('dbg-bass').style.width = (f.bass / 255 * 100) + '%';
  document.getElementById('dbg-mid').style.width = (f.mid / 255 * 100) + '%';
  document.getElementById('dbg-high').style.width = (f.high / 255 * 100) + '%';
  const bd = document.getElementById('dbg-beat');
  if (f.isBeat) bd.classList.add('on'); else bd.classList.remove('on');
  const ce = document.getElementById('dbg-chord');
  ce.textContent = f.chord || '—';
  ce.classList.toggle('dim', !f.chordIsStable);
  const qc = { 'happy / excited':'#ffd700', 'angry / tense':'#ff4a4a', 'sad / tender':'#4a8eff', 'calm / serene':'#4affa8' };
  const qCol = qc[f.quadrant] || '#555';
  document.getElementById('dbg-quad').textContent = (f.quadrant || '—').toUpperCase();
  document.getElementById('dbg-quad').style.color = qCol;
  const dt = document.getElementById('dbg-dot');
  dt.style.left = (50 + f.valence * 45) + '%';
  dt.style.top  = (50 - f.arousal * 45) + '%';
  dt.style.background = qCol; dt.style.color = qCol;
  document.getElementById('dbg-val').textContent = f.valence.toFixed(2);
  document.getElementById('dbg-aro').textContent = f.arousal.toFixed(2);
  document.getElementById('dbg-majr').textContent = (f.majorRatio * 100).toFixed(0) + '%';
  document.getElementById('dbg-dyn').textContent = f.modeDynamic.toFixed(2);
  if (fpsDisplay !== undefined) document.getElementById('dbg-fps').textContent = fpsDisplay;
}

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN LOOP
   ═══════════════════════════════════════════════════════════════════════════ */

function animate() {
  requestAnimationFrame(animate);

  // FPS counter
  fpsFrames++;
  const now = performance.now();
  if (now - fpsLast >= 500) {
    fpsDisplay = Math.round(fpsFrames / ((now - fpsLast) / 1000));
    fpsFrames = 0; fpsLast = now;
  }

  const f = audio.getFeatures();

  // Smooth audio values
  const bn = f.bass / 255, mn = f.mid / 255, hn = f.high / 255;
  sBass += (bn - sBass) * (bn > sBass ? 0.4 : 0.12);
  sMid  += (mn - sMid)  * (mn > sMid  ? 0.35 : 0.10);
  sHigh += (hn - sHigh) * (hn > sHigh ? 0.35 : 0.10);
  sRms  += ((bn * 0.6 + mn * 0.3 + hn * 0.1) - sRms) * 0.2;

  const fluxN = Math.min(1, f.flux / 20);
  sFlux += (fluxN - sFlux) * (fluxN > sFlux ? 0.6 : 0.15);

  const energy = bn * 0.6 + mn * 0.4;
  if (f.isBeat && energy > 0.12) sBeat = 1.0;
  sBeat *= 0.85;

  sVal += (f.valence - sVal) * 0.04;
  sAro += (f.arousal - sAro) * 0.04;

  // Time advances — audio drives speed
  time += 0.01 + sRms * 0.02 + sFlux * 0.03 + Math.max(0, sAro) * 0.01;

  // Three colors from mood — shifted versions for variety
  const c1 = moodColor(sVal, sAro);
  const c2 = moodColor(sVal + 0.5, sAro - 0.3);
  const c3 = moodColor(sVal - 0.4, sAro + 0.4);

  // ── Render fullscreen liquid marble ──
  gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.BLEND);

  gl.useProgram(liquidProg);
  gl.uniform1f(loc.uTime, time);
  gl.uniform1f(loc.uBass, sBass);
  gl.uniform1f(loc.uMid, sMid);
  gl.uniform1f(loc.uHigh, sHigh);
  gl.uniform1f(loc.uBeat, sBeat);
  gl.uniform1f(loc.uFlux, sFlux);
  gl.uniform1f(loc.uAro, sAro);
  gl.uniform1f(loc.uVal, sVal);
  gl.uniform2f(loc.uRes, W, H);
  gl.uniform3f(loc.uColor1, c1[0], c1[1], c1[2]);
  gl.uniform3f(loc.uColor2, c2[0], c2[1], c2[2]);
  gl.uniform3f(loc.uColor3, c3[0], c3[1], c3[2]);
  drawQuad(loc.aPos);

  updateDebug(f);
}

/* ═══════════════════════════════════════════════════════════════════════════
   START
   ═══════════════════════════════════════════════════════════════════════════ */

resize();
window.addEventListener('resize', resize);

const overlay = document.getElementById('overlay');
overlay.addEventListener('click', async () => {
  overlay.classList.add('hidden');
  const ok = await audio.start();
  if (!ok) {
    overlay.classList.remove('hidden');
    overlay.querySelector('p').textContent = 'MICROPHONE ACCESS REQUIRED';
    return;
  }
  audio.onBeat = () => { sBeat = 1.0; };
  requestAnimationFrame(animate);
});
