// Render shadery pro Flow Field (v0.8)
// Vertex shader vytahne pozici z GPGPU textury (texturePosition), spocita pozici na obrazovce
// a velikost bodu. Fragment shader z toho ctverce udela kulaty glow a dava mu barvu podle
// mood kvadrantu + hloubky.

// ---- VERTEX ----
// uv.y pulka rozhoduje jestli je castice z wave planu nebo z flow pole.
// uViewMode umoznuje schovat jednu nebo druhou pulku (D-key cycles BOTH / WAVE / SPHERE).
// Varying promenne posilam do fragment shaderu: vLife (alpha fade), vDepth (hloubka pro glow),
// vSpeed a vHeight (barva mix).
export const particleVertexShader = `
  uniform sampler2D texturePosition;
  uniform sampler2D textureVelocity;
  uniform float uBeat;
  uniform float uViewMode; // 0=both, 1=wave, 2=sphere
  varying float vLife;
  varying float vDepth;
  varying float vSpeed;
  varying float vHeight;

  void main(){
    // trik jak rozlisit wave vs flow - 1.0 pro spodni pulku textury, 0.0 pro horni
    float isWave=step(0.5,1.0-uv.y);

    // podle view mode schovam castice (z clip space pryc + velikost 0, takze je GPU zahodi)
    if(uViewMode==1.0 && isWave<0.5){ gl_PointSize=0.0; gl_Position=vec4(0.0); return; }
    if(uViewMode==2.0 && isWave>0.5){ gl_PointSize=0.0; gl_Position=vec4(0.0); return; }

    vec4 posData=texture2D(texturePosition,uv);
    vec3 pos=posData.xyz;
    vLife=posData.w;
    // pozicni Y mapuju do 0..1 aby fragment mohl mixovat barvu "nahore/dole"
    vHeight=clamp(pos.y*0.5+0.5, 0.0, 1.0);

    vec3 vel=texture2D(textureVelocity,uv).xyz;
    vSpeed=clamp(length(vel)*60.0,0.0,1.0);

    vec4 mvPos=modelViewMatrix*vec4(pos,1.0);
    gl_Position=projectionMatrix*mvPos;

    // hloubka pro glow - blizke body jsou jasne, daleke tmave
    float w=-mvPos.z;
    vDepth=clamp(1.0/(1.0+w*0.15),0.0,1.0);

    // velikost bodu - wave trocha vetsi, flow mensi, beat da male zvyseni
    float baseSize=mix(1.8, 1.5, isWave)+uBeat*0.3;
    gl_PointSize=baseSize*(4.0/max(w,0.1));
    gl_PointSize=clamp(gl_PointSize,1.0,5.0);
  }
`;

// ---- FRAGMENT ----
// Kulaty bod z ctverce (discard mimo kruh), gauss glow, mix dvou barev podle vysky + rychlosti.
// Life fade dela ze castice "pulzuji" - narodi se jasne, odejdou tmave.
// Vysledny intensity je zamerne nizke (0.10-0.18) protoze jich je 262k a additive blending
// by to jinak prepalilo na bilo.
export const particleFragmentShader = `
  uniform vec3 uColor;
  uniform vec3 uColor2;
  varying float vLife;
  varying float vDepth;
  varying float vSpeed;
  varying float vHeight;

  void main(){
    float d=length(gl_PointCoord-0.5);
    if(d>0.5)discard;

    // gauss glow - exp(-d*d*k) je hladky klesajici kernel
    float glow=exp(-d*d*10.0);

    // mix dvou odstinu stejneho mood kvadrantu, podle vysky + rychlosti
    // vypada to ze mraky maji variabilni barvu i kdyz jsou v podstate jednolity
    vec3 col=mix(uColor, uColor2, vHeight*0.7+vSpeed*0.3);
    col*=(0.4+0.6*vDepth);

    // life fade: 0..0.15 fade-in, 0.6..1.0 fade-out, mezi tim plne
    float lifeFade=smoothstep(0.0,0.15,vLife)*smoothstep(1.0,0.6,vLife);

    float intensity=glow*lifeFade*(0.10+0.08*vDepth);
    gl_FragColor=vec4(col*intensity,1.0);
  }
`;
