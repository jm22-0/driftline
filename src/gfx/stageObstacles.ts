import type { Course } from '../game/course';
import type { Obstacle } from '../game/wildGround';
import type { TreeSpot } from './landscape';
import { ROCK_BLOCKS, type RockSpot } from './stageRocks';
import type { LogPile } from './stageTimber';

/*
 * 赛段路外撞得上的东西。画面怎么摆,这里就照着摆几个圆柱:树干细、石头按露出来的那圈、崖壁一排、
 * 木头垛两头各一个。小石子和灌木压得过去,不算。
 */

/** 离路这么远以外的不用管(米):车到那儿已经被拉回来了。 */
const REACH = 70;

export function planObstacles(
  course: Course,
  trees: readonly TreeSpot[],
  rocks: readonly RockSpot[],
  timber: readonly LogPile[],
  tents: readonly { x: number; z: number; r: number }[],
  galleries: readonly { readonly row: number; readonly side: -1 | 1 }[],
): Obstacle[] {
  const out: Obstacle[] = [];
  const put = (x: number, z: number, r: number, tall: number): void => {
    if (course.surfaceEdgeDistance(x, z) < REACH) out.push({ x, z, r, top: course.groundHeightAt(x, z) + tall });
  };
  for (const t of trees) if (!t.far) put(t.x, t.z, 0.1 + 0.09 * t.scale, 9 * t.scale);
  for (const c of rocks) {
    if (c.kind < CLIFF) {
      // 埋掉两成:露在地面上的那圈比包围球小。
      if (c.size > ROCK_BLOCKS) put(c.x, c.z, c.size * 0.72, c.size * 0.7);
      continue;
    }
    const [half, deep] = [(c.kind === 10 ? 8.2 : 3.6) * c.size, 1.7 * c.size];
    const count = Math.max(2, Math.ceil((half * 2) / (deep * 1.2)));
    for (let i = 0; i < count; i++) {
      const across = ((i + 0.5) / count - 0.5) * 2 * (half - deep * 0.5);
      put(c.x + Math.cos(c.yaw) * across, c.z - Math.sin(c.yaw) * across, deep, 5 * c.size);
    }
  }
  for (const p of timber) for (const end of [-1.5, 0, 1.5]) put(p.x + p.tx * end, p.z + p.tz * end, 1.3, 1.9);
  for (const z of tents) put(z.x, z.z, z.r * 0.85, 3);
  // 拱门的两条腿。
  const { samples, spacing } = course.layout;
  const gate = samples[Math.round(6 / spacing)];
  for (const side of [-1, 1]) {
    const d = side * (course.outerHalfWidth + 0.4);
    if (gate !== undefined) put(gate.x - gate.tangentZ * d, gate.z + gate.tangentX * d, 0.35, 5);
  }
  // 观众前面:坎挡不住飞起来的车,警戒带这条线也算实的。
  for (const { row, side } of galleries) {
    const s = samples[row % samples.length];
    if (s === undefined) continue;
    for (let along = -14; along <= 14; along++) {
      const at = samples[(row + Math.round(along / spacing) + samples.length) % samples.length] ?? s;
      const d = side * (course.outerHalfWidth + 1.5);
      const rest = along - Math.round(along / spacing) * spacing;
      put(at.x - at.tangentZ * d + at.tangentX * rest, at.z + at.tangentX * d + at.tangentZ * rest, 0.55, 3);
    }
  }
  return out;
}

/** `RockSpot.kind` 从这个数起是崖壁。 */
const CLIFF = 9;
