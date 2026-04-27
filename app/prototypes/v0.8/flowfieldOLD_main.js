/**
 * flowfield_main.js — WebGL 3D audioreactive particle cloud with feedback
 *
 * Techniques (inspired by Touch Designer):
 *   1. 3D GPU particle cloud — 50k points with perspective, orbiting camera
 *   2. 3D simplex noise flow field — curl-noise-like advection in 3D
 *   3. Framebuffer feedback — ping-pong FBOs with zoom/rotation/fade
 *   4. Bloom post-process — threshold + Gaussian blur + composite
 *   5. Audio: flux/onset → speed burst, bass → radial explosion,
 *      mood → color, arousal → turbulence, beat → camera shake
 *
 * Pure WebGL — no Three.js.
 */

/* ═══════════════════════════════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════════════════════════════ */

function createShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(s));
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function createProgram(gl, vsSrc, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, createShader(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, createShader(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(p));
    return null;
  }
  return p;
}

function createFBO(gl, w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fb, tex, w, h };
}

/* ═══════════════════════════════════════════════════════════════════════════
   CONSTANTS
   ═══════════════════════════════════════════════════════════════════════════ */

const NUM_PARTICLES = 60000;
const MAX_AGE       = 300;
const WORLD_SIZE    = 2.0;
const NUM_ATTRACTORS = 3;

/* ═══════════════════════════════════════════════════════════════════════════
   CANVAS + GL
   ═══════════════════════════════════════════════════════════════════════════ */

const canvas = document.getElementById('flowfield');
const gl = canvas.getContext('webgl', { alpha: false, antialias: false });
gl.getExtension('OES_texture_float');
gl.getExtension('OES_texture_float_linear');

let W, H;
let fbA, fbB, bloomFB, bloomFB2;

function initFBOs() {
  fbA = createFBO(gl, W, H);
  fbB = createFBO(gl, W, H);
  const bw = W >> 1, bh = H >> 1;
  bloomFB  = createFBO(gl, bw, bh);
  bloomFB2 = createFBO(gl, bw, bh);
}

function resize() {
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = W;
  canvas.height = H;
  gl.viewport(0, 0, W, H);
  initFBOs();
}

/* ═══════════════════════════════════════════════════════════════════════════
   FULL-SCREEN QUAD
   ═══════════════════════════════════════════════════════════════════════════ */

const quadVerts = new Float32Array([-1,-1, 1,-1, -1,1, 1,1]);
const quadBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);

function drawQuad(aPos) {
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/* ═══════════════════════════════════════════════════════════════════════════
   3D SIMPLEX NOISE
   ═══════════════════════════════════════════════════════════════════════════ */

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

const _G3 = [[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],
             [1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],
             [0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]];

function simplex3(x, y, z) {
  const F3 = 1/3, G3 = 1/6;
  const s = (x+y+z)*F3;
  const i = Math.floor(x+s), j = Math.floor(y+s), k = Math.floor(z+s);
  const t = (i+j+k)*G3;
  const x0 = x-(i-t), y0 = y-(j-t), z0 = z-(k-t);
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
  if (t0>0) { t0*=t0; const g=_G3[_p[ii+_p[jj+_p[kk]]]%12]; n0=t0*t0*(g[0]*x0+g[1]*y0+g[2]*z0); }
  let t1 = 0.6-x1*x1-y1*y1-z1*z1;
  if (t1>0) { t1*=t1; const g=_G3[_p[ii+i1+_p[jj+j1+_p[kk+k1]]]%12]; n1=t1*t1*(g[0]*x1+g[1]*y1+g[2]*z1); }
  let t2 = 0.6-x2*x2-y2*y2-z2*z2;
  if (t2>0) { t2*=t2; const g=_G3[_p[ii+i2+_p[jj+j2+_p[kk+k2]]]%12]; n2=t2*t2*(g[0]*x2+g[1]*y2+g[2]*z2); }
  let t3 = 0.6-x3*x3-y3*y3-z3*z3;
  if (t3>0) { t3*=t3; const g=_G3[_p[ii+1+_p[jj+1+_p[kk+1]]]%12]; n3=t3*t3*(g[0]*x3+g[1]*y3+g[2]*z3); }
  return 32*(n0+n1+n2+n3);
}

/* ═══════════════════════════════════════════════════════════════════════════
   MATRIX HELPERS (minimal — perspective + lookAt)
   ═══════════════════════════════════════════════════════════════════════════ */

function mat4Perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY * 0.5);
  const nf = 1 / (near - far);
  return new Float32Array([
    f/aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far+near)*nf, -1,
    0, 0, 2*far*near*nf, 0,
  ]);
}

function mat4LookAt(ex, ey, ez, cx, cy, cz, ux, uy, uz) {
  let fx=cx-ex, fy=cy-ey, fz=cz-ez;
  let fl = Math.sqrt(fx*fx+fy*fy+fz*fz); fx/=fl; fy/=fl; fz/=fl;
  let sx=fy*uz-fz*uy, sy=fz*ux-fx*uz, sz=fx*uy-fy*ux;
  let sl=Math.sqrt(sx*sx+sy*sy+sz*sz); sx/=sl; sy/=sl; sz/=sl;
  let uux=sy*fz-sz*fy, uuy=sz*fx-sx*fz, uuz=sx*fy-sy*fx;
  return new Float32Array([
    sx, uux, -fx, 0,
    sy, uuy, -fy, 0,
    sz, uuz, -fz, 0,
    -(sx*ex+sy*ey+sz*ez), -(uux*ex+uuy*ey+uuz*ez), (fx*ex+fy*ey+fz*ez), 1,
  ]);
}

function mat4Multiply(a, b) {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++)
      o[j*4+i] = a[i]*b[j*4] + a[4+i]*b[j*4+1] + a[8+i]*b[j*4+2] + a[12+i]*b[j*4+3];
  return o;
}

/* ═══════════════════════════════════════════════════════════════════════════
   PARTICLE DATA — 3D positions, velocities, life, size
   ═══════════════════════════════════════════════════════════════════════════ */

const pPos  = new Float32Array(NUM_PARTICLES * 3);
const pVel  = new Float32Array(NUM_PARTICLES * 3);
const pLife = new Float32Array(NUM_PARTICLES);
const pSize = new Float32Array(NUM_PARTICLES);

function resetParticle(i, burst) {
  if (burst && attractors.length > 0) {
    // Spawn near a random attractor, not at origin
    const att = attractors[Math.floor(Math.random() * attractors.length)];
    const a = Math.random() * Math.PI * 2;
    const b = Math.acos(2 * Math.random() - 1);
    const r = Math.random() * 0.3;
    const sx = Math.sin(b)*Math.cos(a), sy = Math.sin(b)*Math.sin(a), sz = Math.cos(b);
    pPos[i*3]   = att.x + sx * r;
    pPos[i*3+1] = att.y + sy * r;
    pPos[i*3+2] = att.z + sz * r;
    const spd = 0.015 * (sBeat + sFlux + 0.2);
    pVel[i*3]   = sx * spd;
    pVel[i*3+1] = sy * spd;
    pVel[i*3+2] = sz * spd;
  } else {
    pPos[i*3]   = (Math.random() - 0.5) * WORLD_SIZE * 2;
    pPos[i*3+1] = (Math.random() - 0.5) * WORLD_SIZE * 2;
    pPos[i*3+2] = (Math.random() - 0.5) * WORLD_SIZE * 2;
    pVel[i*3] = 0; pVel[i*3+1] = 0; pVel[i*3+2] = 0;
  }
  pLife[i] = 0.8 + Math.random() * 0.2;
  pSize[i] = 1.0 + Math.random() * 2.5;
}

for (let i = 0; i < NUM_PARTICLES; i++) {
  resetParticle(i, false);
  pLife[i] = Math.random();
}

const pPosBuf  = gl.createBuffer();
const pLifeBuf = gl.createBuffer();
const pSizeBuf = gl.createBuffer();

/* ═══════════════════════════════════════════════════════════════════════════
   SHADERS
   ═══════════════════════════════════════════════════════════════════════════ */

// ── Particle (3D with perspective MVP) ──────────────────────────────────
const particleVS = `
  attribute vec3 aPos;
  attribute float aLife;
  attribute float aSize;
  uniform mat4 uMVP;
  uniform float uBeat;
  uniform vec2 uResolution;
  varying float vAlpha;
  varying float vDepth;

  void main() {
    gl_Position = uMVP * vec4(aPos, 1.0);
    float w = gl_Position.w;
    // Strong depth falloff: close particles bright, far ones dim
    // w is clip-space depth — small w = close, large w = far
    vDepth = clamp(1.0 / (1.0 + w * 0.8), 0.0, 1.0);  // inverse falloff
    vAlpha = aLife * aLife;
    gl_PointSize = aSize * (1.0 + uBeat * 0.3) * uResolution.y / (w * 320.0);
    gl_PointSize = clamp(gl_PointSize, 0.8, 10.0);
  }
`;

const particleFS = `
  precision mediump float;
  uniform vec3 uColor;
  uniform float uBeat;
  varying float vAlpha;
  varying float vDepth;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;
    // Visible particles with soft edge — not blurry blobs
    float glow = smoothstep(0.5, 0.1, d);
    vec3 col = uColor * glow;
    float depthDim = vDepth * vDepth;
    col *= (0.08 + 0.92 * depthDim);
    float a = glow * vAlpha * (0.12 + 0.88 * depthDim);
    gl_FragColor = vec4(col, a);
  }
`;

// ── Feedback ────────────────────────────────────────────────────────────
const feedbackVS = `
  attribute vec2 aPos;
  varying vec2 vUV;
  uniform float uZoom;
  uniform float uRotation;
  void main() {
    vUV = aPos * 0.5 + 0.5;
    vec2 centered = vUV - 0.5;
    float c = cos(uRotation), s = sin(uRotation);
    vec2 rotated = vec2(c*centered.x - s*centered.y, s*centered.x + c*centered.y);
    vUV = rotated / uZoom + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }
`;

const feedbackFS = `
  precision mediump float;
  varying vec2 vUV;
  uniform sampler2D uTex;
  uniform float uFade;
  uniform vec3 uTint;
  uniform float uTintStrength;
  void main() {
    if (vUV.x < 0.0 || vUV.x > 1.0 || vUV.y < 0.0 || vUV.y > 1.0) {
      gl_FragColor = vec4(0.0); return;
    }
    vec4 col = texture2D(uTex, vUV);
    col.rgb *= uFade;
    col.rgb = mix(col.rgb, col.rgb * uTint, uTintStrength);
    gl_FragColor = col;
  }
`;

// ── Bloom threshold ─────────────────────────────────────────────────────
const passthruVS = `
  attribute vec2 aPos;
  varying vec2 vUV;
  void main() { vUV = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const thresholdFS = `
  precision mediump float;
  varying vec2 vUV;
  uniform sampler2D uTex;
  uniform float uThreshold;
  void main() {
    vec4 col = texture2D(uTex, vUV);
    float br = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
    gl_FragColor = br > uThreshold ? col : vec4(0.0);
  }
`;

// ── Gaussian blur ───────────────────────────────────────────────────────
const blurFS = `
  precision mediump float;
  varying vec2 vUV;
  uniform sampler2D uTex;
  uniform vec2 uDirection;
  void main() {
    vec4 sum = vec4(0.0);
    sum += texture2D(uTex, vUV - 4.0*uDirection) * 0.0162;
    sum += texture2D(uTex, vUV - 3.0*uDirection) * 0.0540;
    sum += texture2D(uTex, vUV - 2.0*uDirection) * 0.1216;
    sum += texture2D(uTex, vUV - 1.0*uDirection) * 0.1945;
    sum += texture2D(uTex, vUV)                   * 0.2270;
    sum += texture2D(uTex, vUV + 1.0*uDirection) * 0.1945;
    sum += texture2D(uTex, vUV + 2.0*uDirection) * 0.1216;
    sum += texture2D(uTex, vUV + 3.0*uDirection) * 0.0540;
    sum += texture2D(uTex, vUV + 4.0*uDirection) * 0.0162;
    gl_FragColor = sum;
  }
`;

// ── Composite ───────────────────────────────────────────────────────────
const compositeFS = `
  precision mediump float;
  varying vec2 vUV;
  uniform sampler2D uScene;
  uniform sampler2D uBloom;
  uniform float uBloomStrength;
  uniform float uExposure;
  void main() {
    vec3 scene = texture2D(uScene, vUV).rgb;
    vec3 bloom = texture2D(uBloom, vUV).rgb;
    vec3 col = scene + bloom * uBloomStrength;
    col = col * (2.51*col + 0.03) / (col * (2.43*col + 0.59) + 0.14);
    col *= uExposure;
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

/* ═══════════════════════════════════════════════════════════════════════════
   COMPILE + LOCATIONS
   ═══════════════════════════════════════════════════════════════════════════ */

const particleProg  = createProgram(gl, particleVS, particleFS);
const feedbackProg  = createProgram(gl, feedbackVS, feedbackFS);
const thresholdProg = createProgram(gl, passthruVS, thresholdFS);
const blurProg      = createProgram(gl, passthruVS, blurFS);
const compositeProg = createProgram(gl, passthruVS, compositeFS);

const loc = {
  particle: {
    aPos:  gl.getAttribLocation(particleProg, 'aPos'),
    aLife: gl.getAttribLocation(particleProg, 'aLife'),
    aSize: gl.getAttribLocation(particleProg, 'aSize'),
    uMVP:  gl.getUniformLocation(particleProg, 'uMVP'),
    uRes:  gl.getUniformLocation(particleProg, 'uResolution'),
    uBeat: gl.getUniformLocation(particleProg, 'uBeat'),
    uColor:gl.getUniformLocation(particleProg, 'uColor'),
  },
  feedback: {
    aPos:   gl.getAttribLocation(feedbackProg, 'aPos'),
    uTex:   gl.getUniformLocation(feedbackProg, 'uTex'),
    uZoom:  gl.getUniformLocation(feedbackProg, 'uZoom'),
    uRot:   gl.getUniformLocation(feedbackProg, 'uRotation'),
    uFade:  gl.getUniformLocation(feedbackProg, 'uFade'),
    uTint:  gl.getUniformLocation(feedbackProg, 'uTint'),
    uTintS: gl.getUniformLocation(feedbackProg, 'uTintStrength'),
  },
  threshold: {
    aPos: gl.getAttribLocation(thresholdProg, 'aPos'),
    uTex: gl.getUniformLocation(thresholdProg, 'uTex'),
    uThr: gl.getUniformLocation(thresholdProg, 'uThreshold'),
  },
  blur: {
    aPos: gl.getAttribLocation(blurProg, 'aPos'),
    uTex: gl.getUniformLocation(blurProg, 'uTex'),
    uDir: gl.getUniformLocation(blurProg, 'uDirection'),
  },
  composite: {
    aPos:    gl.getAttribLocation(compositeProg, 'aPos'),
    uScene:  gl.getUniformLocation(compositeProg, 'uScene'),
    uBloom:  gl.getUniformLocation(compositeProg, 'uBloom'),
    uBloomS: gl.getUniformLocation(compositeProg, 'uBloomStrength'),
    uExp:    gl.getUniformLocation(compositeProg, 'uExposure'),
  },
};

/* ═══════════════════════════════════════════════════════════════════════════
   MOOD COLOR
   ═══════════════════════════════════════════════════════════════════════════ */

const MOOD = {
  happy: [1.0, 0.82, 0.20],
  angry: [1.0, 0.24, 0.27],
  sad:   [0.24, 0.39, 0.86],
  calm:  [0.20, 0.86, 0.67],
};

function moodColor(val, aro) {
  const u = (val+1)*0.5, v = (aro+1)*0.5;
  const wH=v*u, wA=v*(1-u), wS=(1-v)*(1-u), wC=(1-v)*u;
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
let sVal = 0, sAro = 0, sChordFlash = 0, lastChord = '';
let noiseTime = 0;
let camAngle = 0;

// ── Attractors: 3 points that orbit and pull particles into structure ────
// Each has position (x,y,z), orbit phase, strength
const attractors = [];
for (let i = 0; i < NUM_ATTRACTORS; i++) {
  attractors.push({
    phase: (i / NUM_ATTRACTORS) * Math.PI * 2,   // evenly spaced
    radius: 0.8 + i * 0.3,                       // different orbit radii
    speed: 0.3 + i * 0.15,                       // different speeds
    yPhase: i * 1.7,                              // vertical oscillation offset
    x: 0, y: 0, z: 0,
    strength: 0.8,                                // pull strength
  });
}

/* ═══════════════════════════════════════════════════════════════════════════
   DEBUG HUD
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
  if (f.isBeat) beatDot.classList.add('on'); else beatDot.classList.remove('on');
  const chordEl = document.getElementById('dbg-chord');
  chordEl.textContent = f.chord || '—';
  chordEl.classList.toggle('dim', !f.chordIsStable);
  const quadColors = { 'happy / excited':'#ffd700','angry / tense':'#ff4a4a','sad / tender':'#4a8eff','calm / serene':'#4affa8' };
  const qColor = quadColors[f.quadrant] || '#555';
  document.getElementById('dbg-quad').textContent = (f.quadrant || '—').toUpperCase();
  document.getElementById('dbg-quad').style.color = qColor;
  const dot = document.getElementById('dbg-dot');
  dot.style.left = (50 + f.valence * 45) + '%';
  dot.style.top  = (50 - f.arousal * 45) + '%';
  dot.style.background = qColor; dot.style.color = qColor;
  document.getElementById('dbg-val').textContent  = f.valence.toFixed(2);
  document.getElementById('dbg-aro').textContent  = f.arousal.toFixed(2);
  document.getElementById('dbg-majr').textContent = (f.majorRatio * 100).toFixed(0) + '%';
  document.getElementById('dbg-dyn').textContent  = f.modeDynamic.toFixed(2);
}

/* ═══════════════════════════════════════════════════════════════════════════
   PARTICLE UPDATE — 3D simplex noise flow field
   ═══════════════════════════════════════════════════════════════════════════ */

function updateParticles() {
  const speedMul = Math.max(0.2, 0.4 + sRms * 1.2 + sFlux * 1.0 + sBeat * 0.8);
  const turbulence = 0.5 + Math.max(0, sAro) * 0.5 + sHigh * 0.3;
  const dt = 0.0025 * speedMul;
  const bassOnset = Math.max(0, sBass - 0.3) * 1.0 + sBeat * 0.5;
  const WS = WORLD_SIZE;

  // ── Update attractor positions ──────────────────────────────────────────
  // They orbit in 3D, speed driven by arousal, radius by bass
  for (const att of attractors) {
    const orbSpeed = att.speed * (0.5 + Math.max(0, sAro) * 1.0 + sBeat * 0.5);
    att.phase += orbSpeed * 0.016;
    const r = att.radius * (1 + sBass * 0.4);
    att.x = Math.cos(att.phase) * r;
    att.z = Math.sin(att.phase) * r;
    att.y = Math.sin(att.phase * 0.6 + att.yPhase) * r * 0.5;
    // Strength pulses with beat and scales with RMS
    att.strength = 0.6 + sRms * 0.8 + sBeat * 0.6;
  }

  for (let i = 0; i < NUM_PARTICLES; i++) {
    const i3 = i * 3;
    let x = pPos[i3], y = pPos[i3+1], z = pPos[i3+2];

    // 3D noise field — sample at particle position + time offset
    // Low spatial frequency = large coherent streams (Anadol-style)
    const ns = 0.5;
    const nx = x*ns + noiseTime * 0.4;
    const ny = y*ns + noiseTime * 0.3;
    const nz = z*ns + noiseTime * 0.2;

    // Curl-noise: smooth, divergence-free flow — particles travel in streams
    let vx = simplex3(nx, ny, nz) * turbulence;
    let vy = simplex3(nx + 31.7, ny + 47.3, nz + 13.1) * turbulence;
    let vz = simplex3(nx + 71.1, ny + 19.9, nz + 53.7) * turbulence;

    // Skip extra octaves — single noise layer is smoother AND faster

    // Bass: gentle radial breathing, not explosion
    const dist = Math.sqrt(x*x + y*y + z*z) + 0.001;
    const radialFactor = bassOnset * 0.3 * Math.max(0, 1 - dist / WS);
    vx += (x / dist) * radialFactor;
    vy += (y / dist) * radialFactor;
    vz += (z / dist) * radialFactor;

    // Mid: tangential swirl — fluid rotation
    const xzDist = Math.sqrt(x*x + z*z) + 0.001;
    const swirlFactor = (0.15 + sMid * 0.3) * Math.max(0, 1 - xzDist / WS);
    vx += (-z / xzDist) * swirlFactor;
    vz += ( x / xzDist) * swirlFactor;

    // Attractors: gravitational pull toward orbiting points
    // Creates structure — particles cluster and swirl around attractors
    for (const att of attractors) {
      const adx = att.x - x, ady = att.y - y, adz = att.z - z;
      const adist2 = adx*adx + ady*ady + adz*adz + 0.01;  // softened
      const adist = Math.sqrt(adist2);
      // Inverse-distance pull (capped to avoid singularity)
      const pull = att.strength / (adist2 + 0.1) * Math.min(1, 2.0 / adist);
      vx += adx * pull;
      vy += ady * pull;
      vz += adz * pull;
      // Add tangential component — particles orbit attractors, not just fall in
      // Cross product of (adx,ady,adz) × (0,1,0) for horizontal swirl
      const tanStr = pull * 0.6;
      vx += adz * tanStr;
      vz += -adx * tanStr;
    }

    // High damping = smooth, fluid streams (not jittery scatter)
    const damping = 0.96 - sFlux * 0.02;
    pVel[i3]   = pVel[i3]   * damping + vx * dt;
    pVel[i3+1] = pVel[i3+1] * damping + vy * dt;
    pVel[i3+2] = pVel[i3+2] * damping + vz * dt;

    x += pVel[i3];
    y += pVel[i3+1];
    z += pVel[i3+2];

    // Age
    pLife[i] -= (1 + sRms * 2) / pSize[i] / MAX_AGE;

    // Respawn if dead or out of bounds
    if (pLife[i] <= 0 || dist > WS * 2.5) {
      const doBurst = Math.random() < 0.25 + sBeat * 0.5 + sFlux * 0.3;
      resetParticle(i, doBurst);
      continue;
    }

    pPos[i3]   = x;
    pPos[i3+1] = y;
    pPos[i3+2] = z;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   RENDER
   ═══════════════════════════════════════════════════════════════════════════ */

let fbCurrent = 0;

function render() {
  const src = fbCurrent === 0 ? fbA : fbB;
  const dst = fbCurrent === 0 ? fbB : fbA;
  fbCurrent = 1 - fbCurrent;

  const pulse = sBeat + sChordFlash * 0.5;
  const [cr, cg, cb] = moodColor(sVal, sAro);

  // ── Cinematic camera: orbits around attractor centroid ──
  // Always faces the particle cloud, varies distance/angle/height for variety
  const camSpeed = 0.04 + Math.max(0, sAro) * 0.06 + sBeat * 0.02;
  camAngle += camSpeed * 0.016;
  const t = camAngle;

  // Compute attractor centroid — this is where the action is
  let cx = 0, cy = 0, cz = 0;
  for (const att of attractors) { cx += att.x; cy += att.y; cz += att.z; }
  cx /= attractors.length; cy /= attractors.length; cz /= attractors.length;

  // Orbit distance: oscillates slowly between close (1.0) and far (3.5)
  // Uses two incommensurate frequencies so distance pattern doesn't repeat
  const baseDist = 2.2 + Math.sin(t * 0.11) * 0.8 + Math.sin(t * 0.29) * 0.5;
  // Bass/beat pull camera closer for punch
  const dist = baseDist * (1.0 - sBass * 0.2 - sBeat * 0.15);

  // Orbit angles: azimuth (horizontal orbit) + inclination (vertical sweep)
  // Different irrational ratios so camera visits all angles around the cloud
  const azimuth = t * 0.19 + Math.sin(t * 0.07) * 0.6;    // slow orbit with wobble
  const inclination = Math.sin(t * 0.13) * 0.7              // ±40° above/below
                    + Math.sin(t * 0.31) * 0.25;            // secondary wobble

  // Camera position: spherical coordinates around centroid
  const cosIncl = Math.cos(inclination);
  const ex = cx + Math.sin(azimuth) * cosIncl * dist;
  const ey = cy + Math.sin(inclination) * dist;
  const ez = cz + Math.cos(azimuth) * cosIncl * dist;

  // Look target: slightly offset from centroid for organic feel
  const lookX = cx + Math.sin(t * 0.05) * 0.15;
  const lookY = cy + Math.sin(t * 0.08) * 0.1;
  const lookZ = cz + Math.cos(t * 0.06) * 0.15;

  // Beat shake
  const shakeX = sBeat * (Math.random() - 0.5) * 0.12;
  const shakeY = sBeat * (Math.random() - 0.5) * 0.08;

  const proj = mat4Perspective(Math.PI / 2.8, W / H, 0.02, 50);
  const view = mat4LookAt(ex + shakeX, ey + shakeY, ez, lookX, lookY, lookZ, 0, 1, 0);
  const mvp  = mat4Multiply(proj, view);

  // ── 1. Feedback ───────────────────────────────────────────────────────
  gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
  gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.BLEND);

  gl.useProgram(feedbackProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, src.tex);
  gl.uniform1i(loc.feedback.uTex, 0);
  gl.uniform1f(loc.feedback.uZoom, 1.001 + sBass * 0.002 + sBeat * 0.004);
  gl.uniform1f(loc.feedback.uRot, 0.0003 * (1 + sAro * 1.5) + simplex3(noiseTime * 0.2, 0, 0) * 0.0008);
  gl.uniform1f(loc.feedback.uFade, 0.975 - sFlux * 0.015 - pulse * 0.01);
  gl.uniform3f(loc.feedback.uTint, cr * 0.8 + 0.2, cg * 0.8 + 0.2, cb * 0.8 + 0.2);
  gl.uniform1f(loc.feedback.uTintS, 0.04 + pulse * 0.03);
  drawQuad(loc.feedback.aPos);

  // ── 2. Particles (additive, 3D) ──────────────────────────────────────
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

  gl.useProgram(particleProg);
  gl.uniformMatrix4fv(loc.particle.uMVP, false, mvp);
  gl.uniform2f(loc.particle.uRes, W, H);
  gl.uniform1f(loc.particle.uBeat, pulse);
  gl.uniform3f(loc.particle.uColor, cr, cg, cb);

  gl.bindBuffer(gl.ARRAY_BUFFER, pPosBuf);
  gl.bufferData(gl.ARRAY_BUFFER, pPos, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(loc.particle.aPos);
  gl.vertexAttribPointer(loc.particle.aPos, 3, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, pLifeBuf);
  gl.bufferData(gl.ARRAY_BUFFER, pLife, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(loc.particle.aLife);
  gl.vertexAttribPointer(loc.particle.aLife, 1, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, pSizeBuf);
  gl.bufferData(gl.ARRAY_BUFFER, pSize, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(loc.particle.aSize);
  gl.vertexAttribPointer(loc.particle.aSize, 1, gl.FLOAT, false, 0, 0);

  gl.drawArrays(gl.POINTS, 0, NUM_PARTICLES);
  gl.disableVertexAttribArray(loc.particle.aLife);
  gl.disableVertexAttribArray(loc.particle.aSize);

  // ── 3. Bloom ──────────────────────────────────────────────────────────
  const bw = W >> 1, bh = H >> 1;
  gl.disable(gl.BLEND);

  gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFB.fb);
  gl.viewport(0, 0, bw, bh);
  gl.useProgram(thresholdProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, dst.tex);
  gl.uniform1i(loc.threshold.uTex, 0);
  gl.uniform1f(loc.threshold.uThr, 0.2);
  drawQuad(loc.threshold.aPos);

  gl.useProgram(blurProg);

  gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFB2.fb);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, bloomFB.tex);
  gl.uniform1i(loc.blur.uTex, 0);
  gl.uniform2f(loc.blur.uDir, 1.0/bw, 0);
  drawQuad(loc.blur.aPos);

  gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFB.fb);
  gl.bindTexture(gl.TEXTURE_2D, bloomFB2.tex);
  gl.uniform2f(loc.blur.uDir, 0, 1.0/bh);
  drawQuad(loc.blur.aPos);

  gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFB2.fb);
  gl.bindTexture(gl.TEXTURE_2D, bloomFB.tex);
  gl.uniform2f(loc.blur.uDir, 2.0/bw, 0);
  drawQuad(loc.blur.aPos);

  gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFB.fb);
  gl.bindTexture(gl.TEXTURE_2D, bloomFB2.tex);
  gl.uniform2f(loc.blur.uDir, 0, 2.0/bh);
  drawQuad(loc.blur.aPos);

  // ── 4. Composite ──────────────────────────────────────────────────────
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  gl.useProgram(compositeProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, dst.tex);
  gl.uniform1i(loc.composite.uScene, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, bloomFB.tex);
  gl.uniform1i(loc.composite.uBloom, 1);
  gl.uniform1f(loc.composite.uBloomS, 0.15 + sAro * 0.1 + sFlux * 0.1 + pulse * 0.1);
  gl.uniform1f(loc.composite.uExp, 0.85);
  drawQuad(loc.composite.aPos);
}

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN LOOP
   ═══════════════════════════════════════════════════════════════════════════ */

function animate() {
  requestAnimationFrame(animate);
  const f = audio.getFeatures();

  const bassNorm = f.bass / 255, midNorm = f.mid / 255, highNorm = f.high / 255;
  sBass += (bassNorm - sBass) * (bassNorm > sBass ? 0.4 : 0.12);
  sMid  += (midNorm  - sMid)  * (midNorm  > sMid  ? 0.35 : 0.10);
  sHigh += (highNorm - sHigh) * (highNorm > sHigh ? 0.35 : 0.10);
  sRms  += ((bassNorm * 0.6 + midNorm * 0.3 + highNorm * 0.1) - sRms) * 0.2;

  const fluxNorm = Math.min(1, f.flux / 20);
  sFlux += (fluxNorm - sFlux) * (fluxNorm > sFlux ? 0.6 : 0.15);

  const energy = bassNorm * 0.6 + midNorm * 0.4;
  if (f.isBeat && energy > 0.12) sBeat = 1.0;
  sBeat *= 0.82;

  sVal += (f.valence - sVal) * 0.04;
  sAro += (f.arousal - sAro) * 0.04;

  if (f.chordIsStable && f.chord && f.chord !== lastChord) {
    if (lastChord !== '') sChordFlash = 1.0;
    lastChord = f.chord;
  }
  sChordFlash *= 0.88;

  noiseTime += 0.003 + sRms * 0.008 + sFlux * 0.015 + sAro * 0.003 + sBeat * 0.015;

  updateParticles();
  render();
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
