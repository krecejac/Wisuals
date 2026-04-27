class AudioAnalyzer {
  constructor() {
    this.mic = null;
    this.fft = null;
    this.isStarted = false;
    this.prevSpectrum = [];
    this.fluxHistory = [];
  }

  start() {
    this.mic = new p5.AudioIn();
    this.mic.start();
    
    // 512 frekvenčních pásem nám dá detailní a plynulou křivku
    this.fft = new p5.FFT(0.8, 512); 
    this.fft.setInput(this.mic);
    
    this.isStarted = true;
  }

  getFeatures() {
    if (!this.isStarted) {
      return { flux: 0, isBeat: false, centroid: 0, bass: 0, spectrum: [] };
    }

    let spectrum = this.fft.analyze(); // Získání kompletního pole frekvencí
    
    // Výpočet spektrálního toku (Onset detection)
    let flux = 0;
    if (this.prevSpectrum.length > 0) {
      for (let i = 0; i < spectrum.length; i++) {
        let diff = spectrum[i] - this.prevSpectrum[i];
        if (diff > 0) flux += diff;
      }
    }
    this.prevSpectrum = Array.from(spectrum);

    // Dynamický práh pro beat
    this.fluxHistory.push(flux);
    if (this.fluxHistory.length > 30) this.fluxHistory.shift();
    let avgFlux = this.fluxHistory.reduce((a, b) => a + b, 0) / this.fluxHistory.length;
    let threshold = avgFlux * 1.5 + 500;
    let isBeat = flux > threshold;

    let centroid = this.fft.getCentroid();
    let bass = this.fft.getEnergy("bass");

    return { 
      flux: flux, 
      isBeat: isBeat, 
      centroid: centroid, 
      bass: bass,
      spectrum: Array.from(spectrum) // Předáme celé pole dál
    };
  }
}