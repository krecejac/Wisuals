// Fragment shader - Generative overlay
// Nehraje z videa - generuje procedualni VJ prvky primo z matiky a prida je
// nad composited video output. Tohle je vrstva co posouva "video s filtry"
// smerem k "VJ tool" - divak vidi veci ktere v originalnim videu nebyly:
//   - proudici dust particles (pomaly noise field, highs rozzari)
// Alfa blend na vrch iChannel0 (vstup = composited targetC).
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;   // composited vysledek (targetC)
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;

out vec4 outColor;

// 2D hash pro dust particles
float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 uv = gl_FragCoord.xy / iResolution.xy;

  // --- DUST PARTICLES ---
  // Rozdelime obrazovku na mrizku 80x45 bunek, v kazde hodime random "particle".
  // Ne vsechny jsou aktivni - podminka na hash rozdeli cca 2% bunek = ridke dust.
  vec2 gridCell = floor(uv * vec2(80.0, 45.0));
  // posuneme mrizku v case aby particles driftovaly (shift o noise vector)
  vec2 drift = vec2(uClipTime * 0.05, uClipTime * 0.03);
  gridCell += floor(drift * vec2(80.0, 45.0));

  float cellHash = hash2(gridCell);
  // aktivujeme jen cca 2% bunek. lower = rarer, vyssi = hustsi dust
  float particleActive = step(0.98, cellHash);

  // uvnitr bunky nakreslime maly dot - pozice v bunce je taky random
  vec2 cellUv = fract(uv * vec2(80.0, 45.0));
  vec2 particlePos = vec2(hash2(gridCell + 1.0), hash2(gridCell + 2.0));
  float distToParticle = length(cellUv - particlePos);
  float dustDot = smoothstep(0.15, 0.0, distToParticle) * particleActive;
  // highs rozzari dust - cinely tedy obraz "zasypou" svetlymi body
  float dustColor = dustDot * (0.1 + uHigh * 0.7);

  // --- BLENDING ---
  // Pod vrstva = composited video, nad ni additivne dust (mirne namodraly)
  vec3 background = texture(iChannel0, uv).rgb;
  vec3 dustTint = vec3(1.0, 1.1, 1.3) * dustColor;

  outColor = vec4(background + dustTint, 1.0);
}
