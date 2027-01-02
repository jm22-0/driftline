import { BufferAttribute, BufferGeometry, Color, FogExp2, Mesh, type Scene, ShaderMaterial } from 'three';
import { FAR_HILLS, SKY } from '../game/tuning';
import { plantHash } from '../core/hash';
import type { Atmosphere } from './atmosphere';

/*
 * 赛场远处的山:当地真实的高程和卫星照片的颜色(`tools/earth/make_relief.py` 采好的)。
 *
 * 赛道的地形只铺到七百米外,再远原来只有天,像把赛道摆在一张桌子上。
 *
 * 紧跟着天空画,不测也不写深度,自己由远到近铺:后面的合成、景深、动态模糊都把它当天空,
 * 真地形、树、楼一律盖在它前面。相机最多离赛场中心一公里,最近的一圈在两公里半外,顺序不会乱。
 */

/** 和 `make_relief.py` 里的对应。 */
const STEPS = 1024;
const RINGS = 56;
const NEAR = 2600;
const FAR = 70000;
/** 里面再接两圈平的,把山脚和赛道地形的边之间填上。 */
const SKIRT = [500, 1500, 1800, 2050, 2300] as const;
/** 近山在 `SKIRT` 那几圈各升到几成高。 */
const RIDGE = [0, 0.05, 0.35, 0.75, 1] as const;

/** 两公里外那一圈近山。实测高程两百米一格、从两公里半外才有,中间原来是平的:林子背后直接就是天。 */
export interface Ridge {
  readonly seed: number;
  /** 最高多少米。 */
  readonly height: number;
  /** 山脊上的树尖参差多少米;光秃的山是 0。 */
  readonly treetops: number;
}

/** 近山在第 `k` 个方向多高(0..1):几道宽窄不一的波叠起来,有几处低下去,看得到后面的远山。 */
function ridgeShape(seed: number, k: number): number {
  let sum = 0;
  for (const [i, waves] of [3, 5, 9, 17, 31].entries()) {
    sum += Math.sin((k / STEPS) * 2 * Math.PI * waves + plantHash(seed, waves, 811) * 2 * Math.PI) / (i + 1.3);
  }
  return Math.min(1, Math.max(0.12, 0.52 + 0.34 * sum));
}

export interface Relief {
  /** 相对赛场的高度(米),一圈一圈由近到远,每圈从正北起顺时针。 */
  readonly up: Int16Array;
  /** 每点三个字节,sRGB。 */
  readonly tone: Uint8Array;
}

export async function loadRelief(seed: number, baseUrl: string): Promise<Relief | null> {
  if (typeof document === 'undefined') return null;
  try {
    const reply = await fetch(`${baseUrl}earth/relief-${seed}.bin`);
    if (!reply.ok) throw new Error(String(reply.status));
    const raw = await reply.arrayBuffer();
    if (raw.byteLength !== STEPS * RINGS * 5) throw new Error('大小不对');
    return { up: new Int16Array(raw, 0, STEPS * RINGS), tone: new Uint8Array(raw, STEPS * RINGS * 2) };
  } catch (error) {
    console.warn('远山没拿到,远处只有天:', error);
    return null;
  }
}

/** @param step 每圈隔几个方向取一个。 */
export function reliefGeometry({ up, tone }: Relief, turned: number, step: number, ridge: Ridge | null = null): BufferGeometry {
  const around = STEPS / step;
  const rows = SKIRT.length + RINGS;
  const positions = new Float32Array(around * rows * 3);
  const colors = new Uint8Array(around * rows * 3);
  const away = (row: number): number => SKIRT[row] ?? NEAR * (FAR / NEAR) ** ((row - SKIRT.length) / (RINGS - 1));
  const heightAt = (row: number, k: number): number => {
    const base = up[Math.max(0, row - SKIRT.length) * STEPS + k * step] ?? 0;
    // 赛场这边是平的:山脚从赛道边慢慢接上去,不会凭空立一堵坡。
    if (row >= SKIRT.length) return base;
    const foot = row === 0 ? Math.min(base, -4) : Math.min(base, base * 0.3 ** ((NEAR - away(row)) / (NEAR - SKIRT[1])));
    const share = RIDGE[row] ?? 0;
    if (ridge === null || share === 0) return foot;
    const tips = ridge.treetops * (plantHash(ridge.seed + row, k * step, 812) - 0.5);
    return Math.max(foot, ridge.height * share * ridgeShape(ridge.seed, k * step) + tips * share);
  };
  for (let row = 0, i = 0; row < rows; row++) {
    const r = away(row);
    for (let k = 0; k < around; k++, i++) {
      // 从正北顺时针 a,世界里 x 正方向是西;再转过进场时转的那个角。
      const a = (k / around) * 2 * Math.PI;
      const [east, north] = [Math.sin(a) * r, Math.cos(a) * r];
      const [c, s] = [Math.cos(turned), Math.sin(turned)];
      positions[i * 3] = -east * c + north * s;
      positions[i * 3 + 1] = heightAt(row, k);
      positions[i * 3 + 2] = east * s + north * c;
      for (let ch = 0; ch < 3; ch++) colors[i * 3 + ch] = tone[(Math.max(0, row - SKIRT.length) * STEPS + k * step) * 3 + ch] ?? 0;
    }
  }

  // 被前面的山挡住的一大半不画。留一点余地:车在赛道上挪一公里,近处的山会错开。
  const seen: number[][] = Array.from({ length: rows }, () => []);
  for (let k = 0; k < around; k++) {
    let horizon = -Infinity;
    for (let row = 0; row + 1 < rows; row++) {
      const near = Math.atan2(heightAt(row, k), away(row));
      const next = Math.atan2(heightAt(row + 1, k), away(row + 1));
      if (Math.max(near, next) > horizon - FAR_HILLS.slack) seen[row]?.push(k);
      horizon = Math.max(horizon, near);
    }
  }
  const index: number[] = [];
  for (let row = rows - 2; row >= 0; row--) {
    for (const k of seen[row] ?? []) {
      const [a, b] = [row * around + k, row * around + ((k + 1) % around)];
      index.push(a, b, a + around, b, b + around, a + around);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3, true));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

const f = (v: number): string => v.toFixed(5);

const VERTEX = /* glsl */ `
attribute vec3 color;
varying vec3 vAt;
varying vec3 vUp;
varying vec3 vTone;
varying float vHigh;
void main() {
  vec4 at = modelMatrix * vec4( position, 1.0 );
  vAt = at.xyz;
  vHigh = position.y;
  vUp = normal;
  vTone = color;
  gl_Position = projectionMatrix * viewMatrix * at;
  // 比相机的远平面还远:深度压到最里面,不然会被裁掉。
  gl_Position.z = gl_Position.w * 0.999999;
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 sunWay;
uniform vec3 sunShine;
uniform vec3 skyShine;
uniform vec3 mist;
uniform float mistDensity;
uniform float clear;
uniform float warm;
varying vec3 vAt;
varying vec3 vUp;
varying vec3 vTone;
varying float vHigh;
float hash( vec3 p ) { p = fract( p * 0.1031 ); p += dot( p, p.zyx + 31.32 ); return fract( ( p.x + p.y ) * p.z ); }
float noise( vec3 p ) {
  vec3 i = floor( p ), t = p - i;
  t = t * t * ( 3.0 - 2.0 * t );
  vec2 e = vec2( 0, 1 );
  return mix(
    mix( mix( hash( i ), hash( i + e.yxx ), t.x ), mix( hash( i + e.xyx ), hash( i + e.yyx ), t.x ), t.y ),
    mix( mix( hash( i + e.xxy ), hash( i + e.yxy ), t.x ), mix( hash( i + e.xyy ), hash( i + e.yyy ), t.x ), t.y ), t.z ) - 0.5;
}
void main() {
  vec3 to = vAt - cameraPosition;
  float away = length( to );
  vec3 look = to / away;
  // 高程两百米一格,沟壑和林子靠噪声补;小到看不清就收掉,不闪。
  // 竖着也算进去:坡是斜的,只按平面取的话从赛道看过去全拉成竖条。
  vec3 p = vAt * vec3( 1.0, 2.6, 1.0 );
  float grain = max( length( fwidth( p ) ), 1.0 );
  float mids = smoothstep( 150.0, 60.0, grain ), fine = smoothstep( 60.0, 22.0, grain );
  // 沟:噪声过零的地方,弯弯曲曲往下走。
  float gully = 1.0 - smoothstep( 0.0, 0.16, abs( noise( p * vec3( 1.0, 0.35, 1.0 ) / 520.0 ) ) );
  float rough = noise( p / 380.0 ) + 0.8 * mids * noise( p / 130.0 ) + 0.9 * fine * noise( p / 48.0 ) - 0.32 * gully;
  vec3 lean = vec3( noise( p / 340.0 + 9.0 ), 0.0, noise( p / 340.0 + 31.0 ) ) + 0.8 * mids * vec3( noise( p / 120.0 + 5.0 ), 0.0, noise( p / 120.0 + 17.0 ) );
  vec3 up = normalize( vUp + lean * 0.9 );
  vec3 tone = pow( vTone, vec3( 2.2 ) );
  // 卫星照片透过大气拍的,红蓝都偏重,直接用山会发紫。
  tone = mix( vec3( dot( tone, vec3( 0.3, 0.6, 0.1 ) ) ) * vec3( 1.04, 1.02, 0.86 ), tone, 0.45 ) * ( 1.0 + 0.75 * rough );
  vec3 lit = tone * ( sunShine * max( dot( up, sunWay ), 0.0 ) + skyShine * ( 0.6 + 0.4 * up.y ) );
  // 空气:越远越接近天色,红光先散掉,远山发蓝;低处的雾更浓,山脚化在里面。
  vec3 left = exp( - away / ( clear * vec3( ${FAR_HILLS.clearness.map(f).join(', ')} ) ) );
  float low = mistDensity * away;
  left *= 1.0 - ( 1.0 - exp( - low * low ) ) * exp( - max( vHigh, 0.0 ) / ${f(FAR_HILLS.mistTop)} );
  float into = max( dot( look, sunWay ), 0.0 );
  vec3 air = mist * mix( vec3( 1.0 ), vec3( ${SKY.hazeWarmth.map(f).join(', ')} ), warm * into * into * into );
  gl_FragColor = vec4( mix( air, lit, left ), 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** @param ground 赛道大概多高(米)。 */
export function createFarHills(relief: Relief, atmosphere: Atmosphere, where: { readonly x: number; readonly z: number; readonly turned: number }, ground: number, small: boolean, ridge: Ridge | null = null): Mesh {
  const uniforms = {
    sunWay: { value: atmosphere.night ? atmosphere.sunLight.position.clone().normalize() : atmosphere.sunDirection },
    sunShine: { value: new Color().copy(atmosphere.sunLight.color).multiplyScalar(atmosphere.sunLight.intensity / Math.PI) },
    skyShine: { value: new Color() },
    mist: { value: new Color() },
    mistDensity: { value: 0 },
    clear: { value: 1 },
    warm: { value: atmosphere.night || atmosphere.rain > 0 ? 0 : 1 },
  };
  const material = new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, depthTest: false, depthWrite: false });
  const mesh = new Mesh(reliefGeometry(relief, where.turned, small ? 2 : 1, ridge), material);
  mesh.name = 'farHills';
  mesh.position.set(where.x, ground, where.z);
  mesh.renderOrder = -900;
  mesh.frustumCulled = false;
  // 雨会停、雾会散,每次画的时候照当时的雾来。
  mesh.onBeforeRender = (_renderer, scene) => {
    const fog = (scene as Scene).fog;
    if (!(fog instanceof FogExp2)) return;
    uniforms.mist.value.copy(fog.color);
    uniforms.skyShine.value.copy(fog.color).multiplyScalar(FAR_HILLS.skyShare);
    uniforms.mistDensity.value = fog.density;
    uniforms.clear.value = Math.min(1, (SKY.fogDensity / fog.density) ** FAR_HILLS.rainPower) * 1000;
  };
  return mesh;
}

