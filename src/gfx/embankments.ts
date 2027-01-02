import { plantHash } from '../core/hash';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { EMBANKMENT as B } from '../game/tuning';
import { GROUND_CELL, GROUND_MARGIN, type GroundGrid } from '../game/wildGround';
import { planCrowd } from './crowd';
import { standZones } from './landscape';
import { paddockZones } from './paddock';
import { planSurroundings } from './surroundings';

/*
 * 护墙外的土坡和草坡。
 *
 * 原来墙外一百多米全是平的,树、帐篷、楼都站在同一个平面上,和同类游戏放在一起一眼
 * 就是「桌面上摆的模型」。现实里赛道多半修在坡地上,观众区是推出来的草坡。
 *
 * 高度记在和地形网格对齐的一张表里,所以画出来的面和 `Course.groundHeightAt()` 一致,
 * 树、灯柱、围栏都站得住。楼、看台、维修区脚下留平。**不消耗随机数。**
 */

function noise(x: number, z: number, cell: number, salt: number): number {
  const gx = x / cell;
  const gz = z / cell;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const u = smoothstep(0, 1, gx - ix);
  const v = smoothstep(0, 1, gz - iz);
  return lerp(lerp(plantHash(ix, iz, salt), plantHash(ix + 1, iz, salt), u), lerp(plantHash(ix, iz + 1, salt), plantHash(ix + 1, iz + 1, salt), u), v);
}

/** 这一处的坡有多高,0..1。`venue.ts` 也问它:成段的草坡和林子上不摆帐篷。 */
export function bankShare(x: number, z: number): number {
  return smoothstep(B.from, B.full, noise(x, z, B.length, 611));
}

export function planEmbankments(course: Course, pit: PitLane | null): GroundGrid {
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const s of course.layout.samples) {
    x0 = Math.min(x0, s.x);
    x1 = Math.max(x1, s.x);
    z0 = Math.min(z0, s.z);
    z1 = Math.max(z1, s.z);
  }
  const minX = x0 - GROUND_MARGIN;
  const minZ = z0 - GROUND_MARGIN;
  const cols = Math.ceil((x1 + GROUND_MARGIN - minX) / GROUND_CELL);
  const rows = Math.ceil((z1 + GROUND_MARGIN - minZ) / GROUND_CELL);
  const stride = cols + 1;
  const heights = new Float64Array(stride * (rows + 1));

  // 每个格点留几成:先全留,再在要平地的东西周围压下去。
  const keep = new Float32Array(heights.length).fill(1);
  const level = (x: number, z: number, r: number): void => {
    const reach = r + B.padFade;
    const ix1 = Math.min(cols, Math.floor((x + reach - minX) / GROUND_CELL));
    const iz1 = Math.min(rows, Math.floor((z + reach - minZ) / GROUND_CELL));
    for (let iz = Math.max(0, Math.ceil((z - reach - minZ) / GROUND_CELL)); iz <= iz1; iz++) {
      for (let ix = Math.max(0, Math.ceil((x - reach - minX) / GROUND_CELL)); ix <= ix1; ix++) {
        const d = Math.hypot(minX + ix * GROUND_CELL - x, minZ + iz * GROUND_CELL - z);
        const i = iz * stride + ix;
        keep[i] = Math.min(keep[i] as number, smoothstep(r + B.padClear, reach, d));
      }
    }
  };
  const buildings = planSurroundings(course, pit);
  for (const b of [...buildings.offices, ...buildings.sheds, ...buildings.paddock, ...buildings.trucks]) level(b.x, b.z, Math.hypot(b.w, b.d) / 2);
  for (const zone of [...planCrowd(course, pit, buildings).zones, ...standZones(course, pit), ...(pit === null ? [] : paddockZones(course, pit))]) level(zone.x, zone.z, zone.r);

  for (let iz = 0, i = 0; iz <= rows; iz++) {
    for (let ix = 0; ix <= cols; ix++, i++) {
      const share = keep[i] as number;
      if (share <= 0) continue;
      const x = minX + ix * GROUND_CELL;
      const z = minZ + iz * GROUND_CELL;
      // 先看这片有没有坡,再去找离路面多远:后者慢得多。
      const big = bankShare(x, z);
      const lump = noise(x, z, 34, 612) * B.lumps;
      const edge = course.surfaceEdgeDistance(x, z);
      const out = smoothstep(B.foot, B.crest, clamp(edge, 0, B.crest));
      if (out > 0) heights[i] = share * out * (big * B.height * (0.75 + 0.5 * noise(x, z, 52, 613)) + lump);
    }
  }
  return { minX, minZ, cols, rows, heights };
}
