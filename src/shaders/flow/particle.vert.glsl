// Render pass: for each point read its position from the GPGPU texture
// and set gl_PointSize from the camera distance + beat.
uniform sampler2D texturePosition;
uniform sampler2D textureVelocity;
uniform float uBeat;
uniform float uViewMode; // 0=both, 1=wave, 2=sphere
varying float vLife;
varying float vDepth;
varying float vSpeed;
varying float vHeight;

void main(){
  float isWave=step(0.5,1.0-uv.y); // 1 = wave, 0 = sphere

  // viewMode filters particles. We do not want a costly discard in the fragment.
  if(uViewMode==1.0 && isWave<0.5){ gl_PointSize=0.0; gl_Position=vec4(0.0); return; }
  if(uViewMode==2.0 && isWave>0.5){ gl_PointSize=0.0; gl_Position=vec4(0.0); return; }

  vec4 posData=texture2D(texturePosition,uv);
  vec3 pos=posData.xyz;
  vLife=posData.w;
  vHeight=clamp(pos.y*0.5+0.5, 0.0, 1.0); // -1..1 -> 0..1

  vec3 vel=texture2D(textureVelocity,uv).xyz;
  vSpeed=clamp(length(vel)*60.0,0.0,1.0);

  vec4 mvPos=modelViewMatrix*vec4(pos,1.0);
  gl_Position=projectionMatrix*mvPos;

  float w=-mvPos.z;
  vDepth=clamp(1.0/(1.0+w*0.15),0.0,1.0);

  // point size shrinks with distance and bumps slightly on beats
  float baseSize=mix(1.8, 1.5, isWave)+uBeat*0.3;
  gl_PointSize=baseSize*(4.0/max(w,0.1));
  gl_PointSize=clamp(gl_PointSize,1.0,5.0);
}
