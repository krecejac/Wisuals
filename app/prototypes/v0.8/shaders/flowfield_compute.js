// GPGPU compute shadery pro Flow Field (v0.8)
// GPUComputationRenderer drzi dve floating-point textury (position + velocity) a kazdy frame
// je prepocita - vsechno bezi na GPU, CPU jen posila uniformy (cas, arousal, valence).
// Jedna sada castic (WIDTH x WIDTH = 262144) je rozdelena na dve casti podle uv.y:
//   uv.y < 0.5  = wave plane (spodni pulka obrazovky, sinusove vlny)
//   uv.y >= 0.5 = flow field (tekuty tvar kolem koule, curl noise)

// ---- VELOCITY COMPUTE ----
// Tady se deje vsechna fyzika. Ten uv.y split je tam aby se stejny shader daly pouzit
// pro dva uplne ruzne efekty - usetrime jeden compute pass.
// Mood vstupuje pres arousal (rychlost, energie) a valence (rovny drift vs. virive spiraly).
export const computeVelocityShader = `
  // -- 3D Simplex noise (Ashima glsl-noise, standardni copy-paste, nechtel jsem to psat sam) --
  vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
  vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
  vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
  vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}

  float snoise(vec3 v){
    const vec2 C=vec2(1.0/6.0,1.0/3.0);
    const vec4 D=vec4(0.0,0.5,1.0,2.0);
    vec3 i=floor(v+dot(v,C.yyy));
    vec3 x0=v-i+dot(i,C.xxx);
    vec3 g=step(x0.yzx,x0.xyz);
    vec3 l=1.0-g;
    vec3 i1=min(g.xyz,l.zxy);
    vec3 i2=max(g.xyz,l.zxy);
    vec3 x1=x0-i1+C.xxx;
    vec3 x2=x0-i2+C.yyy;
    vec3 x3=x0-D.yyy;
    i=mod289(i);
    vec4 p=permute(permute(permute(
      i.z+vec4(0.0,i1.z,i2.z,1.0))+
      i.y+vec4(0.0,i1.y,i2.y,1.0))+
      i.x+vec4(0.0,i1.x,i2.x,1.0));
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
    vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
    p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
    vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
    m=m*m;
    return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
  }

  // Curl noise = rozdily 6 vzorku sumu. Vysledek je bezdivergencni vektorove pole,
  // castice tecou jako kapalina (zadny zdroje ani propady)
  vec3 curlNoise(vec3 p){
    float e=0.1;
    vec3 dx=vec3(e,0,0),dy=vec3(0,e,0),dz=vec3(0,0,e);
    float x=snoise(p+dy)-snoise(p-dy)-snoise(p+dz)+snoise(p-dz);
    float y=snoise(p+dz)-snoise(p-dz)-snoise(p+dx)+snoise(p-dx);
    float z=snoise(p+dx)-snoise(p-dx)-snoise(p+dy)+snoise(p-dy);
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

    // arousal ridi rychlost, valence ridi "zakrivenost" pohybu
    // cubic krivka na flowStrength - stred arousalu je skoro klid, az kolem 0.8 se to rozjede
    float flowStrength=mix(0.005, 0.06, aroNorm*aroNorm*aroNorm);
    float snapStrength=mix(0.28, 0.15, aroNorm);

    if(uv.y<0.5){
      // ---- WAVE PLANE castice ----
      // Mam grid 8x8 jednotek ve ktery kazda castice ma svuj "home" bod,
      // tezne je k nemu zpet a podle sinu dela Y offset
      float wU=uv.x;
      float wV=uv.y*2.0;
      float homeX=(wU-0.5)*8.0;
      float homeZ=(wV-0.5)*8.0;

      // amplituda vlny roste s arousal, frekvence je fixni (nechtel jsem moc promenych)
      float waveAmp=mix(0.15, 0.6, aroNorm);
      float t=uTime*5.0;

      // tri sinusy s ruzne vzatymi frekvencemi aby to nevypadalo jako mrtvy grid
      float wave=sin(homeX*1.5+t*1.5)*waveAmp
               +sin(homeZ*2.0+t*1.0)*waveAmp*0.7
               +sin((homeX+homeZ)*1.0+t*0.8)*waveAmp*0.5;

      float targetY=-1.2+wave;

      // spring-like tazeni domu - slabsi v XZ, silnejsi v Y aby vlna vypadala dobre
      vel.x+=(homeX-pos.x)*0.06;
      vel.y+=(targetY-pos.y)*0.1;
      vel.z+=(homeZ-pos.z)*0.06;

      // trocha curl noise aby to nebylo uplne regulerni, Y slozku podtahuju ze 20%
      // protoze nechci aby castice odlitavaly vysoko nad vlnu
      vec3 curl=curlNoise(pos.xyz*0.3+uTime*0.03)*flowStrength;
      curl.y*=0.2;
      vel.xyz+=curl;

      vel.xyz*=0.88;

    } else {
      // ---- FLOW FIELD castice (tekuty tvar) ----
      // Isosurface trik: snoise(pos) ma nulove mnoziny = povrchy.
      // Spocitam hodnotu + gradient, a kazdou castici tlacim zpet k nulove mnozine.
      float dist=length(pos.xyz);
      vec3 dir=pos.xyz/max(dist,0.001);

      // posun sample pozice casem -> povrchy se pohybuji
      vec3 samplePos=pos.xyz*1.4+vec3(uTime*0.5,uTime*0.4,uTime*0.3);
      float noiseVal=snoise(samplePos);

      // central difference pro gradient
      float e=0.08;
      vec3 grad=vec3(
        snoise(samplePos+vec3(e,0,0))-snoise(samplePos-vec3(e,0,0)),
        snoise(samplePos+vec3(0,e,0))-snoise(samplePos-vec3(0,e,0)),
        snoise(samplePos+vec3(0,0,e))-snoise(samplePos-vec3(0,0,e))
      )/(2.0*e);
      float gradLen=length(grad)+0.001;

      // pri nizke valence tlak k povrchu pulzuje -> tvar se "trha" a zase sklada,
      // vypada to jako bolestivy rytmus, hodi se na smutnou/zlostnou hudbu
      float snapPulse=1.0+(1.0-valNorm)*sin(uTime*8.0)*0.5;
      vec3 toSurface=-(noiseVal/gradLen)*normalize(grad)*snapStrength*snapPulse;

      // zakladni pohyb po povrchu = curl noise (tangencialni, neodtrhne to castice od povrchu)
      vec3 flowPos=pos.xyz*0.5+uTime*0.8;
      vec3 flow=curlNoise(flowPos)*flowStrength;

      // "roughness" - vic curl noise s vyssi frekvenci pri zaporne valenci (anger),
      // /3.0 kompenzuje ze vyssi frekvence maj vetsi derivace
      float roughness=(1.0-valNorm)*flowStrength*0.2;
      flow+=curlNoise(pos.xyz*3.0+uTime*2.0)*roughness;

      // soft boundary - kdyz je castice moc daleko, tlacit ji zpet
      vec3 boundaryForce=-dir*smoothstep(1.3,2.1,dist)*0.02;

      // mix dava strukture sanci prezit - tlumim stare vel a pak pricitam novy target
      vec3 target=toSurface+flow+boundaryForce;
      vel.xyz=mix(vel.xyz*0.3, target, 0.6);
    }

    gl_FragColor=vec4(vel.xyz,1.0);
  }
`;

// ---- POSITION COMPUTE ----
// Integrace Eulerem (pos += vel) plus zivotni cyklus. Flow castice umiraji rychleji
// nez wave, aby se tvar porad obnovoval a vypadal zive (jinak by se castice zasekaly).
export const computePositionShader = `
  float rand(vec2 co){return fract(sin(dot(co,vec2(12.9898,78.233)))*43758.5453);}

  void main(){
    vec2 uv=gl_FragCoord.xy/resolution.xy;
    vec4 pos=texture2D(texturePosition,uv);
    vec4 vel=texture2D(textureVelocity,uv);

    pos.xyz+=vel.xyz;

    // wave castice zije dlouho, flow umira rychle (mix vyberu podle uv.y)
    // delka zivota je taky mirne zavisla na rychlosti - rychle castice umiraj drive
    float isFlow=step(0.5,uv.y);
    float decay=mix(
      0.002+length(vel.xyz)*0.03,
      0.008+length(vel.xyz)*0.01,
      isFlow
    );
    pos.w-=decay;

    if(pos.w<=0.0){
      if(uv.y<0.5){
        // Wave castice: respawn na puvodnim grid home bodu
        float wU=uv.x;
        float wV=uv.y*2.0;
        pos.x=(wU-0.5)*8.0;
        pos.y=-1.2;
        pos.z=(wV-0.5)*8.0;
      } else {
        // Flow castice: respawn kousek od tam kde umrela (uz je na povrchu,
        // tak ji nechame tam, jen trocha jitteru aby se nestocily do jednoho bodu)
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
`;
