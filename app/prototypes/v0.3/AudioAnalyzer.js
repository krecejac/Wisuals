class AudioAnalyzer {
  constructor() {
    this.mic = null;
    this.fft = null;
    this.isStarted = false;
    
    // Pro výpočet Spectral Flux (Onset detection)
    this.prevSpectrum = [];
    this.fluxHistory = [];
  }

  start() {
    // knihovna ps5 otevre pristup k mikrofonu a zacne analyzovat zvuk
    this.mic = new p5.AudioIn();
    this.mic.start();
    
    // Zvětšíme FFT pro detailnější analýzu (1024 binů), 0.8 pro soothing
    this.fft = new p5.FFT(0.8, 1024);
    this.fft.setInput(this.mic);
    
    this.isStarted = true;
  }

  getFeatures() {
    if (!this.isStarted) {
      return { flux: 0, isBeat: false, centroid: 0, bass: 0 };
    }

    let spectrum = this.fft.analyze();
    
    // 1. Výpočet Spectral Flux (Spektrální tok)
    let flux = 0;
    if (this.prevSpectrum.length > 0) {
      for (let i = 0; i < spectrum.length; i++) {
        let diff = spectrum[i] - this.prevSpectrum[i];
        if (diff > 0) { // Bereme jen nárůsty energie
          flux += diff;
        }
      }
    }
    // Uložíme aktuální spektrum pro další snímek
    this.prevSpectrum = Array.from(spectrum);

    // 2. Detekce úderu (Beat Detection) pomocí dynamického prahu
    this.fluxHistory.push(flux);
    if (this.fluxHistory.length > 30) {
      this.fluxHistory.shift(); // Udržujeme historii 30 framů
    }
    // Průměrný tok za poslední dobu
    let avgFlux = this.fluxHistory.reduce((a, b) => a + b, 0) / this.fluxHistory.length;
    let threshold = avgFlux * 1.5 + 500; // Dynamický práh (1.5x průměr + rezerva)
    let isBeat = flux > threshold;

    // 3. Spektrální těžiště (Spectral Centroid) pro řízení barev
    // Vrací frekvenci (v Hz), kolem které je soustředěna největší energie
    let centroid = this.fft.getCentroid();

    // 4. Stále si necháme basy pro velikost čtverců
    let bass = this.fft.getEnergy("bass");

    return { 
      flux: flux, 
      isBeat: isBeat, 
      centroid: centroid, 
      bass: bass 
    };
  }
}