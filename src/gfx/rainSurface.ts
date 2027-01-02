import { type Material, Mesh, MeshStandardMaterial, type Object3D, ShaderChunk, ShaderLib } from 'three';
import { NIGHT, RAIN } from '../game/tuning';

/*
 * 雨落在东西上的样子。接法和 `lightShaping.ts` 一样:改公用的着色器片段,材质上打一个 define 就生效,
 * 没打的(车厢里、晴天的所有东西)编译出来和原来一字不差。
 *
 * - `RAIN_SOAK`:淋湿了,颜色变深、变亮滑。地面、墙、看台。
 * - `RAIN_ROAD`:积水的路面。雨点砸出一圈圈涟漪,低洼处成片反光。
 * - `RAIN_BEADS`:车漆上的水珠。要用 `carScuffs.ts`、`carTrim.ts` 里变形前的车身坐标,只能打在车漆上。
 */

/** (雨多大 0..1, 秒, 东西有多湿 0..1)。雨停了水不会马上没。按引用共用,就地改。 */
const rainState = new Float32Array(3);

ShaderChunk.lights_pars_begin += /* glsl */ `
#if defined( RAIN_SOAK ) || defined( RAIN_ROAD ) || defined( RAIN_BEADS )
uniform vec3 rainState;
float rainHash( vec2 p ) {
  vec3 q = fract( vec3( p.xyx ) * 0.1031 );
  q += dot( q, q.yzx + 33.33 );
  return fract( ( q.x + q.y ) * q.z );
}
float rainNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 w = fract( p );
  w = w * w * ( 3.0 - 2.0 * w );
  return mix( mix( rainHash( i ), rainHash( i + vec2( 1.0, 0.0 ) ), w.x ), mix( rainHash( i + vec2( 0.0, 1.0 ) ), rainHash( i + 1.0 ), w.x ), w.y );
}
#endif
// 光追的水膜也要跟着起涟漪,所以不下雨也得有这个量。
vec3 rainRipple = vec3( 0.0 );
// 砂石路:哪儿容易积水(车辙、坑)由路面自己填,算出来的水膜多厚再交回去。
float rainPool = 0.0;
float rainFilm = 0.0;
// 渗水的地方(路边的土和草)积不住水膜,路面自己填。
float rainDrains = 0.0;
// 雨大了整条沥青都盖着水,低洼处只是厚一些。只按一滩一滩算的话,远处的路面是一片迷彩。
// facing:正对着看是 1。看得越斜,露出水面的石子越藏在水膜后头,远处就连成一整片反光。
float rainCover( float film, float wet, float facing ) {
  float least = mix( 0.68, 0.94, 1.0 - smoothstep( 0.06, 0.4, facing ) );
  return mix( film, least + ( 1.0 - least ) * film, smoothstep( 0.05, 0.45, wet ) ) * ( 1.0 - 0.8 * rainDrains );
}
#ifdef RAIN_ROAD
// 每个格子里隔一阵落一滴,荡开一圈就没了。返回水面的坡度。
vec2 rainRings( vec2 p, float seed ) {
  vec2 cell = floor( p );
  float turn = rainState.y * 1.7 + rainHash( cell + seed ) * 7.0;
  float beat = floor( turn );
  float age = turn - beat;
  vec2 own = vec2( rainHash( cell + beat * 1.37 + seed ), rainHash( cell - beat * 2.11 + seed + 7.0 ) );
  if ( own.x + own.y > 1.55 ) return vec2( 0.0 );
  vec2 off = fract( p ) - ( 0.3 + 0.4 * own );
  float r = length( off );
  float front = age * 0.34;
  float ring = sin( ( r - front ) * 58.0 ) * exp( - abs( r - front ) * 26.0 ) * ( 1.0 - age ) * step( r, 0.32 );
  return off / max( r, 1e-3 ) * ring;
}
#endif
`;

ShaderChunk.clearcoat_normal_fragment_maps += /* glsl */ `
#if defined( RAIN_SOAK ) || defined( RAIN_ROAD )
{
  vec3 rainAt = cameraPosition - vViewPosition * mat3( viewMatrix );
  #ifdef RAIN_SOAK
    float up = dot( nonPerturbedNormal, viewMatrix[ 1 ].xyz );
    // 竖着的面只有上半截淋得到,朝下的面是干的。
    float soak = rainState.z * smoothstep( -0.3, 0.5, up );
    diffuseColor.rgb *= 1.0 - ${RAIN.soakDarken.toFixed(2)} * soak;
    #ifdef RAIN_SOIL
    // 草地和林地吸水,远看不反光。
    roughnessFactor = max( roughnessFactor, 0.85 );
    #else
    roughnessFactor = mix( roughnessFactor, min( roughnessFactor, max( ${RAIN.soakRoughness.toFixed(2)}, nightOn * ${NIGHT.glossFloor.toFixed(2)} ) ), soak );
    #endif
  #endif
  #ifdef RAIN_ROAD
    float far = length( vViewPosition );
    vec2 slope = vec2( 0.0 );
    // 看不见涟漪的远处、雨停了的时候,三层圈整个不算。
    if ( rainState.x > 0.0 && far < ${RAIN.rippleRange.toFixed(1)} ) {
      slope = ( rainRings( rainAt.xz * 5.5, 0.0 ) + rainRings( rainAt.xz * 8.3 + 3.7, 19.0 ) + 0.7 * rainRings( rainAt.xz * 13.0 + 1.9, 43.0 ) ) * rainState.x;
      slope *= 1.0 - smoothstep( ${(RAIN.rippleRange * 0.3).toFixed(1)}, ${RAIN.rippleRange.toFixed(1)}, far );
    }
    rainRipple = ( viewMatrix * vec4( slope.x, 0.0, slope.y, 0.0 ) ).xyz * ${RAIN.ripple.toFixed(2)};
    #ifdef RAYS_HERE
    // 开着光追时水膜由它来画。
    if ( rayState.x <= 0.0 )
    #endif
    {
      float pool = rainNoise( rainAt.xz * 0.35 ) * 0.65 + rainNoise( rainAt.xz * 1.7 ) * 0.35;
      #ifdef RAIN_RUTS
      pool = pool * 0.5 + 0.5 * rainPool;
      #endif
      float film = smoothstep( 0.62 - 0.36 * rainState.z, 0.88 - 0.4 * rainState.z, pool ) * min( 1.0, rainState.z * 3.0 );
      #ifndef RAIN_RUTS
      film = rainCover( film, rainState.z, dot( nonPerturbedNormal, normalize( vViewPosition ) ) );
      #endif
      rainFilm = film;
      normal = normalize( mix( normal, nonPerturbedNormal, film * 0.9 ) + rainRipple * ( 0.35 + 0.65 * film ) );
      // 夜里的反射图上有一圈绕着镜头的灯具,是给车漆当高光的:积水太像镜子,就会映出一块跟着车走的死白。
      roughnessFactor = mix( roughnessFactor, max( 0.06, nightOn * ${NIGHT.glossFloor.toFixed(2)} ), film );
      diffuseColor.rgb *= 1.0 - 0.45 * film;
    }
  #endif
}
#endif
#if defined( RAIN_BEADS ) && defined( USE_CLEARCOAT )
{
  vec3 facing = abs( normalize( vRestNormal ) );
  vec2 on = facing.y > 0.6 ? vRest.xz : facing.x > facing.z ? vRest.zy : vRest.xy;
  float wide = 0.7 * length( fwidth( on ) );
  float seen = rainState.z * ( 1.0 - smoothstep( 0.0012, 0.0045, wide ) );
  if ( seen > 0.0 ) {
    float high = 0.0;
    for ( int k = 0; k < 2; k ++ ) {
      float size = k == 0 ? 0.026 : 0.012;
      // 立面上的水珠往下淌,拉长了。
      vec2 q = on / size * ( facing.y > 0.6 ? vec2( 1.0 ) : vec2( 1.0, 0.72 ) ) + float( k ) * 5.3;
      // 一行行错开,再让每颗在格子里大幅乱放,看不出排列。
      q.x += 7.0 * rainHash( vec2( floor( q.y ), 3.0 ) );
      vec2 cell = floor( q );
      vec2 mid = vec2( rainHash( cell ), rainHash( cell + 31.7 ) );
      float r = ( 0.1 + 0.18 * rainHash( cell + 71.3 ) ) * step( rainHash( cell + 11.9 ), 0.62 );
      float d = length( fract( q ) - ( 0.28 + 0.44 * mid ) ) / max( r, 1e-3 );
      if ( r > 0.0 && d < 1.0 ) high = max( high, sqrt( 1.0 - d * d ) * r * size * 0.75 );
    }
    vec3 sx = dFdx( - vViewPosition );
    vec3 sy = dFdy( - vViewPosition );
    vec3 r1 = cross( sy, clearcoatNormal );
    vec3 r2 = cross( clearcoatNormal, sx );
    float det = dot( sx, r1 );
    vec3 tilt = sign( det ) * ( dFdx( high ) * r1 + dFdy( high ) * r2 );
    clearcoatNormal = normalize( abs( det ) * clearcoatNormal - tilt * seen );
  }
}
#endif
`;

for (const lib of [ShaderLib.standard, ShaderLib.physical]) {
  Object.assign(lib.uniforms, { rainState: { value: rainState } });
}

export function setRain(strength: number, seconds: number, wetness = strength): void {
  rainState[0] = strength;
  rainState[1] = seconds;
  rainState[2] = wetness;
}

/** 给材质打上标记。**要赶在它第一次画之前。** */
export function wet(material: Material, how: 'RAIN_SOAK' | 'RAIN_ROAD' | 'RAIN_RUTS' | 'RAIN_SOIL' | 'RAIN_BEADS'): void {
  material.defines = { ...material.defines, [how]: '' };
}

/** 露天的一整棵子树:路面积水,别的都淋湿。 */
export function soak(root: Object3D): void {
  const seen = new Set<Material>();
  root.traverse((child) => {
    if (!(child instanceof Mesh)) return;
    const road = child.userData['roadSurface'] === true;
    for (const material of [child.material as Material | Material[]].flat()) {
      if (!(material instanceof MeshStandardMaterial) || seen.has(material)) continue;
      seen.add(material);
      const gravel = child.userData['gravelRoad'] === true;
      wet(material, road || gravel ? 'RAIN_ROAD' : 'RAIN_SOAK');
      if (gravel) wet(material, 'RAIN_RUTS');
      if (child.userData['soil'] === true) wet(material, 'RAIN_SOIL');
    }
  });
}
