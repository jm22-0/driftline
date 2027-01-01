import type { Course } from '../game/course';
import type { Obstacle } from '../game/wildGround';
import { STAGE_GANTRY, TREE_SNAP } from '../game/tuning';
import type { TreeSpot } from './landscape';
import { ROCK_BLOCKS, type RockSpot } from './stageRocks';
import { BALE, type Bale } from './strawBales';
import type { LogPile } from './stageTimber';

/*
 * 赛段路外撞得上的东西。画面怎么摆,这里就照着摆几个圆柱:树干细(细到一定程度撞得断)、石头按露出来的那圈、崖壁一排、
 * 木头垛两头各一个。小石子和灌木压得过去,不算。
 */

/** 离路这么远以外的不用管(米):车到那儿已经被拉回来了。 */
const REACH = 70;

/** 树干多粗(米),按树高估:十米的云杉十五厘米左右,十八米的三十厘米。 */
export const trunkOf = (t: { readonly scale: number }): number => TREE_SNAP.slender * (TREE_SNAP.tall * t.scale) ** 1.15;

export function planObstacles(
  course: Course,
  trees: readonly TreeSpot[],
  rocks: readonly RockSpot[],
  timber: readonly LogPile[],
  tents: readonly { x: number; z: number; r: number }[],
  bales: readonly Bale[],
): Obstacle[] {
  const out: Obstacle[] = [];
  const put = (x: number, z: number, r: number, tall: number, soft = false, snap?: number): void => {
    if (course.surfaceEdgeDistance(x, z) < REACH) out.push({ x, z, r, top: course.groundHeightAt(x, z) + tall, soft, ...(snap === undefined ? {} : { snap }) });
  };
  for (const t of trees) {
    if (t.far) continue;
    const trunk = trunkOf(t);
    put(t.x, t.z, trunk / 2 + 0.03, TREE_SNAP.tall * t.scale, false, trunk < TREE_SNAP.firm ? TREE_SNAP.energy * trunk ** 3 : undefined);
  }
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
  // 龙门的两条腿。
  const { samples, spacing } = course.layout;
  const gate = samples[Math.round(STAGE_GANTRY.arc / spacing)];
  for (const side of [-1, 1]) {
    const d = side * (course.outerHalfWidth + STAGE_GANTRY.out + 0.15);
    if (gate !== undefined) put(gate.x - gate.tangentZ * d, gate.z + gate.tangentX * d, 0.5, STAGE_GANTRY.height);
  }
  // 观众前面的草捆。人站在后面,警戒带只是根带子,不挡车。
  for (const b of bales) {
    const half = BALE.length / 2 - BALE.depth / 2;
    for (const t of [-half, 0, half]) put(b.x + b.tx * t, b.z + b.tz * t, BALE.depth / 2, BALE.height, true);
  }
  return out;
}

/** `RockSpot.kind` 从这个数起是崖壁。 */
const CLIFF = 9;
