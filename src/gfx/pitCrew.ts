import { type Matrix4, Matrix4 as Frame, Vector3 } from 'three';
import { buildingHash } from '../core/hash';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { PIT_BUILDING } from '../game/tuning';
import type { Fan, FanPose } from './fans';
import { pitFrame, planBays, planStands, teamPaint } from './pitPlan';
import { PIT_SILL } from './pitStyle';

/** 指挥台的台面离地多高(米)。 */
export const STAND_DECK = 1.52;

/**
 * 车队的人:开着门的车库里两三个,指挥台上两个,穿自家颜色的队服。只站在车库和指挥台里,不下维修道 ——
 * 他们没有碰撞,车会从身上穿过去。不消耗随机数。
 */
export function pitCrew(course: Course, pit: PitLane): Fan[] {
  const crew: Fan[] = [];
  const at = new Vector3();
  const add = (frame: Matrix4, x: number, y: number, z: number, turn: number, pose: FanPose, team: number, key: number): void => {
    at.set(x, y, z).applyMatrix4(frame);
    const e = frame.elements;
    const paint = teamPaint(team);
    crew.push({
      x: at.x,
      y: at.y,
      z: at.z,
      // 局部 −z 朝赛道。
      yaw: Math.atan2(-(e[8] as number), -(e[10] as number)) + turn,
      height: 0.97 + 0.07 * buildingHash(key, 1, 301),
      pose,
      shirt: 0,
      who: uniform(key),
      colour: [paint[0] * 0.9, paint[1] * 0.9, paint[2] * 0.9],
    });
  };
  const sill = new Frame().makeTranslation(0, PIT_SILL, 0);
  for (const bay of planBays(pit)) {
    if (!bay.open) continue;
    const frame = pitFrame(course, pit, bay.row).multiply(sill);
    const k = (salt: number): number => buildingHash(bay.row, 9, salt);
    const left = k(1) < 0.5 ? 1 : -1;
    const middle = PIT_BUILDING.bay / 2;
    add(frame, middle + left * (0.5 + k(2)), 0, 0.5 + k(3) * 0.9, (k(4) - 0.5) * 1.2, k(5) < 0.6 ? 'folded' : 'stand', bay.team, bay.row * 7 + 1);
    if (k(6) < 0.8) add(frame, middle - left * (0.7 + k(7) * 0.8), 0, 2.2 + k(8) * 2, Math.PI * 0.5 * left + (k(9) - 0.5), 'phone', bay.team, bay.row * 7 + 2);
    if (k(10) < 0.55) add(frame, middle + left * (0.2 + k(11)), 0, 4.2 + k(12) * 2.4, (k(13) - 0.5) * 5, 'stand', bay.team, bay.row * 7 + 3);
  }
  for (const { row, team } of planStands(pit)) {
    const frame = pitFrame(course, pit, row, pit.lateralMin - pit.lateralMax - PIT_BUILDING.setback).multiply(new Frame().makeTranslation(0.7, 0, 0));
    for (const [i, x] of [1.2, 2.9].entries()) add(frame, x, STAND_DECK, 0.95, (buildingHash(row, i, 302) - 0.5) * 0.7, i === 0 ? 'folded' : 'stand', team, row * 7 + 4 + i);
  }
  return crew;
}

/** 衣服花样、裤子颜色都从 `who` 来(`fans.ts`),队服要素色、深裤子:挑一个合适的数。 */
function uniform(key: number): number {
  const part = (v: number): number => v - Math.floor(v);
  for (let i = 0; i < 64; i++) {
    const who = buildingHash(key, i, 303);
    if (part(who * 91.7) > 0.74 && part(who * 56.984 + 0.71) < 0.45) return who;
  }
  return 0.5;
}
