// Skyscrapers. Procedural window grid, flickering from the FFT bands.
// Left side reacts to bass, right side to highs, like a visual stereo EQ.
uniform float uBass;
uniform float uHigh;
uniform float uKeyHue;
varying vec3 vPos;
varying float vWorldX;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

vec3 hsl2rgb(float h, float s, float l) {
  vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}

void main() {
  vec3 color = vec3(0.02, 0.01, 0.05);

  // window grid: split the tower into cells
  vec2 gridUV = vec2(vPos.x + vPos.z, vPos.y) * 2.8;
  vec2 grid = fract(gridUV);
  vec2 cell = floor(gridUV);

  float windowMask = step(0.2, grid.x) * step(0.2, grid.y);
  float activeWin = step(0.35, hash(cell)); // about 65% of windows are lit

  float heightVal = clamp((vPos.y + 4.0) / 8.0, 0.0, 1.0);
  float randomIntensity = 0.5 + 0.5 * hash(cell + 10.0);

  float isRightSide = step(0.0, vWorldX);
  float sideEq = mix(uBass, uHigh, isRightSide);

  float eqGlow = 0.25 + sideEq * 2.0 * (0.5 + 0.5 * (1.0 - heightVal));
  float totalGlow = eqGlow * activeWin * windowMask * randomIntensity;

  if (totalGlow > 0.0) {
    // shift hue with height: warm at the bottom, cooler at the top
    float winHue = uKeyHue - (heightVal * 0.3) + (hash(cell * 3.0) * 0.2);
    vec3 winColor = hsl2rgb(fract(winHue), 0.9, 0.6);
    color = mix(color, winColor, clamp(totalGlow, 0.0, 1.0));
  }

  gl_FragColor = vec4(color, 1.0);
}
