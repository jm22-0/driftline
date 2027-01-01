import { type Quaternion, ShaderChunk, ShaderLib, Vector3 } from 'three';
import { CAR, EXTRAS, GROUNDING, SKY } from '../game/tuning';

/*
 * 两件 three 自带光照里没有的事,接法和 `nightLight.ts` 一样:改公用的着色器片段,所有 PBR 材质自动生效。
 *
 * 1. **车底的天光被车挡住。** 阴影图只管太阳;车停在树荫里、看台影子里时,路面只剩天光,
 *    而天光没人挡,车就像贴在画面上。这里按每辆车的底盘在着色时算挡掉多少,不用贴片,
 *    路肩、草地、颠簸的路面上都贴得住。
 * 2. **朝太阳看过去的雾是暖的。** 单一颜色的雾让逆光和顺光的远处一个样。
 */

/** 八台参赛车加安全车。 */
const CARS = 9;
/** 每辆车三个 vec4:(底盘中心在地面上的点, 强度)、(车的左侧方向, 0)、(车头方向, 0)。就地改。 */
export const carGround = new Float32Array(CARS * 12);
/** (太阳方向, 暖雾强度)。 */
const sunHaze = new Float32Array(4);

/** 玩家车底灯的颜色(线性,已经乘上亮度)。全 0 就是没装。 */
export const carGlow = new Float32Array(3);

const f = (v: number): string => v.toFixed(4);

ShaderChunk.lights_pars_begin += /* glsl */ `
uniform vec4 carGround[ ${CARS * 3} ];
uniform vec4 sunHaze;
uniform vec3 carGlow;
// 天光还剩几成。
float carSkyLeft( vec3 at, vec3 up ) {
  float left = 1.0;
  for ( int i = 0; i < ${CARS}; i ++ ) {
    vec4 car = carGround[ i * 3 ];
    vec3 to = at - car.xyz;
    if ( car.w <= 0.0 || dot( to, to ) > 16.0 ) continue;
    vec3 side = carGround[ i * 3 + 1 ].xyz;
    vec3 ahead = carGround[ i * 3 + 2 ].xyz;
    vec3 top = cross( ahead, side );
    float high = dot( to, top );
    vec2 q = abs( vec2( dot( to, side ), dot( to, ahead ) ) ) - vec2( ${f(GROUNDING.halfWidth)}, ${f(CAR.bodyLength / 2 - GROUNDING.inset)} );
    float outside = length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 );
    // 车底几乎全黑,车身边上半米之内收完。
    float shade = outside < 0.0 ? 1.0 - 0.35 * exp( outside * 4.0 ) : 0.65 * exp( - outside * ${f(GROUNDING.falloff)} );
    // 只压车底盘以下朝上的面;腾空时地面离得远,跟着变淡。
    shade *= ( 1.0 - smoothstep( 0.1, 0.34, high ) ) * exp( min( high + 0.08, 0.0 ) * 2.2 );
    left *= 1.0 - car.w * shade * smoothstep( 0.1, 0.7, dot( up, top ) );
  }
  return left;
}
// 车底灯照到这一点有多亮。灯管藏在侧裙里朝下照:车身边沿底下最亮,往外很快暗下去。
float underGlow( vec3 at, vec3 up ) {
  vec3 to = at - carGround[ 0 ].xyz;
  if ( carGround[ 0 ].w <= 0.0 || dot( to, to ) > 20.0 ) return 0.0;
  vec3 side = carGround[ 1 ].xyz;
  vec3 ahead = carGround[ 2 ].xyz;
  vec3 top = cross( ahead, side );
  float high = dot( to, top );
  vec2 q = abs( vec2( dot( to, side ), dot( to, ahead ) ) ) - vec2( ${f(GROUNDING.halfWidth)}, ${f(CAR.bodyLength / 2 - GROUNDING.inset)} );
  float outside = length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 );
  float lit = outside < 0.0 ? exp( outside * 1.6 ) : exp( - outside / ${f(EXTRAS.glowReach)} );
  return lit * ( 1.0 - smoothstep( 0.1, 0.34, high ) ) * exp( min( high + 0.08, 0.0 ) * 1.6 ) * smoothstep( 0.1, 0.7, dot( up, top ) );
}
`;

ShaderChunk.aomap_fragment += /* glsl */ `
#if defined( STANDARD ) && defined( RE_IndirectDiffuse )
{
  vec3 shapedAt = cameraPosition - vViewPosition * mat3( viewMatrix );
  vec3 shapedUp = ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz;
  float skyLeft = carSkyLeft( shapedAt, shapedUp );
  reflectedLight.indirectDiffuse *= skyLeft;
  reflectedLight.indirectSpecular *= skyLeft;
  if ( carGlow.r + carGlow.g + carGlow.b > 0.0 ) {
    float spill = underGlow( shapedAt, shapedUp );
    // 光滑的地面(湿路、抛光地坪)还照得见灯本身。
    reflectedLight.directDiffuse += carGlow * spill * ( diffuseColor.rgb * 0.4 + 0.035 + 0.05 * ( 1.0 - roughnessFactor ) );
  }
}
#endif
`;

ShaderChunk.fog_fragment = ShaderChunk.fog_fragment.replace(
  'gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );',
  /* glsl */ `
  #ifdef STANDARD
    float intoSun = max( dot( normalize( - vViewPosition * mat3( viewMatrix ) ), sunHaze.xyz ), 0.0 );
    vec3 air = fogColor * mix( vec3( 1.0 ), vec3( ${SKY.hazeWarmth.map(f).join(', ')} ), sunHaze.w * intoSun * intoSun * intoSun );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, air, fogFactor );
  #else
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
  #endif
`,
);

/*
 * 算坏了的像素(NaN)就地清成黑。画面上只是一个小黑点;混进车身倒影的话,滤波会把它抹到每一个像素,
 * 整辆车就成了黑影 —— 线上出过一次(夜赛),平地场景也有。
 */
ShaderChunk.dithering_fragment += /* glsl */ `
#ifdef STANDARD
  if ( any( isnan( gl_FragColor.rgb ) ) || ! ( dot( gl_FragColor.rgb, vec3( 1.0 ) ) >= 0.0 ) ) gl_FragColor.rgb = vec3( 0.0 );
#endif
`;

// 用类型化数组:three 克隆材质的 uniform 时普通数组和向量会被复制,这个按引用留着。
for (const lib of [ShaderLib.standard, ShaderLib.physical]) {
  Object.assign(lib.uniforms, { carGround: { value: carGround }, carGlow: { value: carGlow }, sunHaze: { value: sunHaze } });
}

export function setSunHaze(sun: Vector3, strength: number): void {
  sunHaze[0] = sun.x;
  sunHaze[1] = sun.y;
  sunHaze[2] = sun.z;
  sunHaze[3] = strength;
}

const axis = new Vector3();

/** @param ride 车的原点比地面高多少(悬挂长度)。 */
export function setCarGround(index: number, position: Vector3, orientation: Quaternion, ride: number): void {
  const o = index * 12;
  axis.set(0, -ride, 0).applyQuaternion(orientation).add(position);
  carGround[o] = axis.x;
  carGround[o + 1] = axis.y;
  carGround[o + 2] = axis.z;
  carGround[o + 3] = GROUNDING.strength;
  axis.set(1, 0, 0).applyQuaternion(orientation);
  carGround[o + 4] = axis.x;
  carGround[o + 5] = axis.y;
  carGround[o + 6] = axis.z;
  axis.set(0, 0, 1).applyQuaternion(orientation);
  carGround[o + 8] = axis.x;
  carGround[o + 9] = axis.y;
  carGround[o + 10] = axis.z;
}

/** 车底灯第几档、现在几秒(变色那一档要用)、按几倍亮。 */
export function setCarGlow(level: number, seconds: number, gain = 1): void {
  const fixed = EXTRAS.glow[level];
  if (fixed !== undefined) {
    for (let i = 0; i < 3; i++) carGlow[i] = (fixed[i] as number) * EXTRAS.glowPower * gain;
    return;
  }
  const turn = (seconds / EXTRAS.glowCycle) % 1;
  for (let i = 0; i < 3; i++) {
    const wave = Math.max(0, Math.cos((turn - i / 3) * Math.PI * 2) * 0.67 + 0.33);
    carGlow[i] = wave * wave * EXTRAS.glowPower * gain;
  }
}

/** 换场时清掉上一场的车。 */
export function clearCarGround(): void {
  carGlow.fill(0);
  carGround.fill(0);
}
