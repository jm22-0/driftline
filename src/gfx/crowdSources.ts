import type { Object3D } from 'three';
import type { CrowdSource } from '../audio/crowd';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { CROWD_SOUND } from '../game/tuning';
import type { CrowdPlan } from './crowd';
import { STAND_AFTER, STAND_BEFORE } from './startFacilities';
import { planTrackside } from './trackside';

/*
 * 声音要的「观众在哪儿」:站着的人按格子归堆,再加上大看台和弯道看台(它们的
 * 人是贴图,不在 `CrowdPlan.people` 里)。不取任何随机数。
 */
export function crowdSources(course: Course, pit: PitLane | null, plan: CrowdPlan): CrowdSource[] {
  const C = CROWD_SOUND;
  const cells = new Map<string, { x: number; z: number; count: number }>();
  for (const person of plan.people) {
    const key = `${Math.floor(person.x / C.cellMetres)},${Math.floor(person.z / C.cellMetres)}`;
    const cell = cells.get(key) ?? { x: 0, z: 0, count: 0 };
    cell.x += person.x;
    cell.z += person.z;
    cell.count++;
    cells.set(key, cell);
  }
  const out: CrowdSource[] = [];
  for (const { x, z, count } of cells.values()) {
    out.push({ x: x / count, z: z / count, size: Math.min(1, count / C.fullPeople) });
  }

  const { samples, spacing } = course.layout;
  const n = samples.length;
  const step = Math.max(1, Math.round(C.standStep / spacing));
  const stand = (from: number, to: number, side: number): void => {
    for (let row = from; row <= to; row += step) {
      const s = samples[((row % n) + n) % n];
      if (s !== undefined) {
        const offset = course.edgeAt(row, side) + C.standOffset;
        out.push({ x: s.x - s.tangentZ * side * offset, z: s.z + s.tangentX * side * offset, size: 1 });
      }
    }
  };
  stand(-Math.round(STAND_BEFORE / spacing), Math.round(STAND_AFTER / spacing), -1);
  for (const run of planTrackside(course, pit).stands) {
    stand(run.from, run.to, run.side);
  }
  return out;
}

/** 景观组把观众位置挂在 `userData` 上,从场景树里取回来;平地场没有,是空表。 */
export function findCrowdSources(root: Object3D | null): readonly CrowdSource[] {
  const found = root?.getObjectByName('landscape')?.userData['crowdSources'] as CrowdSource[] | undefined;
  return found ?? [];
}
