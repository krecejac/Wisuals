// Fragment shader - Barrel distortion (fisheye)
// Zkresli UV tak, aby obraz vypadal jako promitany pres bublu / stary CRT.
// Body blize stredu zustavaji na miste, body dale od stredu jsou tazeny
// jeste dal ven = "bulge" efekt. Opacny znamenko = "pinch" (obraz se vtahne
// do stredu). Bass ridi silu zkresleni, beat by teoreticky moh prepnout
// znamenko, ale zatim to nechavam pevne na bulge.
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

  // sila zkresleni. 0 = zadne zkresleni, vyssi = vetsi bulge.
  // zakladni drift v case aby obraz "dycha" i v tichu, bas to kope nahoru
  float strength = 0.3 + 0.15 * sin(uClipTime * 0.4) + uBass * 0.8;

  // klasicka barrel distortion formula: r_new = r * (1 + k * r^2)
  // zvysene r^2 kreskama efekt konvexnejsi (vic prohnute) smerem k okrajum.
  // r je vzdalenost od stredu v centered coords
  float radius    = length(centered);
  float radiusSq  = radius * radius;
  float distortion = 1.0 + strength * radiusSq;
  vec2 distortedCentered = centered * distortion;

  // po zkresleni nam UV muzou lezt ven z [0,1] - ty pak sampluji mimo texturu.
  // Dame tam tmavou barvu (0.0) misto clamped sampleu, vypada to jak lupa
  // na kulatym stole kde kolem je cerno
  vec2 videoUv = distortedCentered + 0.5;
  float inside = step(0.0, videoUv.x) * step(videoUv.x, 1.0)
               * step(0.0, videoUv.y) * step(videoUv.y, 1.0);

  vec3 color = texture(iChannel0, videoUv).rgb * inside;

  outColor = vec4(color, 1.0);
}
