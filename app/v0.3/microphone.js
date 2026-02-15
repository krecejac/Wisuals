class AudioInput {
    constructor(statusElement) {
        this.statusElement = statusElement;
        this.audioContext = null;
        this.analyser = null;
        this.dataArray = null;
        this.initialized = false;
        this.currentSource = null;
        this.playingBuffer = null;
        this.micStream = null;
    }

    async ensureContext() {
        if (!this.audioContext) {
            this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (this.audioContext.state === 'suspended') {
            await this.audioContext.resume();
        }
        if (!this.analyser) {
            this.analyser = this.audioContext.createAnalyser();
            this.analyser.fftSize = 2048; 
            this.analyser.smoothingTimeConstant = 0.8; // Trochu vyhlazení, aby to neblikalo
            this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
        }
    }

    async setupMicrophone() {
        try {
            await this.cleanupCurrentSource();
            await this.ensureContext();
            
            // Vypneme kurvítka zvuku, aby mikrofon nezesiloval ticho
            const stream = await navigator.mediaDevices.getUserMedia({ 
                audio: { 
                    echoCancellation: false, 
                    autoGainControl: false, 
                    noiseSuppression: false 
                } 
            });
            
            this.micStream = stream;
            const source = this.audioContext.createMediaStreamSource(stream);
            source.connect(this.analyser);
            
            this.initialized = true;
            this.updateStatus('Mikrofon aktivní');
        } catch (err) {
            console.error(err);
            this.updateStatus('Chyba mikrofonu');
        }
    }

    async useFile(file) {
        if (!file) return;
        try {
            await this.cleanupCurrentSource();
            await this.ensureContext();
            
            const arrayBuffer = await file.arrayBuffer();
            const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
            
            const source = this.audioContext.createBufferSource();
            source.buffer = audioBuffer;
            source.loop = true;
            
            // Soubor musíme slyšet (connect to destination), mikrofon ne
            source.connect(this.analyser);
            this.analyser.connect(this.audioContext.destination);
            
            this.playingBuffer = source;
            source.start(0);
            
            this.initialized = true;
            this.updateStatus('Přehrávám soubor...');
        } catch (err) {
            console.error(err);
            alert("Chyba souboru.");
        }
    }

    cleanupCurrentSource() {
        // Odpojení předchozího, aby se nepřekřikovaly
        if (this.playingBuffer) {
            try { this.playingBuffer.stop(); } catch(e){}
            this.playingBuffer = null;
        }
        if (this.micStream) {
            this.micStream.getTracks().forEach(t => t.stop());
            this.micStream = null;
        }
        // Odpojíme analyzer od repráků (pro případ přepnutí ze souboru na mic)
        if (this.analyser) {
            try { this.analyser.disconnect(this.audioContext.destination); } catch(e){}
        }
        this.initialized = false;
    }

    getSamples() {
        if (!this.initialized || !this.analyser) return [];
        
        // Získání frekvenčních dat (0 až 255)
        this.analyser.getByteFrequencyData(this.dataArray);
        
        // SPRÁVNÁ NORMALIZACE PRO FREKVENCE
        // 0 = ticho, 1 = maximum
        const normSamples = new Float32Array(this.dataArray.length);
        for (let i = 0; i < this.dataArray.length; i++) {
            normSamples[i] = this.dataArray[i] / 255.0;
        }
        return normSamples;
    }

    updateStatus(text) {
        if (this.statusElement) this.statusElement.innerText = text;
    }
}