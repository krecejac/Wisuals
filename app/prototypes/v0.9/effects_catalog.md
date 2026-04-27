# Modul 3 — katalog efektů

Scratch list efektů pro video reactive modul. Audio mapping
(co řídí co) se rozhodne samostatně, až bude vybraný finální set.
Všechno jsou cheap efekty — žádné noise funkce ani velké blury.

## Už v shaderu (shaders/video_reactive.js)

- **zoom pulse** — `centered *= 1.0 - shift` (obraz dýchá ze středu)
- **radiální chromatická aberace** — R a B se tahá od středu ven
- **spiral feedback** — předchozí frame čteme s malou rotací + zoomem
- **saturation + brightness boost** — posun sytosti a jasu

Ty jsou v pořádku, nejspíš je necháme. Níž jsou kandidáti na přidání
nebo nahrazení.

## Kandidáti k přidání

### A) Pixelation / mozaika
Zaokrouhli UV na mřížku před samplem. Zero extra cost.
```glsl
vec2 grid = floor(uv * blockCount) / blockCount;
vec4 col = texture(iChannel0, grid);
```
Tweak: `blockCount` (200 = jemná mozaika, 30 = retro kostky, 8 = minecraft)

### B) Scanlines (CRT)
Horizontální proužky přes obraz. Free.
```glsl
float scan = sin(uv.y * lineCount) * strength;
col.rgb -= scan;
```
Tweak: `lineCount` (300–600 = CRT), `strength` (0.05–0.15)

### C) Vignette
Tmavé rohy, starý film vibe. Free.
```glsl
float dist = length(uv - 0.5);
col.rgb *= 1.0 - dist * strength;
```
Tweak: `strength` (0.5 = subtle, 1.5 = heavy)

### D) Posterize / color quantize
Redukce barev na N úrovní, 8-bit/Gameboy look. Free.
```glsl
col.rgb = floor(col.rgb * levels) / levels;
```
Tweak: `levels` (3 = hard, 8 = subtilní)

### E) Kaleidoskop (2× mirror)
4-segment symetrické zrcadlo. Free.
```glsl
vec2 k = abs(uv - 0.5) + 0.5;
col = texture(iChannel0, k);
```
Tweak: nic, jen on/off

### F) Wave UV distortion
Vlnění obrazu, "water" vibe. Free.
```glsl
uv.x += sin(uv.y * freq + time) * amplitude;
col = texture(iChannel0, uv);
```
Tweak: `freq` (10–30), `amplitude` (0.005–0.02)

### G) Hue shift
Rotace barev kolem hue osy. Free-ish (8 řádků hsv konverze navíc).
```glsl
vec3 hsv = rgb2hsv(col.rgb);
hsv.x += shift;
col.rgb = hsv2rgb(hsv);
```
Tweak: `shift` (0–1 = full cycle)

### H) Invert flash
Překlopení barev na prahu, disco/punk moment. Free.
```glsl
if (trigger > threshold) col.rgb = 1.0 - col.rgb;
```
Tweak: `threshold` (0.7–0.9)

### I) Duotone / 2-tone remap
Nahradí barvy videa mixem 2 palet, jak Spotify cover. Free.
```glsl
float luma = dot(col.rgb, vec3(0.299, 0.587, 0.114));
col.rgb = mix(darkColor, lightColor, luma);
```
Tweak: `darkColor`, `lightColor` (mohou přijít z mood)

### J) Mirror flip
Překlopí půlku obrazu na druhou. Free.
```glsl
if (uv.x > 0.5) uv.x = 1.0 - uv.x;
col = texture(iChannel0, uv);
```
Tweak: nic, jen směr mirroru

## Cenová tabulka (odhady)

| Efekt | Extra texture reads | Math cost |
|---|---|---|
| Současný shader | 4 (3 CA + 1 feedback) | low |
| + Pixelation | 0 | 0 |
| + Scanlines | 0 | ~2 ops |
| + Vignette | 0 | ~3 ops |
| + Posterize | 0 | ~3 ops |
| + Kaleidoskop | 0 (nahrazuje sample) | ~2 ops |
| + Wave distortion | 0 | ~3 ops |
| + Hue shift | 0 | ~15 ops (rgb2hsv matika) |
| + Invert flash | 0 | 1 if |

V součtu: i kdybychom přidali 4-5 efektů k současným, pořád jsme daleko
pod limitem 60 FPS na Vega 7. Bottleneck je feedback buffer (druhý
texture read), ne ty samotné efekty.

## Video sampling — brainstorm

### Kolik a co
- **4–6 krátkých klipů**, každý 5–10 s, total ~30–60 s
- Ideálně různé "vizuální teploty" — pomalé/rychlé, světlé/tmavé,
  abstraktní/konkrétní, aby shader měl co ohýbat

### Kandidáti obsahu
- Abstraktní pohyb (macro shots vody, ohně, kouře)
- Timelapse (mraky, city nightlife)
- Retro footage (8mm, VHS záznamy, public domain film)
- Archivní Prelinger collection (archive.org, creative commons)
- Vlastní footage z mobilu (procházka městem, les)

Vhodnější spíš bez lidí nebo jen siluety — efekty hodně ohnou obsah,
na lidských tvářích to vypadá kreepy.

### Přechody
1. **Hard cut** každých N sekund (nejjednodušší, jen `video.currentTime = ...`)
2. **Crossfade** mezi 2 klipy (lerp v videoCtx nebo druhý video element)
3. **Beat-triggered cut** (střih na silný beat, pointe = hudba řídí střih)
4. **Mood-triggered cut** (při velké změně valence/arousal přepnout)

Nejlíp: začít s **hard cut na timer**, pak zkusit **beat-triggered** pokud
zbyde čas.

### Praktický postup
- Stáhnout/natočit 4-6 klipů
- Sestřihat v DaVinci/ffmpeg do jednoho ~30s .mp4 souboru
- Pustit jako loop přes současný `video` element
- Střih řídit buď natvrdo v editoru (jednodušší), nebo runtime skokem
  na `video.currentTime = markery[i]`

## Plán dopsání shaderu

1. Vybrat 4–6 efektů z tohoto katalogu
2. Rozhodnout audio mapping pro každý (bass / mid / high / beat / val / aro)
3. Sestřihat video test set
4. Zapsat nové efekty do `shaders/video_reactive.js`
5. Vyzkoušet na videu + mikrofonu, tuningovat magická čísla
6. Explain-back: umí Jáchym vysvětlit každý řádek
