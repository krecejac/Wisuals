import pyaudio
import numpy as np
import matplotlib.pyplot as plt
from matplotlib.animation import FuncAnimation
import librosa
import collections

# --- NASTAVENÍ ---
CHUNK = 1024
RATE = 22050  # Librosa má ráda 22050 Hz
BUFFER_SECONDS = 6.0 # Kolik sekund historie si pamatujeme pro výpočet BPM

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
print("--> Čekám na naplnění bufferu pro první výpočet BPM... <--")

# --- HISTORIE PRO BEAT TRACKING ---
# Deque je efektivní fronta, která sama zahazuje stará data
maxlen = int((RATE / CHUNK) * BUFFER_SECONDS)
audio_buffer = collections.deque(maxlen=maxlen)

# --- GRAFIKA ---
fig, ax = plt.subplots(figsize=(8, 8))
ax.set_xlim(-2, 2)
ax.set_ylim(-2, 2)
ax.set_facecolor('black')
fig.patch.set_facecolor('black')

# Kruh (reaguje na beat)
theta = np.linspace(0, 2*np.pi, 200)
line, = ax.plot([], [], '-', color='#00ff00', linewidth=3) # Zelená "Matrix" barva

# Text (ukazuje BPM)
bpm_text = ax.text(0, 0, 'Analyzing...', color='white', ha='center', va='center', fontsize=20, fontweight='bold')
bar_lines = [] # Pro vizualizaci mřížky (volitelné)

# Globální proměnné pro stav
state = {
    'bpm': 0.0,
    'last_bpm_update': 0,
    'beat_strength': 0.0,
    'frame_count': 0
}

# --- UPDATE FUNKCE ---
def update(frame):
    # 1. Přečtení audia
    try:
        raw = stream.read(CHUNK, exception_on_overflow=False)
        data = np.frombuffer(raw, dtype=np.float32)
    except:
        return line, bpm_text

    # 2. Uložení do historie (pro výpočet BPM)
    audio_buffer.append(data)
    state['frame_count'] += 1

    # 3. Rychlá detekce energie pro vizuál ("Teď to bouchlo")
    # Spočítáme RMS (hlasitost)
    vol = np.sqrt(np.mean(data**2))
    
    # Jednoduchá detekce onsetu (pokud je hlasitost skokově větší)
    # Pro vizuální efekt "kopáku"
    target_radius = 0.8 + (vol * 5) # Základní velikost + energie

    # Vyhlazování pohybu
    state['beat_strength'] = (state['beat_strength'] * 0.7) + (target_radius * 0.3)
    r = state['beat_strength']

    # 4. TĚŽKÁ MATEMATIKA: Výpočet BPM (jen jednou za cca 40 snímků = cca 2 sekundy)
    # Nemůžeme to dělat každý frame, zabilo by to procesor
    if state['frame_count'] % 40 == 0 and len(audio_buffer) == maxlen:
        # Spojíme historii do jednoho pole
        full_buffer = np.concatenate(audio_buffer)
        
        # Müllerova magie: Librosa Beat Track
        # Hledá periodicitu v signálu
        tempo, _ = librosa.beat.beat_track(y=full_buffer, sr=RATE)
        
        # Fix pro novou librosa verzi (vrací pole)
        if hasattr(tempo, "item"): 
            tempo = tempo.item()
            
        # Vyhlazení BPM (aby to neskákalo 120 -> 60 -> 120)
        if tempo > 40: # Ignorujeme blbosti
            if state['bpm'] == 0:
                state['bpm'] = tempo
            else:
                state['bpm'] = (state['bpm'] * 0.7) + (tempo * 0.3)

    # 5. Vykreslení
    
    # Barva podle BPM (Pomalé = Modrá, Rychlé = Červená)
    if state['bpm'] > 0:
        hue = min(1.0, max(0.0, (state['bpm'] - 80) / 100)) # 0..1
        col = plt.cm.plasma(hue) # Použijeme colormapu
    else:
        col = 'cyan'

    # Tvar kruhu s trochou šumu (aby to vypadalo živě)
    noise = np.random.uniform(-0.05, 0.05, len(theta)) * vol * 2
    x = (r + noise) * np.cos(theta)
    y = (r + noise) * np.sin(theta)
    
    line.set_data(x, y)
    line.set_color(col)
    
    # Aktualizace textu
    bpm_val = int(state['bpm']) if state['bpm'] > 0 else "..."
    bpm_text.set_text(f"{bpm_val} BPM")
    bpm_text.set_fontsize(20 + (vol * 20)) # Text taky pulzuje

    return line, bpm_text

# Spuštění animace
ani = FuncAnimation(fig, update, interval=40, blit=True)
plt.axis('off')
plt.show()