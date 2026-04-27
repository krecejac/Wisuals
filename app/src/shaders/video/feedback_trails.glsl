// Fragment shader: Feedback trails.
// Blends current video frame with the previous frame's output (iChannel1).
// Previous frame is sampled slightly zoomed in so echoes expand outward,
// and faded by a decay factor so trails eventually die. Gives motion a
// long shimmering tail, works great on anything that moves.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;   // current live video frame
uniform sampler2D iChannel1;   // previous frame output (history buffer)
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

  vec3 current = texture(iChannel0, videoUv).rgb;

  // sample history slightly zoomed in. bass pushes the zoom harder so
  // a loud hit makes the echo "bloom" outward, quiet sections barely move
  float historyZoom = 1.01 + uBass * 0.04;
  vec2 historyUv = (uv - 0.5) / historyZoom + 0.5;
  vec3 history = texture(iChannel1, historyUv).rgb;

  // decay controls trail length. higher = longer smear.
  // highs shift decay up so cymbals stretch the tail out
  float decay = 0.82 + uHigh * 0.12;

  // blend: we keep most of the faded history and lay current on top.
  // this way the trail is always visible but the fresh frame pops.
  vec3 color = max(current, history * decay);

  outColor = vec4(color, 1.0);
}
