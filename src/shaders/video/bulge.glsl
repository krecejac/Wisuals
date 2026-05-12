// Fragment shader: Bulge / pinch warp.
// Local deformation around the centre. The image either bulges out (lens
// effect) or gets sucked in (pinch). Unlike barrel this is only strong
// close to the centre and almost nothing further out, looks like there
// is a rubber sheet under the image and someone is pressing it with
// a finger. Bass drives the strength. A beat could flip the sign but we
// keep it on bulge for simplicity.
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

  // radius where the bulge applies. Outside this circle the image is unchanged.
  // Bass keeps the default at 0.35, strong bass grows it up to 0.55.
  float bulgeRadius = 0.35 + uBass * 0.2;
  float radius = length(centered);

  // deformation strength. positive = bulge (image pushes out),
  // negative = pinch. Tuned so a kick gives a strong bulge.
  float strength = 0.4 + uBass * 0.6;

  // falloff: full effect near the centre, 0 outside bulgeRadius.
  // smoothstep gives a smooth transition so the edge is not visible.
  float falloff = 1.0 - smoothstep(0.0, bulgeRadius, radius);

  // shift each point outward from the centre (or inward when strength is
  // negative). normalized direction * strength * falloff = shift, we
  // subtract it from UV so we sample closer to the centre -> image
  // bulges OUTWARD (lens effect).
  vec2 direction = centered / max(radius, 0.0001);
  vec2 distortedCentered = centered - direction * strength * falloff * radius;

  vec2 videoUv = distortedCentered + 0.5;
  float inside = step(0.0, videoUv.x) * step(videoUv.x, 1.0)
               * step(0.0, videoUv.y) * step(videoUv.y, 1.0);

  vec3 color = texture(iChannel0, videoUv).rgb * inside;

  outColor = vec4(color, 1.0);
}
