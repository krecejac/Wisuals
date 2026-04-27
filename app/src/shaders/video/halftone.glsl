// Fragment shader - Halftone (comic dots)
// Rozdeli obraz na mrizku a v kazde bunce nakresli tecku, jejiz velikost
// odpovida jasu sampleovaneho piksel tam. Temne mista = velke tecky,
// svetle = male. Vypada to jako tisteny komiks (Lichtenstein vibe).
// Bass zvetsuje mrizku (temne jak na beat), highs ji zjemnuji.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;

out vec4 outColor;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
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

  // velikost mrizky. default 100 dotu na sirku, bass ji zvetsuje (30-100
  // podle kopu). Highs ji naopak zjemnuji (pridani aby pri cinelu bylo
  // hodne malych dots). Vypada to jako breathing grid.
  float gridSize = mix(100.0, 30.0, uBass) + uHigh * 40.0;

  // poloha v bunce ([0,1] uvnitr jedne bunky) a stred bunky (center UV)
  vec2 cell       = floor(videoUv * gridSize) / gridSize;
  vec2 cellCenter = cell + vec2(0.5) / gridSize;
  vec2 cellPos    = fract(videoUv * gridSize) - 0.5;  // [-0.5, 0.5] uprostred bunky

  // sampluj barvu videa ve stredu bunky. vsechny pixely v bunce dostanou
  // stejny dot - to je presne to co dela stary tiskac
  vec3 cellColor = texture(iChannel0, cellCenter).rgb;
  float cellLuma = luma(cellColor);

  // radius dot ~ (1-luma) * maxRadius. Temny pixel = velky dot (pokrytí),
  // svetly = zadny dot (prazdno). sqrt pro hladsi gradienty
  float maxRadius = 0.45;  // 0.5 = dot by se dotkl sousednich bunek
  float radius    = sqrt(1.0 - cellLuma) * maxRadius;

  // SDF: vzdalenost od stredu bunky k danemu bodu, v normalized cell coords
  float distFromCenter = length(cellPos);
  float dot_ = smoothstep(radius + 0.02, radius - 0.02, distFromCenter);

  // tinting - dot dostane barvu podle sampleovaneho pixelu (ne plnou cernou).
  // bez toho je to jen BW komiks, s tim dostaneme CMYK feel
  vec3 color = cellColor * dot_;

  outColor = vec4(color, 1.0);
}
