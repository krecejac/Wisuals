import pyaudio
import numpy as np
import matplotlib.pyplot as plt
from matplotlib.animation import FuncAnimation
# Hlavní kapitola: 2.1 Barva a charakter zvuku (Timbre Features)
# Zero-Crossing Rate (ZCR)
# Vedlejší kapitola: 2.2 Rytmická struktura a dynamika
# Metoda 1: Energetická detekce (Energy-based detection)
# --- NASTAVENÍ ---
CHUNK = 1024
RATE = 44100

# --- AUDIO VSTUP ---
p = pyaudio.PyAudio()

try:
    stream = p.open(format=pyaudio.paFloat32,
                    channels=1,
                    rate=RATE,
                    input=True,
                    frames_per_buffer=CHUNK)
except Exception as e:
    print(f"Chyba audia: {e}")
    exit()

print("--> TEĎ JDI DO 'PulseAudio Volume Control' A PŘEPNI ZDROJ NA 'MONITOR' <--")

# --- GRAFIKA ---
fig, ax = plt.subplots()
ax.set_xlim(-2.5, 2.5) # Trochu jsem to oddálil, ať se to vejde, když to řve
ax.set_ylim(-2.5, 2.5)
ax.set_facecolor('black')
fig.patch.set_facecolor('black')

# Příprava úhlů pro kruh (0 až 360 stupňů)
num_points = 200
theta = np.linspace(0, 2*np.pi, num_points)

# Tady měníme 'scatter' (body) za 'plot' (čára)
# lw = linewidth (tloušťka čáry)
line, = ax.plot([], [], '-', color='cyan', linewidth=2)
text_info = ax.text(0, 0, '', color='white', ha='center', fontsize=12)

# --- UPRAVENÁ UPDATE FUNKCE ---
def update(frame):
    try:
        raw = stream.read(CHUNK, exception_on_overflow=False)
        data = np.frombuffer(raw, dtype=np.float32).copy()
    except:
        return line, text_info

    # --- AUTO-GAIN ---
    peak = np.max(np.abs(data))
    if peak > 0.001:
        data = data * (0.8 / peak)
    else:
        data[:] = 0

    # --- ANALÝZA ---
    crossings = np.sum(np.abs(np.diff(np.sign(data))) > 0)
    zcr = crossings / len(data)
    vol = np.sqrt(np.mean(data**2))

    if vol > 0.1:
        # --- 1. ZVĚTŠENÍ (Podle hlasitosti/basů) ---
        # Basy dělají objem
        base_radius = 1.0 + (vol * 0.6) 

        # --- 2. CHAOS (Podle ZCR) ---
        # Tady je ta změna: ZCR 0.3 už považujeme za extrém
        # Takže to vynásobíme vícekrát
        chaos_level = zcr * 3.5 
        
        # Generování výchylek
        noise = np.random.uniform(-chaos_level, chaos_level, num_points)
        noise[-1] = noise[0] # Spojení kruhu
        
        # Aplikace na poloměr
        r = base_radius + noise
        
        # --- 3. BARVY A GLITCH ---
        # Posunuli jsme prahy dolů, aby to reagovalo dřív
        if zcr < 0.04:
            # Hluboké basy / čisté tóny
            col = '#00ffff' # Cyan
            lw = 3          # Tlustá klidná čára
            msg = "BASS (Low ZCR)"
            
        elif zcr < 0.15:
            # Středy / Zpěv / Synth
            col = '#ff00ff' # Magenta
            lw = 2
            msg = "MID (Mid ZCR)"
            
        else:
            # Výšky / Hi-Hats / Noise
            # Tady uděláme "GLITCH"
            col = '#ffff00' # Žlutá
            if np.random.rand() > 0.5: col = 'white' # Problikávání do bílé
            
            lw = 1 + (np.random.rand() * 4) # Náhodná tloušťka čáry (tepe to)
            msg = "NOISE (High ZCR)"

        # Přepočet na souřadnice
        new_x = r * np.cos(theta)
        new_y = r * np.sin(theta)
        
        line.set_color(col)
        line.set_linewidth(lw)
        text_info.set_text(f"{msg}\nZCR: {zcr:.3f}")
        
    else:
        # Ticho
        r = 0.5
        new_x = r * np.cos(theta)
        new_y = r * np.sin(theta)
        line.set_color('#333')
        line.set_linewidth(1)
        text_info.set_text("Waiting...")

    line.set_data(new_x, new_y)
    return line, text_info

ani = FuncAnimation(fig, update, interval=30, blit=True)
plt.axis('off')
plt.show()