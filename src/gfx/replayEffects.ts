import { Vector3 } from 'three';
import { createInputFrame, type InputFrame } from '../core/input';
import { clamp } from '../core/mathx';
import { createGroundHit, type GroundHit } from '../game/groundQuery';
import { createPoseFrame, type PoseFrame } from '../game/replay';
import { CAR, REPLAY_TUNING } from '../game/tuning';
import type { CarEffects, EffectCar } from './carEffects';

const STEP = 1 / 60;
const STILL = new Vector3();
const ahead = new Vector3();
const left = new Vector3();
const idle: InputFrame[] = [];

interface Wheel {
  readonly x: number;
  readonly z: number;
  readonly contact: Vector3;
  grounded: boolean;
  slide: number;
  dusty: number;
  packed: number;
  spin: number;
}

/** 从录像里猜出来的一辆车:烟雾要看的那几样。撞墙的火花录像里没有,一律当没撞。 */
class Ghost {
  readonly pose = createPoseFrame();
  readonly before = createPoseFrame();
  readonly velocity = new Vector3();
  readonly wheelViews: Wheel[];
  readonly gearbox = { gear: 1, rpm: 0 };
  readonly wallTangentSpeed = 0;
  readonly wallNormalSpeed = 0;
  readonly bumpSpeed = 0;
  readonly hullSlide = 0;
  readonly looseShare = 0;
  readonly wallFromLeft = 0;
  readonly wallFromForward = 0;
  readonly railGive = 0;
  readonly wallSoft = false;
  readonly clearance = 0;
  inPit = false;
  groundSpeed = 0;

  constructor() {
    const [base, track] = [CAR.wheelBase / 2, CAR.trackWidth / 2];
    // 和车上的次序一样:左前、右前、左后、右后。
    this.wheelViews = [[track, base], [-track, base], [track, -base], [-track, -base]].map(([x = 0, z = 0]) => ({ x, z, contact: new Vector3(), grounded: false, slide: 0, dusty: 0, packed: 0, spin: 0 }));
  }

  get position(): Vector3 {
    return this.pose.position;
  }

  get orientation(): PoseFrame['quaternion'] {
    return this.pose.quaternion;
  }

  /** `gap`:`before` 是多少秒之前的。 */
  follow(gap: number, ground: (x: number, z: number, hit: GroundHit) => void, hit: GroundHit): void {
    const { pose, before, velocity } = this;
    velocity.copy(pose.position).sub(before.position).divideScalar(gap);
    // 被拎回赛道的那一下不算在开。
    if (velocity.length() > REPLAY_TUNING.teleportSpeed) velocity.set(0, 0, 0);
    this.groundSpeed = Math.hypot(velocity.x, velocity.z);
    ahead.set(0, 0, 1).applyQuaternion(pose.quaternion);
    left.set(1, 0, 0).applyQuaternion(pose.quaternion);
    const facing = (q: PoseFrame): number => Math.atan2(2 * (q.quaternion.x * q.quaternion.z + q.quaternion.w * q.quaternion.y), 1 - 2 * (q.quaternion.x ** 2 + q.quaternion.y ** 2));
    const swung = facing(pose) - facing(before);
    const turning = (swung - 2 * Math.PI * Math.round(swung / (2 * Math.PI))) / gap;
    const along = velocity.dot(ahead);
    const across = velocity.dot(left);
    this.wheelViews.forEach((wheel, w) => {
      wheel.contact.copy(pose.position).addScaledVector(left, wheel.x).addScaledVector(ahead, wheel.z);
      ground(wheel.contact.x, wheel.contact.z, hit);
      const low = wheel.contact.y - (pose.suspension[w] ?? 0);
      wheel.contact.y = hit.height;
      wheel.grounded = low - hit.height < 0.12;
      wheel.spin = ((pose.roll[w] ?? 0) - (before.roll[w] ?? 0)) / gap;
      const steer = wheel.z > 0 ? pose.steer : 0;
      const [vx, vz] = [across + turning * wheel.z, along - turning * wheel.x];
      // 车轮自己的横向;纵向打滑看刹车和空转,录像 20 格一秒,轮子的圈数推不准,不算。
      wheel.slide = Math.abs(vx * Math.cos(steer) - vz * Math.sin(steer));
      wheel.dusty = Math.max(hit.loose, hit.packed);
      wheel.packed = hit.packed;
      if (w === 2) this.inPit = hit.inPit;
    });
  }
}

/**
 * 看录像时的水雾、尘土和轮胎烟。比赛里那一份停在冲线的时候,和录像对不上;这里照着录像里车怎么走
 * 重放一份。录像只有姿态,速度和打滑由相邻的姿态推出来。
 *
 * 顺着放就一步步接着算;跳了进度、换了机位,先从头把最近一秒多补出来,画面上不会有一辆没有水雾的车。
 */
export class ReplayEffects {
  private readonly ghosts: readonly Ghost[];
  private readonly hit = createGroundHit();
  private at = -Infinity;

  constructor(
    readonly effects: CarEffects,
    cars: number,
    private readonly peek: (time: number, car: number, out: PoseFrame) => void,
    private readonly ground: (x: number, z: number, hit: GroundHit) => void,
  ) {
    this.ghosts = Array.from({ length: cars }, () => new Ghost());
    while (idle.length < cars) idle.push(createInputFrame());
    effects.group.name = 'replay-effects';
  }

  show(time: number, eye: Vector3): void {
    const { catchUp, catchUpLimit } = REPLAY_TUNING;
    if (time < this.at || time - this.at > catchUpLimit) {
      this.effects.clear();
      this.at = Math.max(0, time - catchUp);
    }
    while (this.at + STEP <= time) {
      this.at += STEP;
      const gap = 1 / REPLAY_TUNING.sampleHz;
      this.ghosts.forEach((ghost, i) => {
        this.peek(this.at, i, ghost.pose);
        this.peek(this.at - gap, i, ghost.before);
        ghost.follow(gap, this.ground, this.hit);
      });
      this.effects.update(STEP, this.ghosts satisfies readonly EffectCar[], idle, eye);
    }
    this.effects.present(1 + clamp((time - this.at) / STEP, 0, 1), STEP, STILL);
  }
}

