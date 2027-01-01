import { browserStorage } from '../core/storage';
import { keyName, keyOf } from '../core/keyBindings';
import { type CarChoice, DEFAULT_CAR } from './garage';
import type { Setup } from './setup';
import { FIRST_DRIVE } from './tuning';

/*
 * 第一次打开:按任意键就坐进车里,跑完一圈再进菜单(人类要的「直接上手玩」)。
 * 给的是一台全马力的车,让人先尝到快;生涯里的第一台要慢得多。
 */

export const FIRST_CAR: CarChoice = { ...DEFAULT_CAR, car: 'GT', paint: 4, number: 27 };

/** 一圈,对手放慢,不出安全车:第一圈就被安全车压着跑,没有意思。辅助和损伤照玩家自己的设置。 */
export const firstSetup = (setup: Setup): Setup => ({ ...setup, laps: 1, rivals: 'easy', safetyCar: false });

const KEY = 'driftline:first';
/** 有其中一样就是玩过的人,更新之后不该把他当新手。 */
const PLAYED = ['driftline:campaign', 'driftline:career', 'driftline:car', 'driftline:setup', 'driftline:season'];

export function firstDriveDue(storage: Pick<Storage, 'getItem'> | null = browserStorage()): boolean {
  if (storage === null) return false;
  try {
    const mark = storage.getItem(KEY);
    return mark === 'again' || (mark === null && PLAYED.every((key) => storage.getItem(key) === null));
  } catch {
    return false;
  }
}

/** 开始了就算,中途退出也不再拦着人。`again`:设置里点了再看一遍。 */
export function markFirstDrive(as: 'done' | 'again'): void {
  try {
    browserStorage()?.setItem(KEY, as);
  } catch {
    // 存不了就下次再来一遍。
  }
}

export interface Coach {
  readonly title: string;
  readonly text: string;
}

export interface CoachReadings {
  readonly speed: number;
  readonly braking: number;
  readonly steering: number;
  /** 发车灯灭了没有。 */
  readonly running: boolean;
}

/** 左上角一次只讲一件事;做到了就换下一件,讲完就不再出来。 */
const STEPS: readonly { readonly say: () => Coach; readonly did: (r: CoachReadings) => boolean }[] = [
  {
    say: () => ({ title: 'Go', text: `Hold ${keyName(keyOf('throttle'))} or the right trigger.` }),
    did: (r) => r.speed > FIRST_DRIVE.going,
  },
  {
    say: () => ({ title: 'Steer', text: `Steer with ${keyName(keyOf('steerLeft'))} and ${keyName(keyOf('steerRight'))} or the left stick. Stay close to the line on the road.` }),
    did: (r) => Math.abs(r.steering) > 0.2,
  },
  {
    say: () => ({ title: 'Brake before the corner', text: `When the line turns red, brake with ${keyName(keyOf('reverse'))} or the left trigger. Turn in once it is blue.` }),
    did: (r) => r.braking > 0.3 && r.speed > FIRST_DRIVE.going,
  },
  {
    say: () => ({ title: 'Made a mistake?', text: 'Hold R or X on the gamepad to rewind.' }),
    did: () => true,
  },
];

export class FirstLap {
  private step = 0;
  private shown = 0;
  private done = false;

  /** 现在该说哪一句;null 是不说。返回的对象在同一句里不变。 */
  coach: Coach | null = null;

  update(r: CoachReadings, dt: number): void {
    const step = STEPS[this.step];
    if (!r.running || step === undefined) {
      this.coach = null;
      return;
    }
    if (this.coach === null && !this.done) this.coach = step.say();
    this.shown += dt;
    this.done ||= step.did(r);
    // 做到了也要留够读完的时间。
    if (!this.done || this.shown < FIRST_DRIVE.read) return;
    this.step++;
    this.shown = 0;
    this.done = false;
    this.coach = STEPS[this.step]?.say() ?? null;
  }
}
