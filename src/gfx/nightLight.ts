import { DataTexture, HemisphereLight, LinearFilter, type Material, Mesh, MeshStandardMaterial, type Object3D, type Quaternion, RGBAFormat, ShaderChunk, ShaderLib, UnsignedByteType, Vector3, Vector4 } from 'three';
import { clamp } from '../core/mathx';
import { EXTRAS, NIGHT } from '../game/tuning';
import { SHADED_AT } from './shadowTiles';

/*
 * 夜里的灯:一百多盏赛道灯,加上每辆车的大灯。
 *
 * three 的灯是「每个像素把每盏灯都算一遍」,一百多盏没法用。赛道灯不动,所以预先在俯视图上
 * 算好每个地方**多亮、光从哪边来**(`FloodMap`),着色时查一张图当一盏灯算;漫反射和高光都有,
 * 湿路面上看得见灯的倒影。车灯每帧动,八盏一起放在一个数组里逐个算。
 *
 * 接法是改 three 自带的着色器片段,所有 PBR 材质(路、车、观众、树)自动生效,不用逐个材质
 * 去接。
 *
 * 白天这一大段整个不进着色器。只用 `nightOn` 判断的话,显卡白天是跳过了,可编译的时候照样得把
 * 每种材质的整段都编一遍:软件渲染下第一次进场因此多等二十来秒,CI 里的截图测试一排排超时。
 * three 只在灯的**种类和数量**变了时换着色器,所以拿一盏全黑的半球光当记号(`nightMark()`)。
 */

const BEAMS = 8;
/** 灯在车身中心前面、上面多少米。 */
const LAMP_AHEAD = 1.95;
const LAMP_UP = 0.22;

/** 每辆车两个 vec4:(灯的位置, 强度)、(朝向, 0)。所有材质引用同一个数组,每帧就地改。 */
export const nightBeams = new Float32Array(BEAMS * 8);

/** 每盏灯前面最近的三辆车(−1 是没有)。 */
const BLOCKS = 3;
export const beamBlocks = new Float32Array(BEAMS * 4).fill(-1);

/** 第一辆车(玩家)大灯的颜色。别的车都是白的。 */
const ownBeam = new Float32Array(NIGHT.beamColor);

export function setBeamColour(level: number): void {
  ownBeam.set(EXTRAS.lamps[level] ?? NIGHT.beamColor);
}

const vec = (c: readonly number[]): string => `vec3( ${c.map((v) => v.toFixed(3)).join(', ')} )`;

/** 一辆车的大灯在离灯 `away` 的地方有多亮。路面和空气里的光柱用同一份。 */
export const BEAM_GLSL = /* glsl */ `
uniform vec4 nightBeams[ ${BEAMS * 2} ];
uniform vec4 beamBlocks[ ${BEAMS} ];
const vec3 beamColour = ${vec(NIGHT.beamColor)};
float beamPower( vec4 lamp, vec4 set, vec3 away, out float ahead ) {
  vec3 aim = set.xyz;
  // set.w:拉力车的灯架亮几成。
  float most = mix( ${NIGHT.beamReach.toFixed(1)}, ${NIGHT.podReach.toFixed(1)}, set.w );
  ahead = dot( away, aim );
  if ( lamp.w <= 0.0 || ahead < 0.05 || ahead > most ) return 0.0;
  vec3 aside = normalize( cross( vec3( 0.0, 1.0, 0.0 ), aim ) );
  vec3 above = cross( aim, aside );
  float a = dot( away, aside );
  float e = dot( away, above ) / ahead;
  // 远近衰减里垫了一个大数:眼睛会适应,按真实的平方衰减,十米内的前车屁股一片白、五十米外却看不见。
  // 近光:截止线以上几乎没有光,以下是一片宽光,正前方贴着截止线最亮。两个灯在近处各是各的。
  float cut = 1.0 - smoothstep( -0.012, 0.03, e );
  float near = 0.62;
  float l = ( a - near ) / ahead;
  float r = ( a + near ) / ahead;
  float wide = exp( - l * l * 2.6 ) + exp( - r * r * 2.6 );
  float hot = exp( - l * l * 34.0 ) + exp( - r * r * 34.0 );
  // 最亮那一团往下要慢慢暗,不能是贴着截止线的一条:给油时车头抬一度,窄的那条就整个跑到
  // 四五十米外,变成远处一个白圆、车前反而黑着。
  float below = min( e + 0.01, 0.0 );
  float shape = cut * ( wide * exp( - e * e * 12.0 ) * 0.72 + hot * ( 1.0 - 0.8 * set.w ) * exp( - below * below * 90.0 ) * 0.38 ) + 0.012 * wide;
  if ( set.w > 0.0 ) {
    // 灯架没有截止线:中间一束打得远,外面一圈宽的照亮树干和坎。
    float s = a / ahead;
    // 主光束架得平:跟前的路面只沾到边,不然近处一团白、远处反而看不见。
    float high = e * e * ( e < 0.0 ? 2600.0 : 420.0 );
    // 远近差得比大灯小:灯架是照远的,跟前不能一团白。
    float d2 = dot( away, away );
    shape += set.w * ( d2 + 900.0 ) / ( d2 + 9000.0 ) * ${NIGHT.podPower.toFixed(2)} * ( exp( - s * s * 75.0 - high ) + exp( - s * s * 5.0 - e * e * ( e < 0.0 ? 90.0 : 12.0 ) ) * 0.24 );
  }
  return lamp.w * shape / ( dot( away, away ) + 900.0 ) * ( 1.0 - smoothstep( most * 0.6, most, ahead ) );
}
// 第 i 辆车的灯照到 at 还剩几成:中间那几辆车当成盒子挡。八辆车各画一张阴影图太贵,
// 而不挡的话灯会穿过前车,一群车挤在一起时地上没有一道车影。
float beamLeft( int i, vec3 at ) {
  vec3 from = nightBeams[ i * 2 ].xyz;
  vec3 to = at - from;
  float left = 1.0;
  for ( int k = 0; k < ${BLOCKS}; k ++ ) {
    int j = int( beamBlocks[ i ][ k ] );
    if ( j < 0 ) break;
    vec3 f = nightBeams[ j * 2 + 1 ].xyz;
    vec3 c = nightBeams[ j * 2 ].xyz - f * ${LAMP_AHEAD.toFixed(2)} - vec3( 0.0, ${LAMP_UP.toFixed(2)}, 0.0 );
    // 光线离那辆车中心最近的一点。超过 1 就是这一点在车的前面(被照的车尾、车和灯之间的路)。
    float s = dot( c - from, to ) / dot( to, to );
    if ( s >= 1.0 || s <= 0.0 ) continue;
    vec3 q = from + to * s - c;
    vec3 side = normalize( cross( vec3( 0.0, 1.0, 0.0 ), f ) );
    vec3 d = abs( vec3( dot( q, side ), q.y - 0.1, dot( q, f ) ) ) - vec3( 0.86, 0.5, 2.0 );
    float outside = length( max( d, 0.0 ) ) + min( max( d.x, max( d.y, d.z ) ), 0.0 );
    // 两个灯隔着一米多:离那辆车越远的地方,影子的边越虚。
    float soft = 0.06 + 0.9 * ( 1.0 - s );
    left *= 1.0 - 0.97 * ( 1.0 - smoothstep( - 0.5 * soft, soft, outside ) ) * ( 1.0 - smoothstep( 0.95, 1.0, s ) );
  }
  return left;
}
`;

const DECLARE = /* glsl */ `
uniform float nightOn;
uniform sampler2D nightMap;
uniform vec4 nightArea;
uniform vec3 ownBeam;
${BEAM_GLSL}`;

const LIGHT = /* glsl */ `
#if defined( RE_Direct ) && NUM_HEMI_LIGHTS > 0
if ( nightOn > 0.0 ) {
  vec3 nightPos = cameraPosition - vViewPosition * mat3( viewMatrix );
  IncidentLight nightLight;
  nightLight.visible = true;
  vec4 flood = texture2D( nightMap, ( nightPos.xz - nightArea.xy ) * nightArea.zw );
  float floodPower = flood.a * flood.a * ${NIGHT.floodPeak.toFixed(2)};
  #ifdef NIGHT_ROOFED
    // 灯挂在自己檐口底下的房子:光照图不分高低,朝天的那一面照不到。
    floodPower *= 0.5 * ( 1.0 - smoothstep( 0.3, 0.7, dot( normal, viewMatrix[ 1 ].xyz ) ) );
  #endif
  #ifdef NIGHT_INSIDE
    // 车里:车顶挡着,只有从车窗漏进来的一点。
    floodPower *= ${NIGHT.insideShare.toFixed(2)};
  #endif
  if ( floodPower > 0.001 ) {
    vec3 from = normalize( vec3( flood.r * 2.0 - 1.0, max( flood.g, 0.08 ), flood.b * 2.0 - 1.0 ) );
    nightLight.direction = normalize( ( viewMatrix * vec4( from, 0.0 ) ).xyz );
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      // 影子只算离车最近的那盏灯(阴影相机夜里跟着它转),别的灯会把影子冲淡。
      float shade = receiveShadow ? sunShade( ${SHADED_AT} ) : 1.0;
      floodPower *= mix( ${NIGHT.shadowFill.toFixed(2)}, 1.0, shade );
    #endif
    nightLight.color = ${vec(NIGHT.floodColor)} * floodPower;
    RE_Direct( nightLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  }
  #ifndef NIGHT_INSIDE
  // 前面一群车的灯叠在同一片路上,照实加起来远处白成一团。最亮的那盏全算,其余的只加一部分。
  // 比的是照在这个面上的结果,不是灯有多强:按灯强打折的话,多开一盏斜着蹭过去的灯,
  // 会把正对着照过来的那盏也压下去,路上凭空黑一条。
  vec3 diffuseBefore = reflectedLight.directDiffuse;
  vec3 specularBefore = reflectedLight.directSpecular;
  vec3 diffuseSum = vec3( 0.0 );
  vec3 specularSum = vec3( 0.0 );
  vec3 diffuseMost = vec3( 0.0 );
  vec3 specularMost = vec3( 0.0 );
  for ( int i = 0; i < ${BEAMS}; i ++ ) {
    vec4 lamp = nightBeams[ i * 2 ];
    vec4 aim = nightBeams[ i * 2 + 1 ];
    vec3 away = nightPos - lamp.xyz;
    float ahead;
    float power = beamPower( lamp, aim, away, ahead );
    // 大灯放宽放远以后,指数衰减的尾巴铺满车前整个画面:暗到看不出来的就不走整套光照。
    if ( power <= 0.002 ) continue;
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      if ( receiveShadow && beamTiles[ i ] >= 0.0 ) power *= beamShade( i, ${SHADED_AT}, ahead );
      else power *= beamLeft( i, nightPos );
    #else
      power *= beamLeft( i, nightPos );
    #endif
    if ( power <= 0.002 ) continue;
    nightLight.color = ( i == 0 ? ownBeam : beamColour ) * power;
    // 大灯几乎贴着地面射,按平面算路面接不到光;真沥青的石子有朝着灯的一面,所以把来光抬高一点。
    nightLight.direction = normalize( ( viewMatrix * vec4( normalize( - away ) + vec3( 0.0, ${NIGHT.beamLift.toFixed(2)}, 0.0 ), 0.0 ) ).xyz );
    // 路面是斜着接光,前车的车尾是正对着:按同一个亮度算,跟得近时车牌和后杠一片死白。
    float facing = max( dot( normal, nightLight.direction ), 0.0 );
    nightLight.color *= 1.0 - ${NIGHT.beamGlareCut.toFixed(2)} * facing * facing * ( 1.0 - smoothstep( 6.0, 40.0, ahead ) );
    reflectedLight.directDiffuse = vec3( 0.0 );
    reflectedLight.directSpecular = vec3( 0.0 );
    RE_Direct( nightLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
    diffuseSum += reflectedLight.directDiffuse;
    specularSum += reflectedLight.directSpecular;
    diffuseMost = max( diffuseMost, reflectedLight.directDiffuse );
    specularMost = max( specularMost, reflectedLight.directSpecular );
  }
  reflectedLight.directDiffuse = diffuseBefore + mix( diffuseMost, diffuseSum, ${NIGHT.beamCrowd.toFixed(2)} );
  reflectedLight.directSpecular = specularBefore + mix( specularMost, specularSum, ${NIGHT.beamCrowd.toFixed(2)} );
  #endif
}
#endif
`;

/** 夜里的场景要加这个。没有它,着色器里就没有夜灯那一段。 */
export function nightMark(): HemisphereLight {
  return new HemisphereLight(0x000000, 0x000000, 0);
}

const blank = new DataTexture(new Uint8Array(4), 1, 1);

interface NightUniforms {
  nightOn: { value: number };
  nightMap: { value: DataTexture };
  nightArea: { value: Vector4 };
  nightBeams: { value: Float32Array };
  beamBlocks: { value: Float32Array };
  ownBeam: { value: Float32Array };
}

function install(): NightUniforms[] {
  ShaderChunk.lights_pars_begin += DECLARE;
  // 记号灯只用来换着色器,不能真拿去算:有的面法线是坏数,黑色乘坏数还是坏数,混进车身倒影整辆车就全黑。
  const loop = '#if ( NUM_HEMI_LIGHTS > 0 )';
  if (!ShaderChunk.lights_fragment_begin.includes(loop)) throw new Error('three 的半球光那一段变了,记号灯会被算进去');
  ShaderChunk.lights_fragment_begin = ShaderChunk.lights_fragment_begin.replace(loop, '#if 0') + LIGHT;
  return [ShaderLib.standard, ShaderLib.physical].map((lib) => {
    const own: NightUniforms = {
      nightOn: { value: 0 },
      nightMap: { value: blank },
      nightArea: { value: new Vector4(0, 0, 1, 1) },
      nightBeams: { value: nightBeams },
      beamBlocks: { value: beamBlocks },
      ownBeam: { value: ownBeam },
    };
    Object.assign(lib.uniforms, own);
    return own;
  });
}
const libraries = install();

/**
 * 烟和尘土:一团一团的点,不走 three 的光照。在顶点着色器里算这一团被照得多亮,
 * 夜里没有灯的地方烟是看不见的,飘进大灯里才亮起来。
 */
export const nightPuff = {
  /** 用引用接上去(**在 `UniformsUtils.merge` 之后**),换场时才跟着变。 */
  uniforms: libraries[0] as unknown as Record<string, { value: unknown }>,
  declare: /* glsl */ `${DECLARE}
  vec3 puffLight(vec3 at) {
    if (nightOn <= 0.0) return vec3(1.0);
    float flood = texture2D(nightMap, (at.xz - nightArea.xy) * nightArea.zw).a;
    vec3 lit = vec3(0.012, 0.014, 0.02) + ${vec(NIGHT.floodColor)} * flood * flood * ${(NIGHT.floodPeak * NIGHT.puffShare).toFixed(3)};
    for (int i = 0; i < ${BEAMS}; i++) {
      vec4 lamp = nightBeams[i * 2];
      vec3 aim = nightBeams[i * 2 + 1].xyz;
      vec3 away = at - lamp.xyz;
      float ahead = dot(away, aim);
      if (lamp.w <= 0.0 || ahead < 0.1) continue;
      float off = length(away - aim * ahead) / (ahead + 0.6);
      lit += ${vec(NIGHT.beamColor)} * lamp.w * ${(NIGHT.puffShare * 0.35).toFixed(3)} * exp(-off * off * 14.0) / (dot(away, away) + 45.0);
    }
    return lit;
  }
`,
} as const;

/** 之后编译的材质按夜里(给了 `map`)还是白天算。**要在造场景的材质第一次画之前调。** */
export function useNight(map: FloodMap | null): void {
  for (const lib of libraries) {
    lib.nightOn.value = map === null ? 0 : 1;
    lib.nightMap.value = map?.texture ?? blank;
    if (map !== null) lib.nightArea.value.copy(map.area);
  }
  nightBeams.fill(0);
  beamBlocks.fill(-1);
}

export interface Lamp {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 相对一根普通灯柱多亮。 */
  readonly power: number;
  /** 自带一根高杆(别的灯头装在灯柱或屋檐上)。 */
  readonly mast?: boolean;
}

/**
 * 一盏灯在水平距离 `flat`、比地面高 `height` 处照出多亮,正下方是 `power`。
 * 灯具的配光把光往远处送,比单纯的平方反比平一些;到 `floodReach` 收到零。
 */
export function floodAt(lamp: Lamp, flat: number, height: number): number {
  if (flat >= NIGHT.floodReach || height <= 0) return 0;
  return lamp.power * (height * height / (flat * flat + height * height)) ** 0.85 * (1 - (flat / NIGHT.floodReach) ** 2) ** 2;
}

/** 俯视的赛道灯光照图:RGB 是光来的方向,A 是亮度(开过方)。 */
export class FloodMap {
  readonly texture: DataTexture;
  readonly area: Vector4;

  constructor(private readonly lamps: readonly Lamp[], ground: (x: number, z: number) => number) {
    const reach = NIGHT.floodReach;
    const xs = lamps.map((l) => l.x);
    const zs = lamps.map((l) => l.z);
    const x0 = Math.min(...xs) - reach;
    const z0 = Math.min(...zs) - reach;
    const wide = Math.max(...xs) + reach - x0;
    const deep = Math.max(...zs) + reach - z0;
    const size = NIGHT.mapSize;
    const sum = new Float32Array(size * size * 4);
    for (const lamp of lamps) {
      const height = lamp.y - ground(lamp.x, lamp.z);
      const [i0, i1] = [lamp.x - reach, lamp.x + reach].map((x) => clamp(Math.floor(((x - x0) / wide) * size), 0, size - 1)) as [number, number];
      const [j0, j1] = [lamp.z - reach, lamp.z + reach].map((z) => clamp(Math.floor(((z - z0) / deep) * size), 0, size - 1)) as [number, number];
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const dx = lamp.x - (x0 + ((i + 0.5) / size) * wide);
          const dz = lamp.z - (z0 + ((j + 0.5) / size) * deep);
          const flat = Math.hypot(dx, dz);
          if (flat >= reach) continue;
          const d2 = flat * flat + height * height;
          const e = NIGHT.floodPeak * floodAt(lamp, flat, height);
          const o = (j * size + i) * 4;
          const d = Math.sqrt(d2);
          sum[o] = (sum[o] as number) + (e * dx) / d;
          sum[o + 1] = (sum[o + 1] as number) + (e * height) / d;
          sum[o + 2] = (sum[o + 2] as number) + (e * dz) / d;
          sum[o + 3] = (sum[o + 3] as number) + e;
        }
      }
    }
    const data = new Uint8Array(size * size * 4);
    for (let o = 0; o < sum.length; o += 4) {
      const e = sum[o + 3] as number;
      if (e <= 0) continue;
      const length = Math.hypot(sum[o] as number, sum[o + 1] as number, sum[o + 2] as number) || 1;
      data[o] = Math.round((((sum[o] as number) / length) * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round(((sum[o + 1] as number) / length) * 255);
      data[o + 2] = Math.round((((sum[o + 2] as number) / length) * 0.5 + 0.5) * 255);
      data[o + 3] = Math.round(Math.sqrt(Math.min(1, e / NIGHT.floodPeak)) * 255);
    }
    // 没有光的地方方向也得是「正上方」,不然亮度插值的边缘会从奇怪的方向照过来。
    for (let o = 0; o < data.length; o += 4) if (data[o + 3] === 0) data.set([128, 255, 128], o);
    this.texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
    this.texture.magFilter = LinearFilter;
    this.texture.minFilter = LinearFilter;
    this.texture.needsUpdate = true;
    this.area = new Vector4(x0, z0, 1 / wide, 1 / deep);
  }

  /** 站在 (x, y, z) 时影子该从哪个方向投:附近几盏灯按亮度平均,开过去时平滑地转。 */
  shadowFrom(x: number, y: number, z: number, out: Vector3): void {
    out.set(0, 0.6, 0);
    for (const lamp of this.lamps) {
      const dx = lamp.x - x;
      const dy = lamp.y - y;
      const dz = lamp.z - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > NIGHT.floodReach ** 2) continue;
      // 比真实衰减陡得多:要的是「最近那盏说了算」,又不在两盏灯之间突然跳。
      const w = (lamp.power * 150000) / d2 ** 2 / Math.sqrt(d2);
      out.x += dx * w;
      out.y += dy * w;
      out.z += dz * w;
    }
    out.normalize();
    // 太斜的影子拖出去几十米,阴影图里全是锯齿。
    if (out.y < 0.45) {
      const flat = Math.hypot(out.x, out.z);
      const k = Math.sqrt(1 - 0.45 ** 2) / flat;
      out.set(out.x * k, 0.45, out.z * k);
    }
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** 车厢里的东西:赛道灯被车顶挡住。要在第一次画之前调。 */
export function markInside(root: Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    for (const material of [object.material].flat() as Material[]) {
      if (material instanceof MeshStandardMaterial) material.defines = { ...material.defines, NIGHT_INSIDE: '' };
    }
  });
}

const forward = new Vector3();
/** 再远的车挡掉的那一点光看不出来。 */
const BLOCK_REACH = 80;
const near = new Float32Array(BLOCKS);

/** 第 `i` 辆车的大灯。`strength` 0 是灭的(撞碎了)。 */
export function setBeam(i: number, position: Vector3, orientation: Quaternion, strength: number, pod = 0): void {
  if (i >= BEAMS) return;
  const o = i * 8;
  forward.set(0, 0, 1).applyQuaternion(orientation);
  nightBeams[o] = position.x + forward.x * LAMP_AHEAD;
  nightBeams[o + 1] = position.y + forward.y * LAMP_AHEAD + LAMP_UP;
  nightBeams[o + 2] = position.z + forward.z * LAMP_AHEAD;
  nightBeams[o + 3] = strength * NIGHT.beamPower;
  // 近光灯往下打一点点。
  forward.y -= 0.012;
  forward.normalize().toArray(nightBeams, o + 4);
  nightBeams[o + 7] = pod;
}

/** 每盏灯前面挡着哪几辆车。所有车的 `setBeam()` 之后调一次。 */
export function findBeamBlocks(cars: number): void {
  const count = Math.min(cars, BEAMS);
  for (let i = 0; i < count; i++) {
    const o = i * 8;
    const b = i * 4;
    beamBlocks.fill(-1, b, b + 4);
    near.fill(Infinity);
    for (let j = 0; j < count; j++) {
      if (j === i) continue;
      const x = (nightBeams[j * 8] as number) - (nightBeams[o] as number);
      const z = (nightBeams[j * 8 + 2] as number) - (nightBeams[o + 2] as number);
      const ax = nightBeams[o + 4] as number;
      const az = nightBeams[o + 6] as number;
      const ahead = x * ax + z * az;
      // 并排的车只要车头探出去一点就会挡住旁边那盏灯往外照的光。
      if (ahead < 0.3 || ahead > BLOCK_REACH || Math.abs(x * az - z * ax) > 3 + ahead) continue;
      let index = j;
      let distance = ahead;
      for (let k = 0; k < BLOCKS; k++) {
        const held = near[k] as number;
        if (distance >= held) continue;
        const other = beamBlocks[b + k] as number;
        near[k] = distance;
        beamBlocks[b + k] = index;
        distance = held;
        index = other;
      }
    }
  }
}
