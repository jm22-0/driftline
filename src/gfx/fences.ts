import { CylinderGeometry, DataTexture, DoubleSide, Group, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshStandardMaterial, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three';
import type { Course } from '../game/course';
import { type PitLane, pitRowIndex, pitWallAtRow } from '../game/pitLane';
import { tireWallShare } from '../game/tireWalls';
import { BARRIER_HEIGHT, FENCE_OUT, PIT_FENCE_OUT, steelAt } from './barriers';
import { Pile, rod } from './pile';
import { planStands } from './pitPlan';
import { STAND_AFTER, STAND_BEFORE } from './startFacilities';
import { planTrackside } from './trackside';

/*
 * 护栏上面的碎片防护网。
 *
 * 真赛场不是一整圈都有:只立在有人的地方(看台、观众坡、维修墙)和轮胎墙后面,别处护栏外面就是
 * 树和山坡。维修墙上给指挥台留口子。不碰撞、不消耗随机数。
 */

/** 网比护栏高出多少(米);顶上这一截往赛道里折,飞起来的碎片才翻不过去。
 * 真的碎片网老式的总高 3.5 米,新式的有 6 米;连护栏加起来我们是 4 米出头。 */
const NET_UPRIGHT = 2.5;
const NET_LEAN_UP = 0.55;
const NET_LEAN_IN = 0.42;
/** 有人的那一段两头各多立几米;中间空出不到这么长的一段就连起来。 */
const MARGIN = 15;
const BRIDGE = 45;

/** 每一侧(左、右)每一行到下一行之间,有没有网。 */
export type FencePlan = readonly [Uint8Array, Uint8Array];

/** `lined`:观众坡和围挡在哪几行(`planCrowd().lined`)。 */
export function planFences(course: Course, pit: PitLane | null, lined: FencePlan): FencePlan {
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const wrap = (row: number): number => ((row % n) + n) % n;
  const stands = planTrackside(course, pit).stands;
  const out: FencePlan = [new Uint8Array(n), new Uint8Array(n)];
  for (const side of [-1, 1] as const) {
    const wanted = Uint8Array.from(lined[side < 0 ? 0 : 1]);
    for (let row = 0; row < n; row++) if (tireWallShare(course.tireWalls, row, 0.5, side) > 0) wanted[row] = 1;
    for (const run of stands) if (run.side === side) for (let row = run.from; row < run.to; row++) wanted[wrap(row)] = 1;
    if (side < 0) for (let row = -Math.ceil(STAND_BEFORE / spacing); row < STAND_AFTER / spacing; row++) wanted[wrap(row)] = 1;
    const margin = Math.round(MARGIN / spacing);
    const bridge = Math.round(BRIDGE / spacing);
    const mask = out[side < 0 ? 0 : 1];
    // 到前一处、后一处有人的地方各多远。
    const reach = (row: number, step: number): number => {
      for (let i = 0; i <= bridge; i++) if (wanted[wrap(row + step * i)] === 1) return i;
      return Infinity;
    };
    for (let row = 0; row < n; row++) {
      const back = reach(row, -1);
      const ahead = reach(row, 1);
      if (back <= margin || ahead <= margin || back + ahead <= bridge) mask[row] = 1;
      if (side > 0 && pit !== null && pitRowIndex(pit, row) >= 0) mask[row] = 0;
    }
  }
  if (pit !== null) {
    const right = out[1];
    for (let row = pit.wallStartRow; row !== pit.wallEndRow; row = wrap(row + 1)) if (pitWallAtRow(pit, row)) right[row] = 1;
    // 指挥台四米半宽,占两格。
    for (const stand of planStands(pit)) for (let i = 0; i * spacing < 5.4; i++) right[wrap(stand.row + i)] = 0;
  }
  return out;
}

/** 一格贴图铺多少米。 */
const TILE = 1.28;
export const FENCE_PIXELS = 256;

/** 铁丝网贴图:八厘米一格的菱形网,每隔一格贴图一根横拉的钢索。 */
export function meshFencePixels(): Uint8Array {
  const n = FENCE_PIXELS;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const cable = y < 2;
      const wire = (x + y) % 16 < 1 || (x - y + n) % 16 < 1;
      const o = (y * n + x) * 4;
      const tone = cable ? 74 : 104;
      data[o] = tone;
      data[o + 1] = tone + 2;
      data[o + 2] = tone + 4;
      data[o + 3] = cable || wire ? 255 : 0;
    }
  }
  return data;
}

export function createFences(course: Course, pit: PitLane | null, themeName: string, plan: FencePlan): Group {
  const group = new Group();
  group.name = 'catch-fences';
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const net = new Pile();
  const posts = new Pile();
  const pipe = new CylinderGeometry(1, 1, 1, 6, 1, true);
  const steel: readonly [number, number, number] = [0.11, 0.115, 0.12];

  for (const side of [-1, 1] as const) {
    const mask = plan[side < 0 ? 0 : 1];
    /** 一根立柱:站在哪、网从多高开始、往里是哪边。 */
    const post = (row: number, onSteel: boolean): { foot: [number, number, number]; base: number; inX: number; inZ: number } | null => {
      const s = samples[((row % n) + n) % n];
      if (s === undefined) return null;
      const outX = -s.tangentZ * side;
      const outZ = s.tangentX * side;
      const edge = course.edgeAt(row, side);
      const y = course.groundHeightAt(s.x + outX * edge, s.z + outZ * edge);
      const d = edge + (side > 0 && pit !== null && pitRowIndex(pit, ((row % n) + n) % n) >= 0 ? PIT_FENCE_OUT : FENCE_OUT);
      return { foot: [s.x + outX * d, y, s.z + outZ * d], base: onSteel ? BARRIER_HEIGHT - 0.12 : BARRIER_HEIGHT, inX: -outX, inZ: -outZ };
    };
    for (let row = 0; row < n; row++) {
      if (mask[row] !== 1) continue;
      const onSteel = steelAt(course, pit, themeName, row, side);
      const a = post(row, onSteel);
      const b = post(row + 1, onSteel);
      if (a === null || b === null) continue;
      const bend = BARRIER_HEIGHT + NET_UPRIGHT;
      const at = (p: typeof a, up: number, inward: number): [number, number, number] => [p.foot[0] + p.inX * inward, p.foot[1] + up, p.foot[2] + p.inZ * inward];
      const u0 = (row * spacing) / TILE;
      const u1 = ((row + 1) * spacing) / TILE;
      const strip = (from: number, fromIn: number, to: number, toIn: number, v0: number): void => {
        const v1 = v0 + Math.hypot(to - from, toIn - fromIn) / TILE;
        net.quad([at(a, from, fromIn), at(b, from, fromIn), at(b, to, toIn), at(a, to, toIn)], [1, 1, 1], [u0, v0, u1, v1]);
      };
      strip(a.base, 0, bend, 0, 0);
      strip(bend, 0, bend + NET_LEAN_UP, NET_LEAN_IN, 0);
      const plant = (p: typeof a): void => {
        posts.add(pipe, rod(at(p, onSteel ? -0.4 : BARRIER_HEIGHT - 0.02, 0), at(p, bend, 0), 0.042), steel);
        posts.add(pipe, rod(at(p, bend, 0), at(p, bend + NET_LEAN_UP, NET_LEAN_IN), 0.036), steel);
      };
      plant(a);
      if (mask[(row + 1) % n] !== 1) plant(b);
      // 折角处一根通长的管子。
      posts.add(pipe, rod(at(a, bend, 0), at(b, bend, 0), 0.022), steel);
    }
  }
  pipe.dispose();

  if (!net.empty) {
    const tex = new DataTexture(meshFencePixels(), FENCE_PIXELS, FENCE_PIXELS, RGBAFormat, UnsignedByteType);
    tex.wrapS = RepeatWrapping;
    tex.wrapT = RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    const material = new MeshStandardMaterial({
      map: tex,
      // 背后是深色的树,铁丝本色太亮,远处会散成一片白点。
      color: 0x9ba0a3,
      /*
       * 半透明混合,不裁剪:裁剪(包括抖动裁剪)在远处把细铁丝变成一粒粒的点,白色广告牌前面最扎眼。
       * 不写深度、整张网一次画完:几层网颜色相同,叠起来和先后无关,不用排序,也就不会闪。
       * 排在别的半透明东西(车窗、烟)前面画 —— 它们几乎总在网的这一侧。
       */
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      forceSinglePass: true,
      // 镀锌铁丝是哑光的;金属度高了会把整片亮天空反射进来,网读成一面白墙。
      roughness: 0.65,
      metalness: 0.35,
    });
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  // 看不清一根根铁丝的距离上,斜着看的网更密:视线穿过的铁丝更多。
  float footprint = max(length(dFdx(vMapUv)), length(dFdy(vMapUv))) * ${FENCE_PIXELS}.0;
  float facing = abs(dot(normalize(vNormal), normalize(vViewPosition)));
  float veil = 1.0 - pow(1.0 - min(diffuseColor.a, 0.9), 1.0 / max(facing, 0.14));
  diffuseColor.a = mix(diffuseColor.a, veil, smoothstep(2.0, 7.0, footprint));
}`,
      );
    };
    const mesh = new Mesh(net.geometry(), material);
    mesh.renderOrder = -1;
    mesh.name = 'catch-fence-net';
    group.add(mesh);
  }
  if (!posts.empty) {
    const mesh = new Mesh(posts.geometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.7 }));
    mesh.name = 'catch-fence-posts';
    mesh.castShadow = true;
    group.add(mesh);
  }
  return group;
}
