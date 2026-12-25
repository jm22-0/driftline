/**
 * 比赛回放:把每辆车的姿态按固定频率记进预先分配好的 Float32Array,事后插值播放。
 *
 * ## 为什么只记姿态,不记物理状态
 *
 * 回放是看片,不是重算。物理跑一遍得到的结果和原局只有在逐位复现时才一样,而且
 * 回放时还得把整台物理停掉,否则一拖进度条车就飞了。姿态 + 几个给画面用的数
 * 就够摆出车的样子,所以回放期间物理一步都不走。
 *
 * ## 为什么用 Float32
 *
 * 位置精度 1e-4 m 量级,对看片够用;内存省一半。物理状态不经过这里,不影响确定性。
 */
import { Quaternion, Vector3 } from 'three';
import { clamp, lerp } from '../core/mathx';
import { REPLAY_TUNING } from './tuning';

/** 车身局部的四个悬挂长度。 */
const SUSPENSION_WHEELS = 4;

/** 每辆车每帧写入的字段数:位置 3、四元数 4、转向/油门/刹车 3、悬挂 4、损伤若干。 */
export const POSE_FIELDS = 3 + 4 + 3 + SUSPENSION_WHEELS + REPLAY_TUNING.damageZones;

/** 录像取样用的只读视图。`Vehicle` 直接满足它,调用方不用拷贝。 */
export interface PoseSource {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly orientation: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  readonly steer: number;
  readonly throttle: number;
  readonly brake: number;
  readonly suspension: ArrayLike<number>;
  readonly damage: ArrayLike<number>;
}

/** 一帧插值之后的结果。由调用方持有、反复复用,播放时不分配。 */
export interface PoseFrame {
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  steer: number;
  throttle: number;
  brake: number;
  readonly suspension: Float64Array;
  readonly damage: Float64Array;
}

export function createPoseFrame(): PoseFrame {
  return {
    position: new Vector3(),
    quaternion: new Quaternion(),
    steer: 0,
    throttle: 0,
    brake: 0,
    suspension: new Float64Array(SUSPENSION_WHEELS),
    damage: new Float64Array(REPLAY_TUNING.damageZones),
  };
}

/**
 * 有界的姿态缓冲。满了就停录,返回 `false`;不会增长,也不会覆盖开头。
 */
export class PoseTape {
  readonly frames: number;
  readonly data: Float32Array;
  private written = 0;

  constructor(
    readonly cars: number,
    readonly hz: number = REPLAY_TUNING.sampleHz,
    seconds: number = REPLAY_TUNING.maxSeconds,
  ) {
    // 多留一帧:第 0 帧在时刻 0,最后一帧要覆盖到 `seconds`。
    this.frames = Math.ceil(seconds * hz) + 1;
    this.data = new Float32Array(this.frames * cars * POSE_FIELDS);
  }

  get length(): number {
    return this.written;
  }

  /** 录到的时长(秒)。只有一帧时为 0。 */
  get duration(): number {
    return Math.max(0, this.written - 1) / this.hz;
  }

  get full(): boolean {
    return this.written >= this.frames;
  }

  /**
   * 按仿真时间取样:第 k 帧对应时刻 k / hz。时间没到下一个取样点就什么都不做,
   * 所以每个物理步都可以调用,不会多记。
   */
  offer(elapsed: number, sources: readonly PoseSource[]): boolean {
    if (this.full) return false;
    if (elapsed + 1e-9 < this.written / this.hz) return false;
    const base = this.written * this.cars * POSE_FIELDS;
    for (let i = 0; i < this.cars; i++) {
      this.write(base + i * POSE_FIELDS, sources[i] as PoseSource);
    }
    this.written++;
    return true;
  }

  private write(at: number, source: PoseSource): void {
    const d = this.data;
    const p = source.position;
    const q = source.orientation;
    d[at] = p.x;
    d[at + 1] = p.y;
    d[at + 2] = p.z;
    d[at + 3] = q.x;
    d[at + 4] = q.y;
    d[at + 5] = q.z;
    d[at + 6] = q.w;
    d[at + 7] = source.steer;
    d[at + 8] = source.throttle;
    d[at + 9] = source.brake;
    for (let k = 0; k < SUSPENSION_WHEELS; k++) d[at + 10 + k] = source.suspension[k] ?? 0;
    for (let k = 0; k < REPLAY_TUNING.damageZones; k++) d[at + 14 + k] = source.damage[k] ?? 0;
  }
}

/**
 * 从磁带里按时间插值取出一辆车的姿态。位置线性插值,朝向球面插值。
 * 只读磁带,不碰任何物理对象。
 */
export class PosePlayer {
  private readonly scratch = new Quaternion();

  constructor(private readonly tape: PoseTape) {}

  sample(time: number, car: number, out: PoseFrame): void {
    const tape = this.tape;
    const last = Math.max(0, tape.length - 1);
    const f = Math.min(Math.max(time * tape.hz, 0), last);
    const i = Math.floor(f);
    const a = f - i;
    const j = Math.min(i + 1, last);
    const ia = (i * tape.cars + car) * POSE_FIELDS;
    const ib = (j * tape.cars + car) * POSE_FIELDS;
    const d = tape.data;

    out.position.set(lerp(d[ia] ?? 0, d[ib] ?? 0, a), lerp(d[ia + 1] ?? 0, d[ib + 1] ?? 0, a), lerp(d[ia + 2] ?? 0, d[ib + 2] ?? 0, a));
    out.quaternion.set(d[ia + 3] ?? 0, d[ia + 4] ?? 0, d[ia + 5] ?? 0, d[ia + 6] ?? 0);
    this.scratch.set(d[ib + 3] ?? 0, d[ib + 4] ?? 0, d[ib + 5] ?? 0, d[ib + 6] ?? 0);
    out.quaternion.slerp(this.scratch, a);
    out.steer = lerp(d[ia + 7] ?? 0, d[ib + 7] ?? 0, a);
    out.throttle = lerp(d[ia + 8] ?? 0, d[ib + 8] ?? 0, a);
    out.brake = lerp(d[ia + 9] ?? 0, d[ib + 9] ?? 0, a);
    for (let k = 0; k < SUSPENSION_WHEELS; k++) out.suspension[k] = lerp(d[ia + 10 + k] ?? 0, d[ib + 10 + k] ?? 0, a);
    for (let k = 0; k < REPLAY_TUNING.damageZones; k++) out.damage[k] = lerp(d[ia + 14 + k] ?? 0, d[ib + 14 + k] ?? 0, a);
  }
}

/**
 * 回放时钟:播放、暂停、倍速、跳转。只管时间轴,不知道画面。
 */
export class ReplayClock {
  time = 0;
  paused = false;
  car = 0;
  private speedIndex = REPLAY_TUNING.speeds.indexOf(1);

  constructor(
    readonly duration: number,
    readonly cars: number,
  ) {}

  get speed(): number {
    return REPLAY_TUNING.speeds[this.speedIndex] ?? 1;
  }

  get ended(): boolean {
    return this.time >= this.duration;
  }

  /** 真实时间 `realSeconds` 过去后,回放时间走多少。暂停时不走。 */
  advance(realSeconds: number): void {
    if (this.paused) return;
    this.time = clamp(this.time + realSeconds * this.speed, 0, this.duration);
  }

  skip(seconds: number): void {
    this.time = clamp(this.time + seconds, 0, this.duration);
  }

  togglePause(): void {
    this.paused = !this.paused;
  }

  /** 在档位之间前后切换,到头就停在两端。 */
  cycleSpeed(direction: 1 | -1): void {
    const last = REPLAY_TUNING.speeds.length - 1;
    this.speedIndex = clamp(this.speedIndex + direction, 0, last);
  }

  nextCar(count: number): void {
    this.car = (this.car + 1) % Math.max(1, count);
  }
}
