// Fragment shader: Barrel distortion (fisheye).
// Distorts UV so the image looks like it is projected through a bubble or
// an old CRT. Pixels close to the centre stay put, pixels further out get
// pushed even further out, that is the "bulge" effect. The opposite sign
// would be "pinch" (image sucked toward the centre). Bass drives the
// strength. A beat could in theory flip the sign, but we keep it on bulge.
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

  // distortion strength. 0 = no distortion, higher = bigger bulge.
  // base drift in time so the image breathes even in silence, bass kicks it up.
  float strength = 0.3 + 0.15 * sin(uClipTime * 0.4) + uBass * 0.8;

  // classic barrel distortion formula: r_new = r * (1 + k * r^2).
  // r^2 makes the effect more convex toward the edges.
  // r = distance from the centre in centered coords.
  float radius    = length(centered);
  float radiusSq  = radius * radius;
  float distortion = 1.0 + strength * radiusSq;
  vec2 distortedCentered = centered * distortion;

  // After the distortion UV can leave [0,1] and would sample outside the
  // texture. Use a dark colour (0.0) instead of a clamped sample, looks
  // like a magnifying glass on a round table with darkness around it.
  vec2 videoUv = distortedCentered + 0.5;
  float inside = step(0.0, videoUv.x) * step(videoUv.x, 1.0)
               * step(0.0, videoUv.y) * step(videoUv.y, 1.0);

  vec3 color = texture(iChannel0, videoUv).rgb * inside;

  outColor = vec4(color, 1.0);
}
