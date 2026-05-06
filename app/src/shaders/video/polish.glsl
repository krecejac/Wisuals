// Fragment shader: Polish layer.
// Last pass before screen. Applies a VJ "feel" across any composited clip
// plus beat-driven events from the JS state machine:
//   - zoom pulse (image breathes with bass)
//   - chromatic aberration (subtle baseline + beat flash)
//   - saturation + vignette scaled by intensity slider (static look)
//   - slow brightness breathing (tied to uClipTime)
//   - beat flash (quick brightness pulse every beat)
//   - zoom punch event (sudden extra zoom kick synced to tempo)
//   - film grain (subtle noise)
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform float     uBeatFlash;    // 0..1, fired on every detected beat, decay 0.88
uniform float     uZoomPunch;    // 0..1, tempo-synced zoom kick, decay 0.7
uniform float     uBass;
uniform float     uClipTime;
// Static "stamp" from the user slider: 0.3 = washed out, 1.0 = default,
// 2.0 = vivid and high contrast. Changes saturation and vignette depth
// even without audio.
uniform float     uIntensity;
// 0 on silence, 1 when the music is playing. Damps the things that pulse
// "by themselves" so the visualiser does not party while there is no sound.
uniform float     uActiveBlend;

out vec4 outColor;

// tiny hash for grain
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 uv = gl_FragCoord.xy / iResolution.xy;

  // Zoom pulse + punch event. Punch is a steady kick on the BPM,
  // the regular pulse is continuous with bass.
  float zoom = 1.0 + uBass * 0.04 + uZoomPunch * 0.15;
  vec2 zoomedUv = (uv - 0.5) / zoom + 0.5;

  // chromatic aberration: baseline + beat flash spike
  vec2 radial = uv - 0.5;
  float aberration = 0.002 + uBeatFlash * 0.004;
  vec2 offset = radial * aberration;

  float r = texture(iChannel0, zoomedUv + offset).r;
  float g = texture(iChannel0, zoomedUv).g;
  float b = texture(iChannel0, zoomedUv - offset).b;
  vec3 color = vec3(r, g, b);

  // Saturation: intensity 1.0 does nothing, 0.3 pulls colour toward grey,
  // 2.0 over-saturates. Computed via luma instead of full HSV to stay cheap.
  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  color = mix(vec3(luma), color, uIntensity);

  // Vignette: depth grows with intensity, so a higher slider = punchier edges.
  float dist = length(uv - 0.5);
  color *= 1.0 - dist * (0.35 + uIntensity * 0.25);

  // slow brightness breathing (sin over clip time). Damped on silence so
  // the image goes calm when nothing is playing.
  float breathing = sin(uClipTime * 0.5) * 0.03 * uActiveBlend;
  color *= 1.0 + breathing;

  // Beat flash: mild brightness pulse on the beat. Kept low (0.08) so it
  // does not flicker into your eyes.
  color *= 1.0 + uBeatFlash * 0.08;

  // film grain
  float grain = hash(uv + uClipTime) - 0.5;
  color += grain * 0.05;

  outColor = vec4(color, 1.0);
}
