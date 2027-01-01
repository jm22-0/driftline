import { PerspectiveCamera, Vector3 } from 'three';
import { createInputFrame } from '../core/input';
import { FIXED_DT } from '../core/loop';
import { clamp, lerp } from '../core/mathx';
import { browserStorage } from '../core/storage';
import { type Campaign, isOpen, tierOf } from '../game/campaign';
import { CAREER_EVENTS } from '../game/campaignEvents';
import { CURATED_TRACKS } from '../game/curatedTracks';
import { element } from '../game/hudDom';
import { TOUR } from '../game/tuning';
import type { World } from '../game/world';
import { SCENE_MOTION } from '../gfx/sceneMotion';
import type { StartScreen } from './startScreen';

/*
 * 介绍镜头:第一圈跑完看一遍总的,之后每解锁一样新东西看一个。
 *
 * 全是实时画的(人类要的),不是录好的片子。每个镜头是另一个世界,现造要好几秒,所以两个镜头之间
 * 让地球飞到下一个地方:地球在后台线程里画,主线程造赛道时它照样顺。
 */

/** 镜头在哪、看哪:车前多少米、多高、右边多少米(先机位后目标),最后是视角(度)。 */
type View = readonly [number, number, number, number, number, number, number];

export interface Stop {
  readonly kind: 'race' | 'rally';
  readonly seed: number;
  readonly night: boolean;
  readonly name: string;
  readonly line: string;
  /** 开拍前先跑多少秒,车速压在多少(m/s):要的是一群车挨着跑,不是谁先跑掉。 */
  readonly warm: number;
  readonly speed: number;
  readonly from: View;
  readonly to: View;
}

const PACK: Pick<Stop, 'kind' | 'night' | 'warm' | 'speed'> = { kind: 'race', night: false, warm: 7, speed: 38 };
const nameOf = (seed: number): string => CURATED_TRACKS.find((track) => track.seed === seed)?.name ?? '';

const past: Pick<Stop, 'from' | 'to'> = { from: [-7.5, 1.1, 3.4, 4, 0.9, 0, 44], to: [7.5, 0.7, 4.6, -0.5, 0.7, 0, 36] };
const low: Pick<Stop, 'from' | 'to'> = { from: [-10, 0.55, -1.6, 20, 1.2, 0.6, 38], to: [-6, 0.7, -3.2, 20, 1, 0.6, 44] };
const ahead: Pick<Stop, 'from' | 'to'> = { from: [9, 0.7, 4.6, -1, 0.7, 0, 34], to: [3.2, 1, 4.6, -0.5, 0.7, 0, 42] };
const above: Pick<Stop, 'from' | 'to'> = { from: [-30, 13, -11, 16, 0, 2, 40], to: [-8.5, 2.2, -4.6, 12, 0.8, 1.5, 44] };
const chase: Pick<Stop, 'from' | 'to'> = { from: [-46, 24, 18, 24, 0, 0, 42], to: [-9, 1.5, -3.2, 10, 1, 0, 45] };

export type TourId = 'intro' | 'rally' | 'national' | 'international';

export const TOURS: Readonly<Record<TourId, readonly Stop[]>> = {
  intro: [
    { ...PACK, ...past, seed: 325, name: nameOf(325), line: 'Seven circuits around the world' },
    { ...PACK, ...low, seed: 107, speed: 36, name: nameOf(107), line: 'The weather can turn in the middle of a race' },
    { ...PACK, ...ahead, seed: 154, night: true, speed: 36, name: nameOf(154), line: 'Night races on your own headlights' },
    { ...PACK, ...chase, kind: 'rally', seed: 55, warm: 14, speed: 22, name: 'Red Canyon', line: 'Rally stages against the clock' },
  ],
  rally: [{ ...PACK, ...chase, kind: 'rally', seed: 5, warm: 14, speed: 22, name: 'Rally', line: 'One car, one clock. The first stage is open' }],
  national: [{ ...PACK, ...above, seed: 1595, name: 'National class', line: 'Faster cars, longer races, bigger prizes' }],
  international: [{ ...PACK, ...above, seed: 1504, night: true, speed: 36, name: 'International class', line: 'The fastest cars, and a world championship to win' }],
};

const ASKED = 'driftline:tour';
const SEEN = 'driftline:tours';

/** 下次打开菜单先放总介绍。 */
export function askTour(): void {
  try {
    window.sessionStorage.setItem(ASKED, '1');
  } catch {
    // 存不了就不放,直接进菜单。
  }
}

export function takeTour(): boolean {
  try {
    const asked = window.sessionStorage.getItem(ASKED) === '1';
    window.sessionStorage.removeItem(ASKED);
    return asked;
  } catch {
    return false;
  }
}

/** 生涯走到现在,解锁了哪几样有镜头的,新的在前。 */
export function unlocked(campaign: Campaign): readonly TourId[] {
  const tier = tierOf(campaign);
  const out: TourId[] = [];
  if (tier >= 2) out.push('international');
  if (tier >= 1) out.push('national');
  if (CAREER_EVENTS.some((event) => event.kind === 'rally' && isOpen(campaign, event))) out.push('rally');
  return out;
}

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;

/** 刚解锁、还没看过的那一段。拿走就算看过:一次解锁了两样也只放新的,不连着放。 */
export function takeUnlock(campaign: Campaign, storage: Store = browserStorage()): TourId | null {
  const open = unlocked(campaign);
  const [newest] = open;
  if (storage === null || newest === undefined) return null;
  try {
    const seen = (storage.getItem(SEEN) ?? '').split(',');
    if (open.every((id) => seen.includes(id))) return null;
    storage.setItem(SEEN, open.join(','));
    return seen.includes(newest) ? null : newest;
  } catch {
    return null;
  }
}

/** 一个镜头:替玩家开车,镜头在车边上从 `from` 挪到 `to`。 */
export class TourShot {
  readonly camera = new PerspectiveCamera(40, 1, 0.1, 6000);
  private readonly input = createInputFrame();
  private readonly heading = new Vector3();
  private readonly wanted = new Vector3();
  private lateral = 0;
  private steps = 0;
  private owed = 0;

  constructor(
    private readonly world: World,
    private readonly stop: Stop,
  ) {
    this.lateral = world.vehicle.lateral;
  }

  /** 走一个物理步。 */
  step(): void {
    const { vehicle } = this.world;
    if (this.steps++ % 4 === 0) {
      const drift = (vehicle.lateral - this.lateral) / (4 * FIXED_DT);
      this.lateral = vehicle.lateral;
      const { groundSpeed } = vehicle;
      this.input.throttle = groundSpeed < this.stop.speed ? 0.8 : 0;
      this.input.airBrake = groundSpeed > this.stop.speed + 4 ? 0.6 : 0;
      this.input.steer = clamp(-(vehicle.lateral * 0.22 + drift * 0.28), -1, 1);
    }
    this.world.update(this.input, FIXED_DT);
  }

  /** 过了 `dt` 秒,镜头走到 `t`(0 到 1)。 */
  advance(dt: number, t: number, aspect: number): void {
    this.owed += dt;
    while (this.owed >= FIXED_DT) {
      this.step();
      this.owed -= FIXED_DT;
    }
    const { world, camera, heading, wanted } = this;
    world.present(this.owed / FIXED_DT);
    wanted.copy(world.vehicle.velocity).setY(0);
    if (wanted.lengthSq() > 1) {
      wanted.normalize();
      if (heading.lengthSq() === 0) heading.copy(wanted);
      else heading.lerp(wanted, 1 - Math.exp(-dt * 3.8)).normalize();
    }
    const e = t * t * (3 - 2 * t) * 0.55 + t * 0.45;
    const { from, to } = this.stop;
    const at = (i: number): number => lerp(from[i] ?? 0, to[i] ?? 0, e);
    const car = SCENE_MOTION.focus.value;
    const put = (out: Vector3, i: number): Vector3 =>
      out.set(car.x + heading.x * at(i) - heading.z * at(i + 2), car.y + at(i + 1), car.z + heading.z * at(i) + heading.x * at(i + 2));
    put(camera.position, 0);
    camera.lookAt(put(wanted, 3));
    camera.fov = at(6);
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}

/** 字和「跳过」。盖在地球和比赛画面上面,任意键或点一下就不看了。 */
class TourCard {
  readonly skipped: Promise<null>;
  over = false;
  private readonly root = element('div', 'tour');
  private readonly name = element('p', 'tour-name');
  private readonly line = element('p', 'tour-line');
  private readonly text = element('div', 'tour-text');
  private readonly onKey: (event: KeyboardEvent) => void;

  constructor(parent: HTMLElement) {
    this.text.append(this.name, this.line);
    const skip = element('button', 'tour-skip', 'Skip');
    skip.type = 'button';
    this.root.append(this.text, skip);
    let pass: (value: null) => void = () => {};
    this.skipped = new Promise((resolve) => (pass = resolve));
    const stop = (): void => {
      this.over = true;
      pass(null);
    };
    this.onKey = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.code === 'Tab' || event.key === 'Shift') return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    this.root.addEventListener('click', stop);
    window.addEventListener('keydown', this.onKey, true);
    parent.append(this.root);
  }

  say(stop: Stop | null): void {
    this.text.classList.toggle('is-on', stop !== null);
    if (stop === null) return;
    this.name.textContent = stop.name;
    this.line.textContent = stop.line;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey, true);
    this.root.classList.add('is-out');
    window.setTimeout(() => this.root.remove(), 600);
  }
}

/** 造好、可以拍的一个世界。 */
export interface FilmSet {
  readonly world: World;
  /** 画一帧。 */
  readonly draw: (camera: PerspectiveCamera) => void;
}

const wait = (seconds: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, Math.max(0, seconds) * 1000));

/** 从头放到尾,或者放到被跳过。`build` 在地球底下把那个世界造好;造不出来就直接收场。 */
export async function playTour(id: TourId, parent: HTMLElement, screen: StartScreen, build: (stop: Stop) => Promise<FilmSet | null>): Promise<void> {
  const card = new TourCard(parent);
  screen.enterTour();
  try {
    for (const stop of TOURS[id]) {
      const left = performance.now();
      screen.travel(stop.kind === 'rally' ? null : stop.seed, stop.night);
      // 上一幕淡完再动手造:主线程一忙,它就停在那儿了。
      await Promise.race([wait(TOUR.fade), card.skipped]);
      card.say(stop);
      if (card.over) break;
      const set = await Promise.race([build(stop), card.skipped]);
      if (set === null || card.over) break;
      const shot = new TourShot(set.world, stop);
      for (let i = 0, since = performance.now(); i < stop.warm / FIXED_DT && !card.over; i++) {
        shot.step();
        if (performance.now() - since < TOUR.slice) continue;
        await wait(0);
        since = performance.now();
      }
      await Promise.race([wait(TOUR.travel - (performance.now() - left) / 1000), card.skipped]);
      if (card.over) break;
      await film(set, shot, screen, card);
      if (card.over) break;
    }
  } finally {
    card.dispose();
    screen.exitTour();
  }
}

/** 拍一幕。开头从地球化进来,结尾化回地球,两头画面都一直在走。 */
function film({ world, draw }: FilmSet, shot: TourShot, screen: StartScreen, card: TourCard): Promise<void> {
  world.lookThrough(shot.camera);
  // 第一帧要传贴图,先趁地球盖着画掉。
  shot.advance(0, 0, window.innerWidth / window.innerHeight);
  draw(shot.camera);
  screen.uncover(true);
  return new Promise((resolve) => {
    let time = 0;
    let last = performance.now();
    let leaving = false;
    const frame = (now: number): void => {
      const dt = clamp((now - last) / 1000, 0, 1 / 20);
      last = now;
      time += dt;
      shot.advance(dt, Math.min(1, time / TOUR.shot), window.innerWidth / window.innerHeight);
      draw(shot.camera);
      if (!leaving && (time >= TOUR.shot - TOUR.fade || card.over)) {
        leaving = true;
        time = Math.max(time, TOUR.shot - TOUR.fade);
        card.say(null);
        screen.uncover(false);
      }
      if (time < TOUR.shot) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}
