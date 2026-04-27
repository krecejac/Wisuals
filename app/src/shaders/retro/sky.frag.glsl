// Sky + slunce + vodorovne pruhy synthwave stylu.
// Barvy vychazi z aktualni tonality (uKeyHue), slunce pulsuje na beat.
precision highp float;

uniform float uTime;
uniform float uAspect;
uniform float uBeat;
uniform float uBpm;
uniform float uIntensity;  // velikost slunce, 0..2 (default 1.0)
uniform float uKeyHue;  // 0-1, circle-of-fifths hue pro detekovanou tonalitu
uniform float uMajor;   // 0 = moll (studene), 1 = dur (teple)
varying vec2 vUv;

vec3 hsl2rgb(float h, float s, float l) {
  vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}

const float HY    = 0.42;
const float SUN_R = 0.18;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 p = vUv;

  // zemina - tmava mlha, 3D teren se kresli nahore
  if (p.y < HY) {
    float fFog = smoothstep(0.18, 0.0, (HY - p.y) / HY);
    vec3  colBase = mix(vec3(0.02, 0.01, 0.05), vec3(0.15, 0.02, 0.3), fFog * fFog);

    float dxSun = abs(p.x - 0.5) * uAspect;
    float reflMask = smoothstep(SUN_R * 1.15, SUN_R * 0.85, dxSun);

    float vFade = smoothstep(0.0, 0.6, (HY - p.y));
    reflMask *= vFade;

    vec3 reflectionColor = vec3(1.0, 0.8, 0.3) * (1.0 + uBeat * 0.15);
    colBase += reflectionColor * reflMask * 1.2;

    gl_FragColor = vec4(colBase, 1.0);
    return;
  }

  // nebe - hue podle detekovane tonality
  float t = (p.y - HY) / (1.0 - HY);
  float sat  = 0.75 + uMajor * 0.15;
  float lTop = 0.18 + uMajor * 0.06;
  float lBot = 0.04 + uMajor * 0.02;
  vec3 skyTop = hsl2rgb(uKeyHue,           sat,        lTop);
  vec3 skyBot = hsl2rgb(uKeyHue + 0.08,    sat * 0.6,  lBot);
  vec3 sky    = mix(skyTop, skyBot, t * t);

  vec2  sc   = floor(p * 350.0);
  float h    = hash(sc);
  float d    = length(fract(p * 350.0) - 0.5);
  float star = step(0.975, h) * smoothstep(0.22, 0.05, d) * smoothstep(0.15, 0.5, t);
  sky += vec3(0.75, 0.85, 1.0) * star;

  // slunce
  float sunCY  = HY + SUN_R;
  float dx     = (p.x - 0.5) * uAspect;
  float dy     = p.y - sunCY;
  float dist   = sqrt(dx * dx + dy * dy);
  // sun base radius scales with intensity slider. Beat pulse je dalsich +25%
  // navic pri uBeat=1. Tim padem intensity primo meni jak velke slunce je
  // staticky, beat pridava pulsaci.
  float effR   = SUN_R * uIntensity * (1.0 + uBeat * 0.25);
  float inSun  = smoothstep(effR, effR - 0.003, dist);

  float stripeSpeed = (uBpm / 60.0) * 1.2;
  float stripePhase = p.y * 22.0 - (uTime * stripeSpeed);
  float stripe = step(0.78, fract(stripePhase));

  float sunMask = inSun * (1.0 - stripe * 0.92) * (1.0 + uBeat * 0.15);

  float sg     = clamp((sunCY + SUN_R - p.y) / (2.0 * SUN_R), 0.0, 1.0);
  vec3  sunCol = mix(
    mix(vec3(1.0, 0.85, 0.0), vec3(1.0, 0.35, 0.0), sg * 1.5),
    vec3(0.95, 0.12, 0.02), smoothstep(0.5, 1.0, sg)
  );
  float glow    = exp(-dist * 2.8) * 0.7;
  vec3  glowCol = mix(vec3(1.0, 0.5, 0.05), vec3(1.0, 0.25, 0.0), sg);
  float hGlow   = exp(-abs(p.y - HY) * 25.0) * 1.2;

  gl_FragColor = vec4(
    sky + sunCol * sunMask + glowCol * glow + vec3(1.0, 0.35, 0.05) * hGlow,
    1.0
  );
}
