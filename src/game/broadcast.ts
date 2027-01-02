/**
 * 回放的镜头单:像转播那样一种接一种地切(2027-01 人类:「回放模式运镜怎么只有一种」)。
 *
 * 路边机位占一半以上,高低和景别各不相同;车上、跟拍车、直升机插在中间。
 * 每个镜头只看「录像时间」和车的姿势算出来,不攒状态:往回跳、暂停、慢放都不会抖。
 */
import { Vector3 } from 'three';
import type { PoseFrame } from './replay';
import { BROADCAST as B } from './tuning';
import type { TvDirector, TvShot } from './tvCameras';

export type ShotKind = 'trackside' | 'low' | 'tower' | 'bumper' | 'roof' | 'rear' | 'lead' | 'side' | 'heli';
export type CameraMode = 'tv' | 'chase' | 'roof' | 'bumper' | 'side' | 'heli';

export const CAMERA_MODES: readonly CameraMode[] = ['tv', 'chase', 'roof', 'bumper', 'side', 'heli'];
export const MODE_NAMES: Record<CameraMode, string> = {
  tv: 'TV',
  chase: 'Chase',
  roof: 'Onboard',
  bumper: 'Bumper',
  side: 'Tracking',
  heli: 'Helicopter',
};

/** 固定的一串,不随机:两个车上镜头不挨着,直升机之后回到路边。 */
export const RUNDOWN: readonly ShotKind[] = ['trackside', 'low', 'bumper', 'tower', 'trackside', 'lead', 'low', 'heli', 'trackside', 'rear', 'tower', 'low', 'side', 'trackside', 'roof'];

const TRACKSIDE: Partial<Record<ShotKind, { readonly height: number; readonly frame: number }>> = {
  trackside: B.trackside,
  low: B.low,
  tower: B.tower,
};

const UP = new Vector3(0, 1, 0);
const offset = new Vector3();
const forward = new Vector3();
const right = new Vector3();

/** 镜头跟着车的那几种要用的东西。`heading` 是车身稍早一点的朝向(水平),镜头不会一抖一抖地跟着车头甩。 */
export interface Subject {
  readonly car: PoseFrame;
  readonly heading: Vector3;
}

/** 摄像师的手:长焦下也稳得住,只有一点点浮动。按录像时间算,暂停时不动。 */
export function handheld(time: number, amount: number, target: Vector3): void {
  target.x += amount * (Math.sin(time * 1.7) * 0.6 + Math.sin(time * 3.9 + 1.3) * 0.4);
  target.y += amount * 0.7 * (Math.sin(time * 2.3 + 0.7) * 0.6 + Math.sin(time * 5.1) * 0.4);
}

/** 和车连着的镜头。路边的那三种归 `TvDirector`。 */
export function rideAlong(kind: ShotKind | CameraMode, time: number, { car, heading }: Subject, shot: TvShot): void {
  const at = B.ride[kind as keyof typeof B.ride];
  if (at !== undefined) {
    // 拧在车身上:车身怎么颠怎么歪,画面跟着。
    shot.position.copy(offset.set(at.x, at.y, at.z).applyQuaternion(car.quaternion)).add(car.position);
    shot.target.copy(offset.set(at.x * 0.3, at.y - at.drop, at.z + at.look).applyQuaternion(car.quaternion)).add(car.position);
    shot.fov = at.fov;
    return;
  }
  if (kind === 'heli') {
    const { radius, height, turn, frame } = B.heli;
    const angle = time * turn;
    shot.position.set(car.position.x + Math.cos(angle) * radius, car.position.y + height, car.position.z + Math.sin(angle) * radius);
    // 车不在正中,前面留出路。
    shot.target.copy(car.position).addScaledVector(heading, Math.min(B.heli.lead, car.speed * 0.2));
    shot.fov = (Math.atan(frame / 2 / shot.position.distanceTo(shot.target)) * 360) / Math.PI;
    handheld(time, B.heli.sway, shot.target);
    return;
  }
  const track = kind === 'lead' ? B.lead : B.side;
  right.crossVectors(heading, UP);
  // 跟拍车一会儿追上一点、一会儿落后一点。
  const drift = Math.sin(time * 0.45) * track.drift;
  shot.position.copy(car.position).addScaledVector(heading, track.z + drift).addScaledVector(right, track.x);
  shot.position.y += track.y;
  shot.target.copy(car.position).addScaledVector(heading, track.look);
  shot.target.y += 0.1;
  shot.fov = track.fov;
  handheld(time, track.sway, shot.target);
}

export class Broadcast {
  private index = -1;
  private nextCut = 0;
  /** 换了几次镜头。变了就是切过。 */
  cuts = 0;

  constructor(private readonly director: TvDirector) {}

  get kind(): ShotKind {
    return RUNDOWN[Math.max(0, this.index) % RUNDOWN.length] as ShotKind;
  }

  /** 跳转、换车:从这一刻该轮到的那一个接着切。 */
  reset(): void {
    this.index = -1;
    this.director.reset();
  }

  /** `crowded` = 旁边有车,跟拍车开不进去。 */
  update(time: number, subject: Subject, ahead: Vector3, crowded: boolean, shot: TvShot): void {
    if (this.index < 0) {
      this.index = Math.floor(time / B.seconds.trackside) % RUNDOWN.length;
      this.begin(time, crowded);
    } else if (time >= this.nextCut) {
      this.index = (this.index + 1) % RUNDOWN.length;
      this.begin(time, crowded);
    }
    const style = TRACKSIDE[this.kind];
    if (style === undefined) {
      rideAlong(this.kind, time, subject, shot);
      return;
    }
    const before = this.director.spot;
    this.director.update(time, subject.car.position, shot, ahead, style);
    if (this.director.spot !== before) this.cuts++;
    handheld(time, shot.position.distanceTo(shot.target) * B.handheld, shot.target);
  }

  private begin(time: number, crowded: boolean): void {
    while (crowded && (this.kind === 'lead' || this.kind === 'side')) this.index = (this.index + 1) % RUNDOWN.length;
    this.cuts++;
    this.director.reset();
    const mounted = TRACKSIDE[this.kind] === undefined;
    this.nextCut = time + (mounted ? B.seconds.mounted : B.seconds.trackside);
  }
}

/** 前后左右这么近有别的车。 */
export function crowdedBy(frames: readonly PoseFrame[], car: number): boolean {
  const own = frames[car];
  return own !== undefined && frames.some((other, i) => i !== car && other.position.distanceToSquared(own.position) < B.crowd * B.crowd);
}

/** 车身稍早一点的水平朝向。 */
export function headingOf(pose: PoseFrame, out: Vector3): Vector3 {
  forward.set(0, 0, 1).applyQuaternion(pose.quaternion).setY(0);
  if (forward.lengthSq() < 1e-4) forward.set(0, 0, 1);
  return out.copy(forward.normalize());
}
