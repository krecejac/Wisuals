// GPGPU compute pass: integrate position from velocity and lifetime.
// pos.w is "life", starts at 0.5..1.0 and drops every frame, at 0 it respawns.

float rand(vec2 co){return fract(sin(dot(co,vec2(12.9898,78.233)))*43758.5453);}

void main(){
  vec2 uv=gl_FragCoord.xy/resolution.xy;
  vec4 pos=texture2D(texturePosition,uv);
  vec4 vel=texture2D(textureVelocity,uv);

  pos.xyz+=vel.xyz;

  // flow particles (top half) die faster so they keep refreshing
  float isFlow=step(0.5,uv.y);
  float decay=mix(
    0.002+length(vel.xyz)*0.03,   // wave: slow fade
    0.008+length(vel.xyz)*0.01,   // flow: faster
    isFlow
  );
  pos.w-=decay;

  if(pos.w<=0.0){
    if(uv.y<0.5){
      // wave particle: respawn at its home grid position
      float wU=uv.x;
      float wV=uv.y*2.0;
      pos.x=(wU-0.5)*8.0;
      pos.y=-1.2;
      pos.z=(wV-0.5)*8.0;
    } else {
      // flow particle: respawn near the death spot with small jitter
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
