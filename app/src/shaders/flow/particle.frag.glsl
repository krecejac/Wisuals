// Each particle is a circular point, gl_PointCoord gives me UV inside the point.
// Glow falls off exponentially from the centre, fade in/out by lifetime.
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

  // mix two colours by height and speed, looks like a flowing gradient
  vec3 col=mix(uColor, uColor2, vHeight*0.7+vSpeed*0.3);
  col*=(0.4+0.6*vDepth);

  // lifetime: fast fade in, slow fade out
  float lifeFade=smoothstep(0.0,0.15,vLife)*smoothstep(1.0,0.6,vLife);

  float intensity=glow*lifeFade*(0.10+0.08*vDepth);
  gl_FragColor=vec4(col*intensity,1.0);
}
