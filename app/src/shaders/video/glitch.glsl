// Fragment shader: Glitch.
// Splits the screen into horizontal bands and shifts some of them
// sideways by a pseudo-random amount. Shift updates every ~0.3s via
// uClipTime so the glitch pattern keeps rearranging. Bass scales how
// strong the shift is: silence stays calm, loud hits go chaotic.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;
// spectral flux, transient energy. Drives the glitch shift intensity and
// the RGB split. Used alongside bass so percussive hits (high flux)
// glitch more than just bass loudness alone would.
uniform float     uFlux;

out vec4 outColor;

// cheap 1D hash, just need values that look random
float hash1(float n) {
  return fract(sin(n) * 43758.5453);
}

void main() {
  vec2 uv = gl_FragCoord.xy / iResolution.xy;
  vec2 centered = uv - 0.5;

  // COVER MODE
  ivec2 videoSize = textureSize(iChannel0, 0);
  float videoAspect  = float(videoSize.x) / float(videoSize.y);
  float screenAspect = iResolution.x / iResolution.y;
  if (screenAspect > videoAspect) {
    centered.y *= videoAspect / screenAspect;
  } else {
    centered.x *= screenAspect / videoAspect;
  }
  vec2 videoUv = centered + 0.5;

  // split screen into ~40 horizontal bands. bigger = thinner stripes.
  float bandId = floor(videoUv.y * 40.0);

  // quantize time into ~3 slots per second so shifts do not flicker
  // every frame, they snap to a rhythm
  float timeSlot = floor(uClipTime * 3.0);
  float seed     = bandId + timeSlot * 17.0;

  // only shift some bands, not all. threshold at 0.75 means ~25% of bands
  // get glitched each time slot. feels more like a real glitch than a blur
  float gate = step(0.75, hash1(seed));

  // shift amount in UV space. sign flips so it can go either way.
  float shift = (hash1(seed + 3.7) - 0.5) * 0.2;

  // bass + flux drive intensity. Bass gives baseline energy, flux adds
  // a sharp kick on transients (kick, hihat). Without flux the glitch
  // moved only with the bass envelope and looked lazy.
  shift *= gate * (uBass * 1.2 + uFlux * 1.5);

  videoUv.x += shift;

  // RGB split: mid gives the baseline, flux adds punch on transients.
  float split = gate * (uMid * 0.006 + uFlux * 0.012);
  float r = texture(iChannel0, videoUv + vec2(split, 0.0)).r;
  float g = texture(iChannel0, videoUv).g;
  float b = texture(iChannel0, videoUv - vec2(split, 0.0)).b;

  outColor = vec4(r, g, b, 1.0);
}
