/**
 * 比赛录像:平时把全场的姿态录进磁带,赛后按时间取出每辆车该怎么摆。
 *
 * 只读车,不碰车:回放改的是画面上的模型,`Vehicle` 和物理原封不动,
 * 所以退出回放只要照真实状态重摆一遍,不用另存一份快照。
 */
import type { InputFrame } from '../core/input';
import { brakeGlow } from '../gfx/carEffects';
import type { DamageZones } from './condition';
import { PosePlayer, PoseTape, createPoseFrame, type PoseFrame, type PoseSource } from './replay';
import { REPLAY_TUNING } from './tuning';
import type { Vehicle } from './vehicle';

/** 一辆真车的取样视图。数组只建一次,取样前就地刷新。 */
class CarSource implements PoseSource {
  steer = 0;
  throttle = 0;
  brake = 0;
  readonly suspension = new Float64Array(4);
  readonly roll = new Float64Array(4);
  readonly spin = new Float64Array(4);
  readonly damage = new Float64Array(REPLAY_TUNING.damageZones);

  constructor(
    private readonly car: Vehicle,
    private readonly input: Readonly<InputFrame>,
  ) {}

  get position(): Vehicle['position'] {
    return this.car.position;
  }

  get orientation(): Vehicle['orientation'] {
    return this.car.orientation;
  }

  refresh(): void {
    const { car, damage } = this;
    this.steer = car.steerAngle;
    // 踩着刹车记成 -1,回放靠它亮刹车灯:两个踏板不会同时有用,不必多占一格。
    this.throttle = car.braking ? -1 : this.input.throttle;
    // 这一格是刹车盘烧得多红。
    this.brake = brakeGlow(car);
    const wheels = car.wheelViews;
    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      if (wheel === undefined) continue;
      this.suspension[i] = wheel.length;
      this.roll[i] = wheel.rollAngle;
      this.spin[i] = wheel.spin;
    }
    const { zones } = car.condition;
    damage[0] = zones.front;
    damage[1] = zones.rear;
    damage[2] = zones.left;
    damage[3] = zones.right;
    damage[4] = zones.roof;
  }
}

export class RaceReplay {
  readonly tape: PoseTape;
  /** 现在这一刻每辆车的样子,与 `World.cars` 同序。 */
  readonly frames: readonly PoseFrame[];
  /** 与 `frames` 同序,给钣金用。 */
  readonly zones: readonly Required<DamageZones>[];
  private readonly player: PosePlayer;
  private readonly sources: readonly CarSource[];
  private after = 0;

  constructor(cars: readonly Vehicle[], inputs: readonly Readonly<InputFrame>[]) {
    this.tape = new PoseTape(cars.length);
    this.player = new PosePlayer(this.tape);
    this.sources = cars.map((car, i) => new CarSource(car, inputs[i] as InputFrame));
    this.frames = cars.map(createPoseFrame);
    this.zones = cars.map(() => ({ front: 0, rear: 0, left: 0, right: 0, roof: 0 }));
  }

  /** 比赛用时在完赛那一刻就停了,冲线之后滑行的那几秒由 `finished` 接着数。 */
  record(elapsed: number, finished: boolean, dt: number): void {
    this.after = finished ? this.after + dt : 0;
    for (const source of this.sources) source.refresh();
    this.tape.offer(elapsed + this.after, this.sources);
  }

  clear(): void {
    this.after = 0;
    this.tape.clear();
  }

  pose(time: number): void {
    for (let i = 0; i < this.frames.length; i++) {
      const frame = this.frames[i] as PoseFrame;
      const zones = this.zones[i] as Required<DamageZones>;
      this.player.sample(time, i, frame);
      zones.front = frame.damage[0] ?? 0;
      zones.rear = frame.damage[1] ?? 0;
      zones.left = frame.damage[2] ?? 0;
      zones.right = frame.damage[3] ?? 0;
      zones.roof = frame.damage[4] ?? 0;
    }
  }

  /** 单独看一辆车在另一个时刻的样子,不动 `frames`。 */
  peek(time: number, car: number, out: PoseFrame): void {
    this.player.sample(time, car, out);
  }
}
