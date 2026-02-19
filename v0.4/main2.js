import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.150.1/build/three.module.js';

let audioContext, analyser, dataArray, isAudioRunning = false;
let smoothCentroid = 0.5; // Vyhlazená hodnota pro barvy

// --- 1. SETUP SCÉNY ---
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setClearColor(0x000000);
document.body.appendChild(renderer.domElement);

const geometry = new THREE.CylinderGeometry(50, 50, 1000, 64, 128, true);
geometry.rotateX(Math.PI / 2);

// --- 2. HARMONICKÝ SHADER ---
const material = new THREE.ShaderMaterial({
  uniforms: { 
    uTime: { value: 0 }, 
    uBass: { value: 0 },
    uHue: { value: 0.5 } // Nová uniforma pro barvu na základě harmonie
  },
  vertexShader: `
    uniform float uTime;
    uniform float uBass;
    varying float vNoise;
    varying vec3 vNormal;
    varying vec3 vViewPosition;

    // Simplex Noise 3D
    vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
    vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
    vec4 permute(vec4 x) { return mod289(((x*34.0)+1.0)*x); }
    vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
    float snoise(vec3 v) {
      const vec2 C = vec2(1.0/6.0, 1.0/3.0);
      const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
      vec3 i = floor(v + dot(v, C.yyy));
      vec3 x0 = v - i + dot(i, C.xxx);
      vec3 g = step(x0.yzx, x0.xyz);
      vec3 l = 1.0 - g;
      vec3 i1 = min(g.xyz, l.zxy);
      vec3 i2 = max(g.xyz, l.zxy);
      vec3 x1 = x0 - i1 + C.xxx;
      vec3 x2 = x0 - i2 + C.yyy;
      vec3 x3 = x0 - D.yyy;
      i = mod289(i);
      vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
      float n_ = 0.142857142857;
      vec3 ns = n_ * D.wyz - D.xzx;
      vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
      vec4 x_ = floor(j * ns.z);
      vec4 y_ = floor(j - 7.0 * x_);
      vec4 x = x_ * ns.x + ns.yyyy;
      vec4 y = y_ * ns.x + ns.yyyy;
      vec4 h = 1.0 - abs(x) - abs(y);
      vec4 b0 = vec4(x.xy, y.xy);
      vec4 b1 = vec4(x.zw, y.zw);
      vec4 s0 = floor(b0)*2.0 + 1.0;
      vec4 s1 = floor(b1)*2.0 + 1.0;
      vec4 sh = -step(h, vec4(0.0));
      vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
      vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
      vec3 p0 = vec3(a0.xy, h.x);
      vec3 p1 = vec3(a0.zw, h.y);
      vec3 p2 = vec3(a1.xy, h.z);
      vec3 p3 = vec3(a1.zw, h.w);
      vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2, p2), dot(p3,p3)));
      p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
      vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
      m = m * m;
      return 42.0 * dot(m * m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
    }

    void main() {
      vec3 pos = position;
      float noise = snoise(vec3(pos.x * 0.02, pos.y * 0.02, pos.z * 0.01 + uTime * 0.2));
      vNoise = noise;
      pos += normal * noise * (10.0 + uBass * 30.0);
      vNormal = normalize(normalMatrix * normal);
      vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
      vViewPosition = -mvPosition.xyz;
      gl_Position = projectionMatrix * mvPosition;
    }
  `,
  fragmentShader: `
    uniform float uTime;
    uniform float uBass;
    uniform float uHue;
    varying float vNoise;
    varying vec3 vNormal;
    varying vec3 vViewPosition;

    // Pomocná funkce pro převod HSL na RGB
    vec3 hsl2rgb(vec3 c) {
        vec3 rgb = clamp(abs(mod(c.x*6.0+vec3(0.0,4.0,2.0),6.0)-3.0)-1.0, 0.0, 1.0);
        return c.z + c.y * (rgb-0.5)*(1.0-abs(2.0*c.z-1.0));
    }

    void main() {
      // Základní barva vychází z uniformy uHue (změna harmonie)
      // vNoise mírně posouvá odstín pro trippy efekt
      float h = uHue + (vNoise * 0.1);
      vec3 baseColor = hsl2rgb(vec4(h, 0.8, 0.5, 1.0).rgb);

      // FRESNEL (Záře na hranách)
      vec3 normal = normalize(vNormal);
      vec3 viewDir = normalize(vViewPosition);
      float fresnel = pow(1.0 - dot(normal, viewDir), 3.0);

      // KONTROLA JASU (Clamp proti bílé)
      float glow = clamp(fresnel * (1.0 + uBass * 2.5), 0.0, 1.3);
      
      vec3 finalColor = baseColor * glow;
      
      // Mlha
      float depth = gl_FragCoord.z / gl_FragCoord.w;
      float fog = smoothstep(600.0, 200.0, depth);

      gl_FragColor = vec4(clamp(finalColor * fog, 0.0, 1.0), 1.0);
    }
  `,
  transparent: true,
  side: THREE.DoubleSide
});

const tunnel = new THREE.Mesh(geometry, material);
scene.add(tunnel);
camera.position.z = 80;

// --- 3. AUDIO ENGINE (S výpočtem těžiště) ---
async function startAudio() {
  try {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === 'suspended') await audioContext.resume();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const source = audioContext.createMediaStreamSource(stream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    dataArray = new Uint8Array(analyser.frequencyBinCount);
    source.connect(analyser);
    isAudioRunning = true;
    document.getElementById('startBtn').style.display = 'none';
  } catch (err) { console.error(err); }
}

// --- 4. ANIMACE ---
function animate() {
  requestAnimationFrame(animate);
  const time = performance.now() * 0.001;
  tunnel.material.uniforms.uTime.value = time;
  
  if (isAudioRunning) {
    analyser.getByteFrequencyData(dataArray);
    
    // Basy
    let bass = dataArray[0] / 255.0;
    tunnel.material.uniforms.uBass.value = bass;

    // VÝPOČET HARMONIE (Spectral Centroid)
    let totalEnergy = 0;
    let weightedSum = 0;
    for (let i = 0; i < dataArray.length; i++) {
        totalEnergy += dataArray[i];
        weightedSum += i * dataArray[i];
    }
    // Normalizované těžiště (0.0 až 1.0)
    let currentCentroid = totalEnergy > 0 ? (weightedSum / totalEnergy) / (dataArray.length / 4) : 0.5;
    
    // Vyhlazení přechodu barev (Lerp)
    smoothCentroid += (currentCentroid - smoothCentroid) * 0.05;
    tunnel.material.uniforms.uHue.value = smoothCentroid % 1.0;
  }
  
  tunnel.rotation.z = time * 0.03;
  renderer.render(scene, camera);
}

animate();
document.getElementById('startBtn').addEventListener('click', startAudio);

window.addEventListener('resize', () => {
    // Aktualizace kamery
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();

    // Aktualizace rendereru na novou velikost okna
    renderer.setSize(window.innerWidth, window.innerHeight);
    
    // Pro jistotu vyvoláme překreslení, aby nezůstaly černé okraje
    renderer.render(scene, camera);
});