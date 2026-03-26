// Wraps microphone/file input and exposes analyser data for the visualizer.
class AudioInput{
    constructor(statusElement){
        this.statusElement = statusElement;
        this.audioContext = null;
        this.analyser = null;
        this.dataArray = null;
        this.initialized = false;
        this.currentSource = null;
        this.currentSourceType = null;
        this.micStream = null;
        this.playingBuffer = null;
        this.setupMicrophone();
    }

    async setupMicrophone(){
        try{
            this.cleanupCurrentSource();
            this.ensureContext();
            const stream = await navigator.mediaDevices.getUserMedia({audio:true});
            this.micStream = stream;
            const source = this.audioContext.createMediaStreamSource(stream);
            this.connectSource(source, 'microphone');
        }catch(err){
            console.error(err);
            alert(err);
            this.updateStatus('Microphone unavailable');
        }
    }

    async useFile(file){
        if(!file){
            await this.setupMicrophone();
            return;
        }
        try{
            this.cleanupCurrentSource();
            this.ensureContext();
            if(this.audioContext.state === 'suspended'){
                await this.audioContext.resume();
            }
            // Decode the uploaded file and loop it so the visual stays active.
            const arrayBuffer = await file.arrayBuffer();
            const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
            const bufferSource = this.audioContext.createBufferSource();
            bufferSource.buffer = audioBuffer;
            bufferSource.loop = true;
            bufferSource.connect(this.analyser);
            bufferSource.start();
            this.currentSource = bufferSource;
            this.currentSourceType = 'file';
            this.playingBuffer = bufferSource;
            this.initialized = true;
            this.updateStatus(`Input: file (${file.name})`);
        }catch(err){
            console.error(err);
            alert('Failed to load audio file. Falling back to microphone.');
            await this.setupMicrophone();
        }
    }

    ensureContext(){
        if(!this.audioContext){
            this.audioContext = new AudioContext();
            this.analyser = this.audioContext.createAnalyser();
            this.analyser.fftSize = 512;
            this.analyser.smoothingTimeConstant = 0.75;
            const bufferLength = this.analyser.frequencyBinCount;
            this.dataArray = new Uint8Array(bufferLength);
        }
    }

    connectSource(source, label){
        if(this.currentSource){
            try{
                this.currentSource.disconnect();
            }catch(_err){}
        }
        this.currentSource = source;
        this.currentSourceType = label;
        this.currentSource.connect(this.analyser);
        this.initialized = true;
        this.updateStatus(`Input: ${label}`);
    }

    cleanupCurrentSource(){
        if(this.currentSource){
            try{
                this.currentSource.disconnect();
            }catch(_err){}
        }
        if(this.playingBuffer){
            try{
                this.playingBuffer.stop();
            }catch(_err){}
            this.playingBuffer = null;
        }
        if(this.currentSourceType === 'microphone' && this.micStream){
            this.micStream.getTracks().forEach(track => track.stop());
            this.micStream = null;
        }
        this.currentSource = null;
        this.initialized = false;
    }

    getSamples(){
        if(!this.initialized || !this.analyser){
            return [];
        }
        this.analyser.getByteTimeDomainData(this.dataArray);
        let normSamples = [...this.dataArray].map(e=>e/128-1);
        return normSamples;
    }
    getVolume(){
        if(!this.initialized || !this.analyser){
            return 0;
        }
        this.analyser.getByteTimeDomainData(this.dataArray);
        let normSamples = [...this.dataArray].map(e=>e/128-1);
        let sum = 0;
        for(let i = 0; i < normSamples.length; i++){
            sum += normSamples[i] * normSamples[i];
        }
        // Root-mean-square gives a quick loudness approximation.
        let volume = Math.sqrt(sum / normSamples.length);
        return volume;
    }

    updateStatus(text){
        if(this.statusElement){
            this.statusElement.textContent = text;
        }
    }
}
