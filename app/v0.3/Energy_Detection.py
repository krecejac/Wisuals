import pyaudio
import numpy as np
import matplotlib.pyplot as plt
from matplotlib.animation import FuncAnimation
from collections import deque
# Hlavní kapitola: 2.2 Rytmická struktura a dynamika
# Detekce nástupů (Onset Detection)
# --- NASTAVENÍ ---
CHUNK = 1024
RATE = 44100
HISTORY_LEN = 43  # Cca 1 sekunda historie (44100 / 1024 = 43 bloků za sekundu)
BEAT_THRESHOLD = 1.3 # Kolikrát musí být aktuální zvuk silnější než průměr, aby to byl beat
# Zkus měnit BEAT_THRESHOLD: 1.1 (hodně citlivé) až 1.5 (jen silné kopy)

# --- AUDIO VSTUP ---
p = pyaudio.PyAudio()

try:
    stream = p.open(format=pyaudio.paFloat32,
                    channels=1,
                    rate=RATE,
                    input=True,
                    frames_per_buffer=CHUNK)
except Exception as e:
    print(f"Chyba: {e}")
    exit()

print("--> Beat Detector běží. Přepni na 'Monitor' v PulseAudio. <--")

# --- PAMĚŤ PRO PLOVOUCÍ PRŮMĚR ---
# Deque je "fronta", která si pamatuje posledních X čísel
energy_history = deque(maxlen=HISTORY_LEN)

# --- GRAFIKA ---
fig, ax = plt.subplots()
ax.set_xlim(-3, 3)
ax.set_ylim(-3, 3)
ax.set_facecolor('black')
fig.patch.set_facecolor('black')

# Kruh (použijeme fill=True pro vyplněný kruh, vypadá to líp jako "reprák")
circle = plt.Circle((0, 0), 0.5, color='white', fill=False, linewidth=3)
ax.add_patch(circle)

text_info = ax.text(0, 0, '', color='white', ha='center', fontsize=14, fontweight='bold')

# Proměnná pro animaci "doznívání" beatu
current_radius = 0.5

def update(frame):
    global current_radius
    
    try:
        raw = stream.read(CHUNK, exception_on_overflow=False)
        data = np.frombuffer(raw, dtype=np.float32).copy()
    except:
        return circle, text_info

    # 1. Vypočítáme okamžitou energii (RMS)
    # Použijeme druhou mocninu, aby se zvýraznily špičky
    energy = np.sum(data**2) / len(data)
    
    # Přidáme do historie (pro výpočet průměru)
    energy_history.append(energy)
    
    # 2. Vypočítáme průměrnou energii za poslední sekundu
    avg_energy = sum(energy_history) / len(energy_history)
    
    # Ochrana proti dělení nulou
    if avg_energy == 0: avg_energy = 0.0001

    # 3. DETEKCE BEATU (Algoritmus)
    # Je aktuální energie větší než (Průměr * Práh)?
    is_beat = energy > (avg_energy * BEAT_THRESHOLD) and energy > 0.001

    # 4. VIZUALIZACE
    if is_beat:
        # PŘIŠEL BEAT!
        # Nastavíme poloměr na maximum
        target_radius = 2.0 + (energy * 50) # Dynamická velikost podle síly rány
        current_radius = min(target_radius, 2.8) # Strop, aby to nebylo přes celou obrazovku
        
        circle.set_color('#ff0055') # Červená/Růžová pro beat
        circle.set_linewidth(5)
        text_info.set_text("BEAT!")
    else:
        # NENÍ BEAT - Doznívání (Decay)
        # Každý snímek zmenšíme kruh o 10 % (exponenciální vyhlazení)
        current_radius = current_radius * 0.90
        
        if current_radius < 0.5: current_radius = 0.5
        
        # Barva se vrací do modré
        circle.set_color('#00ccff')
        circle.set_linewidth(2)
        text_info.set_text("")

    circle.set_radius(current_radius)
    return circle, text_info

ani = FuncAnimation(fig, update, interval=20, blit=True)
plt.axis('off')
plt.show()