// Vertex shader - sdileny pro vsechny passy.
// Triangle strip z PlaneGeometry(2,2) uz ma pozice v NDC od -1 do +1,
// takze jen prohodim do gl_Position, zadna matice, nic.
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
