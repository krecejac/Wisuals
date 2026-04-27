// Kazda castice je kruhovy bod - gl_PointCoord je mi UV uvnitr bodu.
// Glow padne exponencialne od stredu, fade in/out podle zivotnosti.
uniform vec3 uColor;
uniform vec3 uColor2;
varying float vLife;
varying float vDepth;
varying float vSpeed;
varying float vHeight;

void main(){
  float d=length(gl_PointCoord-0.5);
  if(d>0.5)discard;

  float glow=exp(-d*d*10.0);

  // mix dvou barev podle vysky a rychlosti - vypada to jako plynuci gradient
  vec3 col=mix(uColor, uColor2, vHeight*0.7+vSpeed*0.3);
  col*=(0.4+0.6*vDepth);

  // zivotnost - rychlo fade in, pomalu fade out
  float lifeFade=smoothstep(0.0,0.15,vLife)*smoothstep(1.0,0.6,vLife);

  float intensity=glow*lifeFade*(0.10+0.08*vDepth);
  gl_FragColor=vec4(col*intensity,1.0);
}
