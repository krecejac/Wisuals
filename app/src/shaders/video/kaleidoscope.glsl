// Fragment shader: Kaleidoscope.
// Convert to polar coords, fold the angle into N mirrored segments, then
// back to cartesian. The result is the classic kaleidoscope symmetry.
// Segment count is dynamic (driven by uRms), bass drives the rotation
// angle of the whole scene. At the end we do a hue rotation + sat boost
// so the mandalas "pulse with colour".
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;
// rms = average loudness (0..1). Drives the mandala complexity. Silence
// = few segments, loud part = many. We used to have uArousal from the
// MoodMapper here, but this module does not use mood. RMS does roughly
// the same thing ("how much is going on") just without the harmonic /
// emotional aspect.
uniform float     uRms;

out vec4 outColor;

// HSV conversion. Same recipe as in colorshift.glsl. GLSL has no includes
// so we duplicate, it is only a few lines.
vec3 rgbToHsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsvToRgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0/3.0, 1.0/3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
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

  // polar coords: angle and distance from the centre
  float angle  = atan(centered.y, centered.x);
  float radius = length(centered);

  // Rotate the whole picture: bass + highs + rms, so a loud track rotates
  // faster automatically without us having to chase the beat.
  angle += uBass * 2.0 + uHigh * 4.0 + uRms * 1.5;

  // Segment count: rms gives the baseline (silence 4..5, loud 8..10) and
  // a slow sin breathes a bit more on top. round() so the count does not
  // change continuously between segments, otherwise the 6->7 transition
  // would just blink.
  float baseSegments = 4.0 + uRms * 5.0;
  float segments = round(baseSegments + 1.5 * sin(uClipTime * 0.2));
  float segmentAngle = 6.2831853 / segments;  // 2*PI / N
  angle = mod(angle, segmentAngle);
  angle = abs(angle - segmentAngle * 0.5);

  // back to cartesian with the original radius
  vec2 folded = vec2(cos(angle), sin(angle)) * radius;

  vec4 color = texture(iChannel0, folded + 0.5);

  // Hue pulse: bass moves the tint around, mid adds saturation.
  // fract() keeps the hue in [0,1], otherwise it would wrap weirdly.
  vec3 hsv = rgbToHsv(color.rgb);
  hsv.x = fract(hsv.x + uBass * 0.5);
  hsv.y = clamp(hsv.y + uMid * 0.4, 0.0, 1.0);
  color.rgb = hsvToRgb(hsv);

  outColor = color;
}
