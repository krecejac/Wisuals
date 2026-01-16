function main(){
    const canvas = document.getElementById("myCanvas");
    const ctx = canvas.getContext("2d");
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    // One radial bar that eases toward the current audio magnitude.
    class Bar {
        constructor(angle, innerRadius, thickness, color, maxLength){
            this.angle = angle;
            this.innerRadius = innerRadius;
            this.thickness = thickness;
            this.color = color;
            this.maxLength = maxLength;
            this.length = 0;
        }
        update(micInput){
            const magnitude = Math.abs(micInput);
            const targetLength = magnitude * this.maxLength;
            const smoothFactor = 0.2; // higher = snappier, lower = smoother
            this.length = this.length * (1 - smoothFactor) + targetLength * smoothFactor;
        }
        draw(context, centerX, centerY){
            context.save();
            context.translate(centerX, centerY);
            context.rotate(this.angle);
            context.fillStyle = this.color;
            context.fillRect(this.innerRadius, -this.thickness / 2, this.length, this.thickness);
            context.restore();
        }
    }
    const statusElement = document.getElementById('inputStatus');
    const fileInput = document.getElementById('audioFile');
    const micButton = document.getElementById('micButton');
    const audioInput = new AudioInput(statusElement);

    fileInput.addEventListener('change', function(event){
        const file = event.target.files[0];
        audioInput.useFile(file);
    });

    micButton.addEventListener('click', function(){
        fileInput.value = '';
        audioInput.setupMicrophone();
    });

    let bars = [];
    const barCount = 128;

    function createBars(){
        bars = [];
        const availableSpace = Math.min(canvas.width, canvas.height);
        const innerRadius = availableSpace * 0.15;
        const maxLength = availableSpace * 1.5;
        const thickness = Math.max(2, availableSpace * 0.007);
        for (let i = 0; i < barCount; i++){
            const angle = (i / barCount) * Math.PI * 2;
            const color = `hsl(${(i / barCount) * 360}, 90%, 60%)`;
            bars.push(new Bar(angle, innerRadius, thickness, color, maxLength));
        }
    }
    createBars();
    console.log(bars);

    function handleResize(){
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        createBars();
    }
    window.addEventListener('resize', handleResize);

    function animate(){
        if( audioInput.initialized){
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const samples = audioInput.getSamples();
            bars.forEach(function(bar, i){
                bar.update(samples[i] || 0);
                bar.draw(ctx, canvas.width / 2, canvas.height / 2);
            });
        }
        // Keep rendering even when input is silent to respond instantly when sound resumes.
        requestAnimationFrame(animate);
    }
    animate();
}
