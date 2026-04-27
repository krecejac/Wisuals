// Fragment shader - Bulge / pinch warp
// Lokalni deformace kolem stredu - obraz se bud "vyboulí" (lupa efekt) nebo
// se do stredu vtáhne (pinch). Na rozdil od barrelu je tohle silne jen blizko
// stredu a dal uz skoro nic - vypada to jako by pod obrazem byla gumova plocha
// do ktere nekdo tlaci prstem.
// Bass ridi silu, beat by prepnul znamenko ale necham to na bulge pro jednoduchost.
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

  // radius kde bulge funguje - mimo tenhle kruh je obraz bez zmeny.
  // Bas drzi default 0.35, silny bas ho zvetsi az na 0.55
  float bulgeRadius = 0.35 + uBass * 0.2;
  float radius = length(centered);

  // sila deformace - kladny = bulge (obraz se vyboulí ven), zaporny = pinch.
  // basem naladene na silne bulge pri kopech
  float strength = 0.4 + uBass * 0.6;

  // falloff - blizko stredu = plny efekt, mimo bulgeRadius = 0.
  // smoothstep da plynuly prechod aby nebyl videt okraj
  float falloff = 1.0 - smoothstep(0.0, bulgeRadius, radius);

  // posun bodu smerem ven od stredu (nebo dovnitr pri negativni strength).
  // normalized direction * sila * falloff = posun, odecteme ho od UV aby
  // jsme sampleovali bliz ke stredu -> obraz se vyboulí VEN (lupa effect)
  vec2 direction = centered / max(radius, 0.0001);
  vec2 distortedCentered = centered - direction * strength * falloff * radius;

  vec2 videoUv = distortedCentered + 0.5;
  float inside = step(0.0, videoUv.x) * step(videoUv.x, 1.0)
               * step(0.0, videoUv.y) * step(videoUv.y, 1.0);

  vec3 color = texture(iChannel0, videoUv).rgb * inside;

  outColor = vec4(color, 1.0);
}
