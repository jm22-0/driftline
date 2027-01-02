import { clamp } from './mathx';
import { GAMEPAD } from '../game/tuning';
import type { InputFrame, InputSource } from './input';

/**
 * 手柄用到的最小结构。只声明读取的字段,这样 Node 单测可以直接喂假对象,
 * 浏览器里的 `Gamepad` 也能原样赋值进来。
 */
export interface GamepadButtonLike {
  readonly pressed: boolean;
  readonly value: number;
}

export interface VibrationActuatorLike {
  playEffect(
    type: 'dual-rumble',
    params: { duration: number; strongMagnitude: number; weakMagnitude: number },
  ): Promise<unknown>;
}

export interface GamepadLike {
  readonly axes: readonly number[];
  readonly buttons: readonly GamepadButtonLike[];
  readonly vibrationActuator?: VibrationActuatorLike | null;
}

export type GamepadButtonName =
  | 'rewind'
  | 'camera'
  | 'pause'
  | 'line'
  | 'horn'
  | 'confirm'
  | 'back'
  | 'up'
  | 'down'
  | 'left'
  | 'right';

export type GamepadButtonHandler = (name: GamepadButtonName, pressed: boolean) => void;

export interface GamepadInputOptions {
  /** 读取当前手柄列表。默认 `navigator.getGamepads`,测试和旧浏览器走别的来源。 */
  readonly read?: () => readonly (GamepadLike | null)[];
  /** 毫秒时钟,只用来做震动限频。 */
  readonly now?: () => number;
}

/** 标准映射下的按钮编号。 */
const BUTTON = {
  confirm: 0,
  back: 1,
  rewind: 2,
  camera: 3,
  line: 8,
  horn: 10,
  pause: 9,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
  brake: 6,
  throttle: 7,
  handbrake: 0,
} as const;

/** 边沿触发的按钮表。下标与 `GamepadInput` 里的 `prevPressed` 一一对应。 */
const EDGE_BUTTONS: readonly (readonly [number, GamepadButtonName])[] = [
  [BUTTON.confirm, 'confirm'],
  [BUTTON.back, 'back'],
  [BUTTON.rewind, 'rewind'],
  [BUTTON.camera, 'camera'],
  [BUTTON.line, 'line'],
  [BUTTON.horn, 'horn'],
  [BUTTON.pause, 'pause'],
  [BUTTON.up, 'up'],
  [BUTTON.down, 'down'],
  [BUTTON.left, 'left'],
  [BUTTON.right, 'right'],
];

/** 摇杆当方向键用。axis 0 是左右、1 是上下;sign 为负表示朝左/朝上。 */
const STICK_NAV: readonly { readonly name: GamepadButtonName; readonly axis: number; readonly sign: number }[] = [
  { name: 'up', axis: 1, sign: -1 },
  { name: 'down', axis: 1, sign: 1 },
  { name: 'left', axis: 0, sign: -1 },
  { name: 'right', axis: 0, sign: 1 },
];

/**
 * 摇杆死区外重新归一化,再做幂次曲线。奇对称:左右打同样的量得到同样的转向,
 * 符号约定和 `KeyboardInput` 一致(向左为负)。
 */
export function shapeStick(raw: number, deadZone: number, exponent: number): number {
  const magnitude = Math.abs(raw);
  if (magnitude <= deadZone) {
    return 0;
  }
  const scaled = clamp((magnitude - deadZone) / (1 - deadZone), 0, 1);
  const shaped = scaled ** exponent;
  return raw < 0 ? -shaped : shaped;
}

/** 扳机:死区内归零,死区外重新映射到 0..1。 */
export function shapeTrigger(value: number, deadZone: number): number {
  if (value <= deadZone) {
    return 0;
  }
  return clamp((value - deadZone) / (1 - deadZone), 0, 1);
}

/**
 * 标准映射的手柄输入。与 `KeyboardInput` 同一套 `InputFrame` 语义。
 *
 * 倒车没有专门的键位。键盘的 S 只是把 `reverse` 置 1,由 `world.ts` 决定
 * 是倒挡还是刹车,所以手柄的刹车扳机也只写 `reverse`:静止时等同于 S(挂倒挡),
 * 滚动时 `world.ts` 会把它换算成刹车。A 键写 `airBrake`,对应键盘的空格(手刹)。
 *
 * `sample` 只读模拟量;边沿按钮只在 `poll` 里产生事件。菜单停住游戏循环时
 * 可以单独 `poll`,而 `sample` 每帧照常调用,两者互不干扰。
 */
export class GamepadInput implements InputSource {
  /** 震动开关。设置页关掉时直接不发。 */
  rumbleOn = true;
  onButton: GamepadButtonHandler | null = null;

  private readonly read: () => readonly (GamepadLike | null)[];
  private readonly now: () => number;
  private readonly prevPressed = new Uint8Array(EDGE_BUTTONS.length);
  /** 摇杆方向键的滞回状态:1 = 已就绪,推过之后为 0,回到释放阈值以内才重新置 1。 */
  private readonly navArmed = new Uint8Array(STICK_NAV.length).fill(1);
  private lastRumbleAt = Number.NEGATIVE_INFINITY;
  private lastStrong = 0;
  private lastWeak = 0;

  constructor(options: GamepadInputOptions = {}) {
    this.read = options.read ?? defaultRead;
    this.now = options.now ?? Date.now;
  }

  /** 有没有可用的手柄。 */
  get connected(): boolean {
    return this.pad() !== null;
  }

  sample(out: InputFrame): void {
    const pad = this.pad();
    if (pad === null) {
      // 拔掉手柄时不能让最后一次的油门/转向停在原地。
      this.resetEdges();
      out.throttle = 0;
      out.reverse = 0;
      out.steer = 0;
      out.airBrake = 0;
      return;
    }
    out.steer = shapeStick(pad.axes[0] ?? 0, GAMEPAD.stickDeadZone, GAMEPAD.stickCurveExponent);
    out.throttle = shapeTrigger(buttonValue(pad, BUTTON.throttle), GAMEPAD.triggerDeadZone);
    out.reverse = shapeTrigger(buttonValue(pad, BUTTON.brake), GAMEPAD.triggerDeadZone);
    out.airBrake = buttonPressed(pad, BUTTON.handbrake) ? 1 : 0;
  }

  /**
   * 检查按钮与摇杆方向键的边沿,有变化就回调 `onButton`。
   * 按钮的按下和松开都会回调;摇杆方向键只在推过去的那一下回调 `pressed=true`,
   * 避免菜单里一直推着就连续跳格。
   */
  poll(): void {
    const pad = this.pad();
    if (pad === null) {
      this.resetEdges();
      return;
    }

    for (let i = 0; i < EDGE_BUTTONS.length; i++) {
      const entry = EDGE_BUTTONS[i];
      if (entry === undefined) continue;
      const pressed = buttonPressed(pad, entry[0]) ? 1 : 0;
      if (pressed !== this.prevPressed[i]) {
        this.prevPressed[i] = pressed;
        this.onButton?.(entry[1], pressed === 1);
      }
    }

    for (let i = 0; i < STICK_NAV.length; i++) {
      const nav = STICK_NAV[i];
      if (nav === undefined) continue;
      const value = (pad.axes[nav.axis] ?? 0) * nav.sign;
      if (this.navArmed[i] === 1) {
        if (value >= GAMEPAD.navPushThreshold) {
          this.navArmed[i] = 0;
          this.onButton?.(nav.name, true);
        }
      } else if (value <= GAMEPAD.navReleaseThreshold) {
        this.navArmed[i] = 1;
      }
    }
  }

  /**
   * 震动。`strong` / `weak` 为 0..1 的马达强度,`ms` 为时长。
   * 50ms 内不重复发,除非这次比上一次更强 —— 否则连续的小震动会互相覆盖,
   * 手感变成一直在抖。
   */
  rumble(strong: number, weak: number, ms: number): void {
    if (!this.rumbleOn) return;
    const pad = this.pad();
    const actuator = pad?.vibrationActuator;
    if (actuator === null || actuator === undefined || typeof actuator.playEffect !== 'function') return;

    const s = clamp(strong, 0, 1);
    const w = clamp(weak, 0, 1);
    const now = this.now();
    const stronger = s > this.lastStrong || w > this.lastWeak;
    if (!stronger && now - this.lastRumbleAt < GAMEPAD.rumbleMinInterval) return;

    this.lastRumbleAt = now;
    this.lastStrong = s;
    this.lastWeak = w;
    try {
      // 设备不支持、页面失焦、用户没授权时都会 reject,震动只是锦上添花,吞掉。
      Promise.resolve(
        actuator.playEffect('dual-rumble', {
          duration: Math.max(0, Math.round(ms)),
          strongMagnitude: s,
          weakMagnitude: w,
        }),
      ).catch(() => undefined);
    } catch {
      // 同步抛错同样吞掉,理由同上。
    }
  }

  private pad(): GamepadLike | null {
    const pads = this.read();
    for (const pad of pads) {
      if (pad !== null && pad !== undefined) return pad;
    }
    return null;
  }

  private resetEdges(): void {
    this.prevPressed.fill(0);
    this.navArmed.fill(1);
  }
}

/** 撞击重重震一下,路肩和草地一直轻轻抖,轮胎到极限时细细地颤。 */
export function shake(
  pad: GamepadInput,
  car: { readonly wallNormalSpeed: number; readonly bumpSpeed: number; readonly groundSpeed: number; readonly looseShare: number; readonly kerbShare: number; readonly onGravel: boolean; readonly onTrack: boolean; readonly gripSaturation: number; readonly lateralSpeed: number; readonly wheelViews: readonly { readonly grounded: boolean; readonly slide: number }[] },
): void {
  const hit = Math.max(car.wallNormalSpeed, car.bumpSpeed);
  if (hit > 0.5) {
    const force = clamp(hit / GAMEPAD.hitFull, 0.2, 1);
    pad.rumble(force, force, 120 + 220 * force);
    return;
  }
  const moving = clamp(car.groundSpeed / GAMEPAD.roughFull, 0, 1);
  const rough = (car.onTrack ? Math.max(car.looseShare, Math.min(1, car.kerbShare * 2) * GAMEPAD.kerb, car.onGravel ? GAMEPAD.gravel : 0) : 1) * moving * GAMEPAD.rough;
  const slide = clamp((Math.abs(car.lateralSpeed) - 1) / 5, 0, 1) * clamp(car.gripSaturation, 0, 1) * GAMEPAD.slide;
  let dig = 0;
  if (car.onGravel) for (const wheel of car.wheelViews) if (wheel.grounded) dig = Math.max(dig, clamp((wheel.slide - 1) / GAMEPAD.digFull, 0, 1) * GAMEPAD.dig);
  const heavy = Math.max(rough, dig);
  if (heavy > 0.03 || slide > 0.03) pad.rumble(heavy, Math.max(rough, slide, dig * 0.6), 90);
}

function buttonPressed(pad: GamepadLike, index: number): boolean {
  return pad.buttons[index]?.pressed === true;
}

function buttonValue(pad: GamepadLike, index: number): number {
  return pad.buttons[index]?.value ?? 0;
}

/** 浏览器里的默认读取。Node 和不支持 Gamepad API 的旧 Safari 下返回空列表。 */
function defaultRead(): readonly (GamepadLike | null)[] {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
    return [];
  }
  return navigator.getGamepads();
}
