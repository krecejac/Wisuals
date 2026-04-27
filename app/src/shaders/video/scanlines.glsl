// Fragment shader - Scanlines
// Simuluje stare CRT obrazovky - pres video kresli vodorovne tmave linky.
// Intenzita tmavnuti jede podle basu (ticho = jemne, bass = vyrazne tmavy pruh).
// Pocet linek je fixni (240 per obrazovka), jen zesiluje/zeslabuje se.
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

  // scanlines - sin vlna vertikalne, 240 cyklu per vyska = 240 linek.
  // fazi posouvame v case aby linky pomalu lezly dolu jak stare CRT
  // co ztratilo sync. pomaly, jen aby to nebylo statke
  float phase = uClipTime * 2.0;
  float lineMask = 0.5 + 0.5 * sin(uv.y * 240.0 * 3.14159 + phase);
  // intenzita tmavnuti - bas + mids dohromady, takze i bicarna ze stredniho pasma
  // pridavaji do scanlines (ne jen kopak)
  float lineStrength = mix(0.1, 0.6, uBass) + uMid * 0.2;
  // v linkach (lineMask=0) se barva vynasobi (1 - lineStrength), mezi nimi (lineMask=1) zustane
  color.rgb *= 1.0 - lineStrength * (1.0 - lineMask);

  outColor = color;
}
