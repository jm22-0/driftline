import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import type { GroundQuery } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { CAR, ROLLOVER } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';
import { World } from '../../src/game/world';

beforeAll(async () => {
  await initPhysics();
});

const ground = (loose: number): GroundQuery => ({
  sample(_x, _z, out): void {
    out.height = 0;
    out.normalX = 0;
    out.normalY = 1;
    out.normalZ = 0;
    out.lateral = 0;
    out.arc = 0;
    out.onTrack = loose === 0;
    out.inPit = false;
    out.loose = loose;
    out.wallLeft = -Infinity;
    out.wallRight = Infinity;
  },
});

/** 从里面推一把。车身状态是私有的,测试直接改刚体。 */
function shove(car: Vehicle, physics: Physics, v: [number, number, number], w: [number, number, number] = [0, 0, 0]): void {
  const { body } = car as unknown as { body: Parameters<Physics['setVelocity']>[0] };
  physics.setVelocity(body, ...v, ...w);
}

function upright(car: Vehicle): number {
  const { x, z } = car.orientation;
  return 1 - 2 * (x * x + z * z);
}

/** 横着滑 8 秒。 */
function slide(speed: number, loose: number): { lowest: number; deepest: number; log: number[]; car: Vehicle } {
  const physics = new Physics();
  const car = new Vehicle(ground(loose), physics);
  car.reset(0, 0, 0);
  shove(car, physics, [speed, 0, 0]);
  const input = createInputFrame();
  const log: number[] = [];
  let lowest = 1;
  let deepest = Infinity;
  for (let i = 0; i < 480; i++) {
    car.update(input, FIXED_DT);
    lowest = Math.min(lowest, upright(car));
    deepest = Math.min(deepest, car.position.y);
    log.push(car.position.x, car.position.y, car.orientation.z);
  }
  return { lowest, deepest, log, car };
}

describe('翻车', () => {
  it('横着冲进碎石会绊翻;沥青上滑、慢慢滑进碎石都不会', () => {
    expect(slide(120 / 3.6, 1).lowest).toBeLessThan(0);
    expect(slide(180 / 3.6, 0).lowest).toBeGreaterThan(0.95);
    expect(slide(60 / 3.6, 1).lowest).toBeGreaterThan(0.95);
  });

  it('车身顶得住地,不沉下去;同样的开头翻出来一模一样', () => {
    const one = slide(180 / 3.6, 1);
    expect(one.deepest).toBeGreaterThan(0.1);
    expect(one.log).toEqual(slide(180 / 3.6, 1).log);
  });

  it('四脚朝天滑一阵就停,记着躺了多久;重置之后从头来', () => {
    const physics = new Physics();
    const car = new Vehicle(ground(0), physics);
    car.reset(0, 0, 0);
    car.tumbling = true;
    shove(car, physics, [0, 4.5, 12], [0, 0, 4]);
    const input = createInputFrame();
    let scraped = 0;
    let hits = 0;
    for (let i = 0; i < 900 && car.restTime < ROLLOVER.rightAfter; i++) {
      car.update(input, FIXED_DT);
      scraped = Math.max(scraped, car.hullSlide);
      hits += car.bumpSpeed > 0 ? 1 : 0;
    }
    expect(upright(car)).toBeLessThan(ROLLOVER.lying);
    expect(car.restTime).toBeGreaterThanOrEqual(ROLLOVER.rightAfter);
    expect(car.position.y).toBeGreaterThan(CAR.bodyHeight / 2);
    expect(scraped).toBeGreaterThan(5);
    expect(hits).toBeGreaterThan(0);
    expect(hits).toBeLessThan(8);
    expect(car.condition.damage).toBeGreaterThan(0);
    // 底朝天躺下来的车,车顶一定瘪了。
    expect(car.condition.zones.roof).toBeGreaterThan(0.2);
    car.reset(0, 0, 0);
    expect(car.restTime).toBe(0);
    expect(car.tumbling).toBe(false);
  });

  // 造一个世界在忙的机器上就要十几秒,和跑比赛分开算时间。
  let world: World;
  beforeAll(() => {
    world = new World(new Rng(110), 'race', { skipCountdown: true, safety: false });
  }, 30000);

  it('比赛里翻了会就近扶正,玩家和对手都一样', () => {
    const input = createInputFrame();
    for (let i = 0; i < 10; i++) world.update(input, FIXED_DT);
    const { physics } = world as unknown as { physics: Physics };
    const cars = [world.vehicle, world.rivals[0] as Vehicle];
    const at = cars.map((car) => {
      const { body } = car as unknown as { body: Parameters<Physics['setVelocity']>[0] };
      physics.restoreTransform(body, car.position.x, car.position.y + 1, car.position.z, 0, 0, 1, 0);
      physics.setVelocity(body, 0, 0, 0, 0, 0, 0);
      return car.position.clone();
    });
    world.update(input, FIXED_DT);
    for (const car of cars) expect(upright(car)).toBeLessThan(-0.9);
    for (let i = 0; i < 60 * 6; i++) world.update(input, FIXED_DT);
    cars.forEach((car) => expect(upright(car)).toBeGreaterThan(0.9));
    expect(world.vehicle.position.distanceTo(at[0] as (typeof at)[0])).toBeLessThan(20);
  });
});
