import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { actionOf, keyOf, rebind, resetKeys } from '../../src/core/keyBindings';
import { Rng } from '../../src/core/rng';
import { DEFAULT_SETUP, parseSetup, type Setup } from '../../src/game/setup';
import { initPhysics } from '../../src/game/physics';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

describe('比赛设置', () => {
  it('读不懂的那一项用默认的,别的照留', () => {
    expect(parseSetup(null)).toEqual(DEFAULT_SETUP);
    expect(parseSetup({ laps: 10, rivals: 'boss', abs: false, damage: 'off' })).toEqual({ ...DEFAULT_SETUP, laps: 10, abs: false, damage: 'off' });
    expect(parseSetup({ safetyCar: false }).safetyCar).toBe(false);
    expect(parseSetup({ safetyCar: 'no' }).safetyCar).toBe(true);
    expect(parseSetup({ laps: 1e9 }).laps).toBe(DEFAULT_SETUP.laps);
  });

  const drive = (setup?: Setup): World => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true, ...(setup === undefined ? {} : { setup }) });
    const input = { ...createInputFrame(), throttle: 1 };
    for (let i = 0; i < 420; i++) world.update(i < 300 ? input : { ...input, throttle: 0, airBrake: 1 }, 1 / 60);
    return world;
  };

  // 两条都要拿它比,只开一次。
  let base: World | null = null;
  const plainDrive = (): World => (base ??= drive());

  it('不改设置就和以前逐位相同', () => {
    const plain = plainDrive();
    const same = drive(DEFAULT_SETUP);
    expect(same.vehicle.position.toArray()).toEqual(plain.vehicle.position.toArray());
    expect(same.rivals.map((r) => r.position.toArray())).toEqual(plain.rivals.map((r) => r.position.toArray()));
  }, 30_000);

  it('关掉 ABS 刹车时轮子会抱死', () => {
    const plain = plainDrive();
    const locked = drive({ ...DEFAULT_SETUP, abs: false, laps: 1, damage: 'off' });
    expect(locked.vehicle.absActive).toBe(false);
    expect(plain.vehicle.position.distanceTo(locked.vehicle.position)).toBeGreaterThan(0.5);
    expect(locked.session?.totalLaps).toBe(1);
  }, 30_000);

  it('损伤关掉就撞不坏,减轻只坏一部分', () => {
    const hurt = (damage: Setup['damage']): number => {
      const { condition } = new World(new Rng(110), 'race', { setup: { ...DEFAULT_SETUP, damage } }).vehicle;
      condition.crush(8000, 1, 0, false);
      return condition.zones.front;
    };
    expect(hurt('off')).toBe(0);
    expect(hurt('reduced')).toBeGreaterThan(0);
    expect(hurt('reduced')).toBeLessThan(hurt('full'));
  }, 30_000);
});

describe('改键', () => {
  afterEach(resetKeys);

  it('换了新键旧键就不管用;撞上另一个动作的键就对调;别处在用的不给', () => {
    expect(rebind('throttle', 'KeyI')).toBe(true);
    expect([actionOf('KeyI'), actionOf('KeyW'), actionOf('ArrowUp')]).toEqual(['throttle', undefined, 'throttle']);
    expect(rebind('throttle', 'KeyS')).toBe(true);
    expect([keyOf('throttle'), keyOf('reverse')]).toEqual(['KeyS', 'KeyI']);
    expect(rebind('reverse', 'KeyR')).toBe(false);
    expect(actionOf('toString')).toBeUndefined();
  });
});
