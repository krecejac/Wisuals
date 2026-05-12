// Fragment shader: Edge (Sobel).
// 3x3 Sobel kernel detects edges in video and draws them as bright lines
// on a dark background. Video turns into line art / Tron-style outlines.
// Bass lowers the threshold so loud moments reveal more lines, quiet
// moments keep only the strongest edges.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;
uniform float     uClipTime;
// Spectral centroid normalised to 0..1, the "brightness" of the sound.
// More energy in high frequencies = lower threshold = more edges revealed.
// Sharp sound (cymbals, hihat) gives sharp line-art.
uniform float     uCentroid;

out vec4 outColor;

// standard luminance weights (same as YCbCr Y channel)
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

  // distance between Sobel samples. ~1.5 pixels gives clean lines,
  // larger values make edges thicker but lose detail
  vec2 px = 1.5 / iResolution.xy;

  // grab 8 neighbours + center is unused in Sobel kernel
  float topLeft  = luma(texture(iChannel0, videoUv + vec2(-px.x,  px.y)).rgb);
  float top      = luma(texture(iChannel0, videoUv + vec2( 0.0,   px.y)).rgb);
  float topRight = luma(texture(iChannel0, videoUv + vec2( px.x,  px.y)).rgb);
  float left     = luma(texture(iChannel0, videoUv + vec2(-px.x,  0.0 )).rgb);
  float right    = luma(texture(iChannel0, videoUv + vec2( px.x,  0.0 )).rgb);
  float botLeft  = luma(texture(iChannel0, videoUv + vec2(-px.x, -px.y)).rgb);
  float bot      = luma(texture(iChannel0, videoUv + vec2( 0.0,  -px.y)).rgb);
  float botRight = luma(texture(iChannel0, videoUv + vec2( px.x, -px.y)).rgb);

  // Sobel gradients: gx detects vertical edges, gy horizontal
  float gx = -topLeft - 2.0*left - botLeft + topRight + 2.0*right + botRight;
  float gy = -topLeft - 2.0*top  - topRight + botLeft + 2.0*bot   + botRight;
  float edgeStrength = sqrt(gx*gx + gy*gy);

  // Threshold where we say "this is an edge". Bass lowers it (loudness
  // brings detail), centroid lowers it too (brightness = sharper lines).
  // The combination reacts better than either alone.
  float threshold = 0.35 - uBass * 0.15 - uCentroid * 0.15;
  float line = smoothstep(threshold, threshold + 0.1, edgeStrength);

  // Edge colour: highs pull toward cyan, centroid pushes toward white
  // (brighter image on sharp sounds).
  vec3 lineColor = mix(vec3(1.0), vec3(0.4, 1.0, 1.4), uHigh);
  lineColor += vec3(uCentroid * 0.3);

  outColor = vec4(lineColor * line, 1.0);
}
