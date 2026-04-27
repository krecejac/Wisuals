// Fragment shader - Datamosh
// Fake "compression-broken" look: we displace UVs using a low-frequency
// noise field that slowly scrolls, so the image smears like a broken
// video codec. Highs add fast wobble, bass makes the smear bigger.
// Not a real datamosh (that needs motion vectors) but visually similar.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;

out vec4 outColor;

// basic 2D hash, returns value in [0,1]
float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

// classic value noise: sample 4 corners of a cell and bilinear blend
float valueNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 frac = fract(p);
  // smoothstep curve for softer transitions between cells
  vec2 smoothFrac = frac * frac * (3.0 - 2.0 * frac);
  float a = hash2(cell);
  float b = hash2(cell + vec2(1.0, 0.0));
  float c = hash2(cell + vec2(0.0, 1.0));
  float d = hash2(cell + vec2(1.0, 1.0));
  return mix(mix(a, b, smoothFrac.x), mix(c, d, smoothFrac.x), smoothFrac.y);
}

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

  // slow noise field drifting with clip time. scale 4.0 = chunky blobs,
  // larger values would make finer noise. two samples with different
  // offsets give us x and y displacement independently
  float noiseX = valueNoise(videoUv * 4.0 + vec2(uClipTime * 0.3, 0.0));
  float noiseY = valueNoise(videoUv * 4.0 + vec2(0.0, uClipTime * 0.3));
  // remap from [0,1] to [-1,1] so displacement goes both ways
  vec2 displacement = vec2(noiseX, noiseY) * 2.0 - 1.0;

  // bass sets overall strength, highs add a small nervous wobble
  float strength = 0.02 + uBass * 0.06 + uHigh * 0.02;

  videoUv += displacement * strength;

  outColor = texture(iChannel0, videoUv);
}
