import { BufferAttribute, Color, DynamicDrawUsage, Euler, IcosahedronGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { hash } from '../core/hash';
import { clamp, smoothstep } from '../core/mathx';
import { DIRT_EFFECTS } from '../game/tuning';
import { wet } from './rainSurface';
import { WEAR_GLSL } from './wearGlsl';

/*
 * 轮子在砂石路上留下和掀起来的实物:压出来的辙(`trackMaterial`)、翻出来的泥块(`Clods`)、水坑在哪(`puddleAt`)。
 */

type Rgb = readonly [number, number, number];
export interface Soil {
  /** 压实的路面、浮在上面的碎石(线性反照率)。 */
  readonly road: Rgb;
  readonly loose: Rgb;
}

const f = (x: number): string => x.toFixed(4);
const v3 = (c: Rgb): string => `vec3(${c.map(f).join(', ')})`;

/**
 * 车辙。贴在路面上的一条带子,凹凸靠法线:中间压下去、印着胎块,两边挤起一道碎土。
 * 受光、接影子、进车灯,和路面用同一套着色器。顶点的 `ink` = (压得多重, 横向 -1..1, 沿辙走了几米, 是不是草地)。
 */
export function trackMaterial(soil: Soil, raining: boolean): MeshStandardMaterial {
  const half = raining ? DIRT_EFFECTS.rutHalfWet : DIRT_EFFECTS.rutHalf;
  const material = new MeshStandardMaterial({
    roughness: 1,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    flatShading: true,
    // 贴着路面,远处深度精度不够会闪。
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 ink;\nvarying vec4 vInk;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInk = ink;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying vec4 vInk;
${WEAR_GLSL}
float trackSmear;
// 拉力砂石胎的大胎块:中间两列、肩上两列,错开半格。0 = 沟,1 = 块。
float trackLug(vec2 p) {
  float column = p.x / 0.058;
  float row = p.y / 0.086 + 0.5 * mod(floor(column), 2.0);
  vec2 q = abs(fract(vec2(column, row)) - 0.5);
  // 土有软有硬,胎块不会个个印得一样清楚。
  float kept = smoothstep(0.22, 0.62, wearNoise(p * vec2(13.0, 7.0) + 5.0));
  return (1.0 - smoothstep(0.3, 0.44, q.x)) * (1.0 - smoothstep(0.28, 0.44, q.y)) * kept;
}
// 离原来的路面多高(米)。p = (横向, 沿辙) 米。
float trackHeight(vec2 p) {
  float side = abs(p.x) / ${f(half)} + (wearNoise(p * vec2(9.0, 5.0)) - 0.5) * 0.16;
  float bed = 1.0 - smoothstep(0.46, 0.7, side);
  float bank = smoothstep(0.5, 0.74, side) * (1.0 - smoothstep(0.78, 1.0, side));
  float lumps = wearNoise(p * 26.0) * 0.6 + wearNoise(p * 61.0) * 0.4;
  float deep = mix(${raining ? '0.03, 0.07' : '0.012, 0.045'}, vInk.x);
  return -deep * bed + deep * 1.1 * bank * (0.2 + 1.3 * lumps) * (1.0 - 0.6 * vInk.w) - 0.007 * bed * trackLug(p) * (1.0 - trackSmear) + 0.012 * bed * trackSmear * lumps;
}`,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
  vec2 trackAt = vec2(vInk.y * ${f(half)}, vInk.z);
  // 滚过去印得出胎块,滑过去就抹平了。
  trackSmear = smoothstep(0.34, 0.6, vInk.x);
  float trackSide = abs(vInk.y) + (wearNoise(trackAt * vec2(9.0, 5.0)) - 0.5) * 0.16;
  float trackBed = 1.0 - smoothstep(0.5, 0.72, trackSide);
  float trackBank = smoothstep(0.5, 0.72, trackSide) * (1.0 - smoothstep(0.8, 1.0, trackSide));
  float trackLump = wearNoise(trackAt * 26.0) * 0.6 + wearNoise(trackAt * 61.0) * 0.4;
  // 翻出来的底土潮、颜色深;挤到两边的是干的浮土。
  vec3 trackTone = mix(${v3(soil.road)} * mix(0.78, 0.56, trackSmear), ${v3(soil.loose)} * 0.92, trackBank) * (0.72 + 0.56 * trackLump);
  // 草地上滚过去是压倒的草,滑过去才把草皮撕开,翻出来的是深色的底土。
  trackTone = mix(trackTone, ${v3(soil.road)} * vec3(0.5, 0.48, 0.42) * (0.6 + 0.7 * trackLump), vInk.w);
  trackTone *= 1.0 - 0.28 * trackBed * trackLug(trackAt) * (1.0 - trackSmear);
  float trackPress = smoothstep(0.0, 0.3, vInk.x);
  float trackCrumb = trackBank * smoothstep(0.42, 0.66, trackLump + 0.22 * trackSmear) * mix(1.0, 0.25 + 0.6 * trackSmear, vInk.w);
  diffuseColor = vec4(trackTone, trackPress * max(trackBed * mix(mix(0.62, 0.42, vInk.w), 0.92, trackSmear), trackCrumb));
#ifdef RAIN_ROAD
  // 稠泥:整条都盖得严,垄是湿亮的,辙底汪着浑水。
  diffuseColor.rgb = ${v3(soil.road)} * vec3(0.8, 0.63, 0.42) * mix(0.42, 1.1, trackBank) * (0.7 + 0.6 * trackLump);
  diffuseColor.a = trackPress * (1.0 - smoothstep(0.82, 1.0, trackSide + 0.25 * (trackLump - 0.5)));
  rainPool = trackBed * (0.55 + 0.5 * vInk.x) - trackBank - 0.5 * (trackLump - 0.5);
#endif`,
      )
      .replace('#include <roughnessmap_fragment>', raining ? 'float roughnessFactor = mix(0.42, 0.3, trackBank);' : 'float roughnessFactor = mix(0.97, 0.84, trackBed);')
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
  {
    float far = length(vViewPosition);
    float fine = 1.0 - smoothstep(14.0, 45.0, far);
    if (fine > 0.0) {
      vec3 px = dFdx(-vViewPosition);
      vec3 py = dFdy(-vViewPosition);
      vec2 ux = dFdx(trackAt);
      vec2 uy = dFdy(trackAt);
      vec3 r1 = cross(py, normal);
      vec3 r2 = cross(normal, px);
      vec3 t = r1 * ux.x + r2 * uy.x;
      vec3 b = r1 * ux.y + r2 * uy.y;
      float s = inversesqrt(max(max(dot(t, t), dot(b, b)), 1e-12));
      const float e = 0.006;
      float h = trackHeight(trackAt);
      vec2 slope = vec2(trackHeight(trackAt + vec2(e, 0.0)) - h, trackHeight(trackAt + vec2(0.0, e)) - h) / e;
      slope = clamp(slope, -1.6, 1.6) * fine;
      normal = normalize(normal - t * s * slope.x - b * s * slope.y);
    }
  }`,
      )
      // 土不反光:掠射角下整条会泛白。
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>\nmaterial.specularColor *= ${raining ? '0.7' : '0.3'};\nmaterial.specularColorBlended *= ${raining ? '0.7' : '0.3'};${raining ? '\nmaterial.diffuseColor = mix(material.diffuseColor, material.diffuseColor * 1.9 + vec3(0.02, 0.014, 0.007), rainFilm);' : ''}`);
  };
  material.customProgramCacheKey = () => `driftline-dirt-track-${JSON.stringify(soil)}-${String(raining)}`;
  if (raining) {
    wet(material, 'RAIN_ROAD');
    wet(material, 'RAIN_RUTS');
  }
  return material;
}

const GRAVITY = 9.8;
/** 一块泥:位置、速度、年龄、寿命、大小、地面高度。 */
const CLOD = 10;
const matrix = new Matrix4();
const place = new Vector3();
const size = new Vector3();
const turn = new Quaternion();
const angles = new Euler();

/** 轮子翻出来的泥块:真的几何体,翻着跟头飞,落地滚一下就留在路上,过一会儿沉下去消失。 */
export class Clods {
  readonly mesh: InstancedMesh;
  private readonly state: Float32Array;
  private next = 0;
  alive = 0;

  constructor(private readonly count: number, soil: Soil, raining: boolean) {
    const geometry = new IcosahedronGeometry(1, 1);
    const at = geometry.getAttribute('position') as BufferAttribute;
    for (let i = 0; i < at.count; i++) {
      place.fromBufferAttribute(at, i);
      // 同一个角上的几个顶点要动得一样,不然裂开。
      const k = Math.round(place.x * 50) * 7 + Math.round(place.y * 50) * 131 + Math.round(place.z * 50) * 1013;
      place.multiplyScalar(0.68 + 0.5 * hash(k, 3));
      at.setXYZ(i, place.x, place.y * 0.72, place.z);
    }
    geometry.computeVertexNormals();
    const material = new MeshStandardMaterial({ color: raining ? new Color(soil.road[0] * 0.75, soil.road[1] * 0.6, soil.road[2] * 0.4) : new Color(...soil.road).multiplyScalar(0.7), roughness: raining ? 0.35 : 1, flatShading: true });
    this.mesh = new InstancedMesh(geometry, material, count);
    this.mesh.name = 'dirt-clods';
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
    this.state = new Float32Array(count * CLOD);
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, radius: number, ground: number): void {
    const o = this.next * CLOD;
    this.next = (this.next + 1) % this.count;
    const s = this.state;
    s[o] = x;
    s[o + 1] = y;
    s[o + 2] = z;
    s[o + 3] = vx;
    s[o + 4] = vy;
    s[o + 5] = vz;
    s[o + 6] = 0;
    s[o + 7] = life;
    s[o + 8] = radius;
    s[o + 9] = ground;
    this.alive++;
  }

  step(dt: number): void {
    if (this.alive === 0) return;
    const s = this.state;
    this.alive = 0;
    for (let i = 0; i < this.count; i++) {
      const o = i * CLOD;
      const life = s[o + 7] as number;
      if (life <= 0) continue;
      const age = (s[o + 6] as number) + dt;
      if (age >= life) {
        s[o + 7] = 0;
        continue;
      }
      this.alive++;
      s[o + 6] = age;
      const floor = (s[o + 9] as number) + (s[o + 8] as number) * 0.35;
      let vy = (s[o + 4] as number) - GRAVITY * dt;
      let y = (s[o + 1] as number) + vy * dt;
      if (y <= floor) {
        y = floor;
        // 湿重的土不怎么弹,滚两下就停。
        vy = vy < -1.2 ? -vy * 0.22 : 0;
        const keep = Math.exp(-7 * dt) * (vy > 0 ? 0.6 : 1);
        s[o + 3] = (s[o + 3] as number) * keep;
        s[o + 5] = (s[o + 5] as number) * keep;
      }
      s[o + 4] = vy;
      s[o] = (s[o] as number) + (s[o + 3] as number) * dt;
      s[o + 1] = y;
      s[o + 2] = (s[o + 2] as number) + (s[o + 5] as number) * dt;
    }
  }

  /** `lead`:渲染时刻比最近一步早多少秒(负的)。 */
  present(lead: number): void {
    this.mesh.visible = this.alive > 0;
    if (!this.mesh.visible) return;
    const s = this.state;
    let used = 0;
    for (let i = 0; i < this.count; i++) {
      const o = i * CLOD;
      const life = s[o + 7] as number;
      if (life <= 0) continue;
      const left = life - (s[o + 6] as number);
      const radius = (s[o + 8] as number) * Math.min(1, left * 1.5);
      place.set((s[o] as number) + (s[o + 3] as number) * lead, (s[o + 1] as number) + (s[o + 4] as number) * lead, (s[o + 2] as number) + (s[o + 5] as number) * lead);
      // 转多少由飞到哪儿定,停下来就不转了。
      angles.set(place.x * 5 + i, i * 2.4, place.z * 5);
      turn.setFromEuler(angles);
      this.mesh.setMatrixAt(used++, matrix.compose(place, turn, size.setScalar(radius)));
    }
    this.mesh.count = used;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  clear(): void {
    this.state.fill(0);
    this.alive = 0;
    this.mesh.visible = false;
  }
}

const fract = (x: number): number => x - Math.floor(x);

/** 和 `rainSurface.ts` 的 `rainHash`、`rainNoise` 同一套:水花要溅在画出来的那片水上。 */
function rainHash(x: number, y: number): number {
  let [a, b, c] = [fract(x * 0.1031), fract(y * 0.1031), fract(x * 0.1031)];
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}

function rainNoise(x: number, y: number): number {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const u = smoothstep(0, 1, x - i);
  const v = smoothstep(0, 1, y - j);
  const low = rainHash(i, j) + (rainHash(i + 1, j) - rainHash(i, j)) * u;
  const high = rainHash(i, j + 1) + (rainHash(i + 1, j + 1) - rainHash(i, j + 1)) * u;
  return low + (high - low) * v;
}

/** 世界坐标 (x, z) 处的辙里有多深的水,0..1。`wetness` 是这会儿有多湿。 */
export function puddleAt(x: number, z: number, wetness: number): number {
  if (wetness <= 0) return 0;
  const pool = (rainNoise(x * 0.35, z * 0.35) * 0.65 + rainNoise(x * 1.7, z * 1.7) * 0.35) * 0.5 + 0.5 * DIRT_EFFECTS.puddleRut;
  return smoothstep(0.62 - 0.36 * wetness, 0.88 - 0.4 * wetness, pool) * clamp(wetness * 3, 0, 1);
}
