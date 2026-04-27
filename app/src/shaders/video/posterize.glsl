// Fragment shader: Posterize.
// Quantises colours to N discrete levels per channel = poster / comic look.
// More bass = fewer levels = more graphic style (3 levels in a banger vs
// 12 in silence). Works on RGB independently, so colour gradients step
// instead of blending.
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

  // Posterize: quantise to "levels" levels per channel.
  // The upper levels cap breathes in time, slowly drifts between 8 and 14,
  // so a clip starts pastel and gradually flips into graphic mode.
  float levelsMax = 8.0 + 6.0 * (0.5 + 0.5 * sin(uClipTime * 0.15));
  // Bass lowers the level count, mids pull it down a bit further. Recorded
  // vocals / instruments push the image even more toward the poster look.
  float levels = mix(levelsMax, 3.0, uBass) - uMid * 4.0;
  levels = max(2.0, levels);  // safety so we never end up at 0 or negative
  color.rgb = floor(color.rgb * levels) / levels;

  outColor = color;
}
