// Skyscrapers. Pass position and world X so the fragment knows if it is
// on the left or right side. The X side then decides whether to use bass
// (left) or highs (right) for the EQ effect.
varying vec3 vPos;
varying float vWorldX;
void main() {
  vPos = position;
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldX = worldPosition.x;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
