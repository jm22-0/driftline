import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshStandardMaterial, Vector2 } from 'three';
import type { Rng } from '../core/rng';
import type { Course } from '../game/course';
import { type PitLane, pitRowIndex, pitWallAtRow, rowWithin } from '../game/pitLane';
import { PIT_BUILDING, RAIL } from '../game/tuning';
import type { Palette } from './palette';
import { PIT_SILL, pitAccent } from './pitStyle';
import { createSurfaceTextures } from './textures';
import { WEAR_GLSL } from './wearGlsl';

/*
 * 赛道两侧的护栏。
 *
 * 真赛场分地方用不同的护栏:老的林间赛道和山里的赛道大部分是三层波形钢护栏,只有发车直道和
 * 维修区是混凝土墙;沙漠里的新赛道是一节节的预制混凝土墩。
 *
 * 只管样子。车撞上去的响应在 `Vehicle.resolveWall()`,认的是 `GroundHit.wallLeft/wallRight`,
 * 两种护栏的位置是同一条线。墙脚沿 `Course.buildEdgeLine()` / `buildPitEdgeLine()` 给的**路面
 * 自己的外缘顶点**走,另按侧倾算一套高度会和路面对不上,远看就是一条浮在地上的带子。
 *
 * 右侧的墙在维修道那一段兼作隔离墙,两端开缺口,缺口的行号和 `Course.sample()` 判走廊开口用的
 * 是同一个 `pitWallAtRow()`,差一行就是一堵看不见的墙。
 */

/** 剖面:`[向外, 向上]`,米,从最靠近赛道的底缘起。 */
type Profile = readonly (readonly [number, number])[];

/**
 * 预制混凝土墩(Jersey barrier):底缘竖直一小段,中段斜面(真实作用是把蹭上来的车托回赛道),
 * 上段近垂直,顶上一道压顶。底面朝下看不见,不画。
 */
const WALL: Profile = [
  [0, 0],
  [0, 0.08],
  [0.18, 0.34],
  [0.25, 0.98],
  [0.25, 1.08],
  [0.55, 1.08],
  [0.55, 0],
];
/** 顶面在剖面里的下标。 */
const WALL_TOP = 4;
/**
 * 隔离墙:窄的直墙,不是带斜坡的墩子。车在维修道里能贴到的边界是墙的**赛道一侧**(`GroundHit.wallLeft`),
 * 墙越厚,贴着它开的车陷进去越多。
 */
const PIT_WALL: Profile = [
  [0, 0],
  [0.01, 0.95],
  [0.01, 1.08],
  [0.3, 1.08],
  [0.3, 0.95],
  [0.31, 0],
];
const PIT_WALL_BANDS: ReadonlySet<number> = new Set([1, 3]);
/** 防护网的立柱离条带外缘多远:混凝土墙的墙顶正中,钢护栏的背后;隔离墙窄一些。 */
export const FENCE_OUT = 0.42;
export const PIT_FENCE_OUT = 0.16;
/** 护栏多高(米)。防护网从这儿往上接。 */
export const BARRIER_HEIGHT = 1.08;

/** 维修楼门前:一道缓坡抬起来的地坪,车库里的水才流不进去。 */
const SILL: Profile = [
  [0, 0],
  [0, 0.012],
  [0.22, PIT_SILL],
  [PIT_BUILDING.setback + 0.4, PIT_SILL],
];

/** 钢护栏底下那条压实的碎石带。 */
const FOOTING: Profile = [
  [0, 0],
  [0, 0.02],
  [0.5, 0.03],
  [0.75, -0.3],
];

/** 一根波形梁的剖面,相对它自己的中线。两道凸棱朝赛道。 */
const BEAM: Profile = [
  [0.078, -0.155],
  [0.055, -0.13],
  [0, -0.1],
  [0, -0.055],
  [0.068, -0.012],
  [0.068, 0.012],
  [0, 0.055],
  [0, 0.1],
  [0.055, 0.13],
  [0.078, 0.155],
];
/** 三层梁的中线高度。 */
const BEAM_AT = [0.27, 0.59, 0.91] as const;
/** 立柱:每隔多远一根、贴着梁的背面往外多深、多宽、露出顶梁多少。 */
const POST_EVERY = 2;
const POST_FROM = 0.08;
const POST_TO = 0.19;
const POST_HALF = 0.028;
const POST_TOP = 1.1;
const POST_SUNK = 0.4;

/** 哪种地貌用钢护栏。 */
const STEEL_THEMES: ReadonlySet<string> = new Set(['高原岩地', '火山']);
/** 发车直道左侧这一段(线前、线后,米)是混凝土墙:正对着主看台。 */
const START_BEFORE = 60;
const START_AFTER = 110;
/** 钢护栏切成多少行一块:一整圈一个网格的话,背后的也得全画。 */
const CHUNK = 48;

/** 第 `row` 行到下一行、`side` 那一侧是不是钢护栏。 */
export function steelAt(course: Course, pit: PitLane | null, themeName: string, row: number, side: -1 | 1): boolean {
  if (!STEEL_THEMES.has(themeName)) return false;
  const n = course.layout.samples.length;
  const spacing = course.layout.spacing;
  const r = ((row % n) + n) % n;
  if (side === 1 && pit !== null && pitRowIndex(pit, r) >= 0) return false;
  if (side === 1) return true;
  return r * spacing > START_AFTER && (n - r) * spacing > START_BEFORE;
}

/** 墙脚线上的一点:位置、往外的方向、弧长。 */
export interface Foot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly outX: number;
  readonly outZ: number;
  readonly arc: number;
}

/** 贴图和着色器的横竖坐标都按 4 米一格;平铺在地上的(门前地坪、碎石带)竖向加 8 米,着色器靠它分开。 */
const TILE = 4;
const SLAB = 8;

class Soup {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  tint: readonly [number, number, number] = [1, 1, 1];

  private corner(p: readonly number[], n: readonly number[], u: number, v: number): void {
    this.positions.push(p[0] as number, p[1] as number, p[2] as number);
    this.normals.push(n[0] as number, n[1] as number, n[2] as number);
    this.uvs.push(u, v);
    this.colors.push(...this.tint);
  }

  /** 三角形,绕序按给的法线自己配:两侧的「向外」互为反向,手写绕序总有一侧整面被剔掉。 */
  triangle(points: readonly (readonly number[])[], normals: readonly (readonly number[])[], uv: readonly (readonly [number, number])[]): void {
    const [a, b, c] = points as [readonly number[], readonly number[], readonly number[]];
    const at = (p: readonly number[], k: number): number => p[k] as number;
    const ux = at(b, 0) - at(a, 0);
    const uy = at(b, 1) - at(a, 1);
    const uz = at(b, 2) - at(a, 2);
    const vx = at(c, 0) - at(a, 0);
    const vy = at(c, 1) - at(a, 1);
    const vz = at(c, 2) - at(a, 2);
    const n = normals[0] as readonly number[];
    const front = (uy * vz - uz * vy) * at(n, 0) + (uz * vx - ux * vz) * at(n, 1) + (ux * vy - uy * vx) * at(n, 2);
    for (const i of front >= 0 ? [0, 1, 2] : [0, 2, 1]) {
      const [u, v] = uv[i] as readonly [number, number];
      this.corner(points[i] as readonly number[], normals[i] as readonly number[], u, v);
    }
  }

  /** 剖面从一行扫到下一行。横截面是硬边,沿赛道方向是平滑的(法线跟着切线转)。 */
  extrude(profile: Profile, here: Foot, there: Foot, slab: boolean, tintOf: (segment: number) => readonly [number, number, number]): void {
    let length = 0;
    for (let k = 0; k + 1 < profile.length; k++) {
      const [lo0, lo1] = profile[k] as readonly [number, number];
      const [hi0, hi1] = profile[k + 1] as readonly [number, number];
      const step = Math.hypot(hi0 - lo0, hi1 - lo1) || 1;
      const nOut = -(hi1 - lo1) / step;
      const nUp = (hi0 - lo0) / step;
      const at = (f: Foot, out: number, up: number): number[] => [f.x + f.outX * out, f.y + up, f.z + f.outZ * out];
      const normal = (f: Foot): number[] => [f.outX * nOut, nUp, f.outZ * nOut];
      const v0 = ((slab ? SLAB : 0) + length) / TILE;
      length += step;
      const v1 = ((slab ? SLAB : 0) + length) / TILE;
      const u0 = here.arc / TILE;
      const u1 = there.arc / TILE;
      this.tint = tintOf(k);
      const a = at(here, lo0, lo1);
      const b = at(there, lo0, lo1);
      const c = at(there, hi0, hi1);
      const d = at(here, hi0, hi1);
      const na = normal(here);
      const nb = normal(there);
      this.triangle([a, b, c], [na, nb, nb], [[u0, v0], [u1, v0], [u1, v1]]);
      this.triangle([a, c, d], [na, nb, na], [[u0, v0], [u1, v1], [u0, v1]]);
    }
  }

  /** 墙的断头:把剖面封上。`ahead` 是墙从这儿往前还是往后。 */
  cap(profile: Profile, foot: Foot, ahead: boolean, side: -1 | 1): void {
    // 切线 = 「向外」转九十度,左右两侧相反。
    const tx = foot.outZ * side;
    const tz = -foot.outX * side;
    const n = ahead ? [-tx, 0, -tz] : [tx, 0, tz];
    const at = ([out, up]: readonly [number, number]): number[] => [foot.x + foot.outX * out, foot.y + up, foot.z + foot.outZ * out];
    const uv = ([out, up]: readonly [number, number]): [number, number] => [(foot.arc + 2 + out) / TILE, up / TILE];
    const pivot = profile[profile.length - 1] as readonly [number, number];
    for (let k = 0; k + 2 < profile.length; k++) {
      const p = profile[k] as readonly [number, number];
      const q = profile[k + 1] as readonly [number, number];
      this.triangle([at(pivot), at(p), at(q)], [n, n, n], [uv(pivot), uv(p), uv(q)]);
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uvs), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 3));
    return g;
  }
}

/** 蹭上去的黑印:隔几米一道,贴着某个高度横着拖。车身蹭的高,轮胎蹭的低。 */
const SCUFF_GLSL = /* glsl */ `
float scuffs(float along, float high, float salt) {
  float px = fwidth(high);
  float mark = 0.0;
  for (int i = 0; i < 2; i++) {
    float shift = float(i) * 0.47;
    float cell = floor(along / 6.5 + shift);
    float h = wearHash(vec2(cell, salt + float(i) * 7.0));
    float at = (cell - shift + 0.3 + 0.4 * wearHash(vec2(cell, salt + 9.0))) * 6.5;
    float reach = 0.4 + 3.4 * max(0.0, h - 0.45);
    float d = along - at;
    float y = 0.2 + 0.55 * wearHash(vec2(cell, salt + 13.0)) + d * 0.1 * (h - 0.7);
    float width = 0.018 + 0.045 * wearHash(vec2(cell, salt + 21.0));
    float w = max(width, px * 1.2);
    float x = (high - y) / w;
    mark = max(mark, step(0.45, h) * exp(-0.5 * x * x) * (width / w) * smoothstep(reach, reach * 0.35, abs(d)));
  }
  return mark * (0.35 + 0.65 * wearNoise(vec2(along * 5.0, high * 34.0)));
}`;

/** 混凝土墙:四米一节的接缝、叉车孔、雨水冲下来的黑道子、墙脚的土、车蹭的黑印。 */
function weatherConcrete(material: MeshStandardMaterial, dust: Color): void {
  const height = WALL.reduce((sum, p, i) => (i === 0 || i >= WALL.length - 1 ? sum : sum + Math.hypot(p[0] - (WALL[i - 1]?.[0] ?? 0), p[1] - (WALL[i - 1]?.[1] ?? 0))), 0);
  const total = height + BARRIER_HEIGHT;
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uDust'] = { value: dust };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vBarrier;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvBarrier = uv * ${TILE.toFixed(1)};`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 uDust;\nvarying vec2 vBarrier;\n${WEAR_GLSL}\n${SCUFF_GLSL}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
{
  float along = vBarrier.x;
  float up = vBarrier.y;
  bool slab = up > ${(SLAB - 0.1).toFixed(1)};
  float nth = floor(along / 4.0);
  float inBlock = along - nth * 4.0;
  float seam = min(inBlock, 4.0 - inBlock);
  vec3 ground = uDust * diffuse;
  // 一节一个批次,新旧不一样。
  float batch = 0.88 + 0.22 * wearHash(vec2(nth, 3.7));
  if (slab) {
    float reach = up - ${SLAB.toFixed(1)};
    diffuseColor.rgb *= mix(1.0, batch, 0.5);
    diffuseColor.rgb *= 1.0 - 0.6 * thinMark(seam, 0.01);
    float oil = smoothstep(0.62, 0.8, wearNoise(vec2(along * 0.9, reach * 1.3 + 40.0)));
    diffuseColor.rgb *= 1.0 - 0.45 * oil;
  } else {
    // 从墙脚往上,再从墙顶背面往下。
    float high = up < ${height.toFixed(3)} ? min(up * 0.94, ${BARRIER_HEIGHT.toFixed(2)}) : max(0.0, ${total.toFixed(3)} - up);
    diffuseColor.rgb *= batch;
    float streak = wearNoise(vec2(along * 6.0, up * 0.7 + 11.0)) * 0.6 + wearNoise(vec2(along * 17.0, up * 1.6)) * 0.4;
    streak = smoothstep(0.52, 0.86, streak) * smoothstep(0.1, 0.9, high);
    diffuseColor.rgb *= 1.0 - 0.42 * streak;
    float pocket = min(abs(inBlock - 1.1), abs(inBlock - 2.9));
    float hole = (1.0 - smoothstep(0.13, 0.15, pocket)) * (1.0 - smoothstep(0.075, 0.09, high));
    diffuseColor.rgb *= 1.0 - 0.85 * hole;
    diffuseColor.rgb *= 1.0 - 0.8 * thinMark(seam, 0.011);
    float silt = exp(-high * 5.5) * (0.35 + 0.75 * wearNoise(vec2(along * 1.7, 5.0)));
    diffuseColor.rgb = mix(diffuseColor.rgb, ground, clamp(silt, 0.0, 0.8));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022) * diffuse, 0.72 * scuffs(along, high, 1.0));
  }
}`,
      );
  };
  material.customProgramCacheKey = () => 'driftline-concrete-barrier';
}

/** 钢护栏:四米一根的梁,搭接处一排螺栓;螺栓往下挂锈;换过的梁更亮。 */
function weatherSteel(material: MeshStandardMaterial, dust: Color): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uDust'] = { value: dust };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float bruise;\nvarying float vBruise;\nvarying vec2 vBarrier;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvBarrier = uv;\nvBruise = bruise;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 uDust;\nvarying float vBruise;\nvarying vec2 vBarrier;\n${WEAR_GLSL}\n${SCUFF_GLSL}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
float rust = 0.0;
float bare = 0.0;
{
  float along = vBarrier.x;
  float high = vBarrier.y;
  float rail = floor((high - 0.11) / 0.32);
  float nth = floor(along / 4.0);
  float inBeam = along - nth * 4.0;
  float lap = min(inBeam, 4.0 - inBeam);
  float px = max(fwidth(along), 1e-4);
  float batch = wearHash(vec2(nth, rail + 2.0));
  diffuseColor.rgb *= 0.78 + 0.3 * batch + 0.25 * step(0.93, batch);
  // 镀锌层的花斑。
  diffuseColor.rgb *= 0.92 + 0.16 * wearNoise(vec2(along * 26.0, high * 26.0));
  diffuseColor.rgb *= 1.0 - 0.6 * thinMark(lap, 0.006);
  // 搭接处两列四行螺栓。
  vec2 cell = vec2(lap - 0.075, fract((high - 0.11) / 0.08) * 0.08 - 0.04);
  float bolts = (1.0 - smoothstep(0.012, 0.012 + px * 1.5, length(vec2(abs(lap - 0.14) - 0.065, cell.y)))) * (1.0 - smoothstep(0.004, 0.012, px));
  diffuseColor.rgb *= 1.0 - 0.45 * bolts;
  rust = smoothstep(0.6, 0.92, wearNoise(vec2(along * 9.0, high * 1.6 + rail * 7.0))) * smoothstep(0.5, 0.0, lap) * step(0.35, batch);
  rust = max(rust, 0.6 * smoothstep(0.74, 0.95, wearNoise(vec2(along * 1.3, high * 9.0 + 30.0))));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.1, 0.042, 0.018) * diffuse / 0.42, 0.75 * rust);
  float silt = exp(-max(0.0, high - 0.1) * 6.0) * (0.25 + 0.7 * wearNoise(vec2(along * 1.7, 5.0)));
  diffuseColor.rgb = mix(diffuseColor.rgb, uDust * diffuse / 0.42, clamp(silt, 0.0, 0.75));
  float rubbed = scuffs(along, high, 2.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02), 0.7 * rubbed);
  rust = max(rust, max(silt, rubbed));
  if (vBruise > 0.0) {
    // 刚被车刮过:脏的那层没了,露出亮的钢,夹着胎和漆蹭上去的黑道子。
    float grain = wearNoise(vec2(along * 2.3, high * 70.0)) * 0.6 + wearNoise(vec2(along * 5.0 + 9.0, high * 190.0)) * 0.4;
    float patchy = vBruise * smoothstep(0.25, 0.6, wearNoise(vec2(along * 1.7 + 3.0, high * 5.0)) + 0.35 * vBruise);
    bare = patchy * smoothstep(0.35, 0.6, grain);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.6, 0.61, 0.62) * diffuse / 0.42, 0.7 * bare);
    float smear = patchy * smoothstep(0.62, 0.78, wearNoise(vec2(along * 0.9 + 21.0, high * 26.0)));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02), 0.75 * smear);
    rust = mix(rust, smear, patchy);
  }
}`,
      )
      // 远处一道道棱比像素还细,逐帧闪;按像素大小把法线抹平。
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
{
  vec3 sky = normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0));
  float blur = smoothstep(0.02, 0.09, fwidth(vBarrier.y));
  normal = normalize(normal - sky * dot(normal, sky) * blur * 0.9);
}`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(roughnessFactor, 0.34, bare), 0.95, clamp(rust, 0.0, 1.0));')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - clamp(rust, 0.0, 1.0);');
  };
  material.customProgramCacheKey = () => 'driftline-steel-barrier';
}

/** 撞弯的护栏在弧长 `arc` 处往外让了多少(米)。 */
export type Bend = (arc: number) => number;

/** 高 `up` 米处跟着让几成。 */
const follow = (up: number): number => RAIL.foot + RAIL.lean * Math.max(0, up);

/** 一块钢护栏:梁按行共用顶点,立柱单独的小盒子。撞弯过的多给一个 `bend`,`feet` 要先切细。 */
export function steelChunk(feet: readonly Foot[], side: -1 | 1, bend?: Bend): BufferGeometry {
  const bruises: number[] = [];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const facing = BEAM.map((_, k): readonly [number, number] => {
    // 棱是圆的:相邻两段的法线取平均。
    const turn = (i: number): readonly [number, number] => {
      const p = BEAM[i];
      const q = BEAM[i + 1];
      if (p === undefined || q === undefined) return [0, 0];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      return [-(q[1] - p[1]) / l, (q[0] - p[0]) / l];
    };
    const [a0, a1] = turn(k - 1);
    const [b0, b1] = turn(k);
    const l = Math.hypot(a0 + b0, a1 + b1) || 1;
    return [(a0 + b0) / l, (a1 + b1) / l];
  });
  const ring = BEAM.length * BEAM_AT.length;
  feet.forEach((f, i) => {
    const pushed = bend === undefined ? 0 : bend(f.arc);
    const slope = bend === undefined ? 0 : (bend(f.arc + 0.05) - bend(f.arc - 0.05)) * 10;
    for (const middle of BEAM_AT) {
      const moved = pushed * follow(middle);
      // 往后倒的时候绕着根转,上面的梁跟着低一点。
      const sunk = moved * moved * 0.35 * middle;
      BEAM.forEach(([out, up], k) => {
        const [nOut, nUp] = facing[k] as readonly [number, number];
        // 压过的梁棱被压平了一些。
        const flat = out * (1 - 0.5 * Math.min(1, pushed / RAIL.most));
        positions.push(f.x + f.outX * (flat + moved), f.y + middle + up - sunk, f.z + f.outZ * (flat + moved));
        const turn = -slope * follow(middle) * nOut;
        const l = Math.hypot(nOut, nUp, turn);
        normals.push((f.outX * nOut + f.outZ * side * turn) / l, nUp / l, (f.outZ * nOut - f.outX * side * turn) / l);
        uvs.push(f.arc, middle + up);
        if (bend !== undefined) bruises.push(Math.min(1, pushed / 0.12));
      });
    }
    if (i === 0) return;
    const from = (i - 1) * ring;
    for (let rail = 0; rail < BEAM_AT.length; rail++) {
      for (let k = 0; k + 1 < BEAM.length; k++) {
        const a = from + rail * BEAM.length + k;
        const b = a + ring;
        // 左右两侧的「向外」相反,绕序跟着反。
        if (side < 0) index.push(a, b, b + 1, a, b + 1, a + 1);
        else index.push(a, b + 1, b, a, a + 1, b + 1);
      }
    }
  });
  const first = feet[0];
  const last = feet[feet.length - 1];
  if (first !== undefined && last !== undefined) {
    let i = 0;
    for (let arc = Math.ceil(first.arc / POST_EVERY) * POST_EVERY; arc < last.arc; arc += POST_EVERY) {
      while (i + 2 < feet.length && (feet[i + 1] as Foot).arc <= arc) i++;
      const a = feet[i] as Foot;
      const b = feet[i + 1] as Foot;
      const t = (arc - a.arc) / (b.arc - a.arc);
      const mix = (p: number, q: number): number => p + (q - p) * t;
      const x = mix(a.x, b.x);
      const y = mix(a.y, b.y);
      const z = mix(a.z, b.z);
      const ox = mix(a.outX, b.outX);
      const oz = mix(a.outZ, b.outZ);
      const tx = oz * side;
      const tz = -ox * side;
      // 立柱不要搭接线和螺栓:横坐标钉在一根梁的正中。
      const u = Math.floor(arc / 4) * 4 + 2;
      const corners = [[POST_FROM, -POST_HALF], [POST_TO, -POST_HALF], [POST_TO, POST_HALF], [POST_FROM, POST_HALF]] as const;
      const pushed = bend === undefined ? 0 : bend(arc);
      const at = (k: number, up: number): readonly [number, number] => {
        const [across, along] = corners[k % 4] as readonly [number, number];
        const out = across + pushed * follow(up);
        return [x + ox * out + tx * along, z + oz * out + tz * along];
      };
      const face = (p: readonly (readonly [number, number, number])[], n: readonly [number, number, number]): void => {
        const at0 = positions.length / 3;
        for (const [px, py, pz] of p) {
          positions.push(px, py, pz);
          normals.push(...n);
          uvs.push(u, Math.max(0.1, py - y));
          if (bend !== undefined) bruises.push(0);
        }
        const [p0, p1, p2] = p as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
        const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]] as const;
        const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]] as const;
        const front = (e1[1] * e2[2] - e1[2] * e2[1]) * n[0] + (e1[2] * e2[0] - e1[0] * e2[2]) * n[1] + (e1[0] * e2[1] - e1[1] * e2[0]) * n[2];
        if (front >= 0) index.push(at0, at0 + 1, at0 + 2, at0, at0 + 2, at0 + 3);
        else index.push(at0, at0 + 2, at0 + 1, at0, at0 + 3, at0 + 2);
      };
      for (let k = 0; k < 4; k++) {
        const [x0, z0] = at(k, 0);
        const [x1, z1] = at(k + 1, 0);
        const [x2, z2] = at(k + 1, POST_TOP);
        const [x3, z3] = at(k, POST_TOP);
        const n: readonly [number, number, number] = k === 0 ? [-tx, 0, -tz] : k === 1 ? [ox, 0, oz] : k === 2 ? [tx, 0, tz] : [-ox, 0, -oz];
        face([[x0, y - POST_SUNK, z0], [x1, y - POST_SUNK, z1], [x2, y + POST_TOP, z2], [x3, y + POST_TOP, z3]], n);
      }
      face([0, 1, 2, 3].map((k): readonly [number, number, number] => [at(k, POST_TOP)[0], y + POST_TOP, at(k, POST_TOP)[1]]), [0, 1, 0]);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  // 没撞过的不带这一项,着色器里读到的就是 0。
  if (bend !== undefined) g.setAttribute('bruise', new BufferAttribute(new Float32Array(bruises), 1));
  g.setIndex(index);
  return g;
}

/** 一块钢护栏沿着哪些点走,撞弯时照着重做(`bentRails.ts`)。挂在 `mesh.userData.run` 上。 */
export interface RailRun {
  readonly feet: readonly Foot[];
  readonly side: -1 | 1;
}

/** 混凝土原色的倍数:漆成 `albedo` 要乘多少。 */
function painted(palette: Palette, albedo: readonly [number, number, number]): [number, number, number] {
  const base = palette.wallSurface.base;
  return [albedo[0] / (base[0] ?? 0.235), albedo[1] / (base[1] ?? 0.231), albedo[2] / (base[2] ?? 0.222)];
}

/**
 * 一整圈护栏:`guardrail` 是混凝土那部分(连同门前地坪和钢护栏脚下的碎石带),`steel-barrier` 是
 * 钢护栏,没有就不加。`guardrail.userData.rayWalls` 是给反射光追用的简化墙面。
 */
export function createBarriers(course: Course, rng: Rng, palette: Palette, pit: PitLane | null): Group {
  const { samples, spacing } = course.layout;
  const rows = samples.length;
  const group = new Group();
  group.name = 'barriers';
  const soup = new Soup();
  const rays = new Soup();
  const steel: { readonly geometry: BufferGeometry; readonly run: RailRun }[] = [];

  const plain: readonly [number, number, number] = [1, 1, 1];
  const cap: readonly [number, number, number] = [palette.wallCap.r, palette.wallCap.g, palette.wallCap.b];
  const white = painted(palette, [0.56, 0.56, 0.54]);
  const accent = painted(palette, pitAccent(palette.themeName));
  const bare = (k: number): readonly [number, number, number] => (k === WALL_TOP ? cap : plain);
  // 发车直道和隔离墙刷白;隔离墙顶上还有一道色带,两面都有。
  const chalk = (): readonly [number, number, number] => white;
  const livery = (k: number): readonly [number, number, number] => (PIT_WALL_BANDS.has(k) ? accent : white);
  const slab = (): readonly [number, number, number] => [1.12, 1.11, 1.1];
  const gravel = (): readonly [number, number, number] => [0.62, 0.6, 0.56];

  const footOf = (edge: Float64Array, i: number, row: number, side: -1 | 1, arc: number): Foot => {
    const s = samples[((row % rows) + rows) % rows] as { readonly tangentX: number; readonly tangentZ: number };
    return { x: edge[i * 3] ?? 0, y: edge[i * 3 + 1] ?? 0, z: edge[i * 3 + 2] ?? 0, outX: -s.tangentZ * side, outZ: s.tangentX * side, arc };
  };
  const wall = (profile: Profile, here: Foot, there: Foot, tints: (k: number) => readonly [number, number, number]): void => {
    soup.extrude(profile, here, there, false, tints);
    rays.extrude(profile, here, there, false, bare);
  };
  const FRONT: Profile = [[0.03, 0.1], [0.04, 1.07]];

  for (const side of [-1, 1] as const) {
    const edge = course.buildEdgeLine(side);
    // 右侧墙在引道那两段断开,不然进不去也出不来。左侧永远是完整的。
    const open = (row: number): boolean => {
      const r = ((row % rows) + rows) % rows;
      return side > 0 && pit !== null && pitRowIndex(pit, r) >= 0 && !pitWallAtRow(pit, r);
    };
    const kind = (row: number): 'open' | 'steel' | 'wall' => (open(row) ? 'open' : steelAt(course, pit, palette.themeName, row, side) ? 'steel' : 'wall');
    let feet: Foot[] = [];
    const flush = (): void => {
      if (feet.length > 1) steel.push({ geometry: steelChunk(feet, side), run: { feet, side } });
      feet = [];
    };
    for (let row = 0; row < rows; row++) {
      // 闭环最后一行要用整圈长度,不能回到 0,否则贴图在接缝处倒着走一圈。
      const here = footOf(edge, row, row, side, row * spacing);
      const there = footOf(edge, (row + 1) % rows, row + 1, side, (row + 1) * spacing);
      const now = kind(row);
      if (now !== 'steel') flush();
      if (now === 'open') continue;
      if (now === 'steel') {
        soup.extrude(FOOTING, here, there, true, gravel);
        rays.extrude(FRONT, here, there, false, bare);
        if (feet.length === 0) feet.push(here);
        feet.push(there);
        if (feet.length > CHUNK) flush();
        continue;
      }
      const divides = side > 0 && pit !== null && pitRowIndex(pit, row) >= 0;
      const start = side < 0 && (row * spacing < START_AFTER || (rows - row) * spacing < START_BEFORE);
      const profile = divides ? PIT_WALL : WALL;
      wall(profile, here, there, divides ? livery : start ? chalk : bare);
      soup.tint = divides ? white : plain;
      if (kind(row - 1) !== 'wall') soup.cap(profile, here, true, side);
      if (kind(row + 1) !== 'wall') soup.cap(profile, there, false, side);
    }
    flush();
  }

  if (pit !== null) {
    const edge = course.buildPitEdgeLine('outer');
    const row = (j: number): number => (pit.entryRow + j) % rows;
    // 维修楼门前那一段不立墙:地坪抬起一道缓坡,再往里就是楼。
    const housed = (j: number): boolean => j >= 0 && j < pit.laneRowCount && rowWithin(pit, pit.wallStartRow, pit.wallEndRow - 1, row(j));
    for (let j = 0; j < pit.laneRowCount; j++) {
      const here = footOf(edge, j, row(j), 1, (pit.entryRow + j) * spacing);
      const there = footOf(edge, j + 1, row(j + 1), 1, (pit.entryRow + j + 1) * spacing);
      if (housed(j)) {
        soup.extrude(SILL, here, there, true, slab);
        continue;
      }
      wall(WALL, here, there, bare);
      soup.tint = plain;
      if (housed(j - 1) || j === 0) soup.cap(WALL, here, true, 1);
      if (housed(j + 1) || j === pit.laneRowCount - 1) soup.cap(WALL, there, false, 1);
    }
  }

  const ground = palette.terrainSurface.base;
  const dust = new Color().setRGB((ground[0] ?? 0.2) * 0.85, (ground[1] ?? 0.2) * 0.85, (ground[2] ?? 0.2) * 0.85);
  const textures = createSurfaceTextures(rng, palette.wallSurface, 'wall');
  const concrete = new MeshStandardMaterial({
    map: textures.map,
    normalMap: textures.normalMap,
    roughnessMap: textures.roughnessMap,
    normalScale: new Vector2(0.7, 0.7),
    vertexColors: true,
    // 混凝土是电介质。给高了远看是一条发白的金属带。
    metalness: 0.02,
  });
  weatherConcrete(concrete, dust);
  const guardrail = new Mesh(soup.geometry(), concrete);
  guardrail.name = 'guardrail';
  guardrail.userData['rayWalls'] = rays.geometry();
  guardrail.castShadow = true;
  guardrail.receiveShadow = true;
  group.add(guardrail);

  if (steel.length > 0) {
    const zinc = new MeshStandardMaterial({ color: new Color().setRGB(0.42, 0.43, 0.44), roughness: 0.52, metalness: 0.55, side: DoubleSide });
    weatherSteel(zinc, dust);
    const rails = new Group();
    rails.name = 'steel-barrier';
    for (const { geometry, run } of steel) {
      const mesh = new Mesh(geometry, zinc);
      mesh.name = 'steel-rail';
      mesh.userData['run'] = run;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      rails.add(mesh);
    }
    group.add(rails);
  }
  return group;
}
