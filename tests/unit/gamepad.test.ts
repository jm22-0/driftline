import { describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import {
  GamepadInput,
  shapeStick,
  shapeTrigger,
  type GamepadButtonName,
  type GamepadLike,
} from '../../src/core/gamepad';
import { GAMEPAD } from '../../src/game/tuning';

/*
 * ══════════════════════════════════════════════════════════════════════════
 * 手柄输入的判据。全部是纯逻辑:假的 `read` 喂假的 Gamepad 对象,时钟注入,
 * 不碰 navigator。死区、曲线、边沿、滞回、拔插这些都是看不出来的数值细节,
 * 只能靠断言把它们钉住。
 * ══════════════════════════════════════════════════════════════════════════
 */

interface FakePad {
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
  rumbles: { type: string; duration: number; strongMagnitude: number; weakMagnitude: number }[];
  rumbleResult: 'ok' | 'reject' | 'throw';
}

const BUTTON_COUNT = 17;

function makePad(): FakePad {
  return {
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: BUTTON_COUNT }, () => ({ pressed: false, value: 0 })),
    rumbles: [],
    rumbleResult: 'ok',
  };
}

/** 把假手柄包成 `GamepadLike`。震动接口按 `rumbleResult` 决定同步成功、reject 还是同步抛错。 */
function asPad(pad: FakePad): GamepadLike {
  return {
    axes: pad.axes,
    buttons: pad.buttons,
    vibrationActuator: {
      playEffect(type, params) {
        if (pad.rumbleResult === 'throw') {
          throw new Error('unsupported');
        }
        pad.rumbles.push({ type, ...params });
        if (pad.rumbleResult === 'reject') {
          return Promise.reject(new Error('not allowed'));
        }
        return Promise.resolve({ playEffect: 'ok' });
      },
    },
  };
}

interface Rig {
  input: GamepadInput;
  pad: FakePad;
  /** 当前连着的手柄列表。改它就是插拔。 */
  pads: (GamepadLike | null)[];
  clock: { t: number };
  events: { name: GamepadButtonName; pressed: boolean }[];
}

function makeRig(): Rig {
  const pad = makePad();
  const pads: (GamepadLike | null)[] = [asPad(pad)];
  const clock = { t: 1000 };
  const events: { name: GamepadButtonName; pressed: boolean }[] = [];
  const input = new GamepadInput({
    read: () => pads,
    now: () => clock.t,
  });
  input.onButton = (name, pressed) => {
    events.push({ name, pressed });
  };
  return { input, pad, pads, clock, events };
}

describe('shapeStick 死区与曲线', () => {
  const dead = GAMEPAD.stickDeadZone;
  const exp = GAMEPAD.stickCurveExponent;

  it('死区之内一律为 0,包括边界本身', () => {
    expect(shapeStick(0, dead, exp)).toBe(0);
    expect(shapeStick(dead, dead, exp)).toBe(0);
    expect(shapeStick(-dead, dead, exp)).toBe(0);
    expect(shapeStick(dead * 0.5, dead, exp)).toBe(0);
  });

  it('死区外从 0 开始而不是跳变', () => {
    expect(shapeStick(dead + 1e-6, dead, exp)).toBeLessThan(1e-3);
  });

  it('满偏转为 1,超出量程被钳住', () => {
    expect(shapeStick(1, dead, exp)).toBeCloseTo(1, 12);
    expect(shapeStick(-1, dead, exp)).toBeCloseTo(-1, 12);
    expect(shapeStick(3, dead, exp)).toBeCloseTo(1, 12);
  });

  it('单调不减:从 0 到 1 扫一遍,输出只增不减', () => {
    let prev = -Infinity;
    for (let i = 0; i <= 1000; i++) {
      const out = shapeStick(i / 1000, dead, exp);
      expect(out).toBeGreaterThanOrEqual(prev);
      prev = out;
    }
  });

  it('奇对称:左右打同样的量得到同样大小的转向', () => {
    for (let i = 0; i <= 50; i++) {
      const raw = i / 50;
      // 死区内是 0 而不是 -0,用 toBeCloseTo 比较。
      expect(shapeStick(-raw, dead, exp)).toBeCloseTo(-shapeStick(raw, dead, exp), 12);
    }
  });

  it('指数大于 1 时小偏转比线性更细', () => {
    const raw = 0.5;
    const linear = (raw - dead) / (1 - dead);
    expect(shapeStick(raw, dead, exp)).toBeLessThan(linear);
  });
});

describe('shapeTrigger 扳机', () => {
  it('死区内为 0,死区外重新映射到 0..1', () => {
    const dead = GAMEPAD.triggerDeadZone;
    expect(shapeTrigger(0, dead)).toBe(0);
    expect(shapeTrigger(dead, dead)).toBe(0);
    expect(shapeTrigger(1, dead)).toBeCloseTo(1, 12);
    expect(shapeTrigger(0.5 + dead / 2, dead)).toBeCloseTo(0.5, 2);
  });
});

describe('GamepadInput sample', () => {
  it('左摇杆向左为负,与键盘 A/左键同号', () => {
    const rig = makeRig();
    rig.pad.axes[0] = -0.9;
    const frame = createInputFrame();
    rig.input.sample(frame);
    expect(frame.steer).toBeLessThan(0);

    rig.pad.axes[0] = 0.9;
    rig.input.sample(frame);
    expect(frame.steer).toBeGreaterThan(0);
  });

  it('死区内的摇杆抖动不产生转向', () => {
    const rig = makeRig();
    rig.pad.axes[0] = GAMEPAD.stickDeadZone * 0.9;
    const frame = createInputFrame();
    rig.input.sample(frame);
    expect(frame.steer).toBe(0);
  });

  it('右扳机(7)给油门,左扳机(6)给刹车,且扳机死区生效', () => {
    const rig = makeRig();
    const frame = createInputFrame();

    rig.pad.buttons[7] = { pressed: false, value: GAMEPAD.triggerDeadZone / 2 };
    rig.input.sample(frame);
    expect(frame.throttle).toBe(0);

    rig.pad.buttons[7] = { pressed: true, value: 1 };
    rig.input.sample(frame);
    expect(frame.throttle).toBeCloseTo(1, 12);

    rig.pad.buttons[7] = { pressed: false, value: 0 };
    rig.pad.buttons[6] = { pressed: true, value: 0.6 };
    rig.input.sample(frame);
    expect(frame.throttle).toBe(0);
    // 刹车扳机走 reverse 字段,倒车语义与键盘 S 相同。
    expect(frame.reverse).toBeGreaterThan(0);
    expect(frame.reverse).toBeLessThan(1);
    expect(frame.airBrake).toBe(0);
  });

  it('A 键(0)给手刹 airBrake,按下为 1,松开为 0', () => {
    const rig = makeRig();
    const frame = createInputFrame();
    rig.pad.buttons[0] = { pressed: true, value: 1 };
    rig.input.sample(frame);
    expect(frame.airBrake).toBe(1);
    rig.pad.buttons[0] = { pressed: false, value: 0 };
    rig.input.sample(frame);
    expect(frame.airBrake).toBe(0);
  });
});

describe('GamepadInput 边沿按钮', () => {
  it('按下只回调一次,按住不重复,松开回调 pressed=false', () => {
    const rig = makeRig();
    rig.pad.buttons[2] = { pressed: true, value: 1 };
    rig.input.poll();
    rig.input.poll();
    rig.input.poll();
    expect(rig.events).toEqual([{ name: 'rewind', pressed: true }]);

    rig.pad.buttons[2] = { pressed: false, value: 0 };
    rig.input.poll();
    expect(rig.events).toEqual([
      { name: 'rewind', pressed: true },
      { name: 'rewind', pressed: false },
    ]);
  });

  it('按钮编号映射正确', () => {
    const rig = makeRig();
    const map: [number, GamepadButtonName][] = [
      [0, 'confirm'],
      [1, 'back'],
      [2, 'rewind'],
      [3, 'camera'],
      [8, 'line'],
      [9, 'pause'],
      [12, 'up'],
      [13, 'down'],
      [14, 'left'],
      [15, 'right'],
    ];
    for (const [index, name] of map) {
      rig.pad.buttons[index] = { pressed: true, value: 1 };
      rig.input.poll();
      rig.pad.buttons[index] = { pressed: false, value: 0 };
      rig.input.poll();
      expect(rig.events.at(-2)).toEqual({ name, pressed: true });
    }
  });

  it('摇杆推过阈值只触发一次,不推回不重复,回到释放阈值以内后可以再次触发', () => {
    const rig = makeRig();
    const push = GAMEPAD.navPushThreshold;
    const release = GAMEPAD.navReleaseThreshold;

    // 推到刚好不够阈值:不触发。
    rig.pad.axes[1] = push - 0.05;
    rig.input.poll();
    expect(rig.events).toEqual([]);

    // 推过阈值:下方向触发一次。
    rig.pad.axes[1] = 0.95;
    rig.input.poll();
    rig.input.poll();
    expect(rig.events).toEqual([{ name: 'down', pressed: true }]);

    // 回到释放阈值之上但没到以内:仍然锁定,再推不触发。
    rig.pad.axes[1] = release + 0.05;
    rig.input.poll();
    rig.pad.axes[1] = 0.95;
    rig.input.poll();
    expect(rig.events).toHaveLength(1);

    // 回到释放阈值以内后重新武装。
    rig.pad.axes[1] = 0;
    rig.input.poll();
    rig.pad.axes[1] = 0.95;
    rig.input.poll();
    expect(rig.events).toHaveLength(2);
  });

  it('上下左右的轴与符号正确:轴 1 负为上,轴 0 负为左', () => {
    const rig = makeRig();
    rig.pad.axes[1] = -0.95;
    rig.input.poll();
    expect(rig.events.at(-1)).toEqual({ name: 'up', pressed: true });

    rig.pad.axes[1] = 0;
    rig.input.poll();
    rig.pad.axes[0] = -0.95;
    rig.input.poll();
    expect(rig.events.at(-1)).toEqual({ name: 'left', pressed: true });
  });
});

describe('GamepadInput 拔插', () => {
  it('拔掉手柄后 sample 全部归零,连接状态变为 false', () => {
    const rig = makeRig();
    const frame = createInputFrame();
    rig.pad.axes[0] = -0.9;
    rig.pad.buttons[7] = { pressed: true, value: 1 };
    rig.pad.buttons[0] = { pressed: true, value: 1 };
    rig.input.sample(frame);
    expect(frame.throttle).toBeGreaterThan(0);

    rig.pads.length = 0;
    rig.pads.push(null);
    expect(rig.input.connected).toBe(false);
    rig.input.sample(frame);
    expect(frame.throttle).toBe(0);
    expect(frame.reverse).toBe(0);
    expect(frame.steer).toBe(0);
    expect(frame.airBrake).toBe(0);
  });

  it('拔掉后重新插上,边沿状态已重置,仍然按住的按钮会再次触发', () => {
    const rig = makeRig();
    rig.pad.buttons[9] = { pressed: true, value: 1 };
    rig.input.poll();
    expect(rig.events).toEqual([{ name: 'pause', pressed: true }]);

    rig.pads.length = 0;
    rig.pads.push(null);
    rig.input.poll();
    // 拔掉期间不补发松开事件,只是把状态清掉。
    expect(rig.events).toHaveLength(1);

    rig.pads.length = 0;
    rig.pads.push(asPad(rig.pad));
    rig.input.poll();
    expect(rig.events.at(-1)).toEqual({ name: 'pause', pressed: true });
  });
});

describe('GamepadInput 震动', () => {
  it('rumbleOn 为 false 时完全不发', () => {
    const rig = makeRig();
    rig.input.rumbleOn = false;
    rig.input.rumble(1, 1, 200);
    expect(rig.pad.rumbles).toEqual([]);
  });

  it('发出 dual-rumble 效果,强度钳到 0..1', () => {
    const rig = makeRig();
    rig.input.rumble(2, -1, 120.4);
    expect(rig.pad.rumbles).toEqual([
      { type: 'dual-rumble', duration: 120, strongMagnitude: 1, weakMagnitude: 0 },
    ]);
  });

  it('50ms 内重复同等强度不发,超过间隔后再发', () => {
    const rig = makeRig();
    rig.input.rumble(0.5, 0.5, 100);
    rig.clock.t += 10;
    rig.input.rumble(0.5, 0.5, 100);
    expect(rig.pad.rumbles).toHaveLength(1);

    rig.clock.t += GAMEPAD.rumbleMinInterval;
    rig.input.rumble(0.5, 0.5, 100);
    expect(rig.pad.rumbles).toHaveLength(2);
  });

  it('间隔之内更强的震动仍然会发', () => {
    const rig = makeRig();
    rig.input.rumble(0.3, 0.3, 100);
    rig.clock.t += 5;
    rig.input.rumble(0.9, 0.3, 100);
    expect(rig.pad.rumbles).toHaveLength(2);
  });

  it('playEffect reject 或同步抛错都被吞掉', async () => {
    const rig = makeRig();
    rig.pad.rumbleResult = 'reject';
    expect(() => rig.input.rumble(1, 1, 100)).not.toThrow();
    // 让 reject 的 catch 跑完,否则未处理的 rejection 会在测试结束时报错。
    await Promise.resolve();

    rig.pad.rumbleResult = 'throw';
    rig.clock.t += GAMEPAD.rumbleMinInterval;
    expect(() => rig.input.rumble(1, 1, 100)).not.toThrow();
  });
});

describe('GamepadInput 缺少 API', () => {
  it('Node 里没有 navigator.getGamepads 时默认读取为空,各接口都安全', () => {
    const input = new GamepadInput();
    const frame = createInputFrame();
    frame.throttle = 1;
    expect(input.connected).toBe(false);
    input.sample(frame);
    expect(frame.throttle).toBe(0);
    expect(() => input.poll()).not.toThrow();
    expect(() => input.rumble(1, 1, 100)).not.toThrow();
  });

  it('read 返回的手柄列表全为 null 时视为未连接', () => {
    const input = new GamepadInput({ read: () => [null, null] });
    expect(input.connected).toBe(false);
  });

  it('没有震动执行器的手柄上 rumble 是空操作', () => {
    const bare: GamepadLike = { axes: [0, 0, 0, 0], buttons: [] };
    const input = new GamepadInput({ read: () => [bare] });
    expect(input.connected).toBe(true);
    expect(() => input.rumble(1, 1, 100)).not.toThrow();
  });
});
