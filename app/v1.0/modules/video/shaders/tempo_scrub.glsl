// Fragment shader - Tempo scrub
// Sam shader je skoro prazdny - jen copy s cover mode. Cele kouzlo se deje
// v JS: render loop drzi poslednich N framu klipu v ring bufferu canvasu
// a kazdy frame nam jako iChannel0 prihodi jiny historicky snapshot podle
// sin oscilace, jejiz frekvence roste s BPM. Rychla hudba tak pretaci vpred
// a zpet hodne casto (vysoky zig-zag), pomala plyne pomalu.
precision highp float;

uniform vec3      iResolution;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform float     uBass;
uniform float     uMid;
uniform float     uHigh;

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

  outColor = texture(iChannel0, videoUv);
}
