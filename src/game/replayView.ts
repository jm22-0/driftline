/**
 * 看录像的运行壳:自己的 rAF 循环、按键和机位。和拍照模式同一个路子 ——
 * 主循环停着,世界不步进,这里每帧只摆姿势、重画。
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { racerName } from './hudBoard';
import { barButton, element } from './hudDom';
import { keepInsideWalls } from './chaseCamera';
import { createGroundHit } from './groundQuery';
import { ReplayClock, createPoseFrame, type PoseFrame } from './replay';
import type { TrackLayout } from './trackLayout';
import { REPLAY_TUNING } from './tuning';
import { Broadcast, CAMERA_MODES, MODE_NAMES, type CameraMode, type ShotKind, type Subject, crowdedBy, headingOf, rideAlong } from './broadcast';
import { TvDirector, type TvShot, type TvSpot } from './tvCameras';
import type { World } from './world';

export interface ReplayHooks {
  /** 镜头对在多远(米);`null` 不虚。 */
  focus(distance: number | null): void;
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
    // 赛段两边没有墙:机位左右轮着来,站在路边那条带外面。
    const open = !Number.isFinite(hit.wallRight);
    const right = open ? i % 2 === 0 : Math.abs(hit.wallRight + hit.wallLeft) < 1 ? i % 2 === 0 : hit.wallRight > -hit.wallLeft;
    const room = open ? halfWidth + tvOffset : (right ? hit.wallRight : -hit.wallLeft) - tvWallGap;
    const side = Math.min(halfWidth + tvOffset, room) * (right ? 1 : -1);
    spots.push({ x: s.x - s.tangentZ * side, z: s.z + s.tangentX * side });
  }
  return spots;
}

export class ReplayView {
  readonly camera = new PerspectiveCamera(REPLAY_TUNING.chaseFov, 1, 0.1, 20000);
  private readonly hint = element('div', 'photo-hint replay-hint');
  private readonly state = element('span', 'replay-state');
  private readonly broadcast: Broadcast | null;
  private readonly shot: TvShot = { position: new Vector3(), target: new Vector3(), fov: 50 };
  private readonly ahead = new Vector3();
  private readonly heading = new Vector3();
  private readonly subject: { car: PoseFrame; heading: Vector3 } = { car: createPoseFrame(), heading: this.heading };
  private readonly forward = new Vector3();
  private readonly behind: PoseFrame = createPoseFrame();
  private readonly probe = createGroundHit();
  private clock = new ReplayClock(0, 1);
  private mode: CameraMode = 'tv';
  private shownMode: CameraMode | null = null;
  private jumped = true;
  private frame = 0;
  private last = 0;
  private shownCar = -1;
  private shownSecond = -1;
  private shownSpeed = -1;
  private on = false;

  constructor(
    private readonly parent: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly world: World,
    private readonly hooks: ReplayHooks,
  ) {
    const { track } = world;
    this.broadcast = track === null ? null : new Broadcast(new TvDirector(placeTvSpots(track, world.field), (x, z) => this.floor(x, z)));
    const { skipSeconds } = REPLAY_TUNING;
    this.hint.hidden = true;
    this.hint.append(
      this.state,
      barButton('Pause', 'Space', () => this.clock.togglePause()),
      barButton(`−${skipSeconds} s`, '←', () => this.skip(-skipSeconds)),
      barButton(`+${skipSeconds} s`, '→', () => this.skip(skipSeconds)),
      barButton('Speed', '1–3', () => this.clock.nextSpeed()),
      barButton('Next car', 'Tab', () => this.nextCar()),
      barButton('Camera', 'C', () => this.nextCamera()),
      barButton('Results', 'Esc', () => this.exit()),
    );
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
    this.mode = this.broadcast === null ? 'chase' : 'tv';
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
    this.hooks.focus(null);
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
    this.world.replay?.peek(Math.max(0, clock.time - REPLAY_TUNING.chaseLag), clock.car, this.behind);
    headingOf(this.behind, this.heading);
    if (this.mode === 'chase') this.follow(car);
    else this.film(car, crowdedBy(replay.frames, clock.car));
    const kind = this.shotKind;
    this.hooks.focus(kind === 'bumper' || kind === 'roof' || kind === 'rear' || kind === 'chase' ? null : camera.position.distanceTo(car.position));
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

  private get shotKind(): ShotKind | CameraMode {
    return this.mode === 'tv' ? (this.broadcast?.kind ?? 'chase') : this.mode;
  }

  private film(car: PoseFrame, crowded: boolean): void {
    const { shot, ahead, forward, broadcast, camera, clock } = this;
    this.subject.car = car;
    const subject: Subject = this.subject;
    if (this.mode === 'tv' && broadcast !== null) {
      if (this.jumped) broadcast.reset();
      const before = broadcast.cuts;
      forward.set(0, 0, 1).applyQuaternion(car.quaternion);
      ahead.copy(car.position).addScaledVector(forward, Math.min(REPLAY_TUNING.tvLeadMax, car.speed * REPLAY_TUNING.tvLeadSeconds));
      broadcast.update(clock.time, subject, ahead, crowded, shot);
      if (broadcast.cuts !== before) this.jumped = true;
    } else {
      rideAlong(this.mode, clock.time, subject, shot);
    }
    camera.position.copy(shot.position);
    const kind = this.shotKind;
    if (kind === 'lead' || kind === 'side') {
      keepInsideWalls(this.world.field, this.probe, car.position, camera.position);
      camera.position.y = Math.max(camera.position.y, this.floor(camera.position.x, camera.position.z) + 0.35);
    }
    camera.fov = shot.fov;
    // 拧在车身上的镜头跟着车歪。
    if (kind === 'bumper' || kind === 'roof' || kind === 'rear') camera.up.set(0, 1, 0).applyQuaternion(car.quaternion);
    camera.lookAt(shot.target);
    camera.up.set(0, 1, 0);
  }

  private follow(car: PoseFrame): void {
    const { camera, heading, shot } = this;
    camera.position.copy(car.position).addScaledVector(heading, -REPLAY_TUNING.chaseBack);
    camera.position.y += REPLAY_TUNING.chaseUp;
    keepInsideWalls(this.world.field, this.probe, car.position, camera.position);
    camera.position.y = Math.max(camera.position.y, this.floor(camera.position.x, camera.position.z) + REPLAY_TUNING.chaseClearance);
    shot.target.copy(car.position).addScaledVector(heading, REPLAY_TUNING.chaseLook);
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
    const second = Math.floor(clock.time);
    const speed = clock.paused ? 0 : clock.speed;
    if (clock.car === this.shownCar && second === this.shownSecond && speed === this.shownSpeed && this.mode === this.shownMode) return;
    this.shownCar = clock.car;
    this.shownSecond = second;
    this.shownSpeed = speed;
    this.shownMode = this.mode;
    const who = racerName(clock.car === 0 ? 'player' : `rival${clock.car - 1}`);
    this.state.textContent = `${who} · ${MODE_NAMES[this.mode]} · ${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')} · ${speed === 0 ? 'Paused' : `${speed}×`}`;
  }

  private skip(seconds: number): void {
    this.clock.skip(seconds);
    this.jumped = true;
  }

  private nextCar(): void {
    this.clock.nextCar(this.clock.cars);
    this.jumped = true;
  }

  private nextCamera(): void {
    const modes = CAMERA_MODES.length;
    this.mode = CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % modes] as CameraMode;
    if (this.mode === 'tv' && this.broadcast === null) this.mode = 'chase';
    this.jumped = true;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const speed = ['Digit1', 'Digit2', 'Digit3'].indexOf(event.code);
    if (speed >= 0) this.clock.setSpeed(speed);
    else if (event.code === 'ArrowLeft') this.skip(-REPLAY_TUNING.skipSeconds);
    else if (event.code === 'ArrowRight') this.skip(REPLAY_TUNING.skipSeconds);
    else if (event.code === 'Space' || event.code === 'Tab' || event.code === 'KeyC' || event.code === 'Escape') {
      event.preventDefault();
      if (event.repeat) return;
      if (event.code === 'Escape') this.exit();
      else if (event.code === 'Space') this.clock.togglePause();
      else if (event.code === 'Tab') this.nextCar();
      else this.nextCamera();
    }
  };
}
