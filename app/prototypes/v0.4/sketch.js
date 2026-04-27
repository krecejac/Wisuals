let audio;
let rings = [];
const numRings = 150; // Velmi hustý tunel
let darkness = 0;

function setup() {
  createCanvas(windowWidth, windowHeight, WEBGL);
  angleMode(DEGREES);
  colorMode(HSB, 360, 100, 100);

  audio = new AudioAnalyzer();

  // Generování velkého množství prstenců blízko sebe
  for (let i = 0; i < numRings; i++) {
    let zPos = map(i, 0, numRings, -4000, 800);
    rings.push(new TunnelRing(zPos));
  }

  document.getElementById('startBtn').addEventListener('click', () => {
    userStartAudio();
    audio.start();
    document.getElementById('startBtn').style.display = 'none';
  });
}

function draw() {
  let features = audio.getFeatures();

  if (features.isBeat) {
    darkness = 60; // Ztmavení při beatu
  }
  
  background(0);

  // Zásadní pro ten "Zářivý Neon" vzhled z videa
  blendMode(ADD);

  // ÚHEL KAMERY:
  // Nakloníme kameru mírně dolů a necháme ji jemně "dýchat"
  rotateX(15 + sin(frameCount * 0.5) * 5); 
  // Plynulá rotace celého tunelu
  rotateZ(frameCount * 0.2);

  // Řazení podle hloubky
  rings.sort((a, b) => a.z - b.z);

  for (let ring of rings) {
    ring.update(features);
    ring.display(features, darkness);
  }

  if (darkness > 0) darkness -= 4;
  blendMode(BLEND); // Obnovení vykreslování
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}