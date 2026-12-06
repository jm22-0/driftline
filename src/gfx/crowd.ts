import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Group,
  InstancedMesh,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  SRGBColorSpace,
  SphereGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Course } from '../game/course';
import { pitRowIndex, type PitLane } from '../game/pitLane';
import type { SurroundingsPlan } from './surroundings';

/*
 * 赛道边的人气:弯道外侧的观众、围栏上的广告围挡、观众区的帐篷和旗杆。
 *
 * 空荡荡的赛道再写实也像「模型场景」—— 真实赛事照片里,弯道外侧永远挤着人、
 * 挂满彩色围挡。这些全部是装饰:不进物理、不消耗世界 RNG(位置走整数哈希),
 * 所以同 seed 的赛道和回放逐位不变。
 */

function hash01(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 弯道有多急才值得站人(1/m)。半径 450 米以内。 */
const CORNER_KAPPA = 1 / 450;
/** 观众站位:离路肩外缘多远(米)。围栏在 +0.42,留出一条巡道。 */
const CROWD_NEAR = 3.5;
const CROWD_DEPTH = 6;
/** 每平方米站多少人。真实弯道看台外的草坡大约 1 人 / 2 m²。 */
const CROWD_DENSITY = 0.55;
const MAX_PEOPLE = 6000;
/*
 * 阶梯看台:围挡顶在墙顶上方约 2 米,站在平地上的人会被整个挡住(第一版就是
 * 这样,数据里有两千多人,画面上一个都看不到)。真实弯道的观众都在土坡或
 * 脚手架看台上,一级比一级高。
 */
const STAND_STEPS = 4;
function standStepTop(step: number): number {
  return 1.6 + step * 0.55;
}
const BOARD_LENGTH = 5.6;
const BOARD_HEIGHT = 0.9;
/** 围挡挂在墙顶上方、拦网下部的赛道一侧。 */
const BOARD_OUT = 0.38;
const WALL_TOP = 1.08;

export interface CrowdSpot {
  x: number;
  z: number;
  /** 站立面相对地面的抬高(米):站在看台第几级。 */
  lift: number;
  yaw: number;
  tint: number;
  height: number;
}

export interface CrowdPlan {
  people: CrowdSpot[];
  /** 阶梯看台:每段一个,沿赛道一个采样间距长。 */
  stands: { x: number; z: number; yaw: number; length: number }[];
  /** 广告围挡:中心、朝向(法线朝赛道)、图案编号。 */
  boards: { x: number; y: number; z: number; yaw: number; design: number }[];
  tents: { x: number; z: number; yaw: number; tint: number }[];
  flags: { x: number; z: number; tint: number }[];
  /** 观众区的圆形占位,给树让路。 */
  zones: { x: number; z: number; r: number }[];
}

/** 每个采样点的有符号曲率(左转为正)。 */
function curvatures(course: Course): Float32Array {
  const s = course.layout.samples;
  const n = s.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = s[(i - 2 + n) % n];
    const b = s[(i + 2) % n];
    if (a === undefined || b === undefined) continue;
    const cross = a.tangentX * b.tangentZ - a.tangentZ * b.tangentX;
    const dot = a.tangentX * b.tangentX + a.tangentZ * b.tangentZ;
    out[i] = Math.atan2(cross, dot) / (4 * course.layout.spacing);
  }
  return out;
}

export function planCrowd(course: Course, pit: PitLane | null, buildings: SurroundingsPlan): CrowdPlan {
  const samples = course.layout.samples;
  const n = samples.length;
  const kappa = curvatures(course);
  const plan: CrowdPlan = { people: [], stands: [], boards: [], tents: [], flags: [], zones: [] };
  const blockers = [...buildings.offices, ...buildings.sheds, ...buildings.paddock, ...buildings.trucks];
  const blocked = (x: number, z: number): boolean => {
    for (const b of blockers) if (Math.hypot(b.x - x, b.z - z) < Math.hypot(b.w, b.d) / 2 + 3) return true;
    return false;
  };
  const spacing = course.layout.spacing;
  const edge = course.outerHalfWidth;

  for (let row = 0; row < n; row++) {
    const s = samples[row];
    const k = kappa[row] ?? 0;
    if (s === undefined) continue;
    const corner = Math.abs(k) > CORNER_KAPPA;
    // 起跑直道两侧也挂围挡:发车区是镜头最多的地方。
    const nearStart = Math.min(row, n - row) * spacing < 160;
    /*
     * 直道上也按 150 米一段随机开放观众区:这里的程序化赛道弯都很缓,只认
     * 急弯的话整圈只有两三处有人,开起来依然空荡。
     */
    const segment = Math.floor(row / 25);
    const segmentOpen = hash01(segment, 0, 11) < 0.45;
    if (!corner && !nearStart && !segmentOpen) continue;
    // 弯道外侧:曲率左转为正,外侧就是右侧(lateral 负)。lateral 正方向 = (−tz, tx)。
    const segmentSide = hash01(segment, 1, 11) < 0.5 ? -1 : 1;
    const outside = corner ? (k > 0 ? -1 : 1) : segmentSide;
    for (const side of nearStart ? [-1, 1] : [outside]) {
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) continue;
      const nx = -s.tangentZ * side;
      const nz = s.tangentX * side;
      const yawToTrack = Math.atan2(-nx, -nz);

      // 围挡:每块板长 5.6 米,大约每块一个采样间距的整数倍。
      const boardEvery = Math.max(1, Math.round(BOARD_LENGTH / spacing));
      if (row % boardEvery === 0) {
        const bx = s.x + nx * (edge + BOARD_OUT);
        const bz = s.z + nz * (edge + BOARD_OUT);
        const by = course.groundHeightAt(s.x + nx * edge, s.z + nz * edge) + WALL_TOP + 0.05 + BOARD_HEIGHT / 2;
        plan.boards.push({ x: bx, y: by, z: bz, yaw: yawToTrack, design: Math.floor(hash01(row, side, 7) * 8) });
      }

      // 观众:沿弧长 spacing、深 CROWD_DEPTH 的一条带里随机撒点。
      const zoneMid = edge + CROWD_NEAR + CROWD_DEPTH / 2;
      const zx = s.x + nx * zoneMid;
      const zz = s.z + nz * zoneMid;
      if (blocked(zx, zz)) continue;
      if (row % 2 === 0) plan.zones.push({ x: zx, z: zz, r: CROWD_DEPTH });
      plan.stands.push({ x: zx, z: zz, yaw: yawToTrack, length: spacing + 0.4 });
      const count = Math.round(
        spacing * CROWD_DEPTH * CROWD_DENSITY * (corner ? Math.min(1.6, Math.abs(k) / CORNER_KAPPA) : 0.7),
      );
      for (let i = 0; i < count && plan.people.length < MAX_PEOPLE; i++) {
        const along = (hash01(row, i, 1) - 0.5) * spacing;
        // 越靠围栏越密:前排挤、后排稀。
        // 落在某一级台阶的中间,站立面高度跟着那一级走。
        const step = Math.min(STAND_STEPS - 1, Math.floor(Math.pow(hash01(row, i, 2), 1.3) * STAND_STEPS));
        const depth = CROWD_NEAR + (step + 0.3 + 0.4 * hash01(row, i, 6)) * (CROWD_DEPTH / STAND_STEPS);
        const x = s.x + s.tangentX * along + nx * (edge + depth);
        const z = s.z + s.tangentZ * along + nz * (edge + depth);
        plan.people.push({
          x,
          z,
          lift: standStepTop(step),
          yaw: yawToTrack + (hash01(row, i, 3) - 0.5) * 1.2,
          tint: hash01(row, i, 4),
          height: 0.92 + 0.16 * hash01(row, i, 5),
        });
      }
      // 观众区后面的帐篷与旗杆。
      if (row % 9 === 0) {
        const d = edge + CROWD_NEAR + CROWD_DEPTH + 4;
        const tx = s.x + nx * d;
        const tz = s.z + nz * d;
        if (!blocked(tx, tz)) {
          plan.tents.push({ x: tx, z: tz, yaw: yawToTrack, tint: hash01(row, side, 8) });
          plan.zones.push({ x: tx, z: tz, r: 5 });
        }
      }
      if (row % 5 === 2) {
        const d = edge + CROWD_NEAR + CROWD_DEPTH * hash01(row, 3, 9);
        plan.flags.push({ x: s.x + nx * d, z: s.z + nz * d, tint: hash01(row, side, 10) });
      }
    }
  }
  return plan;
}

/** 观众衣服颜色:大多是暗色/白色,少量车队色。全是鲜艳色反而像玩具。 */
const SHIRTS: readonly (readonly [number, number, number])[] = [
  [0.85, 0.85, 0.85],
  [0.08, 0.08, 0.09],
  [0.15, 0.2, 0.35],
  [0.5, 0.08, 0.07],
  [0.6, 0.55, 0.45],
  [0.25, 0.3, 0.22],
  [0.75, 0.45, 0.1],
  [0.2, 0.2, 0.22],
];
const FLAG_COLORS: readonly (readonly [number, number, number])[] = [
  [0.7, 0.06, 0.05],
  [0.9, 0.75, 0.1],
  [0.05, 0.25, 0.6],
  [0.9, 0.9, 0.9],
  [0.1, 0.45, 0.2],
  [0.95, 0.4, 0.05],
];

function pick<T>(list: readonly T[], t: number): T {
  return list[Math.min(list.length - 1, Math.floor(t * list.length))] as T;
}

function paint(g: BufferGeometry, c: readonly [number, number, number]): BufferGeometry {
  const out = g.index === null ? g : g.toNonIndexed();
  const count = out.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set(c, i * 3);
  out.setAttribute('color', new BufferAttribute(colors, 3));
  out.deleteAttribute('uv');
  return out;
}

/**
 * 一个站着的人,高 ~1.75 米。身体(衣服)是白色顶点色,实例色乘上去变成各种
 * 衣服;腿和头单独上色不受实例色影响太多 —— 所以腿和头用深色/肤色乘子,
 * 实例色只在亮的部分显著。
 */
function personGeometry(): BufferGeometry {
  const legs = new BoxGeometry(0.3, 0.82, 0.18);
  legs.translate(0, 0.41, 0);
  const torso = new BoxGeometry(0.42, 0.6, 0.22);
  torso.translate(0, 1.12, 0);
  const head = new SphereGeometry(0.11, 8, 6);
  head.translate(0, 1.56, 0);
  return (
    mergeGeometries([paint(legs, [0.18, 0.18, 0.22]), paint(torso, [1, 1, 1]), paint(head, [0.55, 0.42, 0.33])]) ??
    new BufferGeometry()
  );
}

/** 8 种抽象的围挡图案(色块 + 斜条),不写任何真实品牌。 */
function boardTexture(): DataTexture {
  const w = 64;
  const h = 128;
  const data = new Uint8Array(w * h * 4);
  const palettes: [number, number, number][][] = [
    [
      [200, 30, 25],
      [240, 240, 240],
    ],
    [
      [20, 50, 130],
      [250, 200, 20],
    ],
    [
      [20, 20, 22],
      [230, 90, 20],
    ],
    [
      [240, 240, 240],
      [20, 110, 60],
    ],
    [
      [250, 200, 20],
      [20, 20, 22],
    ],
    [
      [30, 140, 190],
      [240, 240, 240],
    ],
    [
      [120, 20, 90],
      [240, 240, 240],
    ],
    [
      [230, 230, 225],
      [200, 30, 25],
    ],
  ];
  for (let y = 0; y < h; y++) {
    const design = Math.floor(y / 16);
    const [bg, fg] = palettes[design] as [number, number, number][];
    const v = (y % 16) / 16;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      let c = bg as [number, number, number];
      // 每块板一个「标志」样的块面 + 一道斜条,远看像真实的赞助商围挡。
      const block = u > 0.12 && u < 0.42 && v > 0.25 && v < 0.75;
      const stripe = Math.abs(((u * 3 + v * 0.6 + design * 0.17) % 1) - 0.5) < 0.06 && u > 0.5;
      if (block || stripe) c = fg as [number, number, number];
      const o = (y * w + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  const t = new DataTexture(data, w, h);
  t.colorSpace = SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

export function createCrowd(course: Course, plan: CrowdPlan): Group {
  const group = new Group();
  group.name = 'crowd';
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const p = new Vector3();
  const sc = new Vector3();
  const col = new Color();

  if (plan.people.length > 0) {
    const people = new InstancedMesh(
      personGeometry(),
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 }),
      plan.people.length,
    );
    people.name = 'crowd-people';
    plan.people.forEach((s, i) => {
      p.set(s.x, course.groundHeightAt(s.x, s.z) + s.lift, s.z);
      q.setFromAxisAngle(up, s.yaw);
      sc.set(1, s.height, 1);
      m.compose(p, q, sc);
      people.setMatrixAt(i, m);
      const c = pick(SHIRTS, s.tint);
      people.setColorAt(i, col.setRGB(c[0], c[1], c[2]));
    });
    people.castShadow = true;
    people.receiveShadow = true;
    people.computeBoundingSphere();
    group.add(people);
  }

  if (plan.stands.length > 0) {
    // 每段看台 = STAND_STEPS 级实心台阶,镀锌灰;一个 InstancedMesh 画完。
    const parts: BufferGeometry[] = [];
    const tread = CROWD_DEPTH / STAND_STEPS;
    for (let k = 0; k < STAND_STEPS; k++) {
      const top = standStepTop(k);
      const b = new BoxGeometry(1, top + 1, tread);
      // 局部 +Z 朝赛道:第 0 级离赛道最近。
      b.translate(0, (top - 1) / 2, CROWD_DEPTH / 2 - (k + 0.5) * tread);
      parts.push(b);
    }
    const standGeo = mergeGeometries(parts) ?? new BufferGeometry();
    const stands = new InstancedMesh(
      standGeo,
      new MeshStandardMaterial({ color: new Color(0.42, 0.43, 0.44), roughness: 0.55, metalness: 0.5 }),
      plan.stands.length,
    );
    stands.name = 'crowd-stands';
    plan.stands.forEach((st, i) => {
      p.set(st.x, course.groundHeightAt(st.x, st.z), st.z);
      q.setFromAxisAngle(up, st.yaw);
      m.compose(p, q, sc.set(st.length, 1, 1));
      stands.setMatrixAt(i, m);
    });
    stands.castShadow = true;
    stands.receiveShadow = true;
    stands.computeBoundingSphere();
    group.add(stands);
  }

  if (plan.boards.length > 0) {
    // 每块板一张四边形,uv 指向图集里的那一格;合并成一个网格一次画完。
    const pos: number[] = [];
    const uv: number[] = [];
    for (const b of plan.boards) {
      const cx = Math.cos(b.yaw);
      const sx = Math.sin(b.yaw);
      const hl = BOARD_LENGTH / 2;
      const hh = BOARD_HEIGHT / 2;
      const v0 = 1 - (b.design + 1) / 8;
      const v1 = 1 - b.design / 8;
      const corners: [number, number, number, number][] = [
        [-hl, -hh, 0, v0],
        [hl, -hh, 1, v0],
        [hl, hh, 1, v1],
        [-hl, hh, 0, v1],
      ];
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const [lx, ly, u, v] = corners[k] as [number, number, number, number];
        pos.push(b.x + cx * lx, b.y + ly, b.z - sx * lx);
        uv.push(u, v);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.computeVertexNormals();
    const boards = new Mesh(
      g,
      new MeshStandardMaterial({ map: boardTexture(), roughness: 0.6, metalness: 0, side: DoubleSide }),
    );
    boards.name = 'crowd-boards';
    boards.receiveShadow = true;
    group.add(boards);
  }

  if (plan.tents.length > 0) {
    // 折叠帐篷:四根细腿 + 四棱锥顶。
    const roof = new ConeGeometry(2.4, 1.1, 4, 1, true);
    roof.rotateY(Math.PI / 4);
    roof.translate(0, 2.75, 0);
    const legs: BufferGeometry[] = [];
    for (const [lx, lz] of [
      [-1.6, -1.6],
      [1.6, -1.6],
      [1.6, 1.6],
      [-1.6, 1.6],
    ] as const) {
      const leg = new CylinderGeometry(0.035, 0.035, 2.2, 5);
      leg.translate(lx, 1.1, lz);
      legs.push(paint(leg, [0.6, 0.6, 0.62]));
    }
    const tentGeo = mergeGeometries([paint(roof, [1, 1, 1]), ...legs]) ?? new BufferGeometry();
    const tents = new InstancedMesh(
      tentGeo,
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, side: DoubleSide }),
      plan.tents.length,
    );
    tents.name = 'crowd-tents';
    plan.tents.forEach((t, i) => {
      p.set(t.x, course.groundHeightAt(t.x, t.z), t.z);
      q.setFromAxisAngle(up, t.yaw);
      m.compose(p, q, sc.set(1, 1, 1));
      tents.setMatrixAt(i, m);
      const c = t.tint < 0.6 ? ([0.92, 0.92, 0.9] as const) : pick(FLAG_COLORS, (t.tint - 0.6) / 0.4);
      tents.setColorAt(i, col.setRGB(c[0], c[1], c[2]));
    });
    tents.castShadow = true;
    tents.computeBoundingSphere();
    group.add(tents);
  }

  if (plan.flags.length > 0) {
    const pole = new CylinderGeometry(0.03, 0.03, 4.5, 5);
    pole.translate(0, 2.25, 0);
    // 旗面略带弧度(两段折),不是一张硬纸片。
    const cloth = new BufferGeometry();
    const fp = [
      0, 4.4, 0, 0.7, 4.35, 0.12, 0, 3.6, 0, 0.7, 4.35, 0.12, 0.7, 3.55, 0.12, 0, 3.6, 0, 0.7, 4.35, 0.12, 1.4, 4.3, 0,
      0.7, 3.55, 0.12, 1.4, 4.3, 0, 1.4, 3.5, 0, 0.7, 3.55, 0.12,
    ];
    cloth.setAttribute('position', new BufferAttribute(new Float32Array(fp), 3));
    cloth.computeVertexNormals();
    const flagGeo = mergeGeometries([paint(pole, [0.12, 0.12, 0.13]), paint(cloth, [1, 1, 1])]) ?? new BufferGeometry();
    const flags = new InstancedMesh(
      flagGeo,
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, side: DoubleSide }),
      plan.flags.length,
    );
    flags.name = 'crowd-flags';
    plan.flags.forEach((f, i) => {
      p.set(f.x, course.groundHeightAt(f.x, f.z), f.z);
      q.setFromAxisAngle(up, f.tint * Math.PI * 2);
      m.compose(p, q, sc.set(1, 1, 1));
      flags.setMatrixAt(i, m);
      const c = pick(FLAG_COLORS, f.tint);
      flags.setColorAt(i, col.setRGB(c[0], c[1], c[2]));
    });
    flags.castShadow = true;
    flags.computeBoundingSphere();
    group.add(flags);
  }
  return group;
}
