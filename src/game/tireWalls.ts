import { cornerOutsideSide } from './corners';
import { type PitLane, pitRowIndex } from './pitLane';
import type { TrackLayout } from './trackLayout';

/**
 * 每一行哪一侧有轮胎墙:`Course` 的横向符号(-1 / 1),没有是 0。
 *
 * 摆在**弯道外侧** —— 车失控冲出去撞的是那一边,真实赛道的轮胎墙也只码在那儿,
 * 直道两侧是光的混凝土墙。维修道那几行的正侧不放:那一侧要么是维修道入口的
 * 缺口,要么是隔离墙,码轮胎会把通道堵上。
 *
 * 碰撞(`Course.sample()`)和画面(`gfx/tireWalls.ts`)读的是这同一张表 ——
 * 差一行就是「看得见的轮胎没有碰撞」或者反过来。
 */
export function planTireWalls(layout: TrackLayout, pit: PitLane | null): Int8Array {
  const sides = cornerOutsideSide({ layout });
  const out = new Int8Array(sides.length);
  for (let row = 0; row < sides.length; row++) {
    const side = sides[row] ?? 0;
    if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) {
      continue;
    }
    out[row] = side;
  }
  return out;
}

/**
 * 第 `row` 行、段内参数 `t` 处,`side` 那一侧的轮胎墙厚度占满厚度的比例(0..1)。
 *
 * 在两行之间线性插值:轮胎墙的头尾是一个楔形,不是一个台阶。台阶的话车贴着
 * 墙滑过来会一头撞上 1.2 米的直角,`resolveWall()` 的穿透修正一帧最多推 1.5 米,
 * 会把车横着弹开。画面上的轮胎也按同一个楔形摆。
 */
export function tireWallShare(plan: Int8Array, row: number, t: number, side: -1 | 1): number {
  const count = plan.length;
  if (count === 0) {
    return 0;
  }
  const here = rowShare(plan, row, side);
  return here + (rowShare(plan, row + 1, side) - here) * t;
}

/** 头尾那一行只有半厚:楔形跨两行(6 米),只跨一行的话 1.2 米厚的墙就是一个陡坡。 */
function rowShare(plan: Int8Array, row: number, side: -1 | 1): number {
  const count = plan.length;
  const at = (r: number): boolean => plan[((r % count) + count) % count] === side;
  return at(row) ? (at(row - 1) && at(row + 1) ? 1 : 0.5) : 0;
}
