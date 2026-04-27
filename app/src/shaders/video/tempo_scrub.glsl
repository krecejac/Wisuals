// Fragment shader: Tempo scrub.
// The shader itself is almost empty, just a copy with cover mode. All the
// magic happens in JS: the render loop holds the last N clip frames in
// a canvas ring buffer and each frame hands us a different historic
// snapshot as iChannel0 based on a sin oscillation whose frequency grows
// with BPM. Fast music reverses forward and backward often (high
// zig-zag), slow music drifts slowly.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;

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

  outColor = texture(iChannel0, videoUv);
}
