// Fragment shader - Posterize
// Kvantizuje barvy na N diskretnich urovni per kanal = plakatovy / komiksovy look.
// Vic basu = min urovni = vyraznejsi style (3 urovne pri bouracce vs 12 pri tichu).
// Funguje na RGB kazdy zvlast, takze prechody barev skacou po schodech.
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

  vec4 color = texture(iChannel0, videoUv);

  // posterize - kvantizace na "levels" urovni per kanal.
  // horni strop levels dycha v case - pomalu se hejbe mezi 8 a 14 takze
  // klip zacne treba pastelove a postupne se preklopi do grafickyho
  float levelsMax = 8.0 + 6.0 * (0.5 + 0.5 * sin(uClipTime * 0.15));
  // bass snizuje pocet urovni, mids ho dal stahnou jeste o kousek -
  // takze nahrane vokaly / nastroje obraz dal "zploschti" do plakatu
  float levels = mix(levelsMax, 3.0, uBass) - uMid * 4.0;
  levels = max(2.0, levels);  // pojistka aby se nedostalo na 0 / negativni
  color.rgb = floor(color.rgb * levels) / levels;

  outColor = color;
}
