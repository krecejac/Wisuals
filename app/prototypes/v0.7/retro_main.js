/**
 * retro_main.js — Retro 80s Synthwave
 *
 * Two-pass render:
 * 1. bgScene (OrthographicCamera) — sky + sun fullscreen shader
 * 2. fgScene (PerspectiveCamera)  — 3D spectrogram waterfall terrain
 *
 * Terrain is a classic 3D scrolling spectrogram:
 * X axis  = frequency (bass left → treble right)
 * Z axis  = time (near = present, far = past)
 * Y axis  = amplitude (FFT magnitude)
 *
 * Scroll is delta-time based → constant speed regardless of frame rate.
 */

const COLS        = 80;    
const ROWS        = 60;    
const MAX_HEIGHT  = 1.6;   

let GRID_W        = 46;    
const GRID_D      = 20;    
const GRID_NEAR_Z = 1.7;   
const SCROLL_SPEED = 5.5;  

const valleyMask = new Float32Array(COLS);
for (let c = 0; c < COLS; c++) {
  const t = Math.abs(c / (COLS - 1) - 0.5) * 2;  
  // OPRAVA: Rozšířené údolí (0.16 místo 0.05), aby se dálnice čistě vešla mezi hory
  valleyMask[c] = t < 0.16 ? 0 : Math.pow((t - 0.16) / 0.84, 0.9);
}

// ── Renderer ──────────────────────────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); 
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.autoClear = false;
document.body.appendChild(renderer.domElement);

// ─────────────────────────────────────────────────────────────────────────────
// BACKGROUND SCENE — sky gradient + sun (fullscreen quad)
// ─────────────────────────────────────────────────────────────────────────────
const bgScene = new THREE.Scene();
const bgCam   = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

const SKY_VS = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position, 1.0); }
`;

const SKY_FS = /* glsl */`
  precision highp float;
  uniform float uTime;
  uniform float uAspect;
  uniform float uBeat;
  uniform float uBpm;
  uniform float uKeyHue;  // 0–1, circle-of-fifths hue for current key
  uniform float uMajor;   // 0 = minor (cool), 1 = major (warm)
  varying vec2 vUv;

  vec3 hsl2rgb(float h, float s, float l) {
    vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }

  const float HY    = 0.42;
  const float SUN_R = 0.18;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    vec2 p = vUv;

    // ── Ground area: dark fog (3D terrain mesh renders on top) ────────────
    if (p.y < HY) {
      float fFog = smoothstep(0.18, 0.0, (HY - p.y) / HY);
      vec3  colBase = mix(vec3(0.02, 0.01, 0.05), vec3(0.15, 0.02, 0.3), fFog * fFog);
      
      float dxSun = abs(p.x - 0.5) * uAspect;
      float reflMask = smoothstep(SUN_R * 1.15, SUN_R * 0.85, dxSun);
      
      float vFade = smoothstep(0.0, 0.6, (HY - p.y)); 
      reflMask *= vFade; 

      vec3 reflectionColor = vec3(1.0, 0.8, 0.3) * (1.0 + uBeat * 0.15); 
      colBase += reflectionColor * reflMask * 1.2; 

      gl_FragColor = vec4(colBase, 1.0);
      return;
    }

    // ── Sky — hue driven by detected musical key ──────────────────────────
    float t = (p.y - HY) / (1.0 - HY);
    float sat  = 0.75 + uMajor * 0.15;
    float lTop = 0.18 + uMajor * 0.06;
    float lBot = 0.04 + uMajor * 0.02;
    vec3 skyTop = hsl2rgb(uKeyHue,           sat,        lTop);
    vec3 skyBot = hsl2rgb(uKeyHue + 0.08,    sat * 0.6,  lBot);
    vec3 sky    = mix(skyTop, skyBot, t * t);

    vec2  sc   = floor(p * 350.0);
    float h    = hash(sc);
    float d    = length(fract(p * 350.0) - 0.5);
    float star = step(0.975, h) * smoothstep(0.22, 0.05, d) * smoothstep(0.15, 0.5, t);
    sky += vec3(0.75, 0.85, 1.0) * star;

    // ── Sun ───────────────────────────────────────────────────────────────
    float sunCY  = HY + SUN_R;
    float dx     = (p.x - 0.5) * uAspect;
    float dy     = p.y - sunCY;
    float dist   = sqrt(dx * dx + dy * dy);
    float effR   = SUN_R * (1.0 + uBeat * 0.07);
    float inSun  = smoothstep(effR, effR - 0.003, dist);
    
    float stripeSpeed = (uBpm / 60.0) * 1.2; 
    float stripePhase = p.y * 22.0 - (uTime * stripeSpeed);
    float stripe = step(0.78, fract(stripePhase));
    
    float sunMask = inSun * (1.0 - stripe * 0.92) * (1.0 + uBeat * 0.15);

    float sg     = clamp((sunCY + SUN_R - p.y) / (2.0 * SUN_R), 0.0, 1.0);
    vec3  sunCol = mix(
      mix(vec3(1.0, 0.85, 0.0), vec3(1.0, 0.35, 0.0), sg * 1.5),
      vec3(0.95, 0.12, 0.02), smoothstep(0.5, 1.0, sg)
    );
    float glow    = exp(-dist * 2.8) * 0.7;
    vec3  glowCol = mix(vec3(1.0, 0.5, 0.05), vec3(1.0, 0.25, 0.0), sg);
    float hGlow   = exp(-abs(p.y - HY) * 25.0) * 1.2;

    gl_FragColor = vec4(
      sky + sunCol * sunMask + glowCol * glow + vec3(1.0, 0.35, 0.05) * hGlow,
      1.0
    );
  }
`;

const COF_HUE = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5].map(n => n / 12);

let smoothKeyHue = 0.75;  
let smoothMajor  = 0.5;

const bgMat = new THREE.ShaderMaterial({
  uniforms: {
    uTime:    { value: 0 },
    uAspect:  { value: window.innerWidth / window.innerHeight },
    uBeat:    { value: 0 },
    uBpm:     { value: 120.0 },
    uKeyHue:  { value: smoothKeyHue },
    uMajor:   { value: smoothMajor },
  },
  vertexShader:   SKY_VS,
  fragmentShader: SKY_FS,
  depthTest:  false,
  depthWrite: false,
});
bgScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat));

// ─────────────────────────────────────────────────────────────────────────────
// FOREGROUND SCENE — 3D spectrogram waterfall terrain
// ─────────────────────────────────────────────────────────────────────────────
const fgScene = new THREE.Scene();
const fgCam   = new THREE.PerspectiveCamera(
  55, window.innerWidth / window.innerHeight, 0.01, 100
);
fgCam.position.set(0, 0.9, 1.8);
fgCam.lookAt(0, 0.09, -8);

// ── Geometry buffers ──────────────────────────────────────────────────────────
const heightBuf = new Float32Array(COLS * ROWS);
const positions = new Float32Array(COLS * ROWS * 3);
const colors    = new Float32Array(COLS * ROWS * 3);

const triIndices = [];
for (let r = 0; r < ROWS - 1; r++) {
  for (let c = 0; c < COLS - 1; c++) {
    const a = r * COLS + c,   b = r * COLS + c + 1;
    const d = (r+1)*COLS + c, e = (r+1)*COLS + c + 1;
    triIndices.push(a, b, d,  b, e, d);
  }
}

const lineIndices = [];
for (let r = 0; r < ROWS; r++)
  for (let c = 0; c < COLS - 1; c++)
    lineIndices.push(r * COLS + c, r * COLS + c + 1);
for (let c = 0; c < COLS; c++)
  for (let r = 0; r < ROWS - 1; r++)
    lineIndices.push(r * COLS + c, (r + 1) * COLS + c);

const posAttr = new THREE.BufferAttribute(positions, 3);

const fillGeo = new THREE.BufferGeometry();
fillGeo.setAttribute('position', posAttr);
fillGeo.setIndex(triIndices);
fgScene.add(new THREE.Mesh(fillGeo, new THREE.MeshPhongMaterial({
  color:     0x04010e,   
  specular:  0x220033,
  shininess: 20,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: 1,
  polygonOffsetUnits: 1,
})));

// ── Scene lighting ────────────────────────────────────────────────────────────
const fillAmbient = new THREE.AmbientLight(0x0a0420, 0.8);
fgScene.add(fillAmbient);

const sunLight = new THREE.DirectionalLight(0xff6600, 1.2);
sunLight.position.set(0, 4, 6);
fgScene.add(sunLight);

// ── ROAD — centrální nekonečná dálnice ───────────────────────────────────────
const ROAD_W = 6.5; 
const roadGeo = new THREE.PlaneGeometry(ROAD_W, GRID_D);
roadGeo.rotateX(-Math.PI / 2); // Položit naplocho

const roadMat = new THREE.ShaderMaterial({
  uniforms: {
    uScroll: { value: 0 },
    uKeyHue: { value: smoothKeyHue }
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform float uScroll;
    uniform float uKeyHue;
    varying vec2 vUv;

    vec3 hsl2rgb(float h, float s, float l) {
      vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
      return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
    }

    void main() {
      float centerDist = abs(vUv.x - 0.5);
      
      // Neprůhledný tmavý základ silnice (překryje dráty terénu)
      vec3 color = vec3(0.015, 0.01, 0.03); 
      
      // Zářící okraje silnice
      float edgeGlow = smoothstep(0.44, 0.49, centerDist);
      float edgeCore = step(0.485, centerDist);

      // Středová přerušovaná čára - dynamicky uhání ke kameře
      float worldZ = vUv.y * 20.0; // 20.0 je GRID_D
      // Přičítání uScroll způsobuje iluzi pohybu vpřed k nám
      float dashPattern = step(0.5, fract((worldZ + uScroll) * 0.4)); 
      float centerLine = step(centerDist, 0.012) * dashPattern;
      float centerGlow = smoothstep(0.04, 0.0, centerDist) * dashPattern * 0.5;

      float totalLight = max(edgeCore, centerLine) + edgeGlow * 0.6 + centerGlow;
      
      // Barva podle aktuální hudební tóniny
      vec3 neonColor = hsl2rgb(uKeyHue, 1.0, 0.55);
      vec3 brightColor = mix(neonColor, vec3(1.0), 0.6); // Střed světla je do bíla

      color = mix(color, neonColor, min(totalLight, 1.0));
      if (totalLight > 1.0) color = mix(color, brightColor, totalLight - 1.0);

      // Tmavnutí dálnice na horizontu do mlhy
      float fade = smoothstep(0.96, 0.68, vUv.y); 
      color = mix(vec3(0.01, 0.0, 0.02), color, fade);

      gl_FragColor = vec4(color, 1.0);
    }
  `,
  polygonOffset: true,
  polygonOffsetFactor: -1, // Přitáhne renderování silnice lehce nad terén, aby neblikala
  polygonOffsetUnits: -1
});

const roadMesh = new THREE.Mesh(roadGeo, roadMat);
// Umístění silnice těsně nad podlahu a vycentrování
roadMesh.position.set(0, 0.02, GRID_NEAR_Z - GRID_D / 2);
fgScene.add(roadMesh);

// ── City mode — scrolling skyscrapers ────────────────────────────────────────

let cityMode = false;

const buildingVertShader = `
  varying vec3 vPos;
  varying float vWorldX;
  void main() {
    vPos = position;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldX = worldPosition.x;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const buildingFragShader = `
  uniform float uBass;
  uniform float uHigh;
  uniform float uKeyHue; 
  varying vec3 vPos;
  varying float vWorldX;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

  vec3 hsl2rgb(float h, float s, float l) {
    vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }

  void main() {
    vec3 color = vec3(0.02, 0.01, 0.05);

    vec2 gridUV = vec2(vPos.x + vPos.z, vPos.y) * 2.8; 
    vec2 grid = fract(gridUV);
    vec2 cell = floor(gridUV);

    float windowMask = step(0.2, grid.x) * step(0.2, grid.y);
    float activeWin = step(0.35, hash(cell)); 

    float heightVal = clamp((vPos.y + 4.0) / 8.0, 0.0, 1.0);
    float randomIntensity = 0.5 + 0.5 * hash(cell + 10.0);

    float isRightSide = step(0.0, vWorldX);
    float sideEq = mix(uBass, uHigh, isRightSide);

    float eqGlow = 0.25 + sideEq * 2.0 * (0.5 + 0.5 * (1.0 - heightVal));
    float totalGlow = eqGlow * activeWin * windowMask * randomIntensity;

    if (totalGlow > 0.0) {
       float winHue = uKeyHue - (heightVal * 0.3) + (hash(cell * 3.0) * 0.2);
       vec3 winColor = hsl2rgb(fract(winHue), 0.9, 0.6);
       color = mix(color, winColor, clamp(totalGlow, 0.0, 1.0));
    }

    gl_FragColor = vec4(color, 1.0);
  }
`;

const buildingFillMat = new THREE.ShaderMaterial({
  uniforms: {
    uKeyHue: { value: 0.0 }, 
    uBass:   { value: 0.0 },
    uHigh:   { value: 0.0 }
  },
  vertexShader: buildingVertShader,
  fragmentShader: buildingFragShader,
  polygonOffset: true, 
  polygonOffsetFactor: 2, 
  polygonOffsetUnits: 2
});

const buildingLineMat = new THREE.LineBasicMaterial({
  color: new THREE.Color(0.1, 0.35, 1),
});

function seededRand(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) & 0xffffffff; return (s >>> 0) / 0xffffffff; };
}

function makeBoxGridLines(w, h, d, wSeg, hSeg, dSeg) {
  const verts = [];
  const hw = w / 2, hh = h / 2, hd = d / 2;
  const line = (x1, y1, z1, x2, y2, z2) => verts.push(x1, y1, z1, x2, y2, z2);

  for (const fz of [-hd, hd]) {
    for (let i = 0; i <= wSeg; i++) {
      const x = -hw + (i / wSeg) * w;
      line(x, -hh, fz, x, hh, fz);
    }
    for (let i = 0; i <= hSeg; i++) {
      const y = -hh + (i / hSeg) * h;
      line(-hw, y, fz, hw, y, fz);
    }
  }

  for (const fx of [-hw, hw]) {
    for (let i = 1; i < dSeg; i++) {
      const z = -hd + (i / dSeg) * d;
      line(fx, -hh, z, fx, hh, z);
    }
    for (let i = 0; i <= hSeg; i++) {
      const y = -hh + (i / hSeg) * h;
      line(fx, y, -hd, fx, y, hd);
    }
  }

  for (let i = 0; i <= wSeg; i++) {
    const x = -hw + (i / wSeg) * w;
    line(x, hh, -hd, x, hh, hd);
  }
  for (let i = 0; i <= dSeg; i++) {
    const z = -hd + (i / dSeg) * d;
    line(-hw, hh, z, hw, hh, z);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geo;
}

const POOL_PAIRS = 12;
const CITY_Z_FAR = GRID_NEAR_Z - GRID_D;   
const CITY_Z_NEAR = GRID_NEAR_Z + 1.5;     

const cityBuildings = [];

function _makeBuildingPair(slotIndex) {
  const rng = seededRand(slotIndex * 12345);
  const w = 1.8 + rng() * 3.2;
  const h = 3.0 + rng() * 10.0;
  const d = 1.6 + rng() * 2.4;
  
  const baseOffsetFrac = 0.22; 
  const randomShiftFrac = rng() * 0.30;
  const xFrac = baseOffsetFrac + randomShiftFrac + (w / GRID_W); 

  const wSeg = Math.max(1, Math.round(w / 1.8));
  const hSeg = Math.max(2, Math.round(h / 1.6));
  const dSeg = Math.max(1, Math.round(d / 1.8));

  const z = CITY_Z_FAR + (slotIndex / POOL_PAIRS) * GRID_D;
  const growT = Math.min(slotIndex / (POOL_PAIRS * 0.6), 1);

  const sides = [-1, 1];
  for (const side of sides) {
    const fill = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), buildingFillMat);
    const wire = new THREE.LineSegments(makeBoxGridLines(w, h, d, wSeg, hSeg, dSeg), buildingLineMat);

    fill.visible = wire.visible = false;
    fgScene.add(fill);
    fgScene.add(wire);

    cityBuildings.push({ fill, wire, xFrac, side, h, z, growT });
  }
}

for (let i = 0; i < POOL_PAIRS; i++) {
  _makeBuildingPair(i);
}

function _setCityVisible(visible) {
  for (const b of cityBuildings) b.fill.visible = b.wire.visible = visible;
}

function updateCityBuildings(dt, bassNorm, highNorm) {
  const dz = SCROLL_SPEED * (GRID_D / (ROWS - 1)) * dt;
  for (const b of cityBuildings) {
    b.z += dz;
    if (b.z > CITY_Z_NEAR) {
      b.z -= (CITY_Z_NEAR - CITY_Z_FAR) + 1.5;
      b.growT = 0;   
    }

    b.growT = Math.min(b.growT + dt * 1.1, 1);

    const x = b.side * b.xFrac * (GRID_W / 2);

    const sideFreq = b.side < 0 ? bassNorm : highNorm;
    const yScale   = b.growT * (1.0 + smoothBeat * 0.05 + sideFreq * 0.15);
    const centerY  = (b.h * yScale) / 2;

    b.fill.position.set(x, centerY, b.z);
    b.wire.position.set(x, centerY, b.z);
    b.fill.scale.y = Math.max(yScale, 0.001);   
    b.wire.scale.y = Math.max(yScale, 0.001);
  }
}

window.addEventListener('keydown', (e) => {
  if (e.key !== 'c' && e.key !== 'C') return;
  cityMode = !cityMode;
  _setCityVisible(cityMode);
  if (cityMode) heightBuf.fill(0);   
});

const terrainGeo = new THREE.BufferGeometry();
terrainGeo.setAttribute('position', posAttr);
terrainGeo.setAttribute('color',    new THREE.BufferAttribute(colors, 3));
terrainGeo.setIndex(lineIndices);
fgScene.add(new THREE.LineSegments(
  terrainGeo,
  new THREE.LineBasicMaterial({ vertexColors: true })
));

function updateGeometry(alpha) {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i   = r * COLS + c;
      const i3  = i * 3;
      const zFrac = r / (ROWS - 1);

      const h0  = heightBuf[i];
      const h1  = r < ROWS - 1 ? heightBuf[(r + 1) * COLS + c] : h0;
      const h   = (h0 + (h1 - h0) * alpha) * valleyMask[c];

      positions[i3]     = (c / (COLS - 1) - 0.5) * GRID_W;
      positions[i3 + 1] = h * MAX_HEIGHT;
      positions[i3 + 2] = GRID_NEAR_Z - zFrac * GRID_D; 

      const vm   = valleyMask[c];
      const fade = 1 - zFrac * 0.45;

      const wallAmb  = vm * 0.5;
      const floorAmb = (1 - vm) * 0.65;   
      const glow = Math.min(h + wallAmb + floorAmb, 1.0);

      const cr = 0.15 * glow;
      const cg = 0.45 * glow;
      const cb = 1.0  * glow;

      colors[i3]     = Math.min(cr * fade, 1);
      colors[i3 + 1] = Math.min(cg * fade, 1);
      colors[i3 + 2] = Math.min(cb * fade, 1);
    }
  }
  posAttr.needsUpdate                     = true;
  terrainGeo.attributes.color.needsUpdate = true;
  fillGeo.computeVertexNormals();  
}

const FFT_BIN_LO = 4;
const FFT_BIN_HI = 560;
const fftBinMap  = new Uint16Array(COLS);
for (let c = 0; c < COLS; c++) {
  const t = c / (COLS - 1);
  fftBinMap[c] = Math.round(Math.exp(
    Math.log(FFT_BIN_LO) + t * (Math.log(FFT_BIN_HI) - Math.log(FFT_BIN_LO))
  ));
}

const currentRow = new Float32Array(COLS);
const analyzer   = new AudioAnalyzer();
let audioStarted = false;

document.getElementById('startBtn').addEventListener('click', async () => {
  const ok = await analyzer.start();
  if (ok) {
    document.getElementById('startBtn').style.display = 'none';
    audioStarted = true;
    _patchDebugBeat();  
  }
});

function readFFT() {
  if (!audioStarted || cityMode) {
    for (let c = 0; c < COLS; c++) {
      currentRow[c] = cityMode ? 0 : 0.15;
    }
    return;
  }
  const raw = analyzer.getFFT();
  if (!raw) return;

  for (let c = 0; c < COLS; c++) {
    const bin = Math.min(fftBinMap[c], raw.length - 1);
    let val = (
      raw[Math.max(0, bin - 1)] + raw[bin] + raw[Math.min(raw.length - 1, bin + 1)]
    ) / (3 * 255);

    const colRatio = c / (COLS - 1); 

    val = Math.pow(val, 1.15); 
    
    const freqBoost = 1.0 + (colRatio * 4.0); 
    
    const distFromCenter = Math.abs(colRatio - 0.5) * 2.0; 
    const edgeBoost = 1.0 + (distFromCenter * 1.5);

    const globalBoost = 2.2;

    val *= freqBoost * edgeBoost * globalBoost;

    currentRow[c] = val > currentRow[c]
      ? currentRow[c] + (val - currentRow[c]) * 0.55
      : currentRow[c] + (val - currentRow[c]) * 0.12;
  }
}

function scrollTerrain() {
  heightBuf.copyWithin(0, COLS);
  heightBuf.set(currentRow, (ROWS - 1) * COLS);
}

// ── Render loop ───────────────────────────────────────────────────────────────
let smoothBeat = 0;
let smoothBass = 0;
let smoothHigh = 0;

let scrollPos  = 0;   
let roadScroll = 0;   // Proměnná pro posun silnice
let prevTime   = performance.now();

function animate() {
  requestAnimationFrame(animate);

  const now   = performance.now();
  const dt    = Math.min((now - prevTime) / 1000, 0.05); 
  prevTime    = now;

  readFFT();

  const dz = SCROLL_SPEED * (GRID_D / (ROWS - 1)) * dt;
  scrollPos += SCROLL_SPEED * dt;
  roadScroll += dz; // Synchronizace rychlosti cesty

  while (scrollPos >= 1) {
    scrollTerrain();   
    scrollPos -= 1;
  }

  updateGeometry(scrollPos);

  const f        = audioStarted ? analyzer.getFeatures() : null;
  const bassNorm = f ? f.bass / 255 : 0;
  const highNorm = f ? f.high / 255 : 0;

  if (audioStarted && f) {
    smoothBeat += (0 - smoothBeat) * 0.06;
    
    smoothBass += (bassNorm - smoothBass) * 0.15;
    smoothHigh += (highNorm - smoothHigh) * 0.15;

    let currentBpm = f.bpm;
    if (currentBpm < 1.0) currentBpm = 120.0;
    bgMat.uniforms.uBpm.value = currentBpm;

    if (f.keyIsStable) {
      const targetHue = COF_HUE[f.dominantNote];
      let diff = targetHue - smoothKeyHue;
      if (diff >  0.5) diff -= 1.0;
      if (diff < -0.5) diff += 1.0;
      smoothKeyHue = (smoothKeyHue + diff * 0.008 + 1.0) % 1.0;
    }
    smoothMajor += ((f.isMajor ? 1.0 : 0.0) - smoothMajor) * 0.005;

    bgMat.uniforms.uKeyHue.value = smoothKeyHue;
    bgMat.uniforms.uMajor.value  = smoothMajor;

    sunLight.color.setHSL(smoothKeyHue, 0.7, 0.55);
    fillAmbient.color.setHSL(smoothKeyHue, 0.5, 0.06);

    buildingFillMat.uniforms.uBass.value = smoothBass;
    buildingFillMat.uniforms.uHigh.value = smoothHigh;
    buildingFillMat.uniforms.uKeyHue.value = smoothKeyHue;

    const bldBrightness = 0.15 + smoothBeat * 0.3;
    buildingLineMat.color.setHSL(smoothKeyHue, 1.0, bldBrightness * 0.5);
  }

  // Odeslání rychlosti a barvy do shaderu silnice
  roadMat.uniforms.uScroll.value = roadScroll;
  roadMat.uniforms.uKeyHue.value = smoothKeyHue;

  if (cityMode) updateCityBuildings(dt, smoothBass, smoothHigh);

  bgMat.uniforms.uTime.value  += dt;
  bgMat.uniforms.uBeat.value  = smoothBeat;

  renderer.clear();
  renderer.render(bgScene, bgCam);
  renderer.clearDepth();
  renderer.render(fgScene, fgCam);

  _debugUpdate();
}

// ── Debug overlay ─────────────────────────────────────────────────────────────
const _dbg = {
  panel:  document.getElementById('debug'),
  bpm:    document.getElementById('dbg-bpm'),
  beat:   document.getElementById('dbg-beat'),
  key:    document.getElementById('dbg-key'),
  keyColor: document.getElementById('dbg-key-color'), // NOVÝ ELEMENT
  cent:   document.getElementById('dbg-cent'),
  bass:   document.getElementById('dbg-bass'),
  mid:    document.getElementById('dbg-mid'),
  high:   document.getElementById('dbg-high'),
  visible: false,
  beatTimer: null,
};

function _debugUpdate() {
  if (!_dbg.visible || !audioStarted) return;
  const f = analyzer.getFeatures();
  
  _dbg.bpm.textContent  = f.bpm > 0 ? Math.round(f.bpm) : '—';
  _dbg.key.textContent  = f.key || '—';
  _dbg.cent.textContent = f.centroid > 0 ? Math.round(f.centroid) + ' Hz' : '— Hz';
  _dbg.bass.style.width = Math.min(f.bass / 255 * 100, 100) + '%';
  _dbg.mid.style.width  = Math.min(f.mid  / 255 * 100, 100) + '%';
  _dbg.high.style.width = Math.min(f.high / 255 * 100, 100) + '%';

  // AKTUALIZACE BARVY TÓNINY
  if (f.keyIsStable) {
    // Převod GLSL hue (0.0 - 1.0) na CSS stupně (0 - 360)
    const hueDeg = smoothKeyHue * 360;
    _dbg.keyColor.style.background = `hsl(${hueDeg}, 90%, 60%)`;
    _dbg.keyColor.style.boxShadow = `0 0 6px hsl(${hueDeg}, 90%, 60%)`;
  } else {
    // Pokud analyzér zrovna tápe/hledá, zhasneme to do šeda
    _dbg.keyColor.style.background = '#333';
    _dbg.keyColor.style.boxShadow = 'none';
  }
}

const _origOnBeat = () => { smoothBeat = 1; };
document.addEventListener('DOMContentLoaded', () => {});
const _patchDebugBeat = () => {
  analyzer.onBeat = () => {
    smoothBeat = 1;
    if (_dbg.visible) {
      _dbg.beat.classList.add('on');
      clearTimeout(_dbg.beatTimer);
      _dbg.beatTimer = setTimeout(() => _dbg.beat.classList.remove('on'), 80);
    }
  };
};

window.addEventListener('keydown', (e) => {
  if (e.key !== 'd' && e.key !== 'D') return;
  _dbg.visible = !_dbg.visible;
  _dbg.panel.classList.toggle('visible', _dbg.visible);
  if (_dbg.visible && audioStarted) _patchDebugBeat();
});

for (let i = 0; i < COLS * ROWS; i++) {
  heightBuf[i] = 0.15;
}

updateGeometry(0);  
animate();

const BASE_ASPECT = 16 / 9;
const BASE_GRID_W = 46;

window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);

  const aspect = w / h;
  bgMat.uniforms.uAspect.value = aspect;
  fgCam.aspect = aspect;
  fgCam.fov = 55;   
  fgCam.updateProjectionMatrix();

  GRID_W = BASE_GRID_W * (aspect / BASE_ASPECT);
  updateGeometry(scrollPos);   
});

window.dispatchEvent(new Event('resize'));