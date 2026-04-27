// Konfigurace Video Reactive modulu - jen data, zadna logika.
// Dal jsem to sem aby main.js byl kratsi a bylo jasne "tohle je nastaveni"
// vs "tohle je kod". Kdyz menim co hrat / v jakem poradi / jake shadery,
// stacim sahnout sem.

export const CLIP_PATHS = [
  'videos/clips/clip_01_clouds.mp4',
  'videos/clips/clip_02_ink.mp4',
  'videos/clips/clip_03_lines.mp4',
  'videos/clips/clip_04_mandelbrot.mp4',
  'videos/clips/clip_05_sea.mp4',
  'videos/clips/clip_06_timelapse.mp4',
  'videos/clips/clip_07_bettyboop.mp4',
  'videos/clips/clip_08_felix.mp4',
  'videos/clips/clip_09_superman.mp4',
  'videos/clips/clip_10_steamboat.mp4',
];

// beat-synced switching: po MIN_CLIP_MS cekame na nejblizsi beat. Kdyz
// beat nedorazi do MAX_CLIP_MS, prepneme natvrdo (fallback pro ticho).
export const MIN_CLIP_MS   = 12000;
export const MAX_CLIP_MS   = 18000;
export const TRANSITION_MS = 800;   // delka crossfade mezi klipy

// cap pro velikost render bufferu - na 4K projektoru se backbuffer zastavi
// na 1920x1080 a browser to pak GPU upscalne. Jinak by to slapalo pomalu.
export const MAX_BUFFER_WIDTH  = 1920;
export const MAX_BUFFER_HEIGHT = 1080;

// ring buffer pro tempo_scrub shader - drzime N downsamplovanych framu
// videa, shader si pak sahne "zpetne v case" a obraz tanci.
export const RING_SIZE = 24;
export const RING_W    = 480;
export const RING_H    = 270;

// prah pro "silny beat". EMA smoothed bass range je cca 0..0.6, nad 0.45 uz
// je silny kop a triggneme random event (zoom punch / rgb tear).
export const STRONG_BEAT_THRESHOLD = 0.45;

// --- SHADER SOUBORY ---
// Vsechny glsl se stahnou naraz pres fetch() pri startu.
export const SHADER_FILES = {
  vertex:          'shaders/vertex.glsl',
  copy:            'shaders/copy.glsl',
  polish:          'shaders/polish.glsl',
  overlay:         'shaders/overlay.glsl',
  pixelation:      'shaders/pixelation.glsl',
  scanlines:       'shaders/scanlines.glsl',
  kaleidoscope:    'shaders/kaleidoscope.glsl',
  posterize:       'shaders/posterize.glsl',
  colorshift:      'shaders/colorshift.glsl',
  tempo_scrub:     'shaders/tempo_scrub.glsl',
  feedback_trails: 'shaders/feedback_trails.glsl',
  glitch:          'shaders/glitch.glsl',
  edge:            'shaders/edge.glsl',
  datamosh:        'shaders/datamosh.glsl',
  halftone:        'shaders/halftone.glsl',
  barrel:          'shaders/barrel.glsl',
  bulge:           'shaders/bulge.glsl',
};

// Poradi v tomhle poli urcuje indexy pouzite v CLIP_TO_SHADER.
// "name" musi sedet s klicem v SHADER_FILES.
export const SHADER_VARIANTS = [
  { name: 'pixelation'      },  // 0
  { name: 'scanlines'       },  // 1
  { name: 'kaleidoscope'    },  // 2
  { name: 'posterize'       },  // 3
  { name: 'colorshift'      },  // 4
  { name: 'tempo_scrub'     },  // 5
  { name: 'feedback_trails' },  // 6 - echoes / motion trails
  { name: 'glitch'          },  // 7 - broken tv / band shift
  { name: 'edge'            },  // 8 - sobel line art
  { name: 'datamosh'        },  // 9 - noise-based smear
  { name: 'halftone'        },  // 10 - comic dot pattern
  { name: 'barrel'          },  // 11 - fisheye / CRT warp
  { name: 'bulge'           },  // 12 - local lens bulge
];

// Klip -> POOL dvojic shaderu. Kazdy klip ma pole schvalenych dvojic
// (primary, secondary), pri prepnuti na klip se jedna vybere random.
// Prvni entry [0] je "opener" - pouzije se pri startu aplikace, takze
// vizitka klipu 1 je ta ktera mi prijde nejvic wow.
// Klip projde primary, pak secondary nad jeho vystupem (stack).
// Secondary = null znaci "jen primary".
export const CLIP_TO_SHADER = [
  // clip_01 clouds - muj vyber. Edge chain je na mraky univerzalni,
  // feedback_trails -> colorshift je nejsilnejsi otevirak.
  [
    { primary: 6,  secondary: 4 },   // feedback_trails -> colorshift (OPENER)
    { primary: 8,  secondary: 6 },   // edge -> feedback_trails
    { primary: 6,  secondary: 8 },   // feedback_trails -> edge
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift
    { primary: 6,  secondary: 3 },   // feedback_trails -> posterize
    // edge -> X (vse krome halftone, kaleidoscope - oboje rozbiji line art)
    { primary: 8,  secondary: 0 },   // edge -> pixelation
    { primary: 8,  secondary: 1 },   // edge -> scanlines
    { primary: 8,  secondary: 3 },   // edge -> posterize
    { primary: 8,  secondary: 4 },   // edge -> colorshift
    { primary: 8,  secondary: 7 },   // edge -> glitch
    { primary: 8,  secondary: 9 },   // edge -> datamosh
    { primary: 8,  secondary: 11 },  // edge -> barrel
    { primary: 8,  secondary: 12 },  // edge -> bulge
    // X -> edge (vse krome halftone, scanlines, kaleidoscope)
    { primary: 0,  secondary: 8 },   // pixelation -> edge
    { primary: 3,  secondary: 8 },   // posterize -> edge
    { primary: 4,  secondary: 8 },   // colorshift -> edge
    { primary: 5,  secondary: 8 },   // tempo_scrub -> edge
    { primary: 7,  secondary: 8 },   // glitch -> edge
    { primary: 9,  secondary: 8 },   // datamosh -> edge
    { primary: 11, secondary: 8 },   // barrel -> edge
    { primary: 12, secondary: 8 },   // bulge -> edge
  ],
  // clip_02..10: zatim single entry (nevybrano). Az rekne co se mu libi,
  // doplnime dalsi kombinace do poolu.
  // clip_02 ink (drops) - posterize -> edge je TOP kombinace, bere se jako opener
  // kdyz appka na tento klip prepne.
  [
    { primary: 3,  secondary: 8 },   // posterize -> edge (TOP)
    { primary: 2,  secondary: 4 },   // kaleidoscope -> colorshift
    { primary: 2,  secondary: 6 },   // kaleidoscope -> feedback_trails
    { primary: 2,  secondary: 8 },   // kaleidoscope -> edge
    { primary: 2,  secondary: 10 },  // kaleidoscope -> halftone
    { primary: 3,  secondary: 4 },   // posterize -> colorshift
    { primary: 3,  secondary: 6 },   // posterize -> feedback_trails
    { primary: 4,  secondary: 6 },   // colorshift -> feedback_trails
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift
    { primary: 6,  secondary: 4 },   // feedback_trails -> colorshift
  ],
  // clip_03 lines - glitch -> edge je top, bere se jako opener
  [
    { primary: 7,  secondary: 8 },   // glitch -> edge (TOP)
    { primary: 8,  secondary: 9 },   // edge -> datamosh
    { primary: 8,  secondary: 4 },   // edge -> colorshift
    { primary: 0,  secondary: 8 },   // pixelation -> edge
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift
    { primary: 5,  secondary: 8 },   // tempo_scrub -> edge
    { primary: 6,  secondary: 11 },  // feedback_trails -> barrel
  ],
  // clip_04 mandelbrot - edge -> colorshift je top, bere se jako opener.
  // "double colorshift" = stejny shader dvakrat za sebou (2x hue shift).
  [
    { primary: 8,  secondary: 4 },   // edge -> colorshift (TOP)
    { primary: 2,  secondary: 4 },   // kaleidoscope -> colorshift
    { primary: 3,  secondary: 4 },   // posterize -> colorshift
    { primary: 4,  secondary: 4 },   // colorshift -> colorshift (double)
    { primary: 4,  secondary: 8 },   // colorshift -> edge
    { primary: 6,  secondary: 3 },   // feedback_trails -> posterize
    { primary: 6,  secondary: 4 },   // feedback_trails -> colorshift
  ],
  // clip_05 sea - bez TOP, takze jako opener beru prvni z jeho seznamu
  [
    { primary: 3,  secondary: 4 },   // posterize -> colorshift (opener)
    { primary: 4,  secondary: 4 },   // colorshift -> colorshift (double)
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift
    { primary: 5,  secondary: 8 },   // tempo_scrub -> edge
    { primary: 6,  secondary: 4 },   // feedback_trails -> colorshift
    { primary: 7,  secondary: 4 },   // glitch -> colorshift
    { primary: 7,  secondary: 2 },   // glitch -> kaleidoscope
    { primary: 8,  secondary: 4 },   // edge -> colorshift
    { primary: 8,  secondary: 6 },   // edge -> feedback_trails
    { primary: 8,  secondary: 2 },   // edge -> kaleidoscope
  ],
  // clip_06 timelapse - tempo_scrub -> posterize je top, bere se jako opener
  [
    { primary: 5,  secondary: 3 },   // tempo_scrub -> posterize (TOP)
    { primary: 3,  secondary: 4 },   // posterize -> colorshift
    { primary: 4,  secondary: 3 },   // colorshift -> posterize
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift
    { primary: 6,  secondary: 4 },   // feedback_trails -> colorshift
    { primary: 7,  secondary: 4 },   // glitch -> colorshift
    { primary: 8,  secondary: 4 },   // edge -> colorshift
    { primary: 9,  secondary: 1 },   // datamosh -> scanlines
    { primary: 2,  secondary: 2 },   // kaleidoscope -> kaleidoscope (double)
    { primary: 6,  secondary: 9 },   // feedback_trails -> datamosh
  ],
  // cartoony: halftone = dotted comic, barrel = stara CRT tv, bulge = grimasa
  // clip_07 bettyboop - tempo_scrub -> colorshift je top (stejne jako klip 8)
  [
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift (TOP)
    { primary: 2,  secondary: 7 },   // kaleidoscope -> glitch
    { primary: 7,  secondary: 8 },   // glitch -> edge
    { primary: 11, secondary: 7 },   // barrel -> glitch
    { primary: 1,  secondary: 7 },   // scanlines -> glitch
  ],
  // clip_08 felix - tempo_scrub -> colorshift je top, bere se jako opener
  [
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift (TOP)
    { primary: 2,  secondary: 3 },   // kaleidoscope -> posterize
    { primary: 2,  secondary: 4 },   // kaleidoscope -> colorshift
    { primary: 3,  secondary: 4 },   // posterize -> colorshift
    { primary: 3,  secondary: 8 },   // posterize -> edge
    { primary: 3,  secondary: 0 },   // posterize -> pixelation
    { primary: 4,  secondary: 10 },  // colorshift -> halftone
  ],
  // clip_09 superman - tempo_scrub -> scanlines je best, bere se jako opener
  [
    { primary: 5,  secondary: 1 },   // tempo_scrub -> scanlines (TOP)
    { primary: 3,  secondary: 6 },   // posterize -> feedback_trails
    { primary: 3,  secondary: 8 },   // posterize -> edge
    { primary: 4,  secondary: 1 },   // colorshift -> scanlines
    { primary: 4,  secondary: 6 },   // colorshift -> feedback_trails
    { primary: 8,  secondary: 6 },   // edge -> feedback_trails
  ],
  // clip_10 steamboat willie - dve kombinace oznacil jako best, jako opener beru
  // prvni z nich (tempo_scrub -> posterize), druhy best (feedback -> edge) dam hned pod nej
  [
    { primary: 5,  secondary: 3 },   // tempo_scrub -> posterize (TOP)
    { primary: 6,  secondary: 8 },   // feedback_trails -> edge (TOP)
    { primary: 1,  secondary: 11 },  // scanlines -> barrel
    { primary: 2,  secondary: 11 },  // kaleidoscope -> barrel
    { primary: 5,  secondary: 8 },   // tempo_scrub -> edge
    { primary: 10, secondary: 4 },   // halftone -> colorshift
  ],
];
