/**
 * 看录像的运行壳:自己的 rAF 循环、按键和机位。和拍照模式同一个路子 ——
 * 主循环停着,世界不步进,这里每帧只摆姿势、重画。
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { racerName } from './hudBoard';
import { element } from './hudDom';
import { createGroundHit } from './groundQuery';
import { ReplayClock, createPoseFrame, type PoseFrame } from './replay';
import type { TrackLayout } from './trackLayout';
import { REPLAY_TUNING } from './tuning';
import { TvDirector, type TvShot, type TvSpot } from './tvCameras';
import type { World } from './world';

const HINT = 'Space pause · 1/2/3 speed · ←/→ 5 s · Tab next car · C camera · Esc results';

export interface ReplayHooks {
  draw(): void;
  /** 镜头是切过去的:上一帧的画面不能再拿来叠。 */
  cut(): void;
  enter(): void;
  exit(): void;
}

/** 沿赛道摆一圈机位:站在缓冲区更宽的那一侧(多半是弯外),看得到车迎面开来。 */
export function placeTvSpots(track: TrackLayout, field: World['field']): TvSpot[] {
  const { samples, spacing, totalLength, halfWidth } = track;
  const { tvSpacing, tvOffset, tvWallGap, tvStartGap } = REPLAY_TUNING;
  const hit = createGroundHit();
  const spots: TvSpot[] = [];
  const count = Math.ceil((totalLength - 2 * tvStartGap) / tvSpacing);
  for (let i = 0; i <= count; i++) {
    const arc = tvStartGap + ((totalLength - 2 * tvStartGap) * i) / count;
    const s = samples[Math.round(arc / spacing) % samples.length];
    if (s === undefined) continue;
    field.sample(s.x, s.z, hit);
    const right = Math.abs(hit.wallRight + hit.wallLeft) < 1 ? i % 2 === 0 : hit.wallRight > -hit.wallLeft;
    const room = (right ? hit.wallRight : -hit.wallLeft) - tvWallGap;
    const side = Math.min(halfWidth + tvOffset, room) * (right ? 1 : -1);
    spots.push({ x: s.x - s.tangentZ * side, z: s.z + s.tangentX * side });
  }
  return spots;
}

export class ReplayView {
  readonly camera = new PerspectiveCamera(REPLAY_TUNING.chaseFov, 1, 0.1, 20000);
  private readonly hint = element('div', 'photo-hint replay-hint');
  private readonly state = element('span', 'replay-state');
  private readonly director: TvDirector | null;
  private readonly shot: TvShot = { position: new Vector3(), target: new Vector3(), fov: 50 };
  private readonly ahead = new Vector3();
  private readonly forward = new Vector3();
  private readonly behind: PoseFrame = createPoseFrame();
  private readonly probe = createGroundHit();
  private clock = new ReplayClock(0, 1);
  private tv = true;
  private jumped = true;
  private frame = 0;
  private last = 0;
  private shownState = '';
  private on = false;

  constructor(
    private readonly parent: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly world: World,
    private readonly hooks: ReplayHooks,
  ) {
    const { track } = world;
    this.director = track === null ? null : new TvDirector(placeTvSpots(track, world.field), (x, z) => this.floor(x, z));
    this.hint.hidden = true;
    this.hint.append(this.state, element('span', '', HINT));
    parent.append(this.hint);
  }

  get active(): boolean {
    return this.on;
  }

  /** 没录到东西就不进。 */
  enter(): boolean {
    const { replay } = this.world;
    if (this.on || replay === null || replay.tape.length < 2) return false;
    this.on = true;
    this.clock = new ReplayClock(replay.tape.duration, replay.tape.cars);
    this.tv = this.director !== null;
    this.jumped = true;
    this.hint.hidden = false;
    this.parent.classList.add('is-replay');
    this.hooks.enter();
    this.world.beginReplay(this.camera);
    window.addEventListener('keydown', this.onKeyDown);
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
    return true;
  }

  exit(): void {
    if (!this.on) return;
    this.on = false;
    cancelAnimationFrame(this.frame);
    window.removeEventListener('keydown', this.onKeyDown);
    this.hint.hidden = true;
    this.parent.classList.remove('is-replay');
    this.world.endReplay();
    this.hooks.cut();
    this.hooks.exit();
  }

  private readonly tick = (now: number): void => {
    if (!this.on) return;
    this.clock.advance(Math.min((now - this.last) / 1000, 0.1));
    this.last = now;
    this.show();
    this.frame = requestAnimationFrame(this.tick);
  };

  private show(): void {
    const { world, clock, camera } = this;
    const { replay } = world;
    if (replay === null) return;
    replay.pose(clock.time);
    const car = replay.frames[clock.car] as PoseFrame;
    if (this.tv && this.director !== null) this.film(this.director, car);
    else this.follow(car);
    camera.aspect = this.canvas.width / Math.max(1, this.canvas.height);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    world.presentReplay(clock.time, clock.car);
    // 要赶在摆好车之后:重置时会把每辆车现在的位置记成上一帧的。
    if (this.jumped) this.hooks.cut();
    this.jumped = false;
    this.hooks.draw();
    this.tell();
  }

  private film(director: TvDirector, car: PoseFrame): void {
    const { shot, ahead, forward } = this;
    if (this.jumped) director.reset();
    const before = director.spot;
    forward.set(0, 0, 1).applyQuaternion(car.quaternion);
    ahead.copy(car.position).addScaledVector(forward, Math.min(REPLAY_TUNING.tvLeadMax, car.speed * REPLAY_TUNING.tvLeadSeconds));
    director.update(this.clock.time, car.position, shot, ahead);
    if (director.spot !== before) this.jumped = true;
    this.camera.position.copy(shot.position);
    this.camera.fov = shot.fov;
    this.camera.lookAt(shot.target);
  }

  /** 镜头朝向取车身稍早一点的朝向:过弯时车先转,镜头跟上,而且往回跳也不用收拾状态。 */
  private follow(car: PoseFrame): void {
    const { camera, forward, shot, behind } = this;
    this.world.replay?.peek(Math.max(0, this.clock.time - REPLAY_TUNING.chaseLag), this.clock.car, behind);
    forward.set(0, 0, 1).applyQuaternion(behind.quaternion).setY(0);
    if (forward.lengthSq() < 1e-4) forward.set(0, 0, 1);
    forward.normalize();
    camera.position.copy(car.position).addScaledVector(forward, -REPLAY_TUNING.chaseBack);
    camera.position.y += REPLAY_TUNING.chaseUp;
    camera.position.y = Math.max(camera.position.y, this.floor(camera.position.x, camera.position.z) + REPLAY_TUNING.chaseClearance);
    shot.target.copy(car.position).addScaledVector(forward, REPLAY_TUNING.chaseLook);
    shot.target.y += 0.6;
    camera.fov = REPLAY_TUNING.chaseFov;
    camera.lookAt(shot.target);
  }

  private floor(x: number, z: number): number {
    this.world.field.sample(x, z, this.probe);
    return this.probe.height;
  }

  private tell(): void {
    const { clock } = this;
    const who = racerName(clock.car === 0 ? 'player' : `rival${clock.car - 1}`);
    const seconds = Math.floor(clock.time);
    const text = `${who} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · ${clock.paused ? 'Paused' : `${clock.speed}×`}`;
    if (text === this.shownState) return;
    this.shownState = text;
    this.state.textContent = text;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const { clock } = this;
    const speed = ['Digit1', 'Digit2', 'Digit3'].indexOf(event.code);
    if (speed >= 0) clock.setSpeed(speed);
    else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
      clock.skip(event.code === 'ArrowLeft' ? -REPLAY_TUNING.skipSeconds : REPLAY_TUNING.skipSeconds);
      this.jumped = true;
    } else if (event.code === 'Space' || event.code === 'Tab' || event.code === 'KeyC' || event.code === 'Escape') {
      event.preventDefault();
      if (event.repeat) return;
      if (event.code === 'Escape') this.exit();
      else if (event.code === 'Space') clock.togglePause();
      else {
        if (event.code === 'Tab') clock.nextCar(clock.cars);
        else this.tv = !this.tv && this.director !== null;
        this.jumped = true;
      }
    }
  };
}
