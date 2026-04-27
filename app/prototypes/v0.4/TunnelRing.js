class TunnelRing {
  constructor(z) {
    this.z = z;
    this.baseRadius = 120; // Menší středová díra, jako ve videu
  }

  update(features) {
    // Rychlost posunu (ve videu je docela konstantní tah vpřed)
    let speed = map(features.flux, 0, 3000, 15, 30);
    this.z += speed;

    if (this.z > 800) {
      this.z = -4000;
    }
  }

  display(features, darkness) {
    push();
    translate(0, 0, this.z);

    // PALETA Z VIDEA: Pouze fialová (Magenta) a modrá (Cyan)
    // Mapujeme odstín podle toho, jak hluboko v tunelu kruh je
    let hue = map(sin(this.z * 0.002 + frameCount * 0.02), -1, 1, 200, 320);
    
    // Ztlumení světla vzadu a blackout efekt
    let bright = map(this.z, -4000, 500, 0, 100); 
    bright = constrain(bright - darkness, 0, 100);

    // Kreslení čáry
    stroke(hue, 90, bright);
    strokeWeight(2.5); // Jasná, středně tlustá čára
    noFill();

    // Vykreslení hladké uzavřené křivky
    beginShape();
    let resolution = 80; // Hustota bodů
    
    // +3 body navíc zajistí, že se křivka na konci dokonale plynule spojí bez ostrého zlomu
    for (let i = 0; i < resolution + 3; i++) {
      let angle = map(i % resolution, 0, resolution, 0, 360);
      
      // PERLINŮV ŠUM: Vytvoří ty plynulé organické "záhyby" na stěnách
      let xOff = cos(angle) + 1; // +1 aby šum nešel do mínusu
      let yOff = sin(angle) + 1;
      let zOff = (this.z * 0.003) - (frameCount * 0.015); // Šum se posouvá tunelem
      
      let noiseVal = noise(xOff, yOff, zOff);
      
      // AUDIO REAKCE: Basy určují, jak moc se ty záhyby natáhnou (jak hluboké jsou vlny)
      let waveAmp = map(features.bass, 0, 255, 10, 300);
      let offset = map(noiseVal, 0, 1, -waveAmp, waveAmp);
      
      let r = this.baseRadius + offset;
      
      // Ošetření, aby se křivka nepřekřížila sama přes sebe do středu
      if (r < 20) r = 20; 
      
      let x = r * cos(angle);
      let y = r * sin(angle);
      
      curveVertex(x, y); // Kouzelná funkce pro oblé hrany
    }
    endShape();

    pop();
  }
}