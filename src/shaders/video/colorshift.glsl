// Fragment shader: Color shift.
// Rotates the hue of the whole image around the colour wheel by bass and mid.
// Unlike posterize the colours actually "creep" around, so a rainbow
// Mandelbrot has a totally different overall hue on a strong beat than in
// silence. Trick: RGB -> HSV, add to H, HSV -> RGB.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;
// Spectral centroid 0..1, the "brightness" of the sound (high vs low).
// Used as the hue anchor: dark deep sound = one tint, sharp bright sound
// = another. We used to have uDominantNote (chromagram) here but this
// module does not use harmonic features.
uniform float     uCentroid;

out vec4 outColor;

// Standard RGB -> HSV recipe from shadertoy. Returns H in [0,1].
vec3 rgbToHsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

// And HSV -> RGB the other way.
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
  vec2 videoUv = centered + 0.5;

  vec3 color = texture(iChannel0, videoUv).rgb;

  // sqrt() curve on audio input. Even quiet bass (0.1) gives a visible
  // shift. Without it most music sat in 0.2..0.4 and the hue barely moved.
  float bassBoost = sqrt(uBass);
  float midBoost  = sqrt(uMid);
  float highBoost = sqrt(uHigh);

  // Hue shift = centroid (anchor by "brightness") + audio bands + drift.
  // Centroid moves with the character of the sound (bass = 0, cymbals
  // = ~1) so hue follows the atmosphere of the track instead of the melody.
  float timeDrift = uClipTime * 0.05;
  vec3 hsv = rgbToHsv(color);
  hsv.x = fract(hsv.x + uCentroid + timeDrift + bassBoost * 0.8 + midBoost * 0.4 + highBoost * 0.3);
  // saturation: pull low values up so even grey pixels become colourful
  hsv.y = clamp(hsv.y + 0.3 + bassBoost * 0.4, 0.0, 1.0);

  outColor = vec4(hsvToRgb(hsv), 1.0);
}
