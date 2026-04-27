// Sky je fullscreen quad, takze pozice uz jsou v NDC.
// Jen posleme UV dal do fragmentu.
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
