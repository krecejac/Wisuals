import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

// Rozlišení FBO: 707x707 = ~500,000 částic
const WIDTH = 2000; 
const NUM_PARTICLES = WIDTH * WIDTH;

let scene, camera, renderer, composer;
let gpuCompute, velocityVariable, positionVariable;
let positionUniforms, velocityUniforms, particleUniforms;
let particleMesh;

// Audio a MIR proměnné z tvého původního kódu
const audio = new AudioAnalyzer(); 
let sBass = 0, sMid = 0, sHigh = 0, sBeat = 0, sRms = 0, sAro = 0, sVal = 0;
let noiseTime = 0;
let camAngle = 0;

// Definice atraktorů (jako ve flowfield_main.js)
const NUM_ATTRACTORS = 3;
const attractors = [];
for (let i = 0; i < NUM_ATTRACTORS; i++) {
    attractors.push({
        phase: (i / NUM_ATTRACTORS) * Math.PI * 2,
        radius: 0.8 + i * 0.3,
        speed: 0.3 + i * 0.15,
        yPhase: i * 1.7,
        x: 0, y: 0, z: 0,
        strength: 0.8
    });
}

// Mapování barev na základě Valence a Arousal (tvoje původní matika)
const MOOD = {
    happy: [1.0, 0.82, 0.20],
    angry: [1.0, 0.24, 0.27],
    sad:   [0.24, 0.39, 0.86],
    calm:  [0.20, 0.86, 0.67],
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

// Spuštění je přesunuto dolů
// initGraphics(); 

function initGraphics() {
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    document.body.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 100);

    initGPGPU();
    initParticles();
    initPostProcessing();

    window.addEventListener('resize', () => {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
        composer.setSize(window.innerWidth, window.innerHeight);
    });

    const overlay = document.getElementById('overlay');
    overlay.addEventListener('click', async () => {
        overlay.classList.add('hidden');
        const ok = await audio.start(); 
        if (ok) {
            audio.onBeat = () => { sBeat = 1.0; };
            animate();
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'd' || e.key === 'D') {
            document.getElementById('debug').classList.toggle('visible');
        }
    });
}

function initGPGPU() {
    gpuCompute = new GPUComputationRenderer(WIDTH, WIDTH, renderer);

    const dtPosition = gpuCompute.createTexture();
    const dtVelocity = gpuCompute.createTexture();
    
    const posArray = dtPosition.image.data;
    const velArray = dtVelocity.image.data;
    for (let k = 0; k < posArray.length; k += 4) {
        posArray[k] = (Math.random() - 0.5) * 4.0;
        posArray[k + 1] = (Math.random() - 0.5) * 4.0;
        posArray[k + 2] = (Math.random() - 0.5) * 4.0;
        posArray[k + 3] = Math.random(); // Život

        velArray[k] = 0; velArray[k + 1] = 0; velArray[k + 2] = 0; velArray[k + 3] = 1;
    }

    velocityVariable = gpuCompute.addVariable('textureVelocity', computeVelocityShader, dtVelocity);
    positionVariable = gpuCompute.addVariable('texturePosition', computePositionShader, dtPosition);

    gpuCompute.setVariableDependencies(velocityVariable, [positionVariable, velocityVariable]);
    gpuCompute.setVariableDependencies(positionVariable, [positionVariable, velocityVariable]);

    positionUniforms = positionVariable.material.uniforms;
    velocityUniforms = velocityVariable.material.uniforms;

    // Uniforms pre Atraktory a Audio
    const uAttractorsArr = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

    velocityUniforms['uTime'] = { value: 0.0 };
    velocityUniforms['uBass'] = { value: 0.0 };
    velocityUniforms['uMid'] = { value: 0.0 };
    velocityUniforms['uAro'] = { value: 0.0 };
    velocityUniforms['uVal'] = { value: 0.0 }; // Valence ovlivňuje tření (tlumení)
    velocityUniforms['uBeat'] = { value: 0.0 };
    velocityUniforms['uAttractors'] = { value: uAttractorsArr };

    positionUniforms['uAttractors'] = { value: uAttractorsArr };

    gpuCompute.init();
}

function initParticles() {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(NUM_PARTICLES * 3);
    const uvs = new Float32Array(NUM_PARTICLES * 2);

    let p = 0;
    for (let j = 0; j < WIDTH; j++) {
        for (let i = 0; i < WIDTH; i++) {
            uvs[p++] = i / (WIDTH - 1);
            uvs[p++] = j / (WIDTH - 1);
        }
    }

    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

    particleUniforms = {
        texturePosition: { value: null },
        uColor: { value: new THREE.Color(0x00ffff) },
        uBeat: { value: 0.0 }
    };

    const material = new THREE.ShaderMaterial({
        uniforms: particleUniforms,
        vertexShader: particleVertexShader,
        fragmentShader: particleFragmentShader,
        blending: THREE.AdditiveBlending,
        depthWrite: false, depthTest: false, transparent: true
    });

    particleMesh = new THREE.Points(geometry, material);
    scene.add(particleMesh);
}

function initPostProcessing() {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    // Jemnější bloom
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 1.0, 0.4, 0.2);
    composer.addPass(bloomPass);
}

function animate() {
    requestAnimationFrame(animate);

    // 1. Získání MIR dat
    const f = audio.getFeatures();
    const bassNorm = f.bass / 255, midNorm = f.mid / 255;
    sBass += (bassNorm - sBass) * 0.2;
    sMid  += (midNorm  - sMid)  * 0.2;
    sRms  += ((bassNorm * 0.6 + midNorm * 0.4) - sRms) * 0.2;
    
    sAro  += (f.arousal - sAro) * 0.04;
    sVal  += (f.valence - sVal) * 0.04;
    sBeat *= 0.82; 
    
    noiseTime += 0.003 + sBass * 0.01 + sAro * 0.005 + sBeat * 0.015;

    // 2. Výpočet atraktorů na CPU (tvoje logika) a poslání do GPU
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < NUM_ATTRACTORS; i++) {
        const att = attractors[i];
        const orbSpeed = att.speed * (0.5 + Math.max(0, sAro) * 1.0 + sBeat * 0.5);
        att.phase += orbSpeed * 0.016;
        const r = att.radius * (1 + sBass * 0.4);
        
        att.x = Math.cos(att.phase) * r;
        att.z = Math.sin(att.phase) * r;
        att.y = Math.sin(att.phase * 0.6 + att.yPhase) * r * 0.5;
        
        // Nastavíme do polí pro shadery
        velocityUniforms.uAttractors.value[i].set(att.x, att.y, att.z);
        positionUniforms.uAttractors.value[i].set(att.x, att.y, att.z);

        cx += att.x; cy += att.y; cz += att.z;
    }
    cx /= NUM_ATTRACTORS; cy /= NUM_ATTRACTORS; cz /= NUM_ATTRACTORS;

    // Aktualizace uniformů pro výpočet fyziky
    velocityUniforms['uTime'].value = noiseTime;
    velocityUniforms['uBass'].value = sBass;
    velocityUniforms['uMid'].value = sMid;
    velocityUniforms['uAro'].value = sAro;
    velocityUniforms['uVal'].value = sVal;
    velocityUniforms['uBeat'].value = sBeat;

    gpuCompute.compute();

    // 3. Aktualizace vizuálu a kamery
    particleUniforms.texturePosition.value = gpuCompute.getCurrentRenderTarget(positionVariable).texture;
    particleUniforms.uBeat.value = sBeat;
    particleUniforms.uColor.value = moodColor(sVal, sAro);

    // Filmová kamera obíhající těžiště atraktorů (přesně z flowfield_main.js)
    const camSpeed = 0.04 + Math.max(0, sAro) * 0.06 + sBeat * 0.02;
    camAngle += camSpeed * 0.016;
    const baseDist = 4.2 + Math.sin(camAngle * 0.11) * 0.8;
    const dist = baseDist * (1.0 - sBass * 0.2 - sBeat * 0.15);

    const azimuth = camAngle * 0.19;
    const inclination = Math.sin(camAngle * 0.13) * 0.7;
    const cosIncl = Math.cos(inclination);

    camera.position.x = cx + Math.sin(azimuth) * cosIncl * dist;
    camera.position.y = cy + Math.sin(inclination) * dist;
    camera.position.z = cz + Math.cos(azimuth) * cosIncl * dist;
    
    // Lehce se třepe podle beatu a dívá na centroid
    camera.lookAt(cx, cy, cz);

    composer.passes[1].strength = 0.4 + sBass * 1.2 + sBeat * 0.8;

    composer.render();

    // Debug
    if (document.getElementById('debug').classList.contains('visible')) {
        document.getElementById('dbg-bass').style.width = (sBass * 100) + '%';
        if (sBeat > 0.5) document.getElementById('dbg-beat').style.color = 'red';
        else document.getElementById('dbg-beat').style.color = 'white';
        // Debug valence a arousal lze dopojit klasicky
    }
}

// ---- GLSL SHADERY ----
const computeVelocityShader = `
    vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
    vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
    vec4 permute(vec4 x) { return mod289(((x*34.0)+1.0)*x); }
    vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

    float snoise(vec3 v) {
        const vec2 C = vec2(1.0/6.0, 1.0/3.0);
        const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
        vec3 i  = floor(v + dot(v, C.yyy));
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
        vec3 ns = 0.142857142857 * D.wyz - D.xzx;
        vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
        vec4 x_ = floor(j * ns.z);
        vec4 y_ = floor(j - 7.0 * x_);
        vec4 x = x_ *ns.x + ns.yyyy;
        vec4 y = y_ *ns.x + ns.yyyy;
        vec4 h = 1.0 - abs(x) - abs(y);
        vec4 b0 = vec4(x.xy, y.xy);
        vec4 b1 = vec4(x.zw, y.zw);
        vec4 s0 = floor(b0)*2.0 + 1.0;
        vec4 s1 = floor(b1)*2.0 + 1.0;
        vec4 sh = -step(h, vec4(0.0));
        vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
        vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
        vec3 p0 = vec3(a0.xy, h.x); vec3 p1 = vec3(a0.zw, h.y); vec3 p2 = vec3(a1.xy, h.z); vec3 p3 = vec3(a1.zw, h.w);
        vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2, p2), dot(p3,p3)));
        p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
        vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
        m = m * m; return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
    }

    vec3 curlNoise(vec3 p) {
        float e = 0.1;
        vec3 dx = vec3(e, 0.0, 0.0); vec3 dy = vec3(0.0, e, 0.0); vec3 dz = vec3(0.0, 0.0, e);
        float x = snoise(p + dy) - snoise(p - dy) - snoise(p + dz) + snoise(p - dz);
        float y = snoise(p + dz) - snoise(p - dz) - snoise(p + dx) + snoise(p - dx);
        float z = snoise(p + dx) - snoise(p - dx) - snoise(p + dy) + snoise(p - dy);
        return normalize(vec3(x, y, z)) / (2.0 * e);
    }

    uniform float uTime;
    uniform float uBass;
    uniform float uMid;
    uniform float uAro;
    uniform float uVal;
    uniform float uBeat;
    uniform vec3 uAttractors[3];

    void main() {
        vec2 uv = gl_FragCoord.xy / resolution.xy;
        vec4 pos = texture2D(texturePosition, uv);
        vec4 vel = texture2D(textureVelocity, uv);

        // Turbulence noise
        float turbulence = 0.6 + max(0.0, uAro) * 0.6 + uMid * 0.3;
        vec3 curl = curlNoise(pos.xyz * 0.5 + uTime * 0.2);

        vel.xyz += curl * 0.003 * turbulence;

        // Přitažlivost k 3 atraktorům (jako tvůj původní kód)
        for(int i = 0; i < 3; i++) {
            vec3 adir = uAttractors[i] - pos.xyz;
            float dist2 = dot(adir, adir) + 0.01;
            // Inverzní závislost vzdálenosti (s měkkým limitem)
            float pull = 0.8 / (dist2 + 0.1) * min(1.0, 2.0 / sqrt(dist2));

            // Přitažlivost
            vel.xyz += adir * pull * 0.001;
            // Tangenciální síla - rotace kolem atraktoru (Swirl)
            vec3 swirl = vec3(adir.z, 0.0, -adir.x);
            vel.xyz += swirl * pull * 0.0006;
        }

        // Expanze z centra při beatu
        if (uBeat > 0.1) {
            vec3 dir = normalize(pos.xyz);
            vel.xyz += dir * uBeat * 0.02 * (1.0 - smoothstep(0.0, 2.0, length(pos.xyz)));
        }

        // Tlumení závisí na Valenci (kladná = ostrý plynulý drift, záporná = dlouhé táhlé stopy)
        float valNorm = (uVal + 1.0) * 0.5;
        float damping = 0.98 - valNorm * 0.04;

        vel.xyz *= damping;

        gl_FragColor = vec4(vel.xyz, 1.0);
    }
`;

const computePositionShader = `
    float rand(vec2 co){ return fract(sin(dot(co.xy ,vec2(12.9898,78.233))) * 43758.5453); }
    uniform vec3 uAttractors[3];

    void main() {
        vec2 uv = gl_FragCoord.xy / resolution.xy;
        vec4 pos = texture2D(texturePosition, uv);
        vec4 vel = texture2D(textureVelocity, uv);

        pos.xyz += vel.xyz;

        // Úbytek života navázaný na rychlost pohybu
        pos.w -= (0.002 + length(vel.xyz) * 0.1);

        // Pokud částice zemře nebo uletí do prázdna, narodí se u jednoho z atraktorů
        if (pos.w <= 0.0 || length(pos.xyz) > 6.0) {
            float phi = rand(uv + pos.x) * 3.14159 * 2.0;
            float theta = acos((rand(uv + pos.y) * 2.0) - 1.0);
            float r = rand(uv + pos.z) * 0.3; // malý rádius spawnu

            // Vybereme náhodný atraktor (0, 1 nebo 2)
            int attIndex = int(mod(rand(uv) * 3.0, 3.0));
            vec3 spawnBase = uAttractors[attIndex]; // zkusíme spawn u prvního

            // Ve WebGL GLSL ES nepodporujeme dynamické indexování polí přes proměnné,
            // takže uděláme statický switch:
            if(attIndex == 1) spawnBase = uAttractors[1];
            if(attIndex == 2) spawnBase = uAttractors[2];

            pos.xyz = spawnBase + vec3(r * sin(theta) * cos(phi), r * sin(theta) * sin(phi), r * cos(theta));
            pos.w = 0.8 + rand(uv)*0.2; // Nový život (0.8 - 1.0)
        }

        gl_FragColor = pos;
    }
`;

const particleVertexShader = `
    uniform sampler2D texturePosition;
    uniform float uBeat;

    void main() {
        vec4 pos = texture2D(texturePosition, uv);
        vec4 mvPosition = modelViewMatrix * vec4(pos.xyz, 1.0);
        gl_Position = projectionMatrix * mvPosition;

        // Zmenšení částic (0.5 až 2.0) a scaling podle hloubky
        gl_PointSize = (0.25 + uBeat * 1.5) * (10.0 / -mvPosition.z);
    }
`;

const particleFragmentShader = `
    uniform vec3 uColor;

    void main() {
        float dist = length(gl_PointCoord - vec2(0.5));
        if (dist > 0.5) discard;

        // ZMĚNA: Průhlednost sražena na 2 % (* 0.02)
        float alpha = smoothstep(0.5, 0.1, dist) * 0.02;
        gl_FragColor = vec4(uColor, alpha);
    }
`;

// Zavoláme init zespodu!
initGraphics();