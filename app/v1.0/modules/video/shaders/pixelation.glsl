// Fragment shader - Pixelation
// Snapuje UV na pravidelnou mrizku, takze misto plynuleho videa dostanem "lego" pixely.
// Pocet pixelu na radku je od 300 (skoro plynule) po 60 (velmi hrube) podle uBass.
// Cover mode aspect korekci ma kazdy shader kopii, je to par radku a GLSL nema includy.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;

out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy / iResolution.xy;
  vec2 centered = uv - 0.5;

  // COVER MODE - video vyplni obrazovku, preteky se orezou
  ivec2 videoSize = textureSize(iChannel0, 0);
  float videoAspect  = float(videoSize.x) / float(videoSize.y);
  float screenAspect = iResolution.x / iResolution.y;
  if (screenAspect > videoAspect) {
    centered.y *= videoAspect / screenAspect;
  } else {
    centered.x *= screenAspect / videoAspect;
  }
  vec2 videoUv = centered + 0.5;

  // pixelizace - snap UV na mrizku. Vic basu = min pixelu na radku = vetsi hrube bloky.
  // horni strop "jemnosti" dycha v case (200-400) aby klip postupne
  // prechazel z jemnyho rastru do drsnyho 8bit lookingu
  float pixelsMax = 200.0 + 200.0 * (0.5 + 0.5 * sin(uClipTime * 0.25));
  float pixelsPerRow = mix(pixelsMax, 60.0, uBass);
  vec2 snapped = floor(videoUv * pixelsPerRow) / pixelsPerRow;

  vec4 color = texture(iChannel0, snapped);
  // highs (sykavky/cinely) rozsviti obraz - jednoducha multiplikace na konci
  color.rgb *= 1.0 + uHigh * 0.5;
  outColor = color;
}
