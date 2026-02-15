/**
 * VISUALIZER.JS - OPTIMIZED PERFORMANCE VERSION
 * Stejný efekt, ale bez zabijáckých stínů.
 */

class Particle {
    constructor(canvasWidth, canvasHeight) {
        this.cw = canvasWidth;
        this.ch = canvasHeight;
        this.reset();
        this.x = Math.random() * this.cw;
        this.y = Math.random() * this.ch;
    }

    reset() {
        this.x = this.cw / 2;
        this.y = this.ch / 2;
        const angle = Math.random() * Math.PI * 2;
        // Trochu rychlejší start
        this.vx = Math.cos(angle) * (Math.random() * 2); 
        this.vy = Math.sin(angle) * (Math.random() * 2);
        // Částice budou o něco větší, když jich je méně
        this.size = Math.random() * 3 + 2; 
        this.hueBase = Math.random() * 60 + 180; // Tyrkysová až Modrá
    }

    update(bassEnergy, midEnergy) {
        const centerX = this.cw / 2;
        const centerY = this.ch / 2;

        let dx = this.x - centerX;
        let dy = this.y - centerY;
        let dist = Math.sqrt(dx*dx + dy*dy) || 1;
        let dirX = dx / dist;
        let dirY = dy / dist;

        // Basy = Exploze
        let bassForce = bassEnergy * 4.0;
        this.vx += dirX * bassForce;
        this.vy += dirY * bassForce;

        // Středy = Chaos
        this.vx += (Math.random() - 0.5) * midEnergy * 3.0;
        this.vy += (Math.random() - 0.5) * midEnergy * 3.0;

        // Pohyb
        this.x += this.vx;
        this.y += this.vy;

        // Tření a Gravitace
        this.vx *= 0.94; // Menší tření = rychlejší pohyb
        this.vy *= 0.94;
        this.vx -= dirX * 0.15; // Silnější gravitace
        this.vy -= dirY * 0.15;

        // Reset při opuštění obrazovky
        if (dist > Math.max(this.cw, this.ch) * 0.6) {
            this.reset();
        }
        
        this.speed = Math.abs(this.vx) + Math.abs(this.vy);
    }

    draw(ctx, highEnergy) {
        // Optimalizace: Žádné stíny, jen barva
        // Barva se mění podle rychlosti
        let hue = this.hueBase - (highEnergy * 40);
        let alpha = 0.6 + (highEnergy * 0.4); // Blikání podle výšek
        
        ctx.fillStyle = `hsla(${hue}, 100%, 60%, ${alpha})`;
        
        // Vykreslení čtverečku místo kruhu (fillRect je mnohem rychlejší než arc)
        // Vypadá to jako pixel-art styl, což je cool
        ctx.fillRect(this.x, this.y, this.size, this.size);
    }
}

// --- HLAVNÍ LOGIKA ---
let particles = [];
const NUM_PARTICLES = 250; // Sníženo z 800 pro výkon

function main() {
    const canvas = document.getElementById("myCanvas");
    const ctx = canvas.getContext("2d", { alpha: false }); // Optimalizace kontextu
    
    const resize = () => {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        particles = [];
        for(let i=0; i<NUM_PARTICLES; i++) {
            particles.push(new Particle(canvas.width, canvas.height));
        }
    };
    window.addEventListener('resize', resize);
    resize();

    const audioInput = new AudioInput(document.getElementById('inputStatus'));
    
    document.getElementById('audioFile').addEventListener('change', (e) => {
        if(e.target.files[0]) audioInput.useFile(e.target.files[0]);
    });
    document.getElementById('micButton').addEventListener('click', () => {
        audioInput.setupMicrophone();
    });

    function animate() {
        // Efekt stopy
        ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        let bassEnergy = 0;
        let midEnergy = 0;
        let highEnergy = 0;

        if (audioInput.initialized) {
            const data = audioInput.getSamples();
            
            if (data.length > 0) {
                // Rychlá analýza (bez cyklů navíc)
                // Basy (0-4)
                bassEnergy = (data[0] + data[1] + data[2]) / 3;
                // Středy (10-30)
                midEnergy = (data[10] + data[20] + data[30]) / 3;
                // Výšky (100+)
                highEnergy = (data[100] + data[150]) / 2;

                // Zvýraznění efektu
                bassEnergy = Math.pow(bassEnergy, 2); 
            }
        }

        // Trik pro "záři" zadarmo:
        // 'lighter' způsobí, že překrývající se částice se sčítají do bílé
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < NUM_PARTICLES; i++) {
            particles[i].update(bassEnergy, midEnergy);
            particles[i].draw(ctx, highEnergy);
        }
        
        ctx.globalCompositeOperation = 'source-over';

        requestAnimationFrame(animate);
    }
    animate();
}

window.addEventListener('load', main);