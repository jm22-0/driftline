import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector2,
  Vector3,
} from 'three';
import { plantHash } from '../core/hash';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { Rng } from '../core/rng';
import type { Steps } from '../core/steps';
import type { Course } from '../game/course';
import { rowCurvature } from '../game/corners';
import { TRACK } from '../game/tuning';
import { createCrowd, type CrowdPlan } from './crowd';
import { createGrass, createTurf } from './grass';
import { meadowTint } from './groundDetail';
import { createTrees } from './landscape';
import type { Palette } from './palette';
import type { PhotoKey } from './photoTextures';
import { SignCanvas, textWidth } from './signText';
import { createSurfaceTextures, tiledTexture } from './textures';
import { rubberLine } from './trackMesh';
import { createVenue, planVenue, venueZones, type VenueItem } from './venue';
import { WEAR_GLSL } from './wearGlsl';

/*
 * 拉力赛段的画面:砂石路、两边的土坎、石头、贴着路边的树、站在坎上的观众、起终点的拱门。
 * 和赛道(`trackMesh.ts`)是两套:这里没有护墙、看台、标线、维修区。
 */

type Rgb = readonly [number, number, number];

/** 压实的路面和浮在上面的碎石,线性反照率。照各地的土:北方的林道偏灰黄,荒漠偏红褐,火山灰黑。 */
export function gravelTones(theme: string): { road: Rgb; loose: Rgb } {
  if (theme === '荒漠') return { road: [0.3, 0.215, 0.135], loose: [0.37, 0.28, 0.185] };
  if (theme === '火山') return { road: [0.105, 0.092, 0.082], loose: [0.16, 0.145, 0.13] };
  return { road: [0.215, 0.185, 0.14], loose: [0.3, 0.27, 0.22] };
}

const f = (x: number): string => x.toFixed(4);
const v3 = (c: Rgb): string => `vec3(${c.map(f).join(', ')})`;

/** 路边和土坎上草皮的颜色,和地形那一圈草地接得上。 */
function turfTone(palette: Palette): Rgb {
  const base = palette.terrainSurface.base;
  const meadow = meadowTint(palette.themeName);
  return [0, 1, 2].map((c) => (base[c] ?? 0) * (meadow[c] ?? 1)) as unknown as Rgb;
}

/** 砂石路面。两道轮辙压得又平又亮,中间一垄和两边堆着被甩出来的碎石。 */
function createGravelRoad(course: Course, rng: Rng, palette: Palette): Mesh {
  const { positions, normals, uvs } = course.buildRibbonTriangles();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  const line = rubberLine(course);
  const count = positions.length / 3;
  const rows = course.layout.samples.length;
  const at = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const row = Math.round(((uvs[i * 2 + 1] ?? 0) * TRACK.textureScale) / course.layout.spacing);
    // 赛段上车走得比赛道散,轮辙只跟着走线偏一半。
    at[i] = (line.offset[row % rows] ?? 0) * 0.5;
  }
  geometry.setAttribute('wheelLine', new BufferAttribute(at, 1));

  const { road, loose } = gravelTones(palette.themeName);
  const surface = { ...palette.terrainSurface, base: [...road] as [number, number, number], roughness: 0.96 };
  const maps = createSurfaceTextures(rng, surface, '荒漠' satisfies PhotoKey);
  const material = new MeshStandardMaterial({ map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.roughnessMap, normalScale: new Vector2(1.1, 1.1), metalness: 0 });
  const half = course.halfWidth;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float wheelLine;\nvarying float vWheelLine;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWheelLine = wheelLine;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vWheelLine;\n${WEAR_GLSL}\nfloat gravelRelief = 0.0;\nfloat gravelPacked = 0.0;`)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  vec2 gp = vMapUv * ${f(TRACK.textureScale)};
  float lateral = gp.x;
  float arc = gp.y;
  float px = max(length(fwidth(gp)), 1e-4);
  float near = 1.0 - smoothstep(0.015, 0.07, px);
  float mid = 1.0 - smoothstep(0.06, 0.3, px);
  // 轮辙左右游移,不是两条平行线。
  float wander = (wearNoise(vec2(arc * 0.045, 3.0)) - 0.5) * 0.9 + (wearNoise(vec2(arc * 0.21, 9.0)) - 0.5) * 0.25;
  float d = lateral - vWheelLine - wander;
  float ruts = exp(-0.5 * pow((d - 0.82) / 0.4, 2.0)) + exp(-0.5 * pow((d + 0.82) / 0.4, 2.0));
  float d2 = lateral - vWheelLine * 1.9 + wander * 0.8 + 0.5;
  ruts = max(ruts, 0.6 * smoothstep(0.35, 0.7, wearNoise(vec2(arc * 0.03, 21.0))) * (exp(-0.5 * pow((d2 - 0.82) / 0.34, 2.0)) + exp(-0.5 * pow((d2 + 0.82) / 0.34, 2.0))));
  ruts = clamp(ruts, 0.0, 1.0);
  float side = abs(lateral);
  float ragged = (wearNoise(gp * vec2(0.9, 0.5)) - 0.5) * 0.9 + (wearNoise(gp * 3.7) - 0.5) * 0.3;
  // 三种大小的石子,越松的地方越多。
  float coarse = wearNoise(gp * 9.0);
  float fine = wearNoise(gp * 27.0);
  float grit = wearHash(floor(gp * 70.0));
  float bank = smoothstep(1.7, ${f(half)}, side + ragged * 0.6);
  float scatter = clamp((1.0 - ruts) * (0.45 + 0.55 * wearNoise(gp * vec2(0.8, 0.25) + 7.0)) + bank * 0.5, 0.0, 1.0);
  float stones = scatter * smoothstep(0.5, 0.74, coarse * 0.6 + fine * 0.4) * mid;
  vec3 packed = diffuseColor.rgb * (0.86 + 0.28 * wearNoise(gp * vec2(0.35, 0.09)));
  packed *= 1.0 + 0.16 * ruts;
  vec3 tone = ${v3(loose)} * (0.72 + 0.56 * mix(0.5, grit, near)) * (0.85 + 0.3 * coarse);
  vec3 ground = mix(packed, tone, scatter * 0.55);
  ground = mix(ground, tone * (0.9 + 0.7 * mix(0.5, grit, near)), stones * 0.8);
  // 坑洼里颜色深:水汽留得住。
  float hole = smoothstep(0.66, 0.8, wearNoise(gp * vec2(0.55, 0.2) + 33.0)) * (0.5 + 0.5 * ruts);
  ground *= 1.0 - 0.34 * hole;
  // 草从路边长进来,边缘参差。
  float verge = smoothstep(-0.25, 0.65, side - ${f(half)} + ragged);
  float blades = (wearNoise(gp * vec2(44.0, 37.0)) - 0.5) * near + (wearNoise(gp * vec2(15.0, 12.0)) - 0.5) * mid;
  vec3 turf = ${v3(turfTone(palette))} * (0.8 + 0.4 * wearNoise(gp * vec2(1.9, 1.3) + 5.0)) * (1.0 + 0.7 * blades);
  turf = mix(turf, packed * 0.8, 0.55 * smoothstep(0.45, 0.7, wearNoise(gp * vec2(0.9, 0.35) + 60.0)));
  diffuseColor.rgb = mix(ground, turf, verge);
  gravelPacked = ruts * (1.0 - verge);
  gravelRelief = -0.045 * ruts + 0.02 * scatter * coarse * mid + 0.008 * stones * fine * near - 0.03 * hole + 0.05 * bank * (1.0 - verge) + 0.03 * verge * (wearNoise(gp * 2.3) + blades * 0.5);
}`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.97, 0.86, gravelPacked);')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 px = dFdx(-vViewPosition);
  vec3 py = dFdy(-vViewPosition);
  vec3 r1 = cross(py, nonPerturbedNormal);
  vec3 r2 = cross(nonPerturbedNormal, px);
  float det = dot(px, r1) * faceDirection;
  vec3 slope = sign(det) * (dFdx(gravelRelief) * r1 + dFdy(gravelRelief) * r2);
  normal = normalize(abs(det) * normal - slope);
}`,
      )
      // 干土没有镜面:掠射角下不能亮成一条白带。
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.specularColor *= 0.3;\nmaterial.specularColorBlended *= 0.3;\nmaterial.specularF90 = 0.3;');
  };
  material.customProgramCacheKey = () => `driftline-gravel-${palette.themeName}`;
  const mesh = new Mesh(geometry, material);
  mesh.name = 'track-ribbon';
  mesh.receiveShadow = true;
  return mesh;
}

/** 土坎的横截面:离条带外缘多远、多高。内侧是铲出来的土面,外侧是长了草的缓坡。 */
const BANK: readonly (readonly [number, number])[] = [[-0.55, -0.06], [-0.1, 0.3], [0.35, 0.72], [0.9, 0.95], [1.8, 0.85], [3.1, 0.35], [4.6, -0.35]];
/** 一块土坎网格多少行。 */
const BANK_CHUNK = 160;

/** 每一行土坎有多高(0.45~1.35 倍),慢慢起伏。导出给摆石头和人用。 */
export function bankScale(row: number, side: number): number {
  const wave = (period: number, k: number): number => {
    const t = row / period;
    const i = Math.floor(t);
    return lerp(plantHash(i, side, k), plantHash(i + 1, side, k), smoothstep(0, 1, t - i));
  };
  return 0.45 + 0.6 * wave(23, 401) + 0.3 * wave(7, 402);
}

function createBanks(course: Course, rng: Rng, palette: Palette): Group {
  const group = new Group();
  group.name = 'rally-banks';
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const { road } = gravelTones(palette.themeName);
  const turf = turfTone(palette);
  const base = palette.terrainSurface.base;
  const maps = createSurfaceTextures(rng, palette.terrainSurface, palette.themeName as PhotoKey);
  const material = new MeshStandardMaterial({ map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.roughnessMap, vertexColors: true, normalScale: new Vector2(1.3, 1.3), side: DoubleSide });
  const width = BANK.length;
  for (const side of [-1, 1] as const) {
    for (let from = 0; from < n; from += BANK_CHUNK) {
      const rows = Math.min(BANK_CHUNK, n - from) + 1;
      const pos = new Float32Array(rows * width * 3);
      const uv = new Float32Array(rows * width * 2);
      const color = new Float32Array(rows * width * 3);
      const index: number[] = [];
      for (let r = 0; r < rows; r++) {
        const row = (from + r) % n;
        const s = samples[row];
        if (s === undefined) continue;
        const tall = lerp(bankScale(row, side), bankScale(0, side), smoothstep(n - 20, n, from + r));
        BANK.forEach(([out, up], j) => {
          const i = r * width + j;
          const ragged = j === 0 || j === width - 1 ? 0 : plantHash(row, side * 10 + j, 403) - 0.5;
          const d = side * (course.outerHalfWidth + out + ragged * 0.35);
          const x = s.x - s.tangentZ * d;
          const z = s.z + s.tangentX * d;
          // 内侧两点贴着条带,外侧的贴着地形。
          const edge = side * course.outerHalfWidth;
          const ground = course.groundHeightAt(out > 1 ? x : s.x - s.tangentZ * edge, out > 1 ? z : s.z + s.tangentX * edge);
          pos.set([x, ground + (up > 0 ? up * tall + ragged * 0.2 : up), z], i * 3);
          uv.set([((from + r) * spacing) / TRACK.textureScale, (out + up) / TRACK.textureScale], i * 2);
          // 顶点色是贴图的乘数:内侧露土,往上往外盖草。
          const green = smoothstep(0.15, 0.85, j / (width - 1) + (plantHash(row, side * 20 + j, 404) - 0.5) * 0.5);
          const shade = 0.8 + 0.3 * plantHash(row, side * 30 + j, 405);
          for (let c = 0; c < 3; c++) color[i * 3 + c] = (lerp((road[c] as number) * 0.72, turf[c] as number, green) / Math.max(0.01, base[c] ?? 0.1)) * shade;
        });
        if (r + 1 < rows) {
          for (let j = 0; j + 1 < width; j++) {
            const a = r * width + j;
            const b = a + width;
            if (side > 0) index.push(a, b, a + 1, b, b + 1, a + 1);
            else index.push(a, a + 1, b, b, a + 1, b + 1);
          }
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('uv', new BufferAttribute(uv, 2));
      g.setAttribute('color', new BufferAttribute(color, 3));
      g.setIndex(index);
      g.computeVertexNormals();
      const mesh = new Mesh(g, material);
      mesh.name = 'rally-bank';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  return group;
}

/** 坎上坎下散着的石头:大的半埋在坎里,小的滚在路边。 */
function createRocks(course: Course, palette: Palette): InstancedMesh {
  const shape = new IcosahedronGeometry(1, 1);
  const p = shape.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const key = Math.round(p.getX(i) * 50) * 7 + Math.round(p.getY(i) * 50) * 131 + Math.round(p.getZ(i) * 50) * 1733;
    const k = 0.72 + 0.5 * plantHash(key, 1, 406);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.72, p.getZ(i) * k);
  }
  shape.computeVertexNormals();
  const { samples, spacing } = course.layout;
  const spots: { x: number; y: number; z: number; size: number; seed: number }[] = [];
  samples.forEach((s, row) => {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const seed = row * 8 + (side + 1) + k * 3;
        if (plantHash(seed, 2, 406) > 0.3) continue;
        const inside = plantHash(seed, 3, 406) < 0.45;
        const out = inside ? -0.35 - 0.7 * plantHash(seed, 4, 406) : 0.2 + 2.6 * plantHash(seed, 4, 406);
        const size = inside ? 0.05 + 0.09 * plantHash(seed, 5, 406) : 0.1 + 0.42 * plantHash(seed, 5, 406) ** 3;
        const d = side * (course.outerHalfWidth + out);
        const along = plantHash(seed, 6, 406) * spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        const up = inside ? 0 : Math.max(0, 0.9 - Math.abs(out - 0.9) * 0.5) * bankScale(row, side);
        spots.push({ x, y: course.groundHeightAt(x, z) + up - size * 0.15, z, size, seed });
      }
    }
  });
  const mesh = new InstancedMesh(shape, new MeshStandardMaterial({ roughness: 0.94, flatShading: true }), Math.max(1, spots.length));
  mesh.count = spots.length;
  mesh.name = 'rally-rocks';
  const m = new Matrix4();
  const q = new Quaternion();
  const axis = new Vector3();
  const at = new Vector3();
  const scale = new Vector3();
  const tint = new Color();
  const { loose } = gravelTones(palette.themeName);
  spots.forEach(({ x, y, z, size, seed }, i) => {
    axis.set(plantHash(seed, 7, 406) - 0.5, 1, plantHash(seed, 8, 406) - 0.5).normalize();
    q.setFromAxisAngle(axis, plantHash(seed, 9, 406) * Math.PI * 2);
    m.compose(at.set(x, y, z), q, scale.set(size * (0.8 + 0.6 * plantHash(seed, 10, 406)), size, size));
    mesh.setMatrixAt(i, m);
    const grey = 0.6 + 0.5 * plantHash(seed, 11, 406);
    mesh.setColorAt(i, tint.setRGB(loose[0] * grey, loose[1] * grey * 0.99, loose[2] * grey));
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

export interface Gallery {
  readonly row: number;
  readonly side: -1 | 1;
}

/** 观众站哪儿:急弯的内侧和长坡顶,赛段上一般不让站外侧。导出给单测。 */
export function planGalleries(course: Course): Gallery[] {
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const out: Gallery[] = [];
  const reach = Math.round(14 / spacing);
  let last = -Infinity;
  const put = (row: number, side: -1 | 1): void => {
    out.push({ row, side });
    last = row;
  };
  put(Math.round(26 / spacing), -1);
  put(Math.round(26 / spacing), 1);
  for (let row = Math.round(120 / spacing); row < n - Math.round(40 / spacing); row++) {
    if ((row - last) * spacing < 190) continue;
    const a = samples[(row - reach + n) % n];
    const b = samples[(row + reach) % n];
    if (a === undefined || b === undefined) continue;
    const cross = a.tangentX * b.tangentZ - a.tangentZ * b.tangentX;
    if (rowCurvature(course, row) < 1 / 48) continue;
    // 条带的正侧是 (−tz, tx):切线往哪边转,内侧就在哪边。
    put(row, cross > 0 ? 1 : -1);
  }
  return out;
}

function planPeople(course: Course, galleries: readonly Gallery[]): CrowdPlan {
  const n = course.layout.samples.length;
  const plan: CrowdPlan = { people: [], stands: [], boards: [], tents: [], flags: [], zones: [], marshals: [], lined: [new Uint8Array(n), new Uint8Array(n)] };
  for (const { row, side } of galleries) {
    const s = course.layout.samples[row % n];
    if (s === undefined) continue;
    const yaw = Math.atan2(s.tangentZ * side, -s.tangentX * side);
    const mid = side * (course.outerHalfWidth + 4);
    plan.zones.push({ x: s.x - s.tangentZ * mid, z: s.z + s.tangentX * mid, r: 9 });
    const crowd = 16 + Math.floor(26 * plantHash(row, side, 411));
    for (let i = 0; i < crowd; i++) {
      const along = (plantHash(row, i, 412) + plantHash(row, i, 413) - 1) * 11;
      const out = 1.5 + 4.6 * plantHash(row, i, 414) ** 1.4;
      const d = side * (course.outerHalfWidth + out);
      const x = s.x - s.tangentZ * d + s.tangentX * along;
      const z = s.z + s.tangentX * d + s.tangentZ * along;
      // 路会拐回来:按直线摆出去的人可能落到路上。
      if (course.surfaceEdgeDistance(x, z) < 1.2) continue;
      const up = out < 3.4 ? lerp(0.85, 0.3, clamp((out - 1.5) / 1.9, 0, 1)) * bankScale(row, side) : 0;
      plan.people.push({ x, z, lift: up, yaw: yaw + (plantHash(row, i, 415) - 0.5) * 1.3, tint: plantHash(row, i, 416), height: 0.92 + 0.16 * plantHash(row, i, 417) });
    }
  }
  return plan;
}

/** 观众前面拉的警戒带,和路口的箭头牌。 */
function createTapes(course: Course, galleries: readonly Gallery[]): Group {
  const group = new Group();
  group.name = 'rally-tape';
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const pos: number[] = [];
  const stakes: Matrix4[] = [];
  const half = Math.round(13 / spacing);
  for (const { row, side } of galleries) {
    let before: Vector3 | null = null;
    for (let k = -half; k <= half; k++) {
      const s = samples[(row + k + n) % n];
      if (s === undefined) continue;
      const d = side * (course.outerHalfWidth + 1.15);
      const x = s.x - s.tangentZ * d;
      const z = s.z + s.tangentX * d;
      const y = course.groundHeightAt(x, z) + 0.9 * bankScale((row + k + n) % n, side);
      const now = new Vector3(x, y + 0.85, z);
      stakes.push(new Matrix4().makeTranslation(x, y + 0.45, z));
      if (before !== null) {
        // 两根桩子之间带子往下坠。
        const middle = before.clone().lerp(now, 0.5);
        middle.y -= 0.09 + 0.1 * plantHash(row, k, 418);
        for (const [a, b] of [[before, middle], [middle, now]] as const) {
          pos.push(a.x, a.y, a.z, b.x, b.y, b.z, b.x, b.y - 0.07, b.z, a.x, a.y, a.z, b.x, b.y - 0.07, b.z, a.x, a.y - 0.07, a.z);
        }
      }
      before = now;
    }
  }
  const tape = new BufferGeometry();
  tape.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  tape.computeVertexNormals();
  group.add(new Mesh(tape, new MeshStandardMaterial({ color: new Color(0.62, 0.17, 0.02), roughness: 0.6, side: DoubleSide })));
  const posts = new InstancedMesh(new CylinderGeometry(0.018, 0.022, 1.1, 5), new MeshStandardMaterial({ color: new Color(0.3, 0.22, 0.13), roughness: 0.9 }), Math.max(1, stakes.length));
  stakes.forEach((m, i) => posts.setMatrixAt(i, m));
  posts.count = stakes.length;
  posts.castShadow = true;
  posts.computeBoundingSphere();
  group.add(posts);
  return group;
}

const ARCH = { width: 1024, height: 128 } as const;

/** 拱门横梁上的字。导出给单测。 */
export function archPixels(): Uint8Array {
  const { width: w, height: h } = ARCH;
  const data = new Uint8Array(w * h * 4);
  const c = new SignCanvas(data, w, 0, 0, w, h);
  c.fill([170, 30, 26], () => 1);
  c.fill([22, 24, 30], (_x, y) => 14 - y);
  c.fill([22, 24, 30], (_x, y) => y - h + 14);
  const text = 'DRIFTLINE RALLY';
  c.text(text, (w - textWidth(text, 54)) / 2, 37, 54, 0.2, [226, 226, 220]);
  for (const x0 of [14, w - 110]) for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) c.fill((i + j) % 2 === 0 ? [226, 226, 220] : [22, 24, 30], () => 1, { x0: x0 + i * 16, x1: x0 + (i + 1) * 16, y0: 24 + j * 16, y1: 24 + (j + 1) * 16 });
  return data;
}

/** 起终点的充气拱门。 */
function createArch(course: Course): Group {
  const group = new Group();
  group.name = 'rally-arch';
  const s = course.layout.samples[Math.round(6 / course.layout.spacing)];
  if (s === undefined) return group;
  const reach = course.outerHalfWidth - 0.1;
  const yaw = Math.atan2(-s.tangentX, -s.tangentZ);
  const place = new Matrix4().makeRotationY(yaw).setPosition(s.x, s.y, s.z);
  const red = new MeshStandardMaterial({ color: new Color(0.36, 0.022, 0.018), roughness: 0.55 });
  const tall = 5.2;
  const put = (g: BufferGeometry, m: MeshStandardMaterial): void => {
    const mesh = new Mesh(g, m);
    mesh.applyMatrix4(place);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  for (const side of [-1, 1]) {
    put(new CylinderGeometry(0.62, 0.72, tall + 0.6, 20).translate(side * (reach + 0.5), tall / 2 - 0.3, 0), red);
    put(new CylinderGeometry(0.66, 0.66, 0.5, 20).translate(side * (reach + 0.5), tall * 0.55, 0), new MeshStandardMaterial({ color: new Color(0.6, 0.6, 0.58), roughness: 0.6 }));
  }
  const beam = new CylinderGeometry(0.66, 0.66, reach * 2 + 2.3, 20).rotateZ(Math.PI / 2).translate(0, tall + 0.2, 0);
  put(beam, red);
  const banner = new MeshStandardMaterial({ map: tiledTexture(archPixels(), ARCH.width, ARCH.height), roughness: 0.55 });
  const plate = new BoxGeometry(reach * 2, 1.25, 0.02);
  const uv = plate.getAttribute('uv');
  // 侧面和顶面不画字。
  for (let i = 0; i < 16; i++) uv.setXY(i, 0.5, 0.02);
  for (const z of [-0.67, 0.67]) put(plate.clone().translate(0, tall + 0.2, z), banner);
  return group;
}

/** 服务区:起点附近的帐篷、房车、停车场。 */
function planService(course: Course, zones: readonly { x: number; z: number; r: number }[]): VenueItem[] {
  const start = course.layout.samples[0];
  if (start === undefined) return [];
  const wanted = new Set(['tents', 'camp', 'parking', 'marquee', 'flags']);
  return planVenue(course, [], zones).filter((item) => wanted.has(item.kind) && Math.hypot(item.x - start.x, item.z - start.z) < 170);
}

export function* rallyMeshSteps(course: Course, rng: Rng, palette: Palette): Steps<Group> {
  const group = new Group();
  group.name = 'track';
  group.add(createGravelRoad(course, rng, palette));
  yield;
  group.add(createBanks(course, rng, palette));
  group.add(createRocks(course, palette));
  yield;
  group.add(createArch(course));
  const galleries = planGalleries(course);
  group.add(createTapes(course, galleries));
  yield;
  const landscape = new Group();
  landscape.name = 'landscape';
  const crowd = planPeople(course, galleries);
  landscape.userData['crowdSources'] = galleries.flatMap(({ row, side }) => {
    const s = course.layout.samples[row % course.layout.samples.length];
    const d = side * (course.outerHalfWidth + 4);
    return s === undefined ? [] : [{ x: s.x - s.tangentZ * d, z: s.z + s.tangentX * d, size: 30 }];
  });
  const service = planService(course, crowd.zones);
  const zones = [...crowd.zones, ...venueZones(service)];
  landscape.add(createVenue(course, service));
  yield;
  const trees = createTrees(course, palette, { offices: [], sheds: [], trucks: [], paddock: [] }, zones);
  landscape.userData['woodland'] = trees.userData['woodland'];
  landscape.add(trees);
  yield;
  const turf = turfTone(palette);
  landscape.add(createCrowd(course, crowd, [turf[0] * 0.75, turf[1] * 0.75, turf[2] * 0.75]));
  landscape.add(createGrass(course, palette.themeName, null, zones));
  landscape.userData['turf'] = (shade?: (x: number, z: number) => number): Group => createTurf(course, palette.themeName, zones, shade);
  group.add(landscape);
  return group;
}
