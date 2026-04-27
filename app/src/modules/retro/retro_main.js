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
 *
 * Shaders live in external .glsl files (../../shaders/retro/). We load them
 * asynchronously first and only then build the materials.
 */

// tiny helper — fetch a text file as string
async function loadShader(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('failed to load shader: ' + path);
  return await response.text();
}

(async () => {

// load all shaders in parallel first, otherwise the material would start
// compiling with an empty string and Three.js would complain
const [SKY_VS, SKY_FS, ROAD_VS, ROAD_FS, BUILDING_VS, BUILDING_FS] = await Promise.all([
  loadShader('../../shaders/retro/sky.vert.glsl'),
  loadShader('../../shaders/retro/sky.frag.glsl'),
  loadShader('../../shaders/retro/road.vert.glsl'),
  loadShader('../../shaders/retro/road.frag.glsl'),
  loadShader('../../shaders/retro/building.vert.glsl'),
  loadShader('../../shaders/retro/building.frag.glsl'),
]);

const COLS        = 80;
const ROWS        = 60;
const MAX_HEIGHT  = 1.6;

let GRID_W        = 46;
const GRID_D      = 20;
const GRID_NEAR_Z = 1.7;
const SCROLL_SPEED = 5.5;

// cap pro velikost render bufferu. stejna logika jako ma modul 3:
// backbuffer nikdy nepresahne MAX_BUFFER_*, i kdyz to pousti na 4K
// projektoru nebo na 6-TV stene v 20:9. browser pak upscaluje vystup
// z canvasu na CSS velikost (GPU to vyridi zadarmo), takze okno vypada
// ostre a pritom AMD Renoir nemusi renderovat 4K.
const MAX_BUFFER_WIDTH  = 1920;
const MAX_BUFFER_HEIGHT = 1080;

// spocita rozmery backbufferu tak, aby se vesly do MAX_BUFFER_* a pritom
// zachovaly aspect okna — kdyz je okno ultrasirokee (20:9, 32:9), vyjde
// to treba 1920x864 nebo 1920x540 misto 1920x1080
function computeBufferSize() {
  const windowWidth  = window.innerWidth;
  const windowHeight = window.innerHeight;
  const scale = Math.min(MAX_BUFFER_WIDTH / windowWidth, MAX_BUFFER_HEIGHT / windowHeight, 1);
  return {
    width:  Math.max(1, Math.floor(windowWidth  * scale)),
    height: Math.max(1, Math.floor(windowHeight * scale)),
  };
}

const valleyMask = new Float32Array(COLS);
for (let c = 0; c < COLS; c++) {
  const t = Math.abs(c / (COLS - 1) - 0.5) * 2;
  // wider valley (0.16 instead of 0.05) so the road fits cleanly between the hills
  valleyMask[c] = t < 0.16 ? 0 : Math.pow((t - 0.16) / 0.84, 0.9);
}

// ── Renderer ──────────────────────────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: false });
// setPixelRatio(1) + capped backbuffer je lepsi nez DPR skalovani: na high-DPI
// obrazovce se tak nerenderuje nativni rozliseni a FPS zustane pod kontrolou
renderer.setPixelRatio(1);
// CSS roztahne canvas na cele okno, backbuffer zustane pri svym max rozliseni
renderer.domElement.style.width  = '100vw';
renderer.domElement.style.height = '100vh';
const initialBuffer = computeBufferSize();
renderer.setSize(initialBuffer.width, initialBuffer.height, false);
renderer.autoClear = false;
document.body.appendChild(renderer.domElement);

// ─────────────────────────────────────────────────────────────────────────────
// BACKGROUND SCENE — sky gradient + sun (fullscreen quad)
// ─────────────────────────────────────────────────────────────────────────────
const bgScene = new THREE.Scene();
const bgCam   = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

const COF_HUE = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5].map(n => n / 12);

let smoothKeyHue = 0.75;  
let smoothMajor  = 0.5;

const bgMat = new THREE.ShaderMaterial({
  uniforms: {
    uTime:    { value: 0 },
    uAspect:  { value: window.innerWidth / window.innerHeight },
    uBeat:      { value: 0 },
    uBpm:       { value: 120.0 },
    uKeyHue:    { value: smoothKeyHue },
    uMajor:     { value: smoothMajor },
    uIntensity: { value: 1.0 },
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

// ── ROAD — central infinite highway ─────────────────────────────────────────
const ROAD_W = 6.5;
const roadGeo = new THREE.PlaneGeometry(ROAD_W, GRID_D);
roadGeo.rotateX(-Math.PI / 2); // lay it flat

const roadMat = new THREE.ShaderMaterial({
  uniforms: {
    uScroll: { value: 0 },
    uKeyHue: { value: smoothKeyHue }
  },
  vertexShader:   ROAD_VS,
  fragmentShader: ROAD_FS,
  polygonOffset: true,
  polygonOffsetFactor: -1, // nudge road draw slightly in front of terrain so it doesn't z-fight
  polygonOffsetUnits: -1
});

const roadMesh = new THREE.Mesh(roadGeo, roadMat);
// sit just above floor and centered
roadMesh.position.set(0, 0.02, GRID_NEAR_Z - GRID_D / 2);
fgScene.add(roadMesh);

// ── City mode — scrolling skyscrapers ────────────────────────────────────────

const buildingFillMat = new THREE.ShaderMaterial({
  uniforms: {
    uKeyHue: { value: 0.0 },
    uBass:   { value: 0.0 },
    uHigh:   { value: 0.0 }
  },
  vertexShader:   BUILDING_VS,
  fragmentShader: BUILDING_FS,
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

function makeBuildingPair(slotIndex) {
  const rng = seededRand(slotIndex * 12345);
  const w = 1.8 + rng() * 3.2;
  const h = 3.0 + rng() * 10.0;
  const d = 1.6 + rng() * 2.4;

  // safe zone: po klubovem testu CRT TVky mely overscan + Resolume jeste
  // obraz skaloval, takze baraky se musi drzet vic ke stredu, jinak
  // zmizi za ramem TVky.
  const xFrac = 0.16 + rng() * 0.20 + (w / GRID_W);

  const wSeg = Math.max(1, Math.round(w / 1.8));
  const hSeg = Math.max(2, Math.round(h / 1.6));
  const dSeg = Math.max(1, Math.round(d / 1.8));

  const z = CITY_Z_FAR + (slotIndex / POOL_PAIRS) * GRID_D;

  for (const side of [-1, 1]) {
    const fill = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), buildingFillMat);
    const wire = new THREE.LineSegments(makeBoxGridLines(w, h, d, wSeg, hSeg, dSeg), buildingLineMat);

    fill.visible = wire.visible = false;
    fgScene.add(fill);
    fgScene.add(wire);

    // active = scena tenhle prop chce. visible se nastavi az ve framu podle
    // toho, jestli uz prosel horizontem - aby baraky neskocily v plne
    // velikosti hned u kamery po respawnu.
    cityBuildings.push({ fill, wire, xFrac, side, h, z, active: false });
  }
}

for (let i = 0; i < POOL_PAIRS; i++) {
  makeBuildingPair(i);
}

// per-prop alpha driven by z position: fades in as a prop emerges from the
// far horizon and fades back out before it reaches the camera. Without this
// the old behaviour was "pop in" at the horizon and "pop out" near the camera.
const FADE_IN_DIST  = 3.5;
const FADE_OUT_DIST = 5.0;
function propZAlpha(z) {
  const inPart  = (z - CITY_Z_FAR) / FADE_IN_DIST;
  const outPart = (CITY_Z_NEAR - z) / FADE_OUT_DIST;
  return Math.max(0, Math.min(inPart, outPart, 1));
}

function updateCityBuildings(dt, bassLong, highLong, intensity) {
  const dz = SCROLL_SPEED * (GRID_D / (ROWS - 1)) * dt;
  // intensity skaluje amplitudu pomaleho "dychani" mesta. drive jsem zkousel
  // i ostry beat pulse, ale to vypadalo jako lag. Plynuly motion z longBass
  // je hezci, intensity jen rika "jak hluboke dychani".
  // 0.4 + intensity * 0.5 -> intensity 0 = 0.4 (puvodni), 1 = 0.9, 2 = 1.4.
  const breathGain = 0.4 + intensity * 0.5;
  for (const building of cityBuildings) {
    if (!building.active) continue;

    // scrolluju dopredu; jakmile prejedu kameru, wrap zpet na horizont.
    // zAlpha fade zony resi pop in / pop out
    building.z += dz;
    if (building.z > CITY_Z_NEAR) building.z -= (CITY_Z_NEAR - CITY_Z_FAR);

    const x = building.side * building.xFrac * (GRID_W / 2);

    // levy side reaguje na bass, pravy na highs. longBass/longHigh je pomala
    // EMA (~0.5s), takze cele mesto "dycha" plynule misto trhanyho skakani.
    const sideFreq   = building.side < 0 ? bassLong : highLong;
    const musicScale = 1.0 + sideFreq * breathGain;
    const yScale     = sceneAlpha * propZAlpha(building.z) * musicScale;
    const centerY    = (building.h * yScale) / 2;

    building.fill.position.set(x, centerY, building.z);
    building.wire.position.set(x, centerY, building.z);
    // Math.max drzi scale lehce nad nulou, jinak Three.js stveka pri 0
    building.fill.scale.y = Math.max(yScale, 0.0001);
    building.wire.scale.y = Math.max(yScale, 0.0001);
    building.fill.visible = true;
    building.wire.visible = true;
  }
}

// ── PALMS — tapered polygon trunk + drooping fronds ───────────────────────
// This is the palm style from the original v0.7: each tree is a 5-sided
// polygon tube for the trunk (tapered + slight lean and bend so it doesn't
// look like a stiff pole), and the crown is a handful of wide triangle
// strip fronds that droop on a parabolic curve like real leaves would.
// Every palm gets its own seeded randomness so the pool looks varied.
// Both a dark fill and a green wire overlay are drawn together, matching
// the wireframe aesthetic of the rest of the scene.

// unlit near-black fill so the trunk reads as a hard silhouette without
// paying for Phong lighting — which also had a habit of crashing the
// AMD Renoir GPU driver under Brave when the shader ended up with odd
// lighting input. The wireframe overlay gives the 3D shape anyway.
const palmFillMat = new THREE.MeshBasicMaterial({
  color: 0x020108,
  side: THREE.DoubleSide,
  polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
});
// each palm builds its OWN LineBasicMaterial later, so we can give every
// tree a slightly different hue and brighten them on beats independently

// Builds the fill + wire geometry for one palm, using the passed-in rng so
// every slot ends up with a slightly different trunk and frond layout.
function makePalmGeometry(rng) {
  const fillVerts   = [];
  const fillIndices = [];
  const wireVerts   = [];
  const wireSeg = (ax, ay, az, bx, by, bz) =>
    wireVerts.push(ax, ay, az, bx, by, bz);

  // kept smaller than before so a shrinking palm doesn't still block the
  // camera when it's mid-sink, and so the fronds don't reach into the road
  const trunkH   = 3.0 + rng() * 2.0;       // overall palm height
  const lean     = (rng() - 0.5) * 0.4;     // small sideways lean of the crown
  const bendZ    = (rng() - 0.5) * 0.3;     // small depth bend for variety
  const TRUNK_SEGS  = 10;
  const TRUNK_SIDES = 5;
  const trunkBaseR  = 0.1 + rng() * 0.06;

  // Trunk centerline: quadratic so the palm bends more near the top than
  // the base, which is how real palms lean against the wind
  const centerline = [];
  for (let i = 0; i <= TRUNK_SEGS; i++) {
    const t = i / TRUNK_SEGS;
    centerline.push({ x: t * t * lean, y: t * trunkH, z: t * t * bendZ });
  }

  // Trunk fill: tapered 5-sided tube, radius shrinks toward the top
  const trunkFillBase = fillVerts.length / 3;
  for (let i = 0; i <= TRUNK_SEGS; i++) {
    const p = centerline[i];
    const r = trunkBaseR * (1 - (i / TRUNK_SEGS) * 0.4);
    for (let s = 0; s < TRUNK_SIDES; s++) {
      const angle = (s / TRUNK_SIDES) * Math.PI * 2;
      fillVerts.push(
        p.x + Math.cos(angle) * r,
        p.y,
        p.z + Math.sin(angle) * r,
      );
    }
    if (i > 0) {
      const ringBelow = trunkFillBase + (i - 1) * TRUNK_SIDES;
      const ringAbove = trunkFillBase + i * TRUNK_SIDES;
      for (let s = 0; s < TRUNK_SIDES; s++) {
        const sNext = (s + 1) % TRUNK_SIDES;
        fillIndices.push(
          ringBelow + s, ringBelow + sNext, ringAbove + s,
          ringBelow + sNext, ringAbove + sNext, ringAbove + s,
        );
      }
    }
  }

  // Trunk wire: vertical edges all the way up + horizontal rings every
  // other segment, which gives the trunk that "wireframe palm" look
  for (let s = 0; s < TRUNK_SIDES; s++) {
    const angle = (s / TRUNK_SIDES) * Math.PI * 2;
    for (let i = 0; i < TRUNK_SEGS; i++) {
      const rBelow = trunkBaseR * (1 - (i / TRUNK_SEGS) * 0.4);
      const rAbove = trunkBaseR * (1 - ((i + 1) / TRUNK_SEGS) * 0.4);
      wireSeg(
        centerline[i].x + Math.cos(angle) * rBelow,
        centerline[i].y,
        centerline[i].z + Math.sin(angle) * rBelow,
        centerline[i + 1].x + Math.cos(angle) * rAbove,
        centerline[i + 1].y,
        centerline[i + 1].z + Math.sin(angle) * rAbove,
      );
    }
  }
  for (let i = 0; i <= TRUNK_SEGS; i += 2) {
    const p = centerline[i];
    const r = trunkBaseR * (1 - (i / TRUNK_SEGS) * 0.4);
    for (let s = 0; s < TRUNK_SIDES; s++) {
      const a0 = (s / TRUNK_SIDES) * Math.PI * 2;
      const a1 = ((s + 1) / TRUNK_SIDES) * Math.PI * 2;
      wireSeg(
        p.x + Math.cos(a0) * r, p.y, p.z + Math.sin(a0) * r,
        p.x + Math.cos(a1) * r, p.y, p.z + Math.sin(a1) * r,
      );
    }
  }

  // Fronds: wide leaf strips radiating from the crown. Each frond points
  // in a direction around the trunk and droops on a parabolic curve so
  // the tip bows down, matching the "palm with heavy leaves" silhouette.
  const crownX  = lean, crownZ = bendZ;
  const numFronds = 6 + Math.floor(rng() * 3);
  const frondLen  = 1.8 + rng() * 1.0;      // shorter so fronds don't stretch into the road
  const frondW    = 0.35 + rng() * 0.25;
  const FROND_SEGS = 8;

  for (let f = 0; f < numFronds; f++) {
    const angle = (f / numFronds) * Math.PI * 2 + rng() * 0.3;
    const droop = 2.0 + rng() * 1.5;
    const dirX  = Math.cos(angle), dirZ = Math.sin(angle);
    const perpX = -dirZ, perpZ = dirX;  // sideways direction for leaf width
    const frondBase = fillVerts.length / 3;

    // Leaf fill: two vertices (left and right edge) per segment, sewn into
    // a strip of triangles
    for (let i = 0; i <= FROND_SEGS; i++) {
      const t   = i / FROND_SEGS;
      const r   = t * frondLen;
      const dy  = 0.5 * t - droop * t * t;         // parabolic droop
      const cx  = crownX + dirX * r;
      const cy  = trunkH + dy;
      const cz  = crownZ + dirZ * r;
      const w   = frondW * (1 - t * 0.9);          // taper toward the tip

      fillVerts.push(cx + perpX * w, cy, cz + perpZ * w);
      fillVerts.push(cx - perpX * w, cy, cz - perpZ * w);

      if (i > 0) {
        const prev = frondBase + (i - 1) * 2;
        const curr = frondBase + i * 2;
        fillIndices.push(
          prev, prev + 1, curr,
          prev + 1, curr + 1, curr,
        );
      }
    }

    // Leaf wire: center spine + both edges + cross-ribs every other segment
    for (let i = 0; i < FROND_SEGS; i++) {
      const t0 = i / FROND_SEGS, t1 = (i + 1) / FROND_SEGS;
      const r0 = t0 * frondLen, r1 = t1 * frondLen;
      const dy0 = 0.5 * t0 - droop * t0 * t0;
      const dy1 = 0.5 * t1 - droop * t1 * t1;
      const w0  = frondW * (1 - t0 * 0.9);
      const w1  = frondW * (1 - t1 * 0.9);
      const cx0 = crownX + dirX * r0, cy0 = trunkH + dy0, cz0 = crownZ + dirZ * r0;
      const cx1 = crownX + dirX * r1, cy1 = trunkH + dy1, cz1 = crownZ + dirZ * r1;

      wireSeg(cx0, cy0, cz0, cx1, cy1, cz1);
      wireSeg(cx0 + perpX * w0, cy0, cz0 + perpZ * w0,
              cx1 + perpX * w1, cy1, cz1 + perpZ * w1);
      wireSeg(cx0 - perpX * w0, cy0, cz0 - perpZ * w0,
              cx1 - perpX * w1, cy1, cz1 - perpZ * w1);
    }
    for (let i = 0; i <= FROND_SEGS; i += 2) {
      const t   = i / FROND_SEGS;
      const r   = t * frondLen;
      const dy  = 0.5 * t - droop * t * t;
      const cx  = crownX + dirX * r;
      const cy  = trunkH + dy;
      const cz  = crownZ + dirZ * r;
      const w   = frondW * (1 - t * 0.9);
      wireSeg(cx + perpX * w, cy, cz + perpZ * w,
              cx - perpX * w, cy, cz - perpZ * w);
    }
  }

  const fillGeo = new THREE.BufferGeometry();
  fillGeo.setAttribute('position', new THREE.Float32BufferAttribute(fillVerts, 3));
  fillGeo.setIndex(fillIndices);
  // no computeVertexNormals — MeshBasicMaterial doesn't need them

  const wireGeo = new THREE.BufferGeometry();
  wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wireVerts, 3));

  return { fillGeo, wireGeo };
}

const POOL_PALMS = 6;   // per side, so 12 palms total — fewer than before so the row isn't crowded
const palms = [];

// window of sceneAlpha each palm has to grow in. with STAGGER_MAX=0.5 a palm
// whose staggerDelay is 0 grows during alpha 0..0.5, while a palm with
// staggerDelay 0.5 grows during alpha 0.5..1 — so they don't all pop at once.
const PALM_STAGGER_MAX = 0.5;

// synthwave palette — kazda palma si vybere jednu barvu. range je siroky
// (zelena → ruzova) tak aby byla rada vizualne pestra, ale vsechny hues
// jsou v synthwave stylu, ne napr. hnede nebo zlute
const PALM_HUES = [
  0.33,   // zelena
  0.48,   // tyrkysova / cyan
  0.72,   // modro-fialova
  0.82,   // fialova / violet
  0.90,   // magenta
  0.96,   // hot pink
];

for (let slot = 0; slot < POOL_PALMS; slot++) {
  for (const side of [-1, 1]) {
    // different seed per slot+side so no two palms look identical
    const rng = seededRand(slot * 777 + (side < 0 ? 100 : 600));
    const { fillGeo, wireGeo } = makePalmGeometry(rng);
    // safe zone: posunute vic ke stredu (puvodne 0.35-0.50, ted 0.28-0.41)
    // po klubovem testu, kde nam palmy mizely za krajem CRT TVek pres
    // overscan + Resolume scaling. road half-width je 3.25 a fronds sahaji
    // ~2.8 dovnitr, takze pri 0.28 je innermost frond jeste az 0.28*23-2.8
    // = ~3.6 od stredu, takze cestu jeste neprekryje.
    const xFrac = 0.28 + rng() * 0.13;
    // per-palm growth offset used in updatePalms — random so palms come in
    // and sink out in a scattered order, not in a neat slot sequence
    const staggerDelay = rng() * PALM_STAGGER_MAX;
    // own material + its own hue/phase so every palm looks and moves a bit
    // differently. hue is picked from the synthwave palette above.
    const hueBase    = PALM_HUES[Math.floor(rng() * PALM_HUES.length)];
    const swayPhase  = rng() * Math.PI * 2;
    const wireMat = new THREE.LineBasicMaterial({
      color: new THREE.Color().setHSL(hueBase, 0.85, 0.35),
    });

    const fill = new THREE.Mesh(fillGeo, palmFillMat);
    const wire = new THREE.LineSegments(wireGeo, wireMat);
    fill.visible = wire.visible = false;
    fgScene.add(fill);
    fgScene.add(wire);

    const z = CITY_Z_FAR + (slot / POOL_PALMS) * GRID_D;
    palms.push({ fill, wire, wireMat, xFrac, staggerDelay, hueBase, swayPhase, side, z, active: false });
  }
}

function updatePalms(dt, time, intensity) {
  const dz = SCROLL_SPEED * (GRID_D / (ROWS - 1)) * dt;
  // width of the sub-window a single palm grows in, once its delay kicks in
  const palmWindow = 1 - PALM_STAGGER_MAX;
  // sway = highs (cinely / hi-haty = "vitr"), bassPulse = bass (kop do hrudi).
  // intensity skaluje obe amplitudy. Pouzivam pomale longBass/longHigh
  // (~0.5s EMA) misto smoothBass/smoothHigh - palmy jsou dekorace, FFT
  // jitter z rychle EMA delal "enderman" trhave skakani.
  const swayAmp = 0.05 + longHigh * 0.25 * intensity;
  const bassPulse = 1.0 + longBass * 0.25 * intensity;
  // jas pulzuje s beatem. sytost je vazana na major/minor (dur=zive, moll=
  // pastelove). hue rotuje s detekovanou tonalitou - kazda palma drzi svuj
  // hueBase offset, takze palmy nejsou nikdy vsechny stejne barvy, jen se
  // spolecne posunou kdyz hudba prejde do jine tonality.
  const baseL = 0.28 + smoothBeat * 0.28;
  const saturation = 0.5 + smoothMajor * 0.4;
  for (const p of palms) {
    if (!p.active) continue;

    p.z += dz;
    if (p.z > CITY_Z_NEAR) p.z -= (CITY_Z_NEAR - CITY_Z_FAR);

    const x = p.side * p.xFrac * (GRID_W / 2);
    const zAlpha = propZAlpha(p.z);
    // localAlpha = staggered version of sceneAlpha so each palm has its
    // own fade window inside the scene transition. same formula works for
    // grow and sink: at sceneAlpha=1 every palm reaches 1, at sceneAlpha=0
    // every palm reaches 0, but the crossover happens at a per-palm time.
    const localAlpha = Math.max(0, Math.min(1,
      (sceneAlpha - p.staggerDelay) / palmWindow
    ));
    // keep it a hair above zero so Three.js doesn't throw on 0-scale Y
    const yScale = Math.max(localAlpha * zAlpha * bassPulse, 0.0001);
    // sway: simple sine wave per palm, phase-offset so each one leans at a
    // different time. period ~4.5 sec for a lazy "breeze" feel.
    const sway = Math.sin(time * 1.4 + p.swayPhase) * swayAmp;

    p.fill.position.set(x, 0, p.z);
    p.wire.position.set(x, 0, p.z);
    p.fill.scale.set(1, yScale, 1);
    p.wire.scale.set(1, yScale, 1);
    p.fill.rotation.z = sway;
    p.wire.rotation.z = sway;
    const hue = (p.hueBase + smoothKeyHue) % 1.0;
    p.wireMat.color.setHSL(hue, saturation, baseL);
    p.fill.visible = true;
    p.wire.visible = true;
  }
}

// ── SCENERY AUTO-CYCLE with grow-from-ground transitions ──────────────────
// Cycle through mountains → city → palms. Each mode holds for SCENE_HOLD sec,
// then does a two-phase transition: FADE_OUT (current scene shrinks to flat),
// then FADE_IN (next scene grows up from flat all at once). The shared
// sceneAlpha value [0..1] is what actually drives the shrinking/growing —
// terrain height and prop y-scale are both multiplied by it.
// Props are placed statically across the visible range on scene start and
// don't scroll, so no more "one by one" pop-ins from the horizon.
const SCENERY_MODES  = ['mountains', 'city', 'palms'];
const SCENE_HOLD_SEC = 18;
const FADE_OUT_SEC   = 2.0;
const FADE_IN_SEC    = 1.8;

let sceneryIndex = 0;
let currentMode  = 'mountains';
// start with 'in' + alpha 0 so the very first mountains also grow from
// the ground when the app loads instead of showing full-height from frame 1
let sceneryPhase = 'in';    // 'hold' | 'out' | 'in'
let phaseTimer   = 0;
let sceneAlpha   = 0;        // multiplier applied to terrain height and prop y-scale
let terrainScale = 0;        // currentMode==='mountains' ? sceneAlpha : 0

// active state used by readFFT: we keep filling heightBuf with real FFT
// while the current scene is mountains (even during its fade-out), and
// switch to zeros only once we've left mountain mode.
let terrainActive = true;

// place one pair per slot, evenly across the fully-visible depth, so the
// entire scene appears at once when it starts growing. props placed inside
// the fade zones would be partially invisible at scene start which looks bad.
function spreadPropsInView(props) {
  const pairs  = props.length / 2;
  const startZ = CITY_Z_FAR + FADE_IN_DIST;
  const endZ   = CITY_Z_NEAR - FADE_OUT_DIST;
  const range  = endZ - startZ;
  for (let i = 0; i < props.length; i++) {
    const slot      = Math.floor(i / 2);
    const depthFrac = slot / Math.max(1, pairs - 1);
    props[i].z = startZ + depthFrac * range;
  }
}

function applyScenery(mode) {
  currentMode   = mode;
  terrainActive = (mode === 'mountains');

  const showCity  = mode === 'city';
  const showPalms = mode === 'palms';

  if (showCity) {
    spreadPropsInView(cityBuildings);
    for (const b of cityBuildings) b.active = true;
  } else {
    for (const b of cityBuildings) {
      b.active = false;
      b.fill.visible = false;
      b.wire.visible = false;
    }
  }

  if (showPalms) {
    spreadPropsInView(palms);
    for (const p of palms) p.active = true;
  } else {
    for (const p of palms) {
      p.active = false;
      p.fill.visible = false;
      p.wire.visible = false;
    }
  }
}

applyScenery(SCENERY_MODES[0]);

const terrainGeo = new THREE.BufferGeometry();
terrainGeo.setAttribute('position', posAttr);
terrainGeo.setAttribute('color',    new THREE.BufferAttribute(colors, 3));
terrainGeo.setIndex(lineIndices);
fgScene.add(new THREE.LineSegments(
  terrainGeo,
  new THREE.LineBasicMaterial({ vertexColors: true })
));

function updateGeometry(alpha) {
  // intensity slider scaluje vysku hor (mountain mode). default 1.0 kdyby
  // parent nesdilel sharedParams (pri standalone load).
  const intensity = (window.parent && window.parent.sharedParams)
    ? window.parent.sharedParams.intensity : 1.0;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i   = r * COLS + c;
      const i3  = i * 3;
      const zFrac = r / (ROWS - 1);

      const h0  = heightBuf[i];
      const h1  = r < ROWS - 1 ? heightBuf[(r + 1) * COLS + c] : h0;
      const h   = (h0 + (h1 - h0) * alpha) * valleyMask[c];

      positions[i3]     = (c / (COLS - 1) - 0.5) * GRID_W;
      // terrainScale is 0 in non-mountain modes and ramps 0→1 / 1→0 during
      // mountain scene transitions, so mountains literally grow out of the
      // ground and sink back when the scene ends. intensity navic globalne
      // skaluje vysku - low slider = ploche hory, high slider = vyssi.
      positions[i3 + 1] = h * MAX_HEIGHT * terrainScale * intensity;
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

// this module runs inside an iframe; the audio pipeline is already running
// in the parent page (v1.0/app.js). We share the AudioAnalyzer instance via
// window.parent.* — works because the iframe is same-origin.
const analyzer   = window.parent.sharedAudio;
let audioStarted = !!analyzer;
if (analyzer) {
  // onBeat triggne smoothBeat (rychly, slunce a silnice flashnou). decay
  // dela animate() loop.
  analyzer.onBeat = () => { smoothBeat = 1; };
}

function readFFT() {
  // terrain only reads FFT in mountains mode; city / palms / fade keep it flat
  if (!audioStarted || !terrainActive) {
    for (let c = 0; c < COLS; c++) {
      currentRow[c] = audioStarted ? 0 : 0.15;
    }
    return;
  }
  const raw = analyzer.getFFT();
  if (!raw) return;

  // sensitivity slider taky boostuje hory (jsou to FFT biny, takze nahuleny
  // sens fakt udela hory vetsi). default 1.0, fallback kdyz parent nesdili.
  const sens = (window.parent && window.parent.sharedParams)
    ? window.parent.sharedParams.sensitivity : 1.0;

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

    val *= freqBoost * edgeBoost * globalBoost * sens;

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

// pomale envelopy ciste pro baraky - aby mesto dychalo a neflikovalo.
// rychly smoothBeat predtim na barakach vypadal spis jako lag.
let longBass  = 0;
let longHigh  = 0;

let scrollPos  = 0;
let roadScroll = 0;   // road scroll offset, sent to the road shader
let prevTime   = performance.now();

function animate() {
  requestAnimationFrame(animate);

  const now   = performance.now();
  const dt    = Math.min((now - prevTime) / 1000, 0.05); 
  prevTime    = now;

  // gradual terrain decay whenever we're not in mountains mode. runs before
  // readFFT so fresh samples don't get decayed on the same frame they land.
  if (!terrainActive) {
    const decay = Math.exp(-2.5 * dt);
    for (let i = 0; i < heightBuf.length; i++) heightBuf[i] *= decay;
  }

  readFFT();

  const dz = SCROLL_SPEED * (GRID_D / (ROWS - 1)) * dt;
  scrollPos += SCROLL_SPEED * dt;
  roadScroll += dz; // match road scroll speed to terrain scroll

  while (scrollPos >= 1) {
    scrollTerrain();   
    scrollPos -= 1;
  }

  updateGeometry(scrollPos);

  // slider params from parent app.js; fallback defaults if parent gave us nothing
  const params = (window.parent && window.parent.sharedParams) || { sensitivity: 1, responsiveness: 0.25, intensity: 1 };

  const f        = audioStarted ? analyzer.getFeatures() : null;
  // sensitivity multiplies raw bass/high BEFORE the EMA, so quiet music can be
  // boosted from the UI without touching any of the shader magic numbers.
  // clamp at 2.0 so sens > 1.0 still has room to push (used to clamp at 1.0
  // which made the slider basically dead above 1.0).
  const bassNorm = f ? Math.min(f.bass / 255 * params.sensitivity, 2.0) : 0;
  const highNorm = f ? Math.min(f.high / 255 * params.sensitivity, 2.0) : 0;

  if (audioStarted && f) {
    // responsiveness ide primo na alpha EMA. clamp aby slider 0 neznamenal
    // zamrznuto a slider 1 cisty FFT noise. higher = snappier.
    const smoothAlpha = Math.max(0.02, Math.min(0.95, params.responsiveness));
    // beat decay scaluje s responsiveness, ale floor 0.02 aby se beaty
    // pri nizke responsiveness nenakupili na konstantni 1. Low slider =
    // beat se rozmaze (drzi dele), high slider = ostry kop a rychlej decay.
    const beatDecay = Math.max(0.02, params.responsiveness * 0.3);
    smoothBeat += (0 - smoothBeat) * beatDecay;
    smoothBass += (bassNorm - smoothBass) * smoothAlpha;
    smoothHigh += (highNorm - smoothHigh) * smoothAlpha;

    // long envelopes (~0.5s casova konstanta) jen pro baraky, at mesto
    // pomalu dycha a slunce/silnice porad flashnou na rychly beat
    longBass += (bassNorm - longBass) * 0.04;
    longHigh += (highNorm - longHigh) * 0.04;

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

    // building outlines drzi konstantni jas - drive pulzovaly s intensity,
    // ale to splyvalo s pulzujicim slunce. Ted intensity skace s beatem na
    // vysce baraku (viz updateCityBuildings), ne na barvach linek.
    buildingLineMat.color.setHSL(smoothKeyHue, 1.0, 0.4);

    sunLight.intensity = 1.2 + smoothBeat * 0.8 * params.intensity;
  }

  // push scroll offset and key-color into the road shader
  roadMat.uniforms.uScroll.value = roadScroll;
  roadMat.uniforms.uKeyHue.value = smoothKeyHue;

  // scenery phase machine: three phases drive sceneAlpha between 0 and 1.
  //   'hold' — scene full strength, count down to next transition
  //   'out'  — current scene shrinks (sceneAlpha 1 → 0), then we swap mode
  //   'in'   — new scene grows out of the ground (sceneAlpha 0 → 1)
  // user muze pres dropdown vybrat konkretni scenu (mountains/city/palms)
  // misto auto cyklu. Pokud zvoli necosi jineho nez aktualni, transition spusti
  // hned bez ohledu na timer.
  const sceneryOverride = (params.scenery && params.scenery !== 'auto') ? params.scenery : null;
  phaseTimer += dt;
  if (sceneryPhase === 'hold') {
    sceneAlpha = 1;
    if (sceneryOverride && sceneryOverride !== currentMode) {
      sceneryPhase = 'out';
      phaseTimer = 0;
    } else if (!sceneryOverride && phaseTimer >= SCENE_HOLD_SEC) {
      sceneryPhase = 'out';
      phaseTimer = 0;
    }
  } else if (sceneryPhase === 'out') {
    const tOut = Math.min(phaseTimer / FADE_OUT_SEC, 1);
    sceneAlpha = 1 - tOut;
    if (tOut >= 1) {
      // current scene fully flat — swap to next mode, then start growing.
      // user override vyhrava nad auto cyklem.
      if (sceneryOverride) {
        sceneryIndex = SCENERY_MODES.indexOf(sceneryOverride);
        applyScenery(sceneryOverride);
      } else {
        sceneryIndex = (sceneryIndex + 1) % SCENERY_MODES.length;
        applyScenery(SCENERY_MODES[sceneryIndex]);
      }
      sceneryPhase = 'in';
      phaseTimer = 0;
      sceneAlpha = 0;
    }
  } else {
    const tIn = Math.min(phaseTimer / FADE_IN_SEC, 1);
    sceneAlpha = tIn;
    if (tIn >= 1) {
      sceneryPhase = 'hold';
      phaseTimer = 0;
    }
  }

  // terrain only uses sceneAlpha while mountains mode is active — other
  // modes keep terrainScale at 0 so the ground stays flat underneath them
  terrainScale = (currentMode === 'mountains') ? sceneAlpha : 0;

  // props scroll continuously — per-prop zAlpha handles the grow/shrink as
  // each one enters from the horizon and leaves at the camera side, while
  // sceneAlpha handles the scenery-wide transitions on top of that
  updateCityBuildings(dt, longBass, longHigh, params.intensity);
  updatePalms(dt, now / 1000, params.intensity);

  bgMat.uniforms.uTime.value  += dt;
  // smoothBeat samotny - intensity uz ovlivnuje sluncni zaklad cele velikosti
  // skrz uIntensity, takze tady uBeat nebudu jeste nasobit (jinak by velke
  // intensity zdvojnasobilo efekt na stejne uniform).
  bgMat.uniforms.uBeat.value      = smoothBeat;
  bgMat.uniforms.uIntensity.value = params.intensity;

  renderer.clear();
  renderer.render(bgScene, bgCam);
  renderer.clearDepth();
  renderer.render(fgScene, fgCam);
}

// Debug HUD used to live in the standalone v0.7 — now it's drawn by the parent
// (v1.0/app.js) which reads features directly from window.parent.sharedAudio.
// So this module doesn't render its own HUD anymore.

for (let i = 0; i < COLS * ROWS; i++) {
  heightBuf[i] = 0.15;
}

updateGeometry(0);  
animate();

const BASE_ASPECT = 16 / 9;
const BASE_GRID_W = 46;

window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  // setSize(..., false) nesaha na CSS, jen meni drawingbuffer — CSS je
  // stale 100vw/100vh ze setupu vys, takze canvas vyplnuje cele okno
  const buffer = computeBufferSize();
  renderer.setSize(buffer.width, buffer.height, false);

  const aspect = w / h;
  bgMat.uniforms.uAspect.value = aspect;
  fgCam.aspect = aspect;
  fgCam.fov = 55;
  fgCam.updateProjectionMatrix();

  GRID_W = BASE_GRID_W * (aspect / BASE_ASPECT);
  updateGeometry(scrollPos);
});

window.dispatchEvent(new Event('resize'));

})().catch((err) => {
  console.error('retro module failed to start:', err);
  // bubble up to parent so user sees the WebGL/AMD-decode hint overlay
  if (window.parent && typeof window.parent.showLoadError === 'function') {
    window.parent.showLoadError(err && err.message ? err.message : String(err));
  }
});