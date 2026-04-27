// Road. Neon edges, dashed centre line, colour from the detected key.
// uScroll moves the pattern, gives the illusion the road is rolling toward the camera.
uniform float uScroll;
uniform float uKeyHue;
varying vec2 vUv;

vec3 hsl2rgb(float h, float s, float l) {
  vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}

void main() {
  float centerDist = abs(vUv.x - 0.5);

  // dark asphalt covers the wireframe terrain underneath the road
  vec3 color = vec3(0.015, 0.01, 0.03);

  // glowing edges
  float edgeGlow = smoothstep(0.44, 0.49, centerDist);
  float edgeCore = step(0.485, centerDist);

  // dashed centre line. worldZ * 0.4 controls how far apart the dashes are.
  float worldZ = vUv.y * 20.0;
  float dashPattern = step(0.5, fract((worldZ + uScroll) * 0.4));
  float centerLine = step(centerDist, 0.012) * dashPattern;
  float centerGlow = smoothstep(0.04, 0.0, centerDist) * dashPattern * 0.5;

  float totalLight = max(edgeCore, centerLine) + edgeGlow * 0.6 + centerGlow;

  vec3 neonColor = hsl2rgb(uKeyHue, 1.0, 0.55);
  vec3 brightColor = mix(neonColor, vec3(1.0), 0.6); // bright core to white

  color = mix(color, neonColor, min(totalLight, 1.0));
  if (totalLight > 1.0) color = mix(color, brightColor, totalLight - 1.0);

  // fade to fog toward the horizon
  float fade = smoothstep(0.96, 0.68, vUv.y);
  color = mix(vec3(0.01, 0.0, 0.02), color, fade);

  gl_FragColor = vec4(color, 1.0);
}
