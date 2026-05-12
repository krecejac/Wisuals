// Fragment shader: Scanlines.
// Simulates old CRT screens by drawing horizontal dark lines on top of
// the video. Darkening intensity follows bass (silence = subtle, bass =
// strongly dark stripe). Line count is fixed (240 per screen), only the
// strength varies.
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

  // Scanlines: vertical sin wave, 240 cycles per height = 240 lines.
  // We shift the phase in time so the lines slowly creep down like an
  // old CRT that lost sync. Slow, just so it is not static.
  float phase = uClipTime * 2.0;
  float lineMask = 0.5 + 0.5 * sin(uv.y * 240.0 * 3.14159 + phase);
  // Darkening intensity: bass + mids together so mid-range drums also
  // push into the scanlines (not just the kick).
  float lineStrength = mix(0.1, 0.6, uBass) + uMid * 0.2;
  // On lines (lineMask=0) the colour is multiplied by (1 - lineStrength),
  // between them (lineMask=1) it stays.
  color.rgb *= 1.0 - lineStrength * (1.0 - lineMask);

  outColor = color;
}
