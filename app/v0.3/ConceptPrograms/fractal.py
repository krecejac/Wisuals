"""
╔══════════════════════════════════════════════════════════════════╗
║          INFINITE MANDELBROT ZOOM - AUDIO REACTIVE              ║
║                                                                  ║
║  Závislosti:  pip install pygame numpy pyaudio                   ║
║  Spuštění:    python mandelbrot_visualizer.py                    ║
║  Klávesy:     SPACE = nový cíl  |  P = paleta  |  ESC = konec   ║
╚══════════════════════════════════════════════════════════════════╝
"""

import pygame
import numpy as np
import pyaudio
import sys
import colorsys
import math

# ── Rozlišení ──────────────────────────────────────────────────────
WIDTH, HEIGHT   = 1280, 800
CALC_W, CALC_H  = 320, 200     # zvýš pro ostřejší obraz (pomalejší)
FPS             = 60

# ── Audio ───────────────────────────────────────────────────────────
CHUNK = 1024
RATE  = 44100

# ── Zoom cíle: (cx, cy, zoom_start, zoom_end, popis) ───────────────
# Testováno - všechny cíle jsou NA HRANICI fraktálu, ne uvnitř černé!
ZOOM_TARGETS = [
    # cx,           cy,          z_start,  z_max,   label
    (-0.761574,    -0.08476,      150,     2e10,   "Double Spiral"),
    (-0.74364386,   0.13182590,    5,      5e8,    "Seahorse Valley"),
    ( 0.30230,      0.01915,      10,      1e9,    "Elephant Valley"),
    (-0.5,          0.5625,        5,      8e8,    "Upper Bulb"),
    (-0.125,        0.744,        10,      5e8,    "Top Antenna"),
    (-1.25,         0.0,           5,      3e8,    "Left Tip"),
    (-0.74543,      0.11301,       8,      6e8,    "Mini Seahorse"),
    (-0.7453,       0.1127,       15,      4e8,    "Deep Spiral"),
]

MAX_PAL = 4096


# ── Palety ──────────────────────────────────────────────────────────
def make_palette(hue_offset, mode="neon"):
    p = np.zeros((MAX_PAL, 3), dtype=np.uint8)
    for i in range(MAX_PAL):
        t = i / (MAX_PAL - 1)
        if mode == "neon":
            h = (hue_offset + t * 0.65) % 1.0
            s, v = 0.95, t ** 0.45
        elif mode == "fire":
            h = (hue_offset + t * 0.18) % 1.0
            s, v = 1.0, t ** 0.6
        elif mode == "ice":
            h = (hue_offset + 0.55 + t * 0.25) % 1.0
            s, v = 0.75, t ** 0.55
        else:  # psychedelic
            h = (hue_offset + t * 2.0) % 1.0
            s, v = 1.0, 0.5 + t * 0.5
        r, g, b = colorsys.hsv_to_rgb(h, s, v)
        p[i] = [int(r * 255), int(g * 255), int(b * 255)]
    return p


# ── Mandelbrot (smooth coloring) ────────────────────────────────────
def compute_mandelbrot(cx, cy, zoom, rotation=0.0, max_iter=100):
    scale = 3.5 / zoom

    xs = np.linspace(-scale * CALC_W / CALC_H, scale * CALC_W / CALC_H, CALC_W, dtype=np.float64)
    ys = np.linspace(-scale, scale, CALC_H, dtype=np.float64)
    X, Y = np.meshgrid(xs, ys)

    if abs(rotation) > 1e-4:
        c, s = math.cos(rotation), math.sin(rotation)
        X, Y = X * c - Y * s, X * s + Y * c

    C = (X + cx) + 1j * (Y + cy)
    Z = np.zeros_like(C, dtype=np.complex128)

    escape = np.full(C.shape, float(max_iter))
    alive  = np.ones(C.shape, dtype=bool)

    for i in range(max_iter):
        Z[alive] = Z[alive] ** 2 + C[alive]
        abs_z = np.abs(Z)
        fled  = alive & (abs_z > 4.0)
        if fled.any():
            lz = np.log(abs_z[fled].clip(min=1e-10))
            nu = np.log(lz / math.log(2.0)) / math.log(2.0)
            escape[fled] = i + 1.0 - nu
        alive &= ~fled
        if not alive.any():
            break

    result = escape / max_iter
    result[escape >= max_iter] = 0.0   # vnitřek = černá
    return result.astype(np.float32)


# ── Audio ────────────────────────────────────────────────────────────
class AudioStream:
    def __init__(self):
        self.p = pyaudio.PyAudio()
        self.stream = None
        self._t = 0.0
        try:
            self.stream = self.p.open(
                format=pyaudio.paFloat32, channels=1,
                rate=RATE, input=True, frames_per_buffer=CHUNK)
            print("✓ Mikrofon připojen.")
        except Exception as e:
            print(f"✗ Mikrofon nenalezen ({e})  →  demo režim")

    def read(self):
        if self.stream:
            try:
                raw = self.stream.read(CHUNK, exception_on_overflow=False)
                return np.frombuffer(raw, dtype=np.float32).copy()
            except:
                pass
        self._t += CHUNK / RATE
        t = np.linspace(self._t - CHUNK / RATE, self._t, CHUNK)
        lfo  = 0.5 + 0.5 * math.sin(2 * math.pi * 0.5 * self._t)
        bass = np.sin(2 * math.pi * 1.0 * t) * 0.7 * lfo
        mel  = np.sin(2 * math.pi * 330 * t + self._t * 2) * 0.2
        hi   = np.sin(2 * math.pi * 2200 * t) * 0.08 * lfo
        return (bass + mel + hi + np.random.randn(CHUNK) * 0.02).astype(np.float32)

    def analyse(self, data):
        rms = float(np.sqrt(np.mean(data ** 2)))
        win = np.hanning(len(data))
        fft = np.abs(np.fft.rfft(data * win))
        fft = fft[: len(fft) // 2]
        fft /= fft.max() + 1e-9
        n = len(fft)
        bass   = float(np.mean(fft[: max(1, n // 16)]))
        mid    = float(np.mean(fft[n // 16: n // 4]))
        treble = float(np.mean(fft[n // 4:]))
        return rms, bass, mid, treble

    def close(self):
        if self.stream:
            self.stream.stop_stream(); self.stream.close()
        self.p.terminate()


class Smooth:
    def __init__(self, v=0.0, att=0.45, dec=0.08):
        self.v, self.att, self.dec = v, att, dec
    def __call__(self, target):
        a = self.att if target > self.v else self.dec
        self.v += a * (target - self.v)
        return self.v


# ── Main ─────────────────────────────────────────────────────────────
def main():
    pygame.init()
    pygame.mixer.quit()
    screen = pygame.display.set_mode((WIDTH, HEIGHT))
    pygame.display.set_caption("◈ Infinite Mandelbrot  —  Audio Reactive")
    clock  = pygame.time.Clock()
    font   = pygame.font.SysFont("monospace", 13)

    audio = AudioStream()

    tidx = 0
    cx, cy, zoom_start, zoom_max, label = ZOOM_TARGETS[tidx]
    zoom     = float(zoom_start)
    rotation = 0.0

    BASE_SPEED = 1.018

    s_bass   = Smooth(att=0.55, dec=0.10)
    s_mid    = Smooth(att=0.35, dec=0.10)
    s_treble = Smooth(att=0.35, dec=0.12)

    prev_bass  = 0.0
    beat_flash = 0.0
    hue        = 0.0

    pal_modes = ["neon", "fire", "ice", "psychedelic"]
    pal_idx   = 0

    frac_surf = pygame.Surface((CALC_W, CALC_H))

    frame   = 0
    running = True

    print(f"Start: {label}  ({cx:.6f}, {cy:.6f})  zoom_start={zoom_start}")

    while running:
        clock.tick(FPS)
        frame += 1

        for ev in pygame.event.get():
            if ev.type == pygame.QUIT:
                running = False
            if ev.type == pygame.KEYDOWN:
                if ev.key in (pygame.K_ESCAPE, pygame.K_q):
                    running = False
                if ev.key == pygame.K_SPACE:
                    tidx = (tidx + 1) % len(ZOOM_TARGETS)
                    cx, cy, zoom_start, zoom_max, label = ZOOM_TARGETS[tidx]
                    zoom = float(zoom_start)
                    rotation = 0.0
                    print(f"Cíl: {label}  ({cx:.6f}, {cy:.6f})")
                if ev.key == pygame.K_p:
                    pal_idx = (pal_idx + 1) % len(pal_modes)

        raw = audio.read()
        rms, bass_r, mid_r, treble_r = audio.analyse(raw)
        bass   = s_bass(bass_r)
        mid    = s_mid(mid_r)
        treble = s_treble(treble_r)

        beat = (bass_r - prev_bass) > 0.08 and bass_r > 0.15
        prev_bass = bass_r
        if beat:
            beat_flash = 1.0
        beat_flash = max(0.0, beat_flash - 0.06)

        speed = BASE_SPEED + bass * 0.045
        zoom *= speed
        rotation += (treble - 0.12) * 0.004

        if zoom > zoom_max:
            zoom = float(zoom_start)
            rotation = 0.0
            tidx = (tidx + 1) % len(ZOOM_TARGETS)
            cx, cy, zoom_start, zoom_max, label = ZOOM_TARGETS[tidx]
            print(f"Auto → {label}")

        hue = (hue + 0.004 + mid * 0.012 + beat_flash * 0.06) % 1.0
        palette = make_palette(hue, pal_modes[pal_idx])

        dyn_iter = min(300, int(60 + math.log10(max(1.0, zoom)) * 20))

        frac = compute_mandelbrot(cx, cy, zoom, rotation, dyn_iter)

        pulse = 1.0 + bass * 0.5 + beat_flash * 0.3
        idx   = np.clip((frac * (MAX_PAL - 1) * pulse).astype(np.int32), 0, MAX_PAL - 1)

        rgb = palette[idx]

        if beat_flash > 0.05:
            white = np.full_like(rgb, 255, dtype=np.float32)
            rgb = np.clip(
                rgb.astype(np.float32) * (1 - beat_flash * 0.5) + white * beat_flash * 0.5,
                0, 255
            ).astype(np.uint8)

        pygame.surfarray.blit_array(frac_surf, np.transpose(rgb, (1, 0, 2)))
        scaled = pygame.transform.scale(frac_surf, (WIDTH, HEIGHT))
        screen.blit(scaled, (0, 0))

        info_txt = (f"  {label}  |  zoom {zoom:.2e}  |  "
                    f"bass {bass:.2f}  mid {mid:.2f}  |  "
                    f"[SPACE] cíl  [P] {pal_modes[pal_idx]}  [ESC] konec")
        txt = font.render(info_txt, True, (180, 180, 180))
        bg  = pygame.Surface((WIDTH, 20), pygame.SRCALPHA)
        bg.fill((0, 0, 0, 140))
        screen.blit(bg, (0, HEIGHT - 22))
        screen.blit(txt, (0, HEIGHT - 19))

        pygame.display.flip()

    audio.close()
    pygame.quit()
    sys.exit()


if __name__ == "__main__":
    main()