// Sky + sun + horizontal bars in synthwave style.
// Colours follow the detected key (uKeyHue), the sun pulses with the beat.
precision highp float;

uniform float uTime;
uniform float uAspect;
uniform float uBeat;
uniform float uBpm;
uniform float uIntensity;  // sun size, 0..2 (default 1.0)
uniform float uKeyHue;     // 0..1, circle-of-fifths hue for the detected key
uniform float uMajor;      // 0 = minor (cool), 1 = major (warm)
varying vec2 vUv;

const float HORIZON_Y = 0.42;
const float SUN_RADIUS = 0.18;

// HSL to RGB - compact GLSL idiom.
// step 1: triangle wave for each channel gives pure RGB from hue
//         (R peaks at h=0, G at h=1/3, B at h=2/3)
// step 2: scale around grey by saturation, then lift to target lightness
vec3 hsl2rgb(float hue, float saturation, float lightness) {
  vec3 channelPhase = mod(hue * 6.0 + vec3(0.0, 4.0, 2.0), 6.0);
  vec3 pureRgb      = clamp(abs(channelPhase - 3.0) - 1.0, 0.0, 1.0);
  float chromaEnvelope = 1.0 - abs(2.0 * lightness - 1.0);
  return lightness + saturation * (pureRgb - 0.5) * chromaEnvelope;
}

// hash without sin(huge_number). Old GPUs (Intel HD 3000, AMD HD 6630M)
// with mesa + Firefox give bad precision when sin gets values in the
// 100k+ range, which split the screen along the quad diagonal because
// each triangle interpolated uv differently. This hash stays small.
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = vUv;

  // ground (below horizon) - dark with a soft sun reflection.
  // The 3D terrain is drawn on top of this layer.
  if (uv.y < HORIZON_Y) {
    float fogFactor = smoothstep(0.18, 0.0, (HORIZON_Y - uv.y) / HORIZON_Y);
    vec3  groundColor = mix(vec3(0.02, 0.01, 0.05), vec3(0.15, 0.02, 0.3), fogFactor * fogFactor);

    // narrow reflection strip under the sun, fades downward
    float distFromSunX = abs(uv.x - 0.5) * uAspect;
    float reflectionMask = smoothstep(SUN_RADIUS * 1.15, SUN_RADIUS * 0.85, distFromSunX);
    reflectionMask *= smoothstep(0.0, 0.6, HORIZON_Y - uv.y);

    vec3 reflectionColor = vec3(1.0, 0.8, 0.3) * (1.0 + uBeat * 0.15);
    groundColor += reflectionColor * reflectionMask * 1.2;

    gl_FragColor = vec4(groundColor, 1.0);
    return;
  }

  // sky gradient (hue follows the detected key)
  float vertical = (uv.y - HORIZON_Y) / (1.0 - HORIZON_Y);
  float saturation     = 0.75 + uMajor * 0.15;
  float lightnessTop   = 0.18 + uMajor * 0.06;
  float lightnessBot   = 0.04 + uMajor * 0.02;
  vec3 skyTop = hsl2rgb(uKeyHue,        saturation,       lightnessTop);
  vec3 skyBot = hsl2rgb(uKeyHue + 0.08, saturation * 0.6, lightnessBot);
  vec3 sky    = mix(skyTop, skyBot, vertical * vertical);

  // stars - one per 350x350 grid cell, only the brightest 2.5% of cells fire
  vec2  starCell = floor(uv * 350.0);
  float cellHash = hash(starCell);
  float cellDist = length(fract(uv * 350.0) - 0.5);
  float star = step(0.975, cellHash) * smoothstep(0.22, 0.05, cellDist) * smoothstep(0.15, 0.5, vertical);
  sky += vec3(0.75, 0.85, 1.0) * star;

  // sun disk - radius scales with uIntensity, beat adds a 25% pulse
  float sunCenterY = HORIZON_Y + SUN_RADIUS;
  float dx = (uv.x - 0.5) * uAspect;
  float dy = uv.y - sunCenterY;
  float distToSun = sqrt(dx * dx + dy * dy);
  float currentRadius = SUN_RADIUS * uIntensity * (1.0 + uBeat * 0.25);
  float sunDisk = smoothstep(currentRadius, currentRadius - 0.003, distToSun);

  // horizontal stripes inside the sun, scrolling with the BPM
  float stripeSpeed = (uBpm / 60.0) * 1.2;
  float stripePhase = uv.y * 22.0 - (uTime * stripeSpeed);
  float stripe = step(0.78, fract(stripePhase));
  float sunMask = sunDisk * (1.0 - stripe * 0.92) * (1.0 + uBeat * 0.15);

  // sun colour gradient: yellow top -> red bottom
  float sunVertical = clamp((sunCenterY + SUN_RADIUS - uv.y) / (2.0 * SUN_RADIUS), 0.0, 1.0);
  vec3  sunColor = mix(
    mix(vec3(1.0, 0.85, 0.0), vec3(1.0, 0.35, 0.0), sunVertical * 1.5),
    vec3(0.95, 0.12, 0.02), smoothstep(0.5, 1.0, sunVertical)
  );

  // radial glow around the sun + horizontal glow along the horizon line
  float glowAmount = exp(-distToSun * 2.8) * 0.7;
  vec3  glowColor  = mix(vec3(1.0, 0.5, 0.05), vec3(1.0, 0.25, 0.0), sunVertical);
  float horizonGlow = exp(-abs(uv.y - HORIZON_Y) * 25.0) * 1.2;

  gl_FragColor = vec4(
    sky + sunColor * sunMask + glowColor * glowAmount + vec3(1.0, 0.35, 0.05) * horizonGlow,
    1.0
  );
}
