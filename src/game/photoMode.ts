/**
 * 拍照模式:暂停之后脱离车,自由取景,按一下存成 PNG。
 *
 * ## 为什么相机要夹在地面和墙外
 *
 * 自由相机没有物理,可以一下子钻进路面或者穿墙,拍出来的全是黑的或者切开的。
 * 所以每一步都把位置夹回「离地至少一截」且「不在墙里」,墙里就退回上一个合法位置。
 */
import { Vector3 } from 'three';
import { clamp } from '../core/mathx';
import { REPLAY_TUNING } from './tuning';

/** 一帧的取景输入。按键读进来之后由 `readPhotoKeys` 填,`PhotoCamera.step` 消费。 */
export interface PhotoInput {
  orbitYaw: number;
  orbitPitch: number;
  panForward: number;
  panRight: number;
  panUp: number;
  /** 滚轮的档数,正数拉远。 */
  zoom: number;
  roll: number;
  fov: number;
}

export function createPhotoInput(): PhotoInput {
  return { orbitYaw: 0, orbitPitch: 0, panForward: 0, panRight: 0, panUp: 0, zoom: 0, roll: 0, fov: 0 };
}

/** 键位用 `KeyboardEvent.code`,和键盘布局无关。 */
export function readPhotoKeys(down: ReadonlySet<string>, out: PhotoInput): void {
  out.orbitYaw = axis(down, 'ArrowLeft', 'ArrowRight');
  out.orbitPitch = axis(down, 'ArrowDown', 'ArrowUp');
  out.panForward = axis(down, 'KeyS', 'KeyW');
  out.panRight = axis(down, 'KeyA', 'KeyD');
  out.panUp = axis(down, 'KeyF', 'KeyR');
  out.roll = axis(down, 'KeyQ', 'KeyE');
  out.fov = axis(down, 'KeyZ', 'KeyX');
}

function axis(down: ReadonlySet<string>, negative: string, positive: string): number {
  return (down.has(positive) ? 1 : 0) - (down.has(negative) ? 1 : 0);
}

export type GroundHeight = (x: number, z: number) => number;
export type Blocked = (x: number, y: number, z: number) => boolean;

/**
 * 把相机位置夹回合法区域:不低于地面加一截;在墙里就退回 `fallback`(上一个合法位置)。
 * 原地修改 `position`。
 */
export function clampPhotoCamera(position: Vector3, fallback: Vector3, ground: GroundHeight, blocked: Blocked): void {
  const floor = ground(position.x, position.z) + REPLAY_TUNING.photoClearance;
  if (position.y < floor) position.y = floor;
  if (blocked(position.x, position.y, position.z)) position.copy(fallback);
}

/** 自由相机。绕车旋转、平移目标点、拉近拉远、侧倾、改视场角。 */
export class PhotoCamera {
  readonly position = new Vector3();
  readonly target = new Vector3();
  /** 侧倾(弧度)。 */
  roll = 0;
  fov: number = REPLAY_TUNING.photoFovDefault;
  private yaw = 0;
  private pitch: number = REPLAY_TUNING.photoPitch;
  private distance: number = REPLAY_TUNING.photoDistanceDefault;
  private readonly lastValid = new Vector3();
  private readonly forward = new Vector3();
  private readonly right = new Vector3();

  constructor(
    private readonly ground: GroundHeight,
    private readonly blocked: Blocked,
  ) {}

  /** 鼠标拖拽:弧度增量,直接改机位,不经过按键的速度。 */
  orbitBy(yaw: number, pitch: number): void {
    this.turn(yaw, pitch);
    this.place();
  }

  /** 滚轮:正数拉远。 */
  zoomBy(steps: number): void {
    this.scaleBy(REPLAY_TUNING.photoZoomFactor ** steps);
  }

  /** 离车的距离乘上这么多。 */
  scaleBy(ratio: number): void {
    this.distance = clamp(this.distance * ratio, REPLAY_TUNING.photoDistanceMin, REPLAY_TUNING.photoDistanceMax);
    this.place();
  }

  /** 进入拍照模式时调用:对准车,从当前朝向开始绕。 */
  attach(car: Vector3, yaw: number): void {
    this.target.copy(car);
    this.yaw = yaw;
    // 车尾可能正顶着墙,一上来的机位就在墙里。先给一个站得住的:车身上方,比墙高。
    this.lastValid.set(car.x + Math.sin(yaw), car.y + REPLAY_TUNING.photoWallHeight, car.z + Math.cos(yaw));
    this.place();
  }

  private turn(yaw: number, pitch: number): void {
    this.yaw += yaw;
    this.pitch = clamp(this.pitch + pitch, REPLAY_TUNING.photoPitchMin, REPLAY_TUNING.photoPitchMax);
  }

  step(input: PhotoInput, dt: number): void {
    this.turn(input.orbitYaw * REPLAY_TUNING.photoOrbitSpeed * dt, input.orbitPitch * REPLAY_TUNING.photoOrbitSpeed * dt);
    if (input.zoom !== 0) this.zoomBy(input.zoom);

    // 平移按相机朝向走:前后是水平朝向,左右垂直于它,上下只动竖直方向。
    this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const speed = REPLAY_TUNING.photoPanSpeed * dt;
    const before = this.ground(this.target.x, this.target.z);
    this.target.addScaledVector(this.forward, input.panForward * speed);
    this.target.addScaledVector(this.right, input.panRight * speed);
    // 平着推会一头扎进上坡里:看的那一点跟着地面起伏。
    this.target.y += input.panUp * speed + this.ground(this.target.x, this.target.z) - before;

    this.roll = clamp(this.roll + input.roll * REPLAY_TUNING.photoRollSpeed * dt, -REPLAY_TUNING.photoRollLimit, REPLAY_TUNING.photoRollLimit);
    this.fov = clamp(this.fov + input.fov * REPLAY_TUNING.photoFovSpeed * dt, REPLAY_TUNING.photoFovMin, REPLAY_TUNING.photoFovMax);

    this.place();
  }

  /** 由球面坐标算出机位,再夹回合法区域。 */
  private place(): void {
    const cp = Math.cos(this.pitch);
    this.position.set(
      this.target.x + Math.sin(this.yaw) * cp * this.distance,
      this.target.y + Math.sin(this.pitch) * this.distance,
      this.target.z + Math.cos(this.yaw) * cp * this.distance,
    );
    clampPhotoCamera(this.position, this.lastValid, this.ground, this.blocked);
    if (!this.blocked(this.position.x, this.position.y, this.position.z)) this.lastValid.copy(this.position);
  }
}

/**
 * 把当前画布存成 PNG。需要在一帧渲染完之后调用(否则画布是空的)。
 * 文件名只带时间戳,不带任何个人信息。
 */
export function savePhoto(canvas: HTMLCanvasElement, now: number = Date.now()): void {
  canvas.toBlob((blob) => {
    if (blob === null) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `driftline-${now}.png`;
    link.click();
    // 浏览器是过一会儿才来读这个地址的,当场收回会存成空文件。
    window.setTimeout(() => URL.revokeObjectURL(url), 40_000);
  }, 'image/png');
}
