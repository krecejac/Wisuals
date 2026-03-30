/**
 * main.js — Kaleidoscope VJ (v0.7)
 *
 * GLSL N-fold zrcadlová symetrie + tři interferující vlnové vrstvy.
 *
 * Audio:
 *   bas    → frekvence radiálních prstenců (pulzuje dovnitř/ven)
 *   středy → hustota úhlových vzorů
 *   výšky  → rychlost třetí vrstvy
 *   BPM    → celková rychlost animace
 *   tónina → barva (circle of fifths)
 */

const COF_HUE = [0, 210, 60, 270, 120, 330, 180, 30, 240, 90, 300, 150];

// ── Three.js ──────────────────────────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
document.body.appendChild(renderer.domElement);

const scene  = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

// ── Shader ────────────────────────────────────────────────────────────────────
const VS = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position, 1.0); }
`;

const FS = /* glsl */`
  precision highp float;
  #define PI  3.14159265359
  #define N   6.0   // počet zrcadlových opakování

  uniform float uTime;
  uniform float uSpeed;    // celková rychlost (BPM)
  uniform float uBass;     // 0–1
  uniform float uMid;      // 0–1
  uniform float uHigh;     // 0–1
  uniform float uHue;      // 0–360
  uniform float uAspect;
  uniform float uRotation; // pomalá rotace

  varying vec2 vUv;

  // IQ cosine palette
  vec3 palette(float t, float h) {
    return 0.5 + 0.5 * cos(2.0 * PI * (vec3(t) + vec3(h, h + 0.33, h + 0.67)));
  }

  void main() {
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);

    float r     = length(p);
    float theta = atan(p.y, p.x) + uRotation;

    // ── N-fold zrcadlová symetrie ─────────────────────────────────────────
    float sector = PI / N;               // šířka jednoho sektoru
    float a      = mod(theta, 2.0 * sector);
    if (a > sector) a = 2.0 * sector - a; // zrcadlení uvnitř sektoru

    // ── Tři interferující vlnové vrstvy ───────────────────────────────────

    // Vrstva 1: radiální prstence — frekvence roste s basem
    float w1 = sin(r * (8.0 + uBass * 20.0) - uTime * uSpeed * 2.5);

    // Vrstva 2: úhlové paprsky — hustota roste se středními frekvencemi
    float w2 = sin(a * N * (2.0 + uMid * 3.0) + r * 2.0 + uTime * uSpeed * 0.6);

    // Vrstva 3: spirála — výšky ovlivňují rychlost
    float w3 = sin(r * 4.0 - a * N + uTime * uSpeed * (1.0 + uHigh * 2.0));

    // Interference: součin vrstev vytváří jemnou mřížku
    float pattern = (w1 * 0.5 + 0.5)
                  * (w2 * 0.5 + 0.5)
                  + (w3 * 0.15 + 0.15);

    pattern = clamp(pattern, 0.0, 1.0);

    // ── Barva ─────────────────────────────────────────────────────────────
    float hN     = uHue / 360.0;
    float colorT = pattern * 0.6 + uTime * 0.025;
    vec3  col    = palette(colorT, hN) * pattern;

    // Vigneta: ztmavení okrajů
    col *= 1.0 - smoothstep(0.35, 0.75, r);

    gl_FragColor = vec4(col, 1.0);
  }
`;

// ── Material ──────────────────────────────────────────────────────────────────
const mat = new THREE.ShaderMaterial({
  uniforms: {
    uTime:     { value: 0 },
    uSpeed:    { value: 1 },
    uBass:     { value: 0 },
    uMid:      { value: 0 },
    uHigh:     { value: 0 },
    uHue:      { value: 180 },
    uAspect:   { value: window.innerWidth / window.innerHeight },
    uRotation: { value: 0 },
  },
  vertexShader:   VS,
  fragmentShader: FS,
  depthTest:  false,
  depthWrite: false,
});

scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));

// ── Audio ─────────────────────────────────────────────────────────────────────
const analyzer = new AudioAnalyzer();

document.getElementById('startBtn').addEventListener('click', async () => {
  const ok = await analyzer.start();
  if (ok) document.getElementById('startBtn').style.display = 'none';
});

// ── Stav ──────────────────────────────────────────────────────────────────────
let smoothHue   = 0;
let targetHue   = 0;
let smoothSpeed = 0.5;
let smoothBass  = 0;
let smoothMid   = 0;
let smoothHigh  = 0;
let clock       = 0;

// Geniální funkce pro "Punchy ale plynulý" pohyb (Attack / Release)
function damp(current, target, attack, release) {
  if (target > current) {
    return current + (target - current) * attack;  // Rychlý náběh (na úder)
  } else {
    return current + (target - current) * release; // Pomalé doznívání (proti skákání)
  }
}

// ── Render smyčka ─────────────────────────────────────────────────────────────
function animate() {
  requestAnimationFrame(animate);

  const f = analyzer.getFeatures();

  // 1. TEMPO (BPM) -> RYCHLOST ZMĚN
  // Pokud je BPM pod 140, je to pomalé (0.5x). Pokud je 150 a víc, vystřelí to exponenciálně.
  let targetSpeed = 0.5; 
  if (f.bpm >= 150) {
    // 150 bpm = rychlost 2.0, 180 bpm = rychlost 3.2 atd.
    targetSpeed = 1.0 + Math.pow((f.bpm - 140) / 20, 2); 
  } else if (f.bpm > 100) {
    targetSpeed = 0.8;
  }
  // Plynulý přechod rychlosti (když se změní písnička, nezblázní se to hned)
  smoothSpeed += (targetSpeed - smoothSpeed) * 0.02; 
  
  clock += (1 / 60) * smoothSpeed; // Samotný čas ubíhá podle tempa

  // 2. TÓNINA (KEY) -> BARVA
  // Barvu měníme JEN když si je algoritmus jistý (keyIsStable), aby to neblikalo
  if (f.keyIsStable) {
    targetHue = COF_HUE[f.dominantNote];
  }
  // Plynulá rotace barvy na kruhu (přes nejkratší cestu)
  const diff = ((targetHue - smoothHue) + 540) % 360 - 180;
  smoothHue = (smoothHue + diff * 0.02 + 360) % 360;

  // 3. AUDIO HLADINY (Asymetrický Lerp)
  // Attack je 0.2 (rychlá reakce na basu), Release je 0.02 (velmi pomalé zklidnění)
  smoothBass = damp(smoothBass, f.bass / 255, 0.2, 0.02);
  smoothMid  = damp(smoothMid,  f.mid  / 255, 0.1, 0.03);
  smoothHigh = damp(smoothHigh, f.high / 255, 0.3, 0.05);

  // 4. POSLÁNÍ DO SHADERU (WebGL)
  // Tady předpokládám tvé uniforms. Ujisti se, že názvy sedí s tím, co máš v shaderu!
  if (mat && mat.uniforms) {
    mat.uniforms.uTime.value  = clock;
    mat.uniforms.uHue.value   = smoothHue / 360.0; // Barva 0.0 až 1.0
    mat.uniforms.uBass.value  = smoothBass;
    mat.uniforms.uMid.value   = smoothMid;
    mat.uniforms.uHigh.value  = smoothHigh;
    
    // Extra trik: Pokud je zrovna beat, pošleme do shaderu "záblesk"
    if (mat.uniforms.uBeat) {
      mat.uniforms.uBeat.value = damp(mat.uniforms.uBeat.value, f.isBeat ? 1.0 : 0.0, 1.0, 0.05);
    }
  }

  renderer.render(scene, camera);
}

animate();

// ── Resize ─────────────────────────────────────────────────────────────────────
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  mat.uniforms.uAspect.value = w / h;
});
