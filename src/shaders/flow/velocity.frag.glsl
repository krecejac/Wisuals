// GPGPU compute pass: compute the new velocity for each particle.
// uv.y < 0.5 is the wave plane, uv.y >= 0.5 is the spherical field.

// 3D simplex noise - math library.
// by Ian McEwan / Ashima Arts (webgl-noise), MIT license.
// returns a smooth pseudo-random float in roughly [-1, 1] for any 3D point.
// https://github.com/ashima/webgl-noise/blob/4b163c3d182d75c1ac6fbcdecad5d472f449a7c7/src/noise3D.glsl
//
// big picture: pick the simplex tetrahedron the input point lives in,
// hash its 4 corners to gradient vectors, mix them with a smooth falloff
// based on distance. result is continuous and looks like organic noise.

// helpers: modulo 289 and a permutation hash + fast inverse sqrt approximation
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}

float simplexNoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);
  const vec4 D=vec4(0.0,0.5,1.0,2.0);

  // first corner of the simplex containing v
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);

  // other three corners (i1, i2, and the last one is +1,+1,+1)
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;

  // permutation hash of the 4 corner coordinates -> 4 pseudo-random ids
  i=mod289(i);
  vec4 p=permute(permute(permute(
    i.z+vec4(0.0,i1.z,i2.z,1.0))+
    i.y+vec4(0.0,i1.y,i2.y,1.0))+
    i.x+vec4(0.0,i1.x,i2.x,1.0));

  // gradient table: 7x7 points on a square mapped onto an octahedron
  vec3 ns=0.142857142857*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;
  vec4 s1=floor(b1)*2.0+1.0;
  vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);vec3 p3=vec3(a1.zw,h.w);

  // normalise the 4 gradient vectors to unit length
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;

  // weighted sum of gradient*offset for all 4 corners, falloff = (0.6 - r^2)^4
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
  m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
// end of library code

// curl noise: divergence-free, so particles do not pile up at one spot
vec3 curlNoise(vec3 p){
  float e=0.1;
  vec3 dx=vec3(e,0,0),dy=vec3(0,e,0),dz=vec3(0,0,e);
  float x=simplexNoise(p+dy)-simplexNoise(p-dy)-simplexNoise(p+dz)+simplexNoise(p-dz);
  float y=simplexNoise(p+dz)-simplexNoise(p-dz)-simplexNoise(p+dx)+simplexNoise(p-dx);
  float z=simplexNoise(p+dx)-simplexNoise(p-dx)-simplexNoise(p+dy)+simplexNoise(p-dy);
  return vec3(x,y,z)/(2.0*e);
}

uniform float uTime;
uniform float uAro;
uniform float uVal;

void main(){
  vec2 uv=gl_FragCoord.xy/resolution.xy;
  vec4 pos=texture2D(texturePosition,uv);
  vec4 vel=texture2D(textureVelocity,uv);

  float aroNorm=clamp((uAro+1.0)*0.5, 0.0, 1.0);
  float valNorm=clamp((uVal+1.0)*0.5, 0.0, 1.0);

  // arousal -> speed, valence -> smoothness (curl vs gradient).
  // Cubic on arousal: calm values give almost zero speed, only high
  // arousal really moves the particles.
  float flowStrength=mix(0.005, 0.06, aroNorm*aroNorm*aroNorm);
  float snapStrength=mix(0.28, 0.15, aroNorm);        // springiness toward the surface

  if(uv.y<0.5){
    // wave plane: particles sit on a grid and bob up and down
    float wU=uv.x;
    float wV=uv.y*2.0;
    float homeX=(wU-0.5)*8.0;
    float homeZ=(wV-0.5)*8.0;

    float waveAmp=mix(0.15, 0.6, aroNorm);
    float t=uTime*5.0;

    float wave=sin(homeX*1.5+t*1.5)*waveAmp
             +sin(homeZ*2.0+t*1.0)*waveAmp*0.7
             +sin((homeX+homeZ)*1.0+t*0.8)*waveAmp*0.5;

    float targetY=-1.2+wave;

    vel.x+=(homeX-pos.x)*0.06;
    vel.y+=(targetY-pos.y)*0.1;
    vel.z+=(homeZ-pos.z)*0.06;

    vec3 curl=curlNoise(pos.xyz*0.3+uTime*0.03)*flowStrength;
    curl.y*=0.2;
    vel.xyz+=curl;

    vel.xyz*=0.88;

  } else {
    // sphere: particles stick to the surface and flow around it
    float dist=length(pos.xyz);
    vec3 dir=pos.xyz/max(dist,0.001);

    vec3 samplePos=pos.xyz*1.4+vec3(uTime*0.5,uTime*0.4,uTime*0.3);
    float noiseVal=simplexNoise(samplePos);

    // gradient: direction in which the surface rises
    float e=0.08;
    vec3 grad=vec3(
      simplexNoise(samplePos+vec3(e,0,0))-simplexNoise(samplePos-vec3(e,0,0)),
      simplexNoise(samplePos+vec3(0,e,0))-simplexNoise(samplePos-vec3(0,e,0)),
      simplexNoise(samplePos+vec3(0,0,e))-simplexNoise(samplePos-vec3(0,0,e))
    )/(2.0*e);
    float gradLen=length(grad)+0.001;

    // springy "stick" to the isosurface. Low valence pulses, shapes break apart.
    float snapPulse=1.0+(1.0-valNorm)*sin(uTime*8.0)*0.5;
    vec3 toSurface=-(noiseVal/gradLen)*normalize(grad)*snapStrength*snapPulse;

    // curl flow: keeps particles in a swirling motion around the surface
    vec3 flowPos=pos.xyz*0.5+uTime*0.8;
    vec3 flow=curlNoise(flowPos)*flowStrength;

    // low valence adds a rougher high-frequency component = angry details
    float roughness=(1.0-valNorm)*flowStrength*0.2;
    flow+=curlNoise(pos.xyz*3.0+uTime*2.0)*roughness;

    // soft boundary so particles do not drift to infinity
    vec3 boundaryForce=-dir*smoothstep(1.3,2.1,dist)*0.02;

    vec3 target=toSurface+flow+boundaryForce;
    vel.xyz=mix(vel.xyz*0.3, target, 0.6);
  }

  gl_FragColor=vec4(vel.xyz,1.0);
}
