// Fragment shader: Composite / transition.
// Used for two things:
//   1. transition between clips (uMix 0..1), look picked by uTransitionType
//   2. snapshot targetC -> targetHistory (uMix=0, passthrough)
//
// Transition types (JS rolls one randomly per switch):
//   0 = crossfade (smooth fade A -> B, classic)
//   1 = glitch (horizontal bands + RGB split, VHS tracking error feel)
//   2 = luma wipe (dark areas cross over first, bright areas hold longer)
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uMix;
uniform int       uTransitionType;

out vec4 outColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 uv = gl_FragCoord.xy / iResolution.xy;

  // passthrough for snapshot targetC -> targetHistory (called with uMix=0)
  if (uMix <= 0.0) {
    outColor = texture(iChannel0, uv);
    return;
  }

  // type 0: crossfade, linear alpha mix
  if (uTransitionType == 0) {
    outColor = mix(texture(iChannel0, uv), texture(iChannel1, uv), uMix);
    return;
  }

  // type 2: luma wipe. Threshold grows with uMix, pixels under threshold
  // go to B. Dark areas cross over first, bright areas hold longer.
  // Looks organic.
  if (uTransitionType == 2) {
    vec4 colorA = texture(iChannel0, uv);
    vec4 colorB = texture(iChannel1, uv);
    float lumA = dot(colorA.rgb, vec3(0.299, 0.587, 0.114));
    float threshold = uMix * 1.5 - 0.25;  // -0.25 .. 1.25 to cover full luma range
    float wipe = smoothstep(threshold - 0.1, threshold + 0.1, lumA);
    outColor = mix(colorB, colorA, wipe);
    return;
  }

  // type 1 (fallback): glitch. Horizontal bands, each band independently
  // picks A vs B + an x shift. Intensity peaks in the middle of the
  // transition.
  float glitch = sin(uMix * 3.14159);

  float bandCount = 25.0;
  float bandId = floor(uv.y * bandCount);

  float timeSlot  = floor(uMix * 8.0);
  float bandShift = hash(vec2(bandId, timeSlot));
  float bandPick  = hash(vec2(bandId, timeSlot + 17.0));

  float xOffset = (bandShift - 0.5) * glitch * 0.25;
  vec2 sampleUv = vec2(uv.x + xOffset, uv.y);

  float pickB = step(bandPick, uMix);

  float rgbShift = glitch * 0.01;
  vec4 colorA, colorB;
  colorA.r = texture(iChannel0, sampleUv + vec2(rgbShift, 0.0)).r;
  colorA.g = texture(iChannel0, sampleUv).g;
  colorA.b = texture(iChannel0, sampleUv - vec2(rgbShift, 0.0)).b;
  colorA.a = 1.0;
  colorB.r = texture(iChannel1, sampleUv + vec2(rgbShift, 0.0)).r;
  colorB.g = texture(iChannel1, sampleUv).g;
  colorB.b = texture(iChannel1, sampleUv - vec2(rgbShift, 0.0)).b;
  colorB.a = 1.0;

  outColor = mix(colorA, colorB, pickB);
}
