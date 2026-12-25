import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { clamp, damp, lerp, normalize01 } from '../core/mathx';
import { prefersReducedMotion } from '../core/reducedMotion';
import { CAMERA, COCKPIT, DAMAGE_LOOK, REFERENCE_TOP_SPEED } from './tuning';
import type { Vehicle } from './vehicle';

const X_AXIS = new Vector3(1, 0, 0);
const Y_AXIS = new Vector3(0, 1, 0);
const local = new Vector3();
const turn = new Quaternion();
/** 相机看的是自己的 −z,车头在 +z。 */
const FACING = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI);

/**
 * 第一人称相机:固定在驾驶员眼睛的位置,跟着车身走。
 *
 * 头会随加速度微微晃:过弯往外偏、刹车往前倾。幅度只有一两厘米 —— 完全焊死在车上时,
 * 座舱在画面里一动不动,像贴在屏幕上的一张框。开了「减少动态效果」就不晃。
 */
export class CockpitCamera {
  readonly camera: PerspectiveCamera;

  private readonly reducedMotion: boolean;
  private eyeY: number = COCKPIT.eyeHeight;
  private eyeZ: number = COCKPIT.eyeZ;
  private duck = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private sway = 0;
  private surge = 0;
  private prevSway = 0;
  private prevSurge = 0;
  private lastSpeed = 0;
  private fov: number = COCKPIT.fov;
  private prevFov: number = COCKPIT.fov;

  constructor(aspect = 16 / 9, reducedMotion = prefersReducedMotion()) {
    this.reducedMotion = reducedMotion;
    this.camera = new PerspectiveCamera(COCKPIT.fov, aspect, COCKPIT.near, 3000);
  }

  /** 换了车,座舱挪了多少眼睛就跟着挪多少。 */
  sitAt(shift: { readonly y: number; readonly z: number }): void {
    this.eyeY = COCKPIT.eyeHeight + shift.y;
    this.eyeZ = COCKPIT.eyeZ + shift.z;
  }

  /** 车顶压下来多少(0..1),人缩多少。 */
  crouch(roof: number): void {
    this.duck = DAMAGE_LOOK.eyeDuck * roof;
  }

  setLookAngles(yaw: number, pitch: number, dt: number): void {
    const k = 1 - Math.exp(-CAMERA.lookFollowLambda * dt);
    this.lookYaw += (clamp(yaw, -COCKPIT.lookYawLimit, COCKPIT.lookYawLimit) - this.lookYaw) * k;
    this.lookPitch += (clamp(pitch, COCKPIT.lookPitchMin, COCKPIT.lookPitchMax) - this.lookPitch) * k;
  }

  snapTo(vehicle: Vehicle): void {
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.sway = this.prevSway = 0;
    this.surge = this.prevSurge = 0;
    this.lastSpeed = vehicle.groundSpeed;
    this.fov = this.prevFov = COCKPIT.fov;
  }

  update(vehicle: Vehicle, dt: number): void {
    this.prevSway = this.sway;
    this.prevSurge = this.surge;
    this.prevFov = this.fov;
    const speed = vehicle.groundSpeed;
    const lateral = vehicle.yawRate * speed;
    const forward = (speed - this.lastSpeed) / dt;
    this.lastSpeed = speed;
    const limit = this.reducedMotion ? 0 : COCKPIT.headLimit;
    // 左转(横摆为正)头往右甩,也就是 −x。
    this.sway = damp(this.sway, clamp(-lateral * COCKPIT.headPerAccel, -limit, limit), COCKPIT.headLambda, dt);
    this.surge = damp(this.surge, clamp(-forward * COCKPIT.headPerAccel, -limit, limit), COCKPIT.headLambda, dt);
    const gain = this.reducedMotion ? 0 : COCKPIT.fovGain;
    this.fov = damp(this.fov, COCKPIT.fov + gain * normalize01(speed, 0, REFERENCE_TOP_SPEED), CAMERA.fovLambda, dt);
  }

  /** 位置和朝向用已经插过值的车身,和车壳严丝合缝。 */
  present(position: Vector3, orientation: Quaternion, alpha: number): void {
    local.set(
      COCKPIT.eyeX + lerp(this.prevSway, this.sway, alpha),
      this.eyeY - this.duck,
      this.eyeZ + lerp(this.prevSurge, this.surge, alpha),
    );
    this.camera.position.copy(local.applyQuaternion(orientation)).add(position);
    this.camera.quaternion.copy(orientation);
    this.camera.quaternion.multiply(turn.setFromAxisAngle(Y_AXIS, this.lookYaw)).multiply(FACING);
    this.camera.quaternion.multiply(turn.setFromAxisAngle(X_AXIS, -(COCKPIT.pitch + this.lookPitch)));
    const fov = lerp(this.prevFov, this.fov, alpha);
    if (fov !== this.camera.fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
