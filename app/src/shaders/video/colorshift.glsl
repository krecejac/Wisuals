// Fragment shader - Color shift
// Otaci hue celyho obrazu po barevnym kruhu podle basu a midu.
// Na rozdil od posterize tady barvy fakt "lezou" dokola, takze duhovy
// mandelbrot ma na silnej beat uplne jiny celkovy odstin nez v tichu.
// Trik: RGB -> HSV, pricteni k H, HSV -> RGB.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;
// spektralni centroid 0..1 - "jasnost" zvuku (vysoke vs hluboke). Pouzivam
// ho jako kotvu pro hue: tmavy hluboky zvuk = jeden odstin, jasny ostry zvuk
// = jiny. Drive jsem tu mel uDominantNote (chromagram), ale tento modul
// nepouziva harmonicke priznaky.
uniform float     uCentroid;

out vec4 outColor;

// standardni RGB -> HSV recept ze shadertoy, vraci H v [0,1]
vec3 rgbToHsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

// a zpatky HSV -> RGB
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

  // sqrt() krivka audio vstupu - i tichy bas (0.1) uz dela viditelny posun,
  // bez ni se vetsina hudby pohybovala v 0.2-0.4 a hue se sotva hnul
  float bassBoost = sqrt(uBass);
  float midBoost  = sqrt(uMid);
  float highBoost = sqrt(uHigh);

  // posun hue = centroid (kotva podle "jasnosti" zvuku) + audio pasma + drift.
  // Centroid se meni s charakterem zvuku (basa = 0, cinely = ~1), takze hue
  // sleduje atmosferu skladby misto melodie.
  float timeDrift = uClipTime * 0.05;
  vec3 hsv = rgbToHsv(color);
  hsv.x = fract(hsv.x + uCentroid + timeDrift + bassBoost * 0.8 + midBoost * 0.4 + highBoost * 0.3);
  // saturace: pretahnu nizke hodnoty nahoru aby i sede pixely byly barevne
  hsv.y = clamp(hsv.y + 0.3 + bassBoost * 0.4, 0.0, 1.0);

  outColor = vec4(hsvToRgb(hsv), 1.0);
}
