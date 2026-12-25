/**
 * 回放用的电视转播机位:沿赛道摆一圈固定机位,按时间和车的位置切换,镜头一直对着车。
 *
 * ## 为什么机位由调用方给
 *
 * 机位点应该从赛道采样点里挑出来(路边、弯外侧),这里不假设赛道形状。
 * 这个模块只管「选哪个机位、镜头怎么对准、离地多高」,都是纯数学,可以单测。
 */
import { clamp, lerp } from '../core/mathx';
import type { Vector3 } from 'three';
import { REPLAY_TUNING } from './tuning';

/** 一个固定机位:站在地面上的一点。高度由导演算出,不由调用方给。 */
export interface TvSpot {
  readonly x: number;
  readonly z: number;
}

/** 当前镜头的输出,由调用方持有、每帧复用。 */
export interface TvShot {
  readonly position: Vector3;
  readonly target: Vector3;
  fov: number;
}

export type GroundHeight = (x: number, z: number) => number;

export class TvDirector {
  private current = -1;
  private nextCut = 0;

  constructor(
    private readonly spots: readonly TvSpot[],
    private readonly ground: GroundHeight,
  ) {}

  /** 当前机位的序号,−1 = 还没选过。给界面显示用。 */
  get spot(): number {
    return this.current;
  }

  /**
   * 每 `cutSeconds` 切一次,或者车已经离当前机位太远(看不清了)就立刻切。
   * 切的时候挑离车最近的机位,但不挑刚用过的那个,免得镜头老是钉在同一处。
   */
  update(time: number, car: Vector3, shot: TvShot): void {
    if (this.spots.length === 0) {
      shot.position.set(car.x, car.y + REPLAY_TUNING.tvHeight, car.z);
      shot.target.copy(car);
      shot.fov = REPLAY_TUNING.tvFovWide;
      return;
    }
    const stale = this.current < 0 || (this.spots[this.current] !== undefined && distance2d(this.spots[this.current] as TvSpot, car) > REPLAY_TUNING.tvRange);
    if (stale || time >= this.nextCut) {
      this.current = this.nearest(car, this.current);
      this.nextCut = time + REPLAY_TUNING.cutSeconds;
    }

    const spot = this.spots[this.current] as TvSpot;
    const floor = this.ground(spot.x, spot.z);
    // 机位高度是离地的高度,不是海拔;再兜一层保证不会落到路面以下。
    const y = Math.max(floor + REPLAY_TUNING.tvHeight, floor + REPLAY_TUNING.tvClearance);
    shot.position.set(spot.x, y, spot.z);
    shot.target.set(car.x, car.y + 1, car.z);

    // 离得远就收窄视场角(长焦),离得近放宽,车始终占得住画面。
    const far = clamp((distance2d(spot, car) - REPLAY_TUNING.tvZoomStep) / (REPLAY_TUNING.tvRange - REPLAY_TUNING.tvZoomStep), 0, 1);
    shot.fov = lerp(REPLAY_TUNING.tvFovWide, REPLAY_TUNING.tvFovTight, far);
  }

  private nearest(car: Vector3, avoid: number): number {
    let best = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < this.spots.length; i++) {
      if (i === avoid && this.spots.length > 1) continue;
      const d = distance2d(this.spots[i] as TvSpot, car);
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    }
    return best;
  }
}

function distance2d(spot: TvSpot, car: { readonly x: number; readonly z: number }): number {
  return Math.hypot(spot.x - car.x, spot.z - car.z);
}
