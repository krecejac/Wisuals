# Wisuals

Interaktivní webový vizualizér hudebního signálu v reálném čase. Bakalářská práce, ČVUT FIT, 2026.
Autor: Jáchym Křeček.

Aplikace v prohlížeči získává zvuk ze vstupu (loopback zvukové karty nebo mikrofon), v reálném čase z něj počítá BPM, beat, tóninu, akordy a náladu, a podle toho mění vizuál. Tři moduly:

- **Retro** — synthwave krajina (modul 1)
- **Mood** — částice reagující na náladu (modul 2)
- **Clips** — videoklipy s možností změn (modul 3)

## Použití aplikace online

1. Otevřete prohlížeč. Podporovány jsou chromium based prohlížeče (Chrome, Brave, Edge) a Firefox (s menšími technickými komplikacemi, viz Výběr audio vstupu).
2. V prohlížeči přejděte na <https://wisuals.netlify.app>.
3. Na úvodní stránce vyberte zdroj zvuku (sekce Výběr audio vstupu).
4. Měli byste vidět jednotlivé moduly vizualizací a jejich ovládání. Pokud nevidíte, zkuste sekci Běžné problémy.

### Výběr audio vstupu

Máte dvě možnosti: sdílet zvuk přes okno prohlížeče, nebo zapojit mikrofon.

**1. Okno prohlížeče**

Nejjednodušší varianta pro chromium based prohlížeče (Brave, Chrome). Klikněte na druhé tlačítko na úvodní stránce — **share a browser tab**. Vyskočí dialog, kde vyberete okno s hudbou. Nezapomeňte zapnout **Also share tab audio**. Tím získá aplikace čisté audio rovnou v prohlížeči.

![dialogové okno](https://gitlab.fit.cvut.cz/-/project/97803/uploads/6324971a6f5915646875030b5d366eda/image.png)

Pozor: Firefox na Ubuntu nedovoluje sdílet audio přímo v prohlížeči — v tom případě použijte druhou variantu. U chromium prohlížečů navíc kvůli bezpečnosti zůstává i ve fullscreenu lišta s upozorněním, že sdílíte okno. Obě omezení vycházejí z bezpečnostních opatření prohlížečů.

**2. Mikrofon**

Stabilnější napříč OS a browsery, ale občas vyžaduje mírný setup. Klikněte na první tlačítko a řiďte se nápovědou. Připojte libovolný mikrofon. Připojený zabudovaný mikrofon **NENÍ DOPORUČOVÁNO** kvůli kvalitě vstupu, můžete použít loopback audio driver:

- **Linux:** zapněte defaultní pavucontrol → záložka Recording (Záznam) přepojte aktivní záznam na "monitor of" zvukové karty, pak pusťte hudbu v libovolné aplikaci.
- **Windows:** nainstalujte VB-Audio Cable (<https://vb-audio.com/Cable/>) a ve webu vyberte VB-CABLE Virtual Audio Device. Pokud nechcete nic instalovat, v Sound Control Panel → Recording klikněte pravým Stereo Mix → enable a vyberte ho ve webu. Pozor: u Stereo Mix musí mít zařízení slyšitelnou úroveň hlasitosti.
- **macOS:** virtuální audio driver BlackHole (<https://existential.audio/blackhole/>) nebo jakákoliv alternativa.

Můžete použít i externí HW zařízení (externí zvukovou kartu apod.). Pokud máte vlastní audio driver, který vám audio vstup poskytne, neváhejte jej použít.

## Běžné problémy

- **Po startu vidím černou obrazovku.** Některé moduly potřebují pár sekund na načtení (hlavně Clips kvůli video texturám). Pokud černá obrazovka nezmizí ani po 10 sekundách, přepněte na jiný modul a zpět.
- **Vizualizace nereaguje na hudbu.** Zkontrolujte, že je správně vybraný audio vstup a že v něm něco hraje. V debug panelu (ikona Features) by se měly objevovat hodnoty signálu a měnit se.
- **Lišta "Sdílíte kartu" mě ruší ve fullscreenu.** Chromium prohlížeče tuhle lištu kvůli bezpečnosti nedají skrýt. Pokud potřebujete čistý fullscreen (např. pro projekci), použijte variantu s mikrofonem a loopbackem.
- **Připojil jsem Bluetooth sluchátka a aplikace nereaguje jak by měla.** BT sluchátka v handsfree profilu (HFP/HSP) skrz loopback ořezávají výšky a detekce akordů/tóniny je horší. Přepněte na normální profil (A2DP) nebo použijte drát.
- **Firefox: dialog Share Tab Audio se nezobrazuje.** Firefox tuhle funkci stabilně nepodporuje, hlavně na Linuxu. Použijte mikrofonovou variantu s loopback driverem.
- **Modul Clips se nenačítá.** Na AMD Renoir GPU v Chrome/Brave byla dříve zaznamenána chyba — hardware video decode shazuje GPU proces. Mělo by vám vyskočit upozornění, ale pokud ne, otevřete `brave://flags` nebo `chrome://flags` a zapněte Hardware acceleration.

![Nastavení flags](https://gitlab.fit.cvut.cz/-/project/97803/uploads/b2966bd38b77d6cdb3fa31cad881f568/image2.png)

## Struktura projektu

```
krecejac_thesis/
  src/                         finální aplikace v1.1
    index.html                 landing + UI
    app.js                     řadič modulů
    app.css
    debug_panel.js
    audio_features/            BPM, beat, tónina, akordy, nálada
    modules/
      retro/                   Retro - synthwave krajina (modul 1)
      flow/                    Mood - částice (modul 2)
      video/                   Clips - reaktivní klipy (modul 3)
    shaders/                   GLSL shadery pro každý modul
  krecejac_bachelor_thesis.pdf
  README.md
```

---

# Wisuals (English)

Interactive web-based real-time music signal visualizer. Bachelor thesis, CTU FIT, 2026.
Author: Jáchym Křeček.

The app captures audio from the input (sound card loopback or microphone) directly in the browser, computes BPM, beat, key, chords and mood in real time, and drives the visuals from that. Three modules:

- **Retro** — synthwave landscape (module 1)
- **Mood** — particles reacting to mood (module 2)
- **Clips** — video clips with effects (module 3)

## Using the online app

1. Open a browser. Supported are Chromium-based browsers (Chrome, Brave, Edge) and Firefox (with minor technical limitations, see Choosing the audio input).
2. Go to <https://wisuals.netlify.app>.
3. On the landing page choose the audio source (see Choosing the audio input).
4. You should see the visualization modules and their controls. If you don't, check the Common problems section.

### Choosing the audio input

Two options: share audio through a browser tab, or plug in a microphone.

**1. Browser tab**

Simplest option for Chromium-based browsers (Brave, Chrome). Click the second button on the landing page — **share a browser tab**. A dialog pops up where you pick the tab playing music. Don't forget to enable **Also share tab audio**. The app then gets clean audio straight in the browser.

![dialog window](https://gitlab.fit.cvut.cz/-/project/97803/uploads/6324971a6f5915646875030b5d366eda/image.png)

Note: Firefox on Ubuntu doesn't allow sharing audio from the browser — in that case use the second option. In Chromium browsers a notification bar saying you're sharing a tab stays visible even in fullscreen for security reasons. Both come from browser security policies.

**2. Microphone**

More stable across OS and browsers but sometimes needs a small setup. Click the first button and follow the help. A built-in microphone is **NOT RECOMMENDED** for input quality reasons — use a loopback driver instead.

- **Linux:** in pavucontrol → Recording tab, switch the active recording source to "monitor of" your sound card, then play music in any app.
- **Windows:** install VB-Audio Cable (<https://vb-audio.com/Cable/>) and pick VB-CABLE Virtual Audio Device in the web app. Or, with no install: Sound Control Panel → Recording → Enable Stereo Mix, then pick Stereo Mix in the web app. Note: with Stereo Mix the device volume has to be audible.
- **macOS:** a virtual audio driver like BlackHole (<https://existential.audio/blackhole/>) or similar.

External hardware audio devices (external sound cards etc.) also work. If you have a different audio driver that makes it run, feel free to use it — this is just a guide.

## Common problems

- **The screen is black after starting the app.** Some modules need a few seconds to load (mainly Clips, due to video textures). If the black screen doesn't clear after 10 seconds, switch to a different module and back.
- **The visualization doesn't react to music.** Check that the audio input is correctly selected and that something is actually playing on it. In the debug panel (Features icon) the signal values should appear and change.
- **The "You're sharing a tab" bar bothers me in fullscreen.** Chromium browsers won't let this bar be hidden, for security reasons. If you need clean fullscreen (e.g. for projection), use the microphone option with a loopback driver.
- **I connected Bluetooth headphones and the app doesn't react properly.** BT headphones in the handsfree profile (HFP/HSP) cut high frequencies through loopback, which hurts chord/key detection. Switch to the normal profile (A2DP) or use a wired connection.
- **Firefox: the Share Tab Audio dialog doesn't appear.** Firefox doesn't reliably support this feature, especially on Linux. Use the microphone option with a loopback driver.
- **The Clips module doesn't load.** Previously observed on AMD Renoir GPUs in Chrome/Brave — hardware video decode crashes the GPU process. A warning should pop up, but if not, open `brave://flags` or `chrome://flags` and enable Hardware acceleration.

![Flags settings](https://gitlab.fit.cvut.cz/-/project/97803/uploads/b2966bd38b77d6cdb3fa31cad881f568/image2.png)

## Project layout

```
krecejac_thesis/
  src/                         final app v1.1
    index.html                 landing + UI
    app.js                     module orchestrator
    app.css
    debug_panel.js
    audio_features/            BPM, beat, key, chords, mood
    modules/
      retro/                   Retro - synthwave landscape (module 1)
      flow/                    Mood - particles (module 2)
      video/                   Clips - reactive video clips (module 3)
    shaders/                   GLSL shaders for each module
  krecejac_bachelor_thesis.pdf
  README.md
```

