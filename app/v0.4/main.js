import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.150.1/build/three.module.js';

let audioContext, analyser, dataArray, prevSpectrum = [], isAudioRunning = false;
let flux = 0, centroid = 0, smoothIntensity = 0;

// --- 1. SETUP RENDERERU ---
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.autoClearColor = false; 
document.body.appendChild(renderer.domElement);

const fadeScene = new THREE.Scene();
const fadeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const fadeMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.2 })
);
fadeScene.add(fadeMesh);

// --- 2. ČÁSTICE ---
const particleCount = 18000;
const geometry = new THREE.BufferGeometry();
const positions = new Float32Array(particleCount * 3);
const speeds = new Float32Array(particleCount); 

for (let i = 0; i < particleCount; i++) {
    let angle = Math.random() * Math.PI * 2;
    let radius = 0.5 + Math.random() * 5.0;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = Math.sin(angle) * radius;
    positions[i * 3 + 2] = (Math.random() - 0.5) * 50;
    speeds[i] = 0.3 + Math.random() * 1.2; // Snížený rozptyl rychlostí
}

geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
const material = new THREE.PointsMaterial({
    size: 0.03,
    transparent: true,
    opacity: 0.7,
    blending: THREE.AdditiveBlending,
    color: 0x00ffff
});

const points = new THREE.Points(geometry, material);
scene.add(points);
camera.position.z = 12;

// --- 3. AUDIO ANALÝZA ---
async function startAudio() {
  try {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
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
  
  if (isAudioRunning) {
    analyser.getByteFrequencyData(dataArray);
    
    flux = 0;
    let centroidSum = 0, energySum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      if (prevSpectrum[i]) {
        let diff = dataArray[i] - prevSpectrum[i];
        if (diff > 0) flux += diff;
      }
      centroidSum += i * dataArray[i];
      energySum += dataArray[i];
    }
    prevSpectrum = new Uint8Array(dataArray);
    centroid = energySum > 0 ? centroidSum / energySum : 0;
    
    let bass = dataArray[0] / 255.0;
    
    // VÝPOČET INTENSITY (Tady se láme chleba mezi žánry)
    // flux * 0.000015 zachytí "špičky" v DnB
    let targetIntensity = (bass * 0.1) + (flux * 0.000015);
    // Vyhlazení, aby to neskákalo zběsile (Lerp)
    smoothIntensity += (targetIntensity - smoothIntensity) * 0.1;

    let hue = mapRange(centroid, 0, 100, 0.4, 0.95); 
    points.material.color.setHSL(hue % 1.0, 0.7, 0.5);
  }

  const posArray = geometry.attributes.position.array;
  for (let i = 0; i < particleCount; i++) {
    // 0.02 je nová, pomalejší základní rychlost
    let pSpeed = speeds[i] * (0.02 + smoothIntensity);
    posArray[i * 3 + 2] += pSpeed; 
    if (posArray[i * 3 + 2] > 10) posArray[i * 3 + 2] = -40;
  }
  geometry.attributes.position.needsUpdate = true;
  
  // Rotace je teď mnohem klidnější
  points.rotation.z += 0.002 + (smoothIntensity * 0.05);

  renderer.render(fadeScene, fadeCamera);
  renderer.render(scene, camera);
}

function mapRange(value, inMin, inMax, outMin, outMax) {
  return (value - inMin) * (outMax - outMin) / (inMax - inMin) + outMin;
}

animate();
document.getElementById('startBtn').addEventListener('click', startAudio);