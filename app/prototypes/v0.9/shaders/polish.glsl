// Fragment shader - Polish layer
// Last pass before screen. Applies VJ "feel" across any composited clip
// plus beat-driven events from JS state machine:
//   - zoom pulse (image breathes with bass)
//   - chromatic aberration (permanent subtle + beatflash)
//   - vignette (dark corners to pull focus to center)
//   - film grain (subtle noise)
//   - slow brightness breathing (tied to uClipTime)
//   - beat flash (quick brightness pulse every beat)
//   - zoom punch event (sudden extra zoom kick synced to tempo)
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform float     uBeatFlash;    // 0..1, na kazdy detekovany beat, decay 0.88
uniform float     uZoomPunch;    // 0..1, tempo-synced zoom kick, decay 0.7
uniform float     uBass;
uniform float     uClipTime;

out vec4 outColor;

// tiny hash for grain
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 uv = gl_FragCoord.xy / iResolution.xy;

  // zoom pulse + punch event. punch je pravidelny kick podle BPM,
  // regular pulse je kontinualni s basem
  float zoom = 1.0 + uBass * 0.04 + uZoomPunch * 0.15;
  vec2 zoomedUv = (uv - 0.5) / zoom + 0.5;

  // chromatic aberration - baseline + beatflash spike
  vec2 radial = uv - 0.5;
  float aberration = 0.002 + uBeatFlash * 0.004;
  vec2 offset = radial * aberration;

  float r = texture(iChannel0, zoomedUv + offset).r;
  float g = texture(iChannel0, zoomedUv).g;
  float b = texture(iChannel0, zoomedUv - offset).b;
  vec3 color = vec3(r, g, b);

  // vignette
  float dist = length(uv - 0.5);
  color *= 1.0 - dist * 0.5;

  // slow brightness breathing (sin over clip time)
  float breathing = sin(uClipTime * 0.5) * 0.03;
  color *= 1.0 + breathing;

  // beat flash - mirny brightness pulse na beat. Drzim to nizko (0.08)
  // aby to neblikalo na oci
  color *= 1.0 + uBeatFlash * 0.08;

  // film grain
  float grain = hash(uv + uClipTime) - 0.5;
  color += grain * 0.05;

  outColor = vec4(color, 1.0);
}
