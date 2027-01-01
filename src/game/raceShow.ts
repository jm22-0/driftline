import { type PerspectiveCamera, Vector3 } from 'three';
import { clamp, lerp } from '../core/mathx';
import { FINISH_SHOW, GRID_SHOW } from './tuning';

/*
 * 赛前扫发车格、赛后上领奖台的镜头。只算机位,不碰世界。
 *
 * 都在一个局部坐标里写:原点在参照物脚下,`forward` 是车头方向,`right` 是它的右手边。
 */
export type ShowKind = 'grid' | 'finish';

/** 一个参照物:在哪儿、朝哪儿。 */
export interface Anchor {
  readonly position: Vector3;
  readonly yaw: number;
}

const from = new Vector3();
const look = new Vector3();
const ahead3 = new Vector3();

/** 局部的 (前, 右, 上) → 世界。 */
function place(out: Vector3, anchor: Anchor, ahead: number, right: number, up: number): Vector3 {
  const s = Math.sin(anchor.yaw);
  const c = Math.cos(anchor.yaw);
  return out.set(
    anchor.position.x + s * ahead - c * right,
    anchor.position.y + up,
    anchor.position.z + c * ahead + s * right,
  );
}

const ease = (t: number): number => t * t * (3 - 2 * t);

function aim(camera: PerspectiveCamera, fov: number): void {
  camera.position.copy(from);
  camera.up.set(0, 1, 0);
  camera.lookAt(look);
  camera.fov = fov;
  camera.updateProjectionMatrix();
}

export interface GridScene {
  readonly pole: Anchor;
  /** 从杆位往后每一格退多少米、往右偏多少。 */
  readonly length: number;
  readonly player: Anchor;
  /** 演完要交还给谁。 */
  readonly goal: PerspectiveCamera;
}

/** 扫格还剩哪一段:0 = 沿格子拉,1 = 玩家的车,2 = 升起来落回车后。 */
export function gridShot(t: number): number {
  const [a, b] = GRID_SHOW.cuts;
  return t < a ? 0 : t < b ? 1 : 2;
}

/** 这一刻镜头里的主角是第几格(0 = 杆位),没有就是 −1。`slots` = 每格在杆位后面多远(米),`own` 是玩家那一格。 */
export function filming(t: number, slots: readonly number[], own = slots.length - 1): number {
  const shot = gridShot(t);
  if (shot === 1) return own;
  if (shot === 2) return -1;
  const end = (slots[slots.length - 1] ?? 0) - 4;
  const at = lerp(-GRID_SHOW.lead, end, ease(clamp(t / GRID_SHOW.cuts[0], 0, 1))) + 6.5;
  let best = 0;
  slots.forEach((back, i) => {
    if (Math.abs(back - at) < Math.abs((slots[best] ?? 0) - at)) best = i;
  });
  return best;
}

/** 扫发车格。`t` 是开演多少秒。 */
export function filmGrid(t: number, scene: GridScene, camera: PerspectiveCamera): void {
  const G = GRID_SHOW;
  const [a, b, end] = G.cuts;
  if (t < a) {
    const u = ease(clamp(t / a, 0, 1));
    const back = lerp(-G.lead, scene.length - 4, u);
    place(from, scene.pole, -back, G.aside, G.low + 0.25 * u);
    place(look, scene.pole, -back - 6.5, -0.4, 0.45);
    aim(camera, G.fov);
  } else if (t < b) {
    const u = ease((t - a) / (b - a));
    const angle = lerp(0.42, 1.25, u);
    place(from, scene.player, Math.cos(angle) * G.orbit, -Math.sin(angle) * G.orbit, lerp(0.75, 1.15, u));
    place(look, scene.player, 0.35, 0, 0.35);
    aim(camera, G.fov);
  } else {
    const u = ease(clamp((t - b) / (end - b), 0, 1));
    const { goal } = scene;
    goal.updateMatrixWorld();
    place(from, scene.player, lerp(-24, -7, u), lerp(-7, 0, u), lerp(8.5, 2.6, u));
    look.copy(goal.position).addScaledVector(goal.getWorldDirection(ahead3), 14);
    aim(camera, lerp(G.fov + 6, goal.fov, u));
    // 后半段收到跟车机位上,演完那一帧和它重合,接着就能开。
    const hand = ease(clamp((u - 0.35) / 0.65, 0, 1));
    camera.position.lerp(goal.position, hand);
    camera.quaternion.slerp(goal.quaternion, hand);
  }
  camera.updateMatrixWorld();
}

/** 赛后:先从低处慢慢升起来,之后绕着前三名的车左右缓缓摆。`stage` 朝向 = 车头那一侧。 */
export function filmFinish(t: number, stage: Anchor, camera: PerspectiveCamera): void {
  const P = FINISH_SHOW;
  const rise = ease(clamp(t / P.rise, 0, 1));
  const sway = Math.sin(Math.max(0, t - P.rise) * P.swaySpeed) * P.sway;
  const angle = lerp(-0.5, 0.16, rise) + sway * rise;
  const distance = lerp(P.far - 2.2, P.far, rise);
  place(from, stage, Math.cos(angle) * distance, Math.sin(angle) * distance, lerp(1.1, P.high, rise));
  // 成绩单占左边,车往右让一点。
  place(look, stage, 1.6, lerp(0, P.shift, rise), lerp(0.9, 0.7, rise));
  aim(camera, P.fov);
  camera.updateMatrixWorld();
}
