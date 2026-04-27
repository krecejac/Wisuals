// Vertex shader, shared by all passes.
// The triangle strip from PlaneGeometry(2,2) already has positions in NDC
// from -1 to +1, so we just pass them to gl_Position. No matrix, nothing.
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
