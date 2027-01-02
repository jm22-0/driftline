import {
  type BufferGeometry,
  Color,
  Float32BufferAttribute,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector2,
  Vector3,
} from 'three';
import type { Course } from '../game/course';
import { tireWallShare } from '../game/tireWalls';
import { DETAIL, TIRE_WALL } from '../game/tuning';
import { castWith, farther, splitInstances } from './detail';

/** 一条胎的外半径、内半径(轮辋孔)和厚度(米)。普通乘用车胎的量级。 */
export const TIRE_OUTER = 0.3;
const TIRE_INNER = 0.17;
export const TIRE_HEIGHT = 0.22;
/** 一摞几条。4 × 0.22 = 0.88 米,比 1.08 米的混凝土墙矮一点,真赛道也是这样。 */
export const STACK = 4;
/** 沿赛道每隔多远一摞:比直径略大,摞与摞之间留一条缝,看得出是一摞一摞的。 */
const STACK_PITCH = TIRE_OUTER * 2 + 0.03;
/** 一圈分几段。轮胎墙一条赛道几千条胎,软件渲染下每一个三角形都要算。 */
const RADIAL_SEGMENTS = 12;

/** 一条平放的胎,原点在正中间。两侧鼓、中间是轮辋孔,从上往下看是个黑洞。 */
function tireGeometry(plain = false): BufferGeometry {
  const h = TIRE_HEIGHT / 2;
  const full = [
    new Vector2(TIRE_INNER, -h + 0.03),
    new Vector2(TIRE_OUTER - 0.05, -h),
    new Vector2(TIRE_OUTER, -h + 0.045),
    new Vector2(TIRE_OUTER, h - 0.045),
    new Vector2(TIRE_OUTER - 0.05, h),
    new Vector2(TIRE_INNER, h - 0.03),
    new Vector2(TIRE_INNER + 0.02, 0),
  ];
  // 远处和影子里只剩一圈胎面加上下两个环面。
  const kept = plain ? [0, 2, 3, 5] : [0, 1, 2, 3, 4, 5, 6];
  const profile = kept.map((i) => full[i] as Vector2);
  const lathe = new LatheGeometry(profile, plain ? 7 : RADIAL_SEGMENTS);
  // 胎侧和内壁涂深一点:单看几何,一摞在远处会糊成一根柱子。
  const shade = [0.4, 0.75, 1, 1, 0.9, 0.5, 0.25].filter((_, i) => kept.includes(i));
  const colors: number[] = [];
  const rubber = new Color(0x1f1f21);
  for (let i = 0; i < lathe.getAttribute('position').count; i++) {
    const k = shade[i % profile.length] as number;
    colors.push(rubber.r * k, rubber.g * k, rubber.b * k);
  }
  lathe.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return lathe;
}

/** 一摞胎站在哪儿。`(nx, nz)` 指向护墙,`inset` 是离护墙多远(米)。 */
export interface TireStack {
  readonly x: number;
  readonly z: number;
  readonly nx: number;
  readonly nz: number;
  readonly inset: number;
  readonly row: number;
  /** 沿赛道多少米,刷漆按这个分段。 */
  readonly along: number;
}

/**
 * 轮胎墙的画面(第八十五节)。碰撞在 `Course.sample()` 里,两边读同一张
 * `course.tireWalls` 表、同一个 `tireWallShare()` 楔形,所以看得见的轮胎和
 * 撞得到的墙面是对齐的。
 *
 * 两列:外列贴着混凝土墙,内列在它前面。楔形头尾只摆外列 —— 物理墙面那一段
 * 也只往里挪了一半厚度。
 */
export function planStacks(course: Course): TireStack[] {
  const plan = course.tireWalls;
  const samples = course.layout.samples;
  const count = samples.length;
  const stacks: TireStack[] = [];
  for (let row = 0; row < count; row++) {
    const a = samples[row];
    const b = samples[(row + 1) % count];
    if (a === undefined || b === undefined) {
      continue;
    }
    for (const side of [-1, 1] as const) {
      if (plan[row] !== side && plan[(row + 1) % count] !== side) {
        continue;
      }
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(1, Math.floor(length / STACK_PITCH));
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps;
        const share = tireWallShare(plan, row, t, side);
        const cx = a.x + (b.x - a.x) * t;
        const cz = a.z + (b.z - a.z) * t;
        const tx = a.tangentX + (b.tangentX - a.tangentX) * t;
        const tz = a.tangentZ + (b.tangentZ - a.tangentZ) * t;
        const norm = Math.hypot(tx, tz) || 1;
        // 外列中心离条带外缘半条胎,内列再往里一条胎;和 `TIRE_WALL.depth` 两条胎对应。
        const columns: number[] = [];
        if (share > 0.25) {
          columns.push(TIRE_OUTER);
        }
        if (share > 0.75) {
          columns.push(TIRE_WALL.depth - TIRE_OUTER);
        }
        for (const inset of columns) {
          const d = side * (course.edgeBetween(row, t, side) - inset);
          // `Course` 的横向正方向是 (-tz, tx)。
          stacks.push({ x: cx - (tz / norm) * d, z: cz + (tx / norm) * d, nx: (-tz / norm) * side, nz: (tx / norm) * side, inset, row, along: a.arc + length * t });
        }
      }
    }
  }
  return stacks;
}

/** 刷了漆的一段多长、隔多远一段(米)。真赛场的轮胎墙隔一段刷白,车手远远就看得出墙在哪。 */
const PAINT_RUN = 2.5;
const PAINT_EVERY = 6.3;

/** 胎面的花纹沟:沿圆周三道深的,斜着一格一格浅的。远了淡掉,不闪。 */
function rubber(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTire;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTire = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTire;')
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float tread = smoothstep(${(TIRE_OUTER * 0.93).toFixed(3)}, ${(TIRE_OUTER * 0.955).toFixed(3)}, length(vTire.xz)) * step(abs(vTire.y), .07);
  float fine = fwidth(vTire.y);
  float round_ = abs(fract(vTire.y / .036 + .5) - .5) * .036;
  float turn = atan(vTire.z, vTire.x) * 11.459 + abs(vTire.y) * 18.;
  float across = abs(fract(turn) - .5);
  float grooves = max(smoothstep(.006 + fine, .003, round_), smoothstep(.16, .08, across) * .7);
  diffuseColor.rgb *= 1. - .72 * tread * grooves * clamp(1.4 - fine * 90., 0., 1.);
  // 胎侧一圈磨亮的唇边。
  float lip = length(vTire.xz);
  diffuseColor.rgb *= 1. + .5 * smoothstep(.012, .004, abs(lip - ${((TIRE_OUTER + TIRE_INNER) / 2).toFixed(3)})) * (1. - tread);
}`);
  };
  material.customProgramCacheKey = () => 'driftline-tires';
  return material;
}

/**
 * 每条胎一个实例,第 `i` 摞是 `i × STACK` 起的四个,从下往上。撞开、弹飞在 `LooseTires`。
 * 返回的是总账,自己不画;画的是挂在它下面的一块一块(见 `splitInstances`)。
 */
export function createTireWalls(course: Course): InstancedMesh | null {
  const stacks = planStacks(course);
  if (stacks.length === 0) {
    return null;
  }
  const mesh = new InstancedMesh(tireGeometry(), rubber(), stacks.length * STACK);
  mesh.name = 'tire-walls';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3(1, 1, 1);
  const tone = new Color();
  stacks.forEach((stack, i) => {
    const ground = course.groundHeightAt(stack.x, stack.z);
    for (let k = 0; k < STACK; k++) {
      const at = i * STACK + k;
      restPose(stack, at, ground, position, rotation);
      mesh.setMatrixAt(at, matrix.compose(position, rotation, scale));
      // 旧胎有新有旧,有的落灰。
      const worn = 0.75 + 0.9 * scatter(at, 5) ** 2;
      const painted = stack.along % PAINT_EVERY < PAINT_RUN;
      // 漆刷在橡胶上:底色乘上去的,所以倍数很大。蹭掉的、落灰的深浅不一。
      const paint = 11 + 15 * scatter(at, 6);
      mesh.setColorAt(at, painted ? tone.setRGB(paint, paint * 0.98, paint * 0.86) : tone.setScalar(worn));
    }
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  const plain = tireGeometry(true);
  for (const piece of splitInstances(mesh, DETAIL.tiresPerPiece, DETAIL.pieceSpread, DETAIL.tireSlack)) {
    castWith(piece, plain, 1);
    farther(piece, DETAIL.tiresFrom, plain);
    mesh.add(piece);
  }
  // 总账那一整片不画,下面的照画。
  mesh.layers.disableAll();
  return mesh;
}

/** 第 `at` 条胎没人碰的时候怎么放。每条转一个角度、错开一两厘米:人码的,不是车床车的。 */
export function restPose(stack: TireStack, at: number, ground: number, position: Vector3, rotation: Quaternion): void {
  const layer = at % STACK;
  const slip = layer === 0 ? 0 : 0.012;
  position.set(
    stack.x + (scatter(at, 1) - 0.5) * 2 * slip,
    ground + (layer + 0.5) * TIRE_HEIGHT,
    stack.z + (scatter(at, 2) - 0.5) * 2 * slip,
  );
  rotation.setFromAxisAngle(UP, scatter(at, 3) * Math.PI * 2);
}

const UP = new Vector3(0, 1, 0);

/** 0..1,由编号唯一决定。 */
export function scatter(n: number, k: number): number {
  let h = (Math.imul(n + 1, 374761393) + Math.imul(k, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
