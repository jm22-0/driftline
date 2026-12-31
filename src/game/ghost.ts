import type { StateTape } from '../core/stateTape';
import { type CarSpec, STOCK_SPEC } from './carSpec';
import { Mesh, Quaternion, Vector3 } from 'three';
import { type InputFrame, RecordedInput, createInputFrame } from '../core/input';
import type { Rng } from '../core/rng';
import { type Craft, createCraft } from '../gfx/craft';
import type { Palette } from '../gfx/palette';
import { normalize01 } from '../core/mathx';
import type { GroundQuery } from './groundQuery';
import { Physics } from './physics';
import { readTrace } from './lapTrace';
import { Race } from './race';
import { gridPose } from './startGrid';
import type { TrackLayout } from './trackLayout';
import { CAR, CRAFT, GHOST, RACE_FORMAT, REFERENCE_TOP_SPEED } from './tuning';
import { rollAt } from './wheelView';
import { Vehicle } from './vehicle';

/**
 * 幽灵回放(M4)。
 *
 * **新纪录存的是轨迹**(`lapTrace.ts`),照着走就行。下面说的「只存输入、靠重算」是以前存下来的
 * 老纪录和测试接口走的路:从静止、独自一辆车开出来的输入才对得上。
 *
 * **不存轨迹,只存输入。** 玩家最佳圈的 `InputRecorder` 输出原样喂给一辆
 * 独立的 `Vehicle`,靠同一个 seed、同一套物理重新算出整圈 —— 见
 * `core/input.ts` 的 `InputRecorder` 类注释。这样幽灵天然继承了玩家跑出
 * 那一圈时遇到的每一次出界/回正,不需要额外记录轨迹或事件。
 *
 * 幽灵自带一个内部 `Race`,**只用它的出界重置逻辑**,不暴露给外部、
 * 也从不 `setSeed()`(没有 seed 就不会去读/写 localStorage,见 `Race.reset`)——
 * 这不是「计时」,是「让幽灵在原本出界的地方也一样被拽回来」。
 *
 * **幽灵有自己独立的 `Physics` 世界,不能借用玩家那个。**
 * `Vehicle.update()` 内部会调用一次 `physics.step()`(见 vehicle.ts);
 * 如果幽灵和玩家共用同一个 Rapier `World`,`World.update()` 里玩家、幽灵
 * 各调一次 `vehicle.update()` 就等于同一个世界一帧内被推进了两步 —— 玩家
 * 自己的车会跟着遭殃,速度/位移全部翻倍。两套车身没有碰撞体,分开各开
 * 一个物理世界互不干扰,这也是 `Physics.createChassis()` 本来就没挂碰撞体
 * 的原因之一(见 physics.ts 类注释)。
 */
export class Ghost {
  /** 赛后领奖的时候收起来。 */
  hidden = false;
  readonly craft: Craft;

  private readonly physics: Physics;
  private readonly vehicle: Vehicle;
  private readonly race: Race;
  private readonly layout: TrackLayout;
  private readonly frame: InputFrame = createInputFrame();
  private readonly prevPosition = new Vector3();
  private readonly prevOrientation = new Quaternion();

  private recording: RecordedInput | null = null;
  /** 发车时是否暖过胎,每圈重开沿用。初值同 `Vehicle` 的默认胎温(窗口内)。 */
  private tyresWarm = true;
  private active = false;
  private trace: Float32Array | null = null;
  /** 轨迹放到第几步。 */
  private step = 0;
  private rolled = 0;

  constructor(field: GroundQuery, layout: TrackLayout, rng: Rng, palette: Palette, spec: CarSpec = STOCK_SPEC) {
    this.layout = layout;
    this.physics = new Physics();
    this.vehicle = new Vehicle(field, this.physics, undefined, spec);
    this.race = new Race(layout);

    this.craft = createCraft(rng.fork(), palette);
    applyGhostLook(this.craft, this.active);

    this.prevPosition.copy(this.vehicle.position);
    this.prevOrientation.copy(this.vehicle.orientation);
  }

  /** 是否已经有可回放的录制。没有录制时 `update`/`present` 都是空操作。 */
  get hasRecording(): boolean {
    return this.recording !== null || this.trace !== null;
  }

  /**
   * 装载一段录制(`InputRecorder.toRecording()` 的输出)。传 `null` 表示
   * 清空(比如换 seed 后旧的录制不再适用于新赛道)。
   */
  loadRecording(data: Int8Array | null): void {
    this.recording = data === null ? null : new RecordedInput(data);
    this.trace = null;
    this.active = this.recording !== null;
    this.craft.group.visible = this.active && !this.hidden;
  }

  /** 装载一圈轨迹(`LapTrace.toArray()`)。 */
  loadTrace(data: Float32Array): void {
    this.recording = null;
    this.trace = data;
    this.active = true;
    this.craft.group.visible = !this.hidden;
  }

  /**
   * 从玩家的发车位重新开始这一圈的回放。**由玩家的圈计时驱动**(玩家每次跨过
   * 起跑线,幽灵也重新起跑),这样两车在视觉上是「同时出发」的,而不是
   * 幽灵按自己的节奏无限循环。
   */
  restartLap(warmedTyres?: boolean): void {
    this.step = 0;
    this.rolled = 0;
    if (this.trace !== null) {
      readTrace(this.trace, 0, this.prevPosition, this.prevOrientation);
      return;
    }
    this.recording?.rewind();
    // `Vehicle.reset()` 不清车况。不清的话幽灵撞过一次,损伤一圈圈叠下去,
    // 带着跑偏和掉动力重放同一段输入,越跑越歪。
    this.vehicle.condition.reset();
    // 胎温每圈都从发车时的状态重来,和车况一样(不清的话胎温一圈圈叠,重放会歪)。
    // `warmedTyres` 只在发车时给;圈中途调用沿用发车时记下的。
    if (warmedTyres !== undefined) this.tyresWarm = warmedTyres;
    this.vehicle.tyres.startRace(this.tyresWarm);
    // 必须和 `World.spawnAtStart()` 摆玩家的位置逐位一致,录的输入才对得上。
    const start = gridPose(this.layout, RACE_FORMAT.rivalCount);
    this.vehicle.reset(start.x, start.z, start.yaw);
    this.race.reset();
    this.prevPosition.copy(this.vehicle.position);
    this.prevOrientation.copy(this.vehicle.orientation);
  }

  /** 把自己的状态交给倒带的磁带。 */
  recordOn(tape: StateTape): void {
    tape.add(this, ['craft', 'trace', 'physics', 'layout', 'body', 'field', 'chassisSpec', 'bestLapTime', 'bestSectorTimes', 'seed', 'rewound']);
  }

  /** 倒带要存的:哪一份录像、放到哪儿。 */
  get cursor(): number {
    return this.trace !== null ? this.step : (this.recording?.at ?? 0);
  }

  /** 倒带:自己的车已经由磁带摆好了,录像也退回去。 */
  resumeAt(cursor: number): void {
    if (this.trace !== null) {
      this.step = cursor;
      return;
    }
    this.recording?.seek(cursor);
    this.vehicle.resume();
  }

  update(dt: number): void {
    if (this.trace !== null) {
      this.step++;
      return;
    }
    if (!this.active || this.recording === null) {
      return;
    }
    this.prevPosition.copy(this.vehicle.position);
    this.prevOrientation.copy(this.vehicle.orientation);
    // 放完之后 RecordedInput 输出全零(见其类注释),幽灵会滑停在原地等
    // 玩家跑完这一圈触发下一次 restartLap() —— 不回绕,不需要特殊处理。
    this.recording.sample(this.frame);
    this.vehicle.update(this.frame, dt);
    this.race.update(this.vehicle, dt);
  }

  present(alpha: number): void {
    if (!this.active) {
      return;
    }
    if (this.trace !== null) {
      this.presentTrace(this.trace, alpha);
      return;
    }
    const position = shownPosition.lerpVectors(this.prevPosition, this.vehicle.position, alpha);
    const orientation = shownOrientation.copy(this.prevOrientation).slerp(this.vehicle.orientation, alpha);

    this.craft.group.position.copy(position);
    this.craft.group.quaternion.copy(orientation);
    this.craft.setThrust(
      this.frame.throttle * CRAFT.thrustThrottleWeight +
        normalize01(this.vehicle.groundSpeed, 0, REFERENCE_TOP_SPEED) * CRAFT.thrustSpeedWeight,
    );

    const wheels = this.vehicle.wheelViews;
    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      if (wheel === undefined) {
        continue;
      }
      this.craft.setWheel(i, wheel.length, wheel.steered ? this.vehicle.steerAngle : 0, rollAt(wheel, alpha));
    }
  }

  private presentTrace(trace: Float32Array, alpha: number): void {
    const { group } = this.craft;
    const steer = readTrace(trace, Math.max(0, this.step - 2 + alpha), shownPosition, shownOrientation);
    // 比玩家先跑完就退场,停在终点线后面反而像坏了。
    group.visible = steer !== null && !this.hidden;
    if (steer === null) return;
    const moved = group.position.distanceTo(shownPosition);
    // 换圈、倒带时位置是跳过去的,不算轮子滚过的路。
    if (moved < GHOST.traceJump) this.rolled += moved / CAR.wheelRadius;
    group.position.copy(shownPosition);
    group.quaternion.copy(shownOrientation);
    this.craft.setThrust(CRAFT.thrustSpeedWeight);
    const wheels = this.vehicle.wheelViews;
    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      if (wheel !== undefined) this.craft.setWheel(i, wheel.length, wheel.steered ? steer : 0, this.rolled);
    }
  }
}

/**
 * 幽灵是「半透明的自己」,不是新造型:复用玩家那套车壳/轮子材质,只调不
 * 透明度、关掉阴影(半透明物体投实心阴影看着像穿模)。
 *
 * **材质必须是这辆车独占的**,否则会把玩家和对手的车一起改成半透明。
 * `createCraft()` 每辆车现造材质,所以这里可以直接改。
 */
function applyGhostLook(craft: Craft, visible: boolean): void {
  craft.group.visible = visible;
  craft.group.traverse((child) => {
    if (child instanceof Mesh) {
      child.castShadow = false;
      child.receiveShadow = false;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        material.transparent = true;
        material.opacity = GHOST.opacity;
        material.depthWrite = false;
      }
    }
  });
}

const shownPosition = new Vector3();
const shownOrientation = new Quaternion();
