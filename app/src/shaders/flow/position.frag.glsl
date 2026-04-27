// GPGPU compute pass - integruje pozici z rychlosti a zivotnosti.
// pos.w je "zivot" - zacina na 0.5-1.0 a kazdy frame klesa, pri 0 respawn.

float rand(vec2 co){return fract(sin(dot(co,vec2(12.9898,78.233)))*43758.5453);}

void main(){
  vec2 uv=gl_FragCoord.xy/resolution.xy;
  vec4 pos=texture2D(texturePosition,uv);
  vec4 vel=texture2D(textureVelocity,uv);

  pos.xyz+=vel.xyz;

  // flow castice (horni pul) umiraji rychleji, at se porad obnovuji
  float isFlow=step(0.5,uv.y);
  float decay=mix(
    0.002+length(vel.xyz)*0.03,   // wave: pomaly fade
    0.008+length(vel.xyz)*0.01,    // flow: rychlejsi
    isFlow
  );
  pos.w-=decay;

  if(pos.w<=0.0){
    if(uv.y<0.5){
      // wave castice - respawn na domaci poziciv gridu
      float wU=uv.x;
      float wV=uv.y*2.0;
      pos.x=(wU-0.5)*8.0;
      pos.y=-1.2;
      pos.z=(wV-0.5)*8.0;
    } else {
      // flow castice - respawn blizko miste umrti + maly jitter
      pos.xyz+=vec3(
        rand(uv+pos.x+vel.y)-0.5,
        rand(uv+pos.y+vel.z)-0.5,
        rand(uv+pos.z+vel.x)-0.5
      )*0.15;
    }
    pos.w=0.5+rand(uv+vel.x)*0.5;
  }

  gl_FragColor=pos;
}
