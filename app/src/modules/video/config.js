// Video Reactive module config. Just data, no logic.
// Moved here so main.js is shorter and it is clear what is "settings" vs
// what is "code". When I want to change what plays, in what order or which
// shaders, I only touch this file.

export const CLIP_PATHS = [
  'clips/clip_01_clouds.mp4',
  'clips/clip_02_ink.mp4',
  'clips/clip_03_lines.mp4',
  'clips/clip_04_mandelbrot.mp4',
  'clips/clip_05_sea.mp4',
  'clips/clip_06_timelapse.mp4',
  'clips/clip_07_bettyboop.mp4',
  'clips/clip_08_felix.mp4',
  'clips/clip_09_superman.mp4',
  'clips/clip_10_steamboat.mp4',
];

// Beat-synced switching: after MIN_CLIP_MS we wait for the next beat. If
// no beat arrives by MAX_CLIP_MS we switch anyway (silence fallback).
export const MIN_CLIP_MS   = 12000;
export const MAX_CLIP_MS   = 18000;
export const TRANSITION_MS = 800;   // length of the crossfade between clips

// Render buffer size cap. On a 4K projector the backbuffer stops at
// 1920x1080 and the browser GPU upscales to screen. Otherwise it would crawl.
export const MAX_BUFFER_WIDTH  = 1920;
export const MAX_BUFFER_HEIGHT = 1080;

// Ring buffer for the tempo_scrub shader. We keep N downsampled video
// frames, then the shader reaches back in time and the image dances.
export const RING_SIZE = 24;
export const RING_W    = 480;
export const RING_H    = 270;

// SHADER FILES.
// All glsl files are fetched at startup in parallel.
export const SHADER_FILES = {
  vertex:          '../../shaders/video/vertex.glsl',
  copy:            '../../shaders/video/copy.glsl',
  polish:          '../../shaders/video/polish.glsl',
  pixelation:      '../../shaders/video/pixelation.glsl',
  scanlines:       '../../shaders/video/scanlines.glsl',
  kaleidoscope:    '../../shaders/video/kaleidoscope.glsl',
  posterize:       '../../shaders/video/posterize.glsl',
  colorshift:      '../../shaders/video/colorshift.glsl',
  tempo_scrub:     '../../shaders/video/tempo_scrub.glsl',
  feedback_trails: '../../shaders/video/feedback_trails.glsl',
  glitch:          '../../shaders/video/glitch.glsl',
  edge:            '../../shaders/video/edge.glsl',
  datamosh:        '../../shaders/video/datamosh.glsl',
  halftone:        '../../shaders/video/halftone.glsl',
  barrel:          '../../shaders/video/barrel.glsl',
  bulge:           '../../shaders/video/bulge.glsl',
};

// The order in this array determines the indices used in CLIP_TO_SHADER.
// "name" must match the key in SHADER_FILES.
export const SHADER_VARIANTS = [
  { name: 'pixelation'      },  // 0
  { name: 'scanlines'       },  // 1
  { name: 'kaleidoscope'    },  // 2
  { name: 'posterize'       },  // 3
  { name: 'colorshift'      },  // 4
  { name: 'tempo_scrub'     },  // 5
  { name: 'feedback_trails' },  // 6, echoes / motion trails
  { name: 'glitch'          },  // 7, broken tv / band shift
  { name: 'edge'            },  // 8, sobel line art
  { name: 'datamosh'        },  // 9, noise-based smear
  { name: 'halftone'        },  // 10, comic dot pattern
  { name: 'barrel'          },  // 11, fisheye / CRT warp
  { name: 'bulge'           },  // 12, local lens bulge
];

// Clip -> POOL of shader pairs. Each clip has a list of approved pairs
// (primary, secondary). When we switch to a clip we pick one random pair.
// The first entry [0] is the "opener", used at app start, so clip 1's
// opener is the pair I think looks the most wow.
// The clip goes through primary, then secondary on top of its output (stack).
// Secondary = null means "primary only".
export const CLIP_TO_SHADER = [
  // clip_01 clouds. My pick. The edge chain works on clouds in general,
  // feedback_trails -> colorshift is the strongest opener.
  [
    { primary: 6,  secondary: 4 },   // feedback_trails -> colorshift (OPENER)
    { primary: 8,  secondary: 6 },   // edge -> feedback_trails
    { primary: 6,  secondary: 8 },   // feedback_trails -> edge
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift
    { primary: 6,  secondary: 3 },   // feedback_trails -> posterize
    // edge -> X (all except halftone, kaleidoscope, both break line art)
    { primary: 8,  secondary: 0 },   // edge -> pixelation
    { primary: 8,  secondary: 1 },   // edge -> scanlines
    { primary: 8,  secondary: 3 },   // edge -> posterize
    { primary: 8,  secondary: 4 },   // edge -> colorshift
    { primary: 8,  secondary: 7 },   // edge -> glitch
    { primary: 8,  secondary: 9 },   // edge -> datamosh
    { primary: 8,  secondary: 11 },  // edge -> barrel
    { primary: 8,  secondary: 12 },  // edge -> bulge
    // X -> edge (all except halftone, scanlines, kaleidoscope)
    { primary: 0,  secondary: 8 },   // pixelation -> edge
    { primary: 3,  secondary: 8 },   // posterize -> edge
    { primary: 4,  secondary: 8 },   // colorshift -> edge
    { primary: 5,  secondary: 8 },   // tempo_scrub -> edge
    { primary: 7,  secondary: 8 },   // glitch -> edge
    { primary: 9,  secondary: 8 },   // datamosh -> edge
    { primary: 11, secondary: 8 },   // barrel -> edge
    { primary: 12, secondary: 8 },   // bulge -> edge
  ],
  // clip_02 ink (drops). posterize -> edge is the TOP combo and is used
  // as the opener when the app switches to this clip.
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
  // clip_03 lines. glitch -> edge is the top, used as the opener.
  [
    { primary: 7,  secondary: 8 },   // glitch -> edge (TOP)
    { primary: 8,  secondary: 9 },   // edge -> datamosh
    { primary: 8,  secondary: 4 },   // edge -> colorshift
    { primary: 0,  secondary: 8 },   // pixelation -> edge
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift
    { primary: 5,  secondary: 8 },   // tempo_scrub -> edge
    { primary: 6,  secondary: 11 },  // feedback_trails -> barrel
  ],
  // clip_04 mandelbrot. edge -> colorshift is the top, used as the opener.
  // "double colorshift" = same shader twice in a row (2x hue shift).
  [
    { primary: 8,  secondary: 4 },   // edge -> colorshift (TOP)
    { primary: 2,  secondary: 4 },   // kaleidoscope -> colorshift
    { primary: 3,  secondary: 4 },   // posterize -> colorshift
    { primary: 4,  secondary: 4 },   // colorshift -> colorshift (double)
    { primary: 4,  secondary: 8 },   // colorshift -> edge
    { primary: 6,  secondary: 3 },   // feedback_trails -> posterize
    { primary: 6,  secondary: 4 },   // feedback_trails -> colorshift
  ],
  // clip_05 sea. No clear TOP, so the first entry in the list serves as the opener.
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
  // clip_06 timelapse. tempo_scrub -> posterize is the top, used as the opener.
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
  // Cartoony palette: halftone = dotted comic, barrel = old CRT tv, bulge = grimace.
  // clip_07 bettyboop. tempo_scrub -> colorshift is the top (same as clip 8).
  [
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift (TOP)
    { primary: 2,  secondary: 7 },   // kaleidoscope -> glitch
    { primary: 7,  secondary: 8 },   // glitch -> edge
    { primary: 11, secondary: 7 },   // barrel -> glitch
    { primary: 1,  secondary: 7 },   // scanlines -> glitch
  ],
  // clip_08 felix. tempo_scrub -> colorshift is the top, used as the opener.
  [
    { primary: 5,  secondary: 4 },   // tempo_scrub -> colorshift (TOP)
    { primary: 2,  secondary: 3 },   // kaleidoscope -> posterize
    { primary: 2,  secondary: 4 },   // kaleidoscope -> colorshift
    { primary: 3,  secondary: 4 },   // posterize -> colorshift
    { primary: 3,  secondary: 8 },   // posterize -> edge
    { primary: 3,  secondary: 0 },   // posterize -> pixelation
    { primary: 4,  secondary: 10 },  // colorshift -> halftone
  ],
  // clip_09 superman. tempo_scrub -> scanlines is the best, used as the opener.
  [
    { primary: 5,  secondary: 1 },   // tempo_scrub -> scanlines (TOP)
    { primary: 3,  secondary: 6 },   // posterize -> feedback_trails
    { primary: 3,  secondary: 8 },   // posterize -> edge
    { primary: 4,  secondary: 1 },   // colorshift -> scanlines
    { primary: 4,  secondary: 6 },   // colorshift -> feedback_trails
    { primary: 8,  secondary: 6 },   // edge -> feedback_trails
  ],
  // clip_10 steamboat willie. Two combos marked as best. The first one
  // (tempo_scrub -> posterize) is the opener, the second best (feedback ->
  // edge) sits right below it.
  [
    { primary: 5,  secondary: 3 },   // tempo_scrub -> posterize (TOP)
    { primary: 6,  secondary: 8 },   // feedback_trails -> edge (TOP)
    { primary: 1,  secondary: 11 },  // scanlines -> barrel
    { primary: 2,  secondary: 11 },  // kaleidoscope -> barrel
    { primary: 5,  secondary: 8 },   // tempo_scrub -> edge
    { primary: 10, secondary: 4 },   // halftone -> colorshift
  ],
];
