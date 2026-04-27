let audio;
let squares = [];
const numSquares = 60; 
let darkness = 0; // Proměnná pro Blackout efekt

function setup() {
  createCanvas(windowWidth, windowHeight, WEBGL);
  angleMode(DEGREES);
  colorMode(HSB, 360, 100, 100); 

  audio = new AudioAnalyzer();

  for (let i = 0; i < numSquares; i++) {
    let zPos = map(i, 0, numSquares, -6000, 0);
    squares.push(new TunnelSquare(zPos));
  }

  document.getElementById('startBtn').addEventListener('click', () => {
    userStartAudio(); 
    audio.start();
    document.getElementById('startBtn').style.display = 'none';
  });
}

function draw() {
  let features = audio.getFeatures();

  // Místo bílého záblesku nahodíme plnou tmu (hodnota 100) - FEATURES.ISBEAT
  if (features.isBeat) {
    darkness = 100; 
  }
  
  // Pozadí je neustále čistě černé
  background(0);

  // Globální rotace ovlivněná jasností zvuku - FEATURES.CENTROID
  rotateZ(frameCount * 0.1 + features.centroid * 0.01);

  // Vykreslení čtverců (předáme jim informaci o tom, jaká je tma)
  for (let square of squares) {
    square.update(features);
    square.display(features, darkness);
  }

  // Světlo se plynule vrací (čtverce se zase rozsvěcí)
  if (darkness > 0) darkness -= 8; 
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}