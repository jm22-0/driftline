import type { InputFrame } from './input';

export type DriveAction = Exclude<keyof InputFrame, 'steer'> | 'steerLeft' | 'steerRight';

/** 方向键和 Shift 一直能用,改键只动 WASD 和空格那一组。 */
const FIXED: Readonly<Record<string, DriveAction>> = {
  ArrowUp: 'throttle',
  ArrowDown: 'reverse',
  ArrowLeft: 'steerLeft',
  ArrowRight: 'steerRight',
  ShiftLeft: 'airBrake',
  ShiftRight: 'airBrake',
};

const DEFAULTS: Readonly<Record<DriveAction, string>> = {
  throttle: 'KeyW',
  reverse: 'KeyS',
  steerLeft: 'KeyA',
  steerRight: 'KeyD',
  airBrake: 'Space',
};

/** 已经有用处的键。 */
const TAKEN: ReadonlySet<string> = new Set([...Object.keys(FIXED), 'KeyR', 'KeyC', 'KeyL', 'KeyT', 'KeyH', 'Escape', 'Enter', 'Tab']);
const KEY = 'driftline:keys';

let chosen: Record<DriveAction, string> = { ...DEFAULTS };
let table: Readonly<Record<string, DriveAction>> = build();

function build(): Record<string, DriveAction> {
  const out: Record<string, DriveAction> = { ...FIXED };
  for (const [action, code] of Object.entries(chosen)) out[code] = action as DriveAction;
  return out;
}

export const actionOf = (code: string): DriveAction | undefined => (Object.hasOwn(table, code) ? table[code] : undefined);
export const keyOf = (action: DriveAction): string => chosen[action];

/** 换一个键。已经派了别的用处就不换,返回 false;和另一个动作撞了就两个对调。 */
export function rebind(action: DriveAction, code: string): boolean {
  if (TAKEN.has(code) || code === '') return false;
  const other = (Object.keys(chosen) as DriveAction[]).find((one) => chosen[one] === code);
  if (other !== undefined) chosen[other] = chosen[action];
  chosen[action] = code;
  table = build();
  return true;
}

export function resetKeys(): void {
  chosen = { ...DEFAULTS };
  table = build();
}

/** 存的东西有一项不对(两个动作同一个键、占了别的用处),整份都不用。 */
export function loadKeys(): void {
  resetKeys();
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Partial<Record<DriveAction, unknown>> | null;
    if (raw === null || typeof raw !== 'object') return;
    const codes = (Object.keys(DEFAULTS) as DriveAction[]).map((action) => raw[action]);
    if (new Set(codes).size !== codes.length || !codes.every((code) => typeof code === 'string' && code !== '' && !TAKEN.has(code))) return;
    (Object.keys(DEFAULTS) as DriveAction[]).forEach((action, i) => (chosen[action] = codes[i] as string));
    table = build();
  } catch {
    // 读不到就用默认的。
  }
}

export function saveKeys(): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(chosen));
  } catch {
    // 存不下就只管这一次。
  }
}

/** 键帽上写什么。 */
export function keyName(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code.replace(/([a-z])([A-Z0-9])/g, '$1 $2');
}
