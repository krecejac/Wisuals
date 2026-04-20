// Mrakodrapy - predava pozici a world X aby fragment vedel jestli je nalevo/napravo.
// X-strana pak urcuje jestli se pouziva bass (levo) nebo high (pravo) pro EQ efekt.
varying vec3 vPos;
varying float vWorldX;
void main() {
  vPos = position;
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldX = worldPosition.x;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
