// Fragment shader - Kaleidoscope
// Prejde do polarnich souradnic, slozi uhel do N segmentu se zrcadlenim
// a vrati se zpatky na kartezske. Vysledek je klasicka "kaleidoskopicka" symetrie.
// Pocet segmentu je fixni (6), bass ridi uhel rotace cele scenery.
// Na konci jeste udelame hue rotaci + sat boost, aby mandaly "pulzovaly barvou".
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;
// rms = prumerna hlasitost (0..1). Ridi slozitost mandaly - ticho = malo
// segmentu, hlasita pasaz = hodne. Drive jsem tu mel uArousal z MoodMapperu,
// ale tenhle modul nepouziva mood. RMS dela zhruba podobnou vec ("kolik se
// deje") jen bez harmonickeho/emocniho aspektu.
uniform float     uRms;

out vec4 outColor;

// HSV konverze - stejny recept jako v colorshift.glsl (GLSL nema includy
// takze duplikuju, je to par radku)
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

  // polar coords: uhel a vzdalenost od stredu
  float angle  = atan(centered.y, centered.x);
  float radius = length(centered);

  // rotace celeho obrazku - bass + highs + rms, takze hlasita skladba
  // ma rychlejsi rotaci uplne automaticky, bez nutnosti udero na rytmus
  angle += uBass * 2.0 + uHigh * 4.0 + uRms * 1.5;

  // pocet segmentu - rms dava baseline (ticho 4-5, hlasita pasaz 8-10) a
  // pomaly sin jeste trochu dychne. Round aby se nemenilo plynule mezi
  // segmenty, jinak pri prechodu 6->7 to jenom blikne.
  float baseSegments = 4.0 + uRms * 5.0;
  float segments = round(baseSegments + 1.5 * sin(uClipTime * 0.2));
  float segmentAngle = 6.2831853 / segments;  // 2*PI / N
  angle = mod(angle, segmentAngle);
  angle = abs(angle - segmentAngle * 0.5);

  // zpet na kartezske s puvodnim radiusem
  vec2 folded = vec2(cos(angle), sin(angle)) * radius;

  vec4 color = texture(iChannel0, folded + 0.5);

  // hue pulse - bas tahne odstin dokola, mid pridava sytost
  // fract() drzi hue v [0,1], jinak by se to prelilo a vypadalo divne
  vec3 hsv = rgbToHsv(color.rgb);
  hsv.x = fract(hsv.x + uBass * 0.5);
  hsv.y = clamp(hsv.y + uMid * 0.4, 0.0, 1.0);
  color.rgb = hsvToRgb(hsv);

  outColor = color;
}
