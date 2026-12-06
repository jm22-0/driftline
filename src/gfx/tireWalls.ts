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
import { TIRE_WALL } from '../game/tuning';

/** 一条胎的外半径、内半径(轮辋孔)和厚度(米)。普通乘用车胎的量级。 */
const TIRE_OUTER = 0.3;
const TIRE_INNER = 0.17;
const TIRE_HEIGHT = 0.22;
/** 一摞几条。4 × 0.22 = 0.88 米,比 1.08 米的混凝土墙矮一点,真赛道也是这样。 */
const STACK = 4;
/** 沿赛道每隔多远一摞:比直径略大,摞与摞之间留一条缝,看得出是一摞一摞的。 */
const STACK_PITCH = TIRE_OUTER * 2 + 0.03;
/** 一圈分几段。轮胎墙一条赛道上千摞,软件渲染下每一个三角形都要算。 */
const RADIAL_SEGMENTS = 9;

/**
 * 一摞轮胎:四条平放的胎叠起来,每条的胎侧鼓出来一点。用 Lathe 一次车出来,
 * 不是四个圆环拼的 —— 拼的话接缝处多一圈三角形,摞数一多就是几十万面。
 *
 * 顶上那条的中间是轮辋孔(露出一圈深色内壁),真实轮胎墙从上往下看就是这样。
 */
function stackGeometry(): BufferGeometry {
  const profile: Vector2[] = [];
  // 从底部内沿开始,沿外侧往上走,一条胎一个鼓包。
  profile.push(new Vector2(TIRE_INNER, 0));
  for (let i = 0; i < STACK; i++) {
    const y = i * TIRE_HEIGHT;
    profile.push(new Vector2(TIRE_OUTER - 0.03, y + 0.005));
    profile.push(new Vector2(TIRE_OUTER, y + TIRE_HEIGHT * 0.5));
    profile.push(new Vector2(TIRE_OUTER - 0.03, y + TIRE_HEIGHT - 0.005));
  }
  const top = STACK * TIRE_HEIGHT;
  profile.push(new Vector2(TIRE_INNER + 0.02, top));
  // 轮辋孔的内壁往下伸一点,从上面看是个黑洞,不是一块平盖。
  profile.push(new Vector2(TIRE_INNER, top - 0.12));
  const lathe = new LatheGeometry(profile, RADIAL_SEGMENTS);

  // 胎与胎之间的缝涂深一点:单看几何鼓包在远处会糊成一根柱子。
  const position = lathe.getAttribute('position');
  const colors: number[] = [];
  const rubber = new Color(0x1c1c1e);
  const seam = new Color(0x0b0b0c);
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    const local = (y % TIRE_HEIGHT) / TIRE_HEIGHT;
    const c = local < 0.08 || local > 0.92 || y > top - 0.13 ? seam : rubber;
    colors.push(c.r, c.g, c.b);
  }
  lathe.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return lathe;
}

/**
 * 轮胎墙的画面(第八十五节)。碰撞在 `Course.sample()` 里,两边读同一张
 * `course.tireWalls` 表、同一个 `tireWallShare()` 楔形,所以看得见的轮胎和
 * 撞得到的墙面是对齐的。
 *
 * 两列:外列贴着混凝土墙,内列在它前面。楔形头尾只摆外列 —— 物理墙面那一段
 * 也只往里挪了一半厚度。
 */
export function createTireWalls(course: Course): InstancedMesh | null {
  const plan = course.tireWalls;
  const samples = course.layout.samples;
  const count = samples.length;
  const sites: { x: number; z: number }[] = [];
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
          const d = side * (course.outerHalfWidth - inset);
          // `Course` 的横向正方向是 (-tz, tx)。
          sites.push({ x: cx - (tz / norm) * d, z: cz + (tx / norm) * d });
        }
      }
    }
  }
  if (sites.length === 0) {
    return null;
  }
  const geometry = stackGeometry();
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  const mesh = new InstancedMesh(geometry, material, sites.length);
  mesh.name = 'tire-walls';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3(1, 1, 1);
  const up = new Vector3(0, 1, 0);
  sites.forEach((site, i) => {
    position.set(site.x, course.groundHeightAt(site.x, site.z), site.z);
    // 每摞转一个不同的角度:Lathe 的分段棱线全朝一个方向的话,一排看过去像栅栏。
    rotation.setFromAxisAngle(up, (i * 2.399) % (Math.PI * 2));
    matrix.compose(position, rotation, scale);
    mesh.setMatrixAt(i, matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}
