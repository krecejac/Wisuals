// Fragment shader: Halftone (comic dots).
// Splits the image into a grid and draws a dot in each cell whose size
// matches the brightness of the sampled pixel. Dark areas = big dots,
// bright = small dots. Looks like a printed comic (Lichtenstein vibe).
// Bass enlarges the grid (dark on the beat), highs make it finer.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;

out vec4 outColor;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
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

  // grid size. Default 100 dots across, bass grows it (30..100 by the kick).
  // Highs make it finer (so on cymbals we get many small dots).
  // Looks like a breathing grid.
  float gridSize = mix(100.0, 30.0, uBass) + uHigh * 40.0;

  // position inside a cell ([0,1] within one cell) and centre of the cell
  vec2 cell       = floor(videoUv * gridSize) / gridSize;
  vec2 cellCenter = cell + vec2(0.5) / gridSize;
  vec2 cellPos    = fract(videoUv * gridSize) - 0.5;  // [-0.5, 0.5] inside the cell

  // Sample video colour at the centre of the cell. Every pixel in the
  // cell gets the same dot, that is exactly what an old printer does.
  vec3 cellColor = texture(iChannel0, cellCenter).rgb;
  float cellLuma = luma(cellColor);

  // Dot radius ~ (1 - luma) * maxRadius. Dark pixel = big dot (coverage),
  // bright = no dot (empty). sqrt for smoother gradients.
  float maxRadius = 0.45;  // 0.5 would have the dot touch its neighbours
  float radius    = sqrt(1.0 - cellLuma) * maxRadius;

  // SDF: distance from cell centre to the current point, in normalised cell coords
  float distFromCenter = length(cellPos);
  float dot_ = smoothstep(radius + 0.02, radius - 0.02, distFromCenter);

  // Tinting: the dot takes the colour of the sampled pixel (not pure black).
  // Without this it is a B&W comic, with it we get a CMYK feel.
  vec3 color = cellColor * dot_;

  outColor = vec4(color, 1.0);
}
