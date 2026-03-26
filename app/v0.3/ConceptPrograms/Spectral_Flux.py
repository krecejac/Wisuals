import numpy as np
import pyaudio
import pygame
import random
import math

# --- NASTAVENÍ AUDIA (Stejné jako minule) ---
SAMPLE_RATE = 44100
CHUNK_SIZE = 1024
HISTORY_SIZE = 40
THRESHOLD_MULTIPLIER = 1.7 # Zvýšil jsem citlivost, ať to reaguje jen na silné beaty
MIN_BEAT_DELAY = 0.1

# --- NASTAVENÍ VIZUÁLU ---
WIDTH, HEIGHT = 1000, 800
CENTER = (WIDTH // 2, HEIGHT // 2)
BG_COLOR = (10, 5, 20) # Velmi tmavě fialová/modrá
BEAT_COLORS = [(0, 255, 255), (50, 100, 255), (200, 50, 255), (255, 255, 255)] # Cyan, Blue, Purple, White

class SpectralFluxAnalyzer:
    """
    (Tato třída je identická s předchozím skriptem - FMP teorie)
    """
    def __init__(self):
        self.prev_spectrum = np.zeros(CHUNK_SIZE // 2 + 1)
        self.flux_history = [0.0] * HISTORY_SIZE
        self.last_beat_time = 0
        
    def process(self, audio_data):
        signal = np.frombuffer(audio_data, dtype=np.int16) / 32768.0
        spectrum = np.abs(np.fft.rfft(signal))
        diff = spectrum - self.prev_spectrum
        diff[diff < 0] = 0 
        current_flux = np.sum(diff)
        self.prev_spectrum = spectrum
        
        self.flux_history.pop(0)
        self.flux_history.append(current_flux)
        avg_flux = sum(self.flux_history) / len(self.flux_history)
        threshold = avg_flux * THRESHOLD_MULTIPLIER
        
        import time
        now = time.time()
        is_beat = False
        # Přidal jsem podmínku current_flux > 5, aby to nereagovalo na šum ticha
        if current_flux > threshold and current_flux > 5 and (now - self.last_beat_time) > MIN_BEAT_DELAY:
            is_beat = True
            self.last_beat_time = now
            
        return is_beat, current_flux

# --- VIZUÁLNÍ TŘÍDY ---

class Particle:
    """Jedna malá částice v pozadí."""
    def __init__(self):
        self.reset()
        self.x = random.randint(0, WIDTH)
        self.y = random.randint(0, HEIGHT)

    def reset(self):
        self.x = CENTER[0]
        self.y = CENTER[1]
        angle = random.uniform(0, 2 * math.pi)
        speed = random.uniform(0.5, 2)
        self.vx = math.cos(angle) * speed
        self.vy = math.sin(angle) * speed
        self.size = random.uniform(1, 3)
        self.color = random.choice(BEAT_COLORS)
        self.alpha = random.randint(100, 255)
        # Základní pomalý pohyb
        self.base_vx = self.vx * 0.2
        self.base_vy = self.vy * 0.2

    def explode(self, strength):
        """Když přijde beat, částice zrychlí směrem od středu"""
        dx = self.x - CENTER[0]
        dy = self.y - CENTER[1]
        dist = math.sqrt(dx*dx + dy*dy)
        if dist < 1: dist = 1
        # Normalizovaný vektor směrem od středu
        nx = dx / dist
        ny = dy / dist
        # Přidání rychlosti
        self.vx += nx * strength * random.uniform(5, 15)
        self.vy += ny * strength * random.uniform(5, 15)

    def update(self):
        self.x += self.vx
        self.y += self.vy
        # Tření - zpomalování zpět na základní rychlost
        self.vx = self.vx * 0.9 + self.base_vx * 0.1
        self.vy = self.vy * 0.9 + self.base_vy * 0.1
        
        # Reset, pokud vyletí z obrazovky
        if not (0 <= self.x <= WIDTH and 0 <= self.y <= HEIGHT):
             self.reset()

    def draw(self, surface):
        # Kreslíme s alpha kanálem pro efekt záře
        s = pygame.Surface((int(self.size*2), int(self.size*2)), pygame.SRCALPHA)
        pygame.draw.circle(s, (*self.color, self.alpha), (int(self.size), int(self.size)), int(self.size))
        surface.blit(s, (int(self.x)-self.size, int(self.y)-self.size), special_flags=pygame.BLEND_RGBA_ADD)

class ExpandingWave:
    """Kruhová vlna, která vznikne při beatu a zmizí."""
    def __init__(self, color):
        self.x, self.y = CENTER
        self.radius = 50
        self.max_radius = min(WIDTH, HEIGHT) * 0.8
        self.color = color
        self.alpha = 255
        self.thickness = 20
        self.alive = True

    def update(self):
        self.radius += (self.max_radius - self.radius) * 0.05 # Exponenciální růst
        self.alpha -= 5 # Lineární mizení
        self.thickness -= 0.3
        if self.alpha <= 0 or self.thickness <= 1:
            self.alive = False

    def draw(self, surface):
        if not self.alive: return
        # Vytvoříme dočasný povrch pro průhledný kruh
        s = pygame.Surface((WIDTH, HEIGHT), pygame.SRCALPHA)
        # Kreslíme více kruhů přes sebe pro měkčí okraj
        for i in range(3):
            textures_radius = self.radius + i * 2
            texture_alpha = self.alpha // (i+1)
            if texture_alpha > 0:
                pygame.draw.circle(s, (*self.color, texture_alpha), CENTER, int(textures_radius), int(self.thickness))
        # Aditivní vykreslení na hlavní obrazovku
        surface.blit(s, (0,0), special_flags=pygame.BLEND_RGBA_ADD)


def main():
    # Setup Audia
    p = pyaudio.PyAudio()
    try:
        stream = p.open(format=pyaudio.paInt16, channels=1, rate=SAMPLE_RATE, input=True, frames_per_buffer=CHUNK_SIZE)
    except:
        print("Chyba mikrofonu.")
        return

    # Setup Grafiky
    pygame.init()
    screen = pygame.display.set_mode((WIDTH, HEIGHT))
    pygame.display.set_caption("Beat Visualizer - Pretty Version")
    clock = pygame.time.Clock()
    
    # Povrch pro "trail" efekt (poloprůhledná černá)
    fade_surface = pygame.Surface((WIDTH, HEIGHT))
    fade_surface.fill(BG_COLOR)
    fade_surface.set_alpha(40) # Čím menší číslo, tím delší stopy (0-255)

    analyzer = SpectralFluxAnalyzer()
    
    # Inicializace objektů
    particles = [Particle() for _ in range(200)]
    waves = []
    core_radius = 50
    core_color = BEAT_COLORS[0]
    
    running = True
    print("Vizualizace běží. Mluvte nebo pusťte hudbu...")

    while running:
        for event in pygame.event.get():
            if event.type == pygame.QUIT: running = False

        # --- AUDIO ---
        try:
            data = stream.read(CHUNK_SIZE, exception_on_overflow=False)
            is_beat, flux = analyzer.process(data)
        except IOError: continue

        # --- UPDATE STAVU ---
        beat_strength = min(flux / 10000.0, 1.0) # Normalizace síly beatu 0.0-1.0

        if is_beat:
            # 1. Zvětšit jádro
            core_radius = 100 + (beat_strength * 150)
            # 2. Náhodná barva pro tento beat
            core_color = random.choice(BEAT_COLORS)
            # 3. "Výbuch" částic
            for p in particles:
                p.explode(beat_strength)
            # 4. Přidat novou vlnu
            waves.append(ExpandingWave(core_color))

        # Plynulé zmenšování jádra
        core_radius = core_radius * 0.9 + 50 * 0.1

        # Update částic a vln
        for p in particles: p.update()
        waves = [w for w in waves if w.alive] # Nechat jen živé vlny
        for w in waves: w.update()

        # --- KRESLENÍ ---
        # 1. Efekt stopy - místo vymazání obrazovky nakreslíme poloprůhledné pozadí
        screen.blit(fade_surface, (0,0))

        # 2. Kreslení vln (aditivně)
        for w in waves: w.draw(screen)
        
        # 3. Kreslení částic (aditivně)
        for p in particles: p.draw(screen)

        # 4. Kreslení centrálního jádra (Glow efekt pomocí více kruhů přes sebe)
        core_surface = pygame.Surface((WIDTH, HEIGHT), pygame.SRCALPHA)
        for i in range(5, 0, -1): # 5 vrstev kruhu
            r = core_radius * (1 + i*0.1) # Čím dál od středu, tím větší
            a = 255 // (i*i) # Čím dál od středu, tím průhlednější
            pygame.draw.circle(core_surface, (*core_color, a), CENTER, int(r))
        # Hlavní bílý střed
        pygame.draw.circle(core_surface, (255, 255, 255, 255), CENTER, int(core_radius*0.5))
        
        # Blitneme jádro aditivně na obrazovku
        screen.blit(core_surface, (0,0), special_flags=pygame.BLEND_RGBA_ADD)

        pygame.display.flip()
        clock.tick(60)

    stream.stop_stream()
    stream.close()
    p.terminate()
    pygame.quit()

if __name__ == "__main__":
    main()