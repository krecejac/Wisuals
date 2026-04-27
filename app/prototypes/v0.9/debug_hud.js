// Debug HUD - D klavesou togglovany panel s FPS, BPM, audio pasmy, klipem,
// aktivnim shaderem a event dots. Vsechny IDcka jsou v video_reactive.html,
// tady si je jednou nacachujeme ve konstruktoru at v updatu nevolame
// getElementById 60x/s.
//
// FPS counter bezi porad (i kdyz je HUD skryty), aby po zapnuti hned ukazal
// realny pocet, ne "0". DOM updaty ale delame jen kdyz je panel viditelny.

export class DebugHud {
  constructor(rootElement) {
    this.rootElement = rootElement;
    this.visible = false;

    // FPS countdown - nascitavame framy a kazdou sekundu resetujeme
    this.fpsFrameCount = 0;
    this.fpsLastUpdate = 0;
    this.fpsCurrent    = 0;

    // reference na DOMky at nehledam podle ID kazdy frame
    this.elements = {
      bpm:       document.getElementById('dbg-bpm'),
      fps:       document.getElementById('dbg-fps'),
      bass:      document.getElementById('dbg-bass'),
      mid:       document.getElementById('dbg-mid'),
      high:      document.getElementById('dbg-high'),
      beatDot:   document.getElementById('dbg-beat'),
      clip:      document.getElementById('dbg-clip'),
      primary:   document.getElementById('dbg-primary'),
      secondary: document.getElementById('dbg-secondary'),
      overlay:   document.getElementById('dbg-overlay'),
      eventZoom: document.getElementById('dbg-ev-zoom'),
    };
  }

  toggle() {
    this.visible = !this.visible;
    this.rootElement.classList.toggle('visible', this.visible);
  }

  // zavolat jednou za frame z hlavni loop(). Pocita FPS bez ohledu na
  // visible - at po zapnuti hned vidime realny FPS.
  tickFps() {
    this.fpsFrameCount++;
    const nowMs = performance.now();
    if (nowMs - this.fpsLastUpdate >= 1000) {
      this.fpsCurrent    = this.fpsFrameCount;
      this.fpsFrameCount = 0;
      this.fpsLastUpdate = nowMs;
    }
  }

  // 'state' je plain object s tim co chceme zobrazit. Drzim ho jako plain
  // JSON-like at HUD nemusi znat jak vypadaji insidy hlavniho modulu.
  update(state) {
    if (!this.visible) return;

    const features = state.features;
    this.elements.bpm.textContent = features.bpm ? Math.round(features.bpm) : '--';
    this.elements.fps.textContent = this.fpsCurrent;

    this.elements.bass.style.width = (features.bass / 255 * 100) + '%';
    this.elements.mid.style.width  = (features.mid  / 255 * 100) + '%';
    this.elements.high.style.width = (features.high / 255 * 100) + '%';

    this.elements.beatDot.classList.toggle('on', features.isBeat);

    this.elements.clip.textContent      = `${state.clipIndex + 1}/${state.clipCount}`;
    this.elements.primary.textContent   = state.primaryName;
    this.elements.secondary.textContent = state.secondaryName;
    this.elements.overlay.textContent   = state.overlayEnabled ? 'ON' : 'OFF';

    // zoom event dot - binarni, nad 0.5 se rozsviti. Jinak by se rozvleceny
    // decay projevoval jako postupne prskani a bylo by to nepouzivatelne.
    this.elements.eventZoom.classList.toggle('on', state.zoomPunch > 0.5);
  }
}
