// Sky is a fullscreen quad so positions are already in NDC.
// We just pass UV to the fragment.
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
