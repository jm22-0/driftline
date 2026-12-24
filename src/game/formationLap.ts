import { gridPlacement } from './startGrid';
import { followSpeed } from './safetyCar';
import type { Standings } from './standings';
import type { TrackLayout } from './trackLayout';
import { FORMATION } from './tuning';

/**
 * 暖胎圈:按发车顺序绕一圈,左右晃着暖胎,回到自己的格子停下,然后才亮灯发车。
 *
 * 不计时、不算圈数、不罚。演完 `World` 把所有车重新摆上发车格、车况还原,所以跑没跑、
 * 跳没跳过,比赛的起点都逐位一样。
 */
export class FormationLap {
  /** 每辆车最多开多快,和车同序(0 是玩家)。 */
  readonly caps: number[];
  /** 每辆车瞄准的横向偏移(米,右手法向为正);NaN = 照走线开。 */
  readonly offsets: number[];
  /** 玩家离自己的格子还有多远(米)。 */
  toGrid = Infinity;
  private seconds = 0;
  private readonly targets: number[];
  private readonly laterals: number[];
  /** 每辆车跟着谁:发车顺序里的前一位,杆位是 −1。同一排两辆并排起步,看谁在前面会排错。 */
  private readonly queue: number[];

  /** `slots`:每辆车在第几格。 */
  constructor(
    layout: TrackLayout,
    slots: readonly number[],
  ) {
    this.caps = slots.map(() => 0);
    this.offsets = slots.map(() => Number.NaN);
    const places = slots.map((slot) => gridPlacement(slot, layout.spacing, layout.halfWidth));
    this.queue = slots.map((slot) => slots.indexOf(slot - 1));
    this.targets = places.map(({ back }) => layout.totalLength - back);
    this.laterals = places.map(({ lateral }) => lateral);
  }

  begin(): void {
    this.seconds = 0;
    this.toGrid = Infinity;
  }

  /** 返回这一圈有没有演完。 */
  update(dt: number, cars: readonly { readonly groundSpeed: number }[], standings: Standings): boolean {
    const F = FORMATION;
    this.seconds += dt;
    for (let i = 0; i < this.caps.length; i++) {
      const row = standings.rows[i];
      const car = cars[i];
      if (row === undefined || car === undefined) continue;
      const left = (this.targets[i] as number) - row.distance;
      let cap: number = F.pace;
      const before = this.queue[i] as number;
      const gap = (standings.rows[before]?.distance ?? Infinity) - row.distance;
      const parking = left < F.parkFrom;
      // 进格子的时候左右错开,前面那辆已经停下了,不能再跟着它停。
      if (!parking && before >= 0 && gap > -F.lost) cap = Math.min(cap, followSpeed(gap, cars[before]?.groundSpeed ?? 0, car.groundSpeed));
      cap = Math.min(cap, Math.sqrt(2 * F.brake * Math.max(0, left - F.stopShort)));
      this.caps[i] = cap;
      const weave = left > F.weaveUntil && car.groundSpeed > F.weaveSpeed && row.distance > F.weaveAfter;
      this.offsets[i] = parking ? (this.laterals[i] as number) : weave ? Math.sin((this.seconds / F.weavePeriod) * 2 * Math.PI + i * 0.9) * F.weave : Number.NaN;
    }
    this.toGrid = (this.targets[0] as number) - (standings.rows[0]?.distance ?? 0);
    const speed = cars[0]?.groundSpeed ?? 0;
    return (this.toGrid < F.inBox && speed < F.stopped) || this.toGrid < -F.overshoot || this.seconds > F.limit;
  }
}
