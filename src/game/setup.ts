import { RACE_FORMAT, SETUP } from './tuning';

/** 一场怎么跑:圈数、对手强弱、驾驶辅助、撞坏的程度。默认值就是一直以来的那一套。 */
export interface Setup {
  readonly laps: number;
  readonly rivals: 'easy' | 'normal' | 'hard';
  readonly abs: boolean;
  readonly traction: boolean;
  readonly damage: 'off' | 'reduced' | 'full';
  /** 有大事故时出不出安全车。 */
  readonly safetyCar: boolean;
}

export const LAPS = [1, 3, 5, 10] as const;
export const RIVALS = ['easy', 'normal', 'hard'] as const;
export const DAMAGE = ['off', 'reduced', 'full'] as const;

export const DEFAULT_SETUP: Setup = { laps: RACE_FORMAT.lapCount, rivals: 'normal', abs: true, traction: true, damage: 'full', safetyCar: true };

/** 对手发挥几成,和前后拉开多少。 */
export const rivalPace = (setup: Setup): { readonly aggression: number; readonly spread: number } => SETUP.rivals[setup.rivals];

export const setupKey = (setup: Setup): string => `${setup.laps}${setup.rivals}${setup.abs ? 'a' : ''}${setup.traction ? 't' : ''}${setup.damage}${setup.safetyCar ? 's' : ''}`;

const KEY = 'driftline:setup';

/** 逐项核对,哪项对不上就用哪项的默认值。 */
export function parseSetup(raw: unknown): Setup {
  const { laps, rivals, abs, traction, damage, safetyCar } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    laps: LAPS.find((n) => n === laps) ?? DEFAULT_SETUP.laps,
    rivals: RIVALS.find((one) => one === rivals) ?? DEFAULT_SETUP.rivals,
    abs: typeof abs === 'boolean' ? abs : DEFAULT_SETUP.abs,
    traction: typeof traction === 'boolean' ? traction : DEFAULT_SETUP.traction,
    damage: DAMAGE.find((one) => one === damage) ?? DEFAULT_SETUP.damage,
    safetyCar: typeof safetyCar === 'boolean' ? safetyCar : DEFAULT_SETUP.safetyCar,
  };
}

export function loadSetup(): Setup {
  try {
    return parseSetup(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return DEFAULT_SETUP;
  }
}

export function saveSetup(setup: Setup): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(setup));
  } catch {
    // 存不下就只管这一次。
  }
}
