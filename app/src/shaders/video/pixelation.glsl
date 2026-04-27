// Fragment shader: Pixelation.
// Snap UV to a regular grid, so instead of smooth video we get "lego"
// pixels. Pixels per row range from 300 (almost smooth) down to 60 (very
// chunky) by uBass. Cover mode aspect correction is duplicated in every
// shader, it is a few lines and GLSL has no includes.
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

  // COVER MODE: video fills the screen, overflow gets cropped
  ivec2 videoSize = textureSize(iChannel0, 0);
  float videoAspect  = float(videoSize.x) / float(videoSize.y);
  float screenAspect = iResolution.x / iResolution.y;
  if (screenAspect > videoAspect) {
    centered.y *= videoAspect / screenAspect;
  } else {
    centered.x *= screenAspect / videoAspect;
  }
  vec2 videoUv = centered + 0.5;

  // Pixelisation: snap UV to a grid. More bass = fewer pixels per row =
  // chunkier blocks. The upper "fineness" cap breathes in time (200..400)
  // so the clip slowly moves from a fine raster to a chunky 8-bit look.
  float pixelsMax = 200.0 + 200.0 * (0.5 + 0.5 * sin(uClipTime * 0.25));
  float pixelsPerRow = mix(pixelsMax, 60.0, uBass);
  vec2 snapped = floor(videoUv * pixelsPerRow) / pixelsPerRow;

  vec4 color = texture(iChannel0, snapped);
  // Highs (sibilants/cymbals) brighten the image. Simple multiply at the end.
  color.rgb *= 1.0 + uHigh * 0.5;
  outColor = color;
}
