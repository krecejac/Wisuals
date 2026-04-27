class TunnelSquare {
  constructor(z) {
    this.z = z;
    this.baseSize = 400; 
  }

  update(features) {
    let speed = map(features.flux, 0, 5000, 5, 60); // FLUX urcuje  rychlost
    
    // Rychlý skok vpřed při beatu zůstává (to dělá tu super dynamiku) - ISBEAT
    if (features.isBeat) {
      speed += 100;
    }
    
    this.z += speed;

    if (this.z > 500) {
      this.z = -6000;
    }
  }

  display(features, darkness) {
    push();
    translate(0, 0, this.z); 
    rotateZ(this.z * 0.01);

    let hue = map(features.centroid, 0, 4000, 0, 360) + (this.z * 0.02); // barvikcy podle centroidu
    hue = hue % 360; 

    // VÝPOČET JASU: Základ je 100 %, ale při beatu odečteme 'darkness'
    let currentBrightness = 100 - darkness;
    // Pojistka, aby jas neklesl pod 0
    if (currentBrightness < 0) currentBrightness = 0;

    // Aplikace barvy s dynamickým jasem (bez bílého blikání)
    stroke(hue, 90, currentBrightness);
    
    // Tloušťka čar podle spektrálního toku
    let w = map(features.flux, 0, 3000, 1, 10); //FLUX urcuje tloušťku čar
    strokeWeight(w);
    
    noFill(); 
    let currentSize = this.baseSize + map(features.bass, 0, 255, 0, 200); // BASS urcuje velikost čtverců
    rectMode(CENTER);
    rect(0, 0, currentSize, currentSize);
    
    pop();
  }
}