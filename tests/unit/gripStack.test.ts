import { beforeAll, describe, expect, it } from 'vitest';
import type { InputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { applyService } from '../../src/game/pitStrategy';
import { CONDITION, TIRE, TYRE_HEAT } from '../../src/game/tuning';
import { TyreHeat } from '../../src/game/tyreHeat';
import { tyreGripScale } from '../../src/game/tyres';
import { weatherGripScale } from '../../src/game/weather';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

/** 这个种子天生下雨。 */
const WET_SEED = 107;

function pedals(step: number): InputFrame {
  return { throttle: step % 170 < 140 ? 1 : 0, reverse: 0, steer: Math.sin(step / 40) * 0.12, airBrake: step % 170 > 150 ? 0.6 : 0 };
}

describe('抓地的几个乘数叠在一起', () => {
  it('天气、胎种、胎温、路面、磨损各乘一次', () => {
    const world = new World(new Rng(WET_SEED), 'race', { skipCountdown: true });
    const car = world.vehicle;
    const { weather } = world as unknown as { weather: Parameters<typeof weatherGripScale>[0] };
    car.condition.tireWear = 0.5;
    car.setRoadGrip(0.8);
    const wear = 1 - CONDITION.tireGripLoss * 0.5;
    expect(car.gripScale).toBeCloseTo(weatherGripScale(weather) * tyreGripScale('wet', weather.damp) * car.tyres.gripScale * wear * 0.8, 12);
    expect((car as unknown as { mu: number }).mu).toBeCloseTo(TIRE.mu0 * car.gripScale, 12);
  });

  it('雨天头一次发车就装着雨胎;重开也是', () => {
    const world = new World(new Rng(WET_SEED), 'race', { skipCountdown: true });
    const cars = [world.vehicle, ...world.rivals];
    expect(cars.map((c) => c.tyre)).toEqual(cars.map(() => 'wet'));
    for (const car of cars) car.fitTyre('dry');
    world.spawnAtStart();
    expect(cars.map((c) => c.tyre)).toEqual(cars.map(() => 'wet'));
  });

  it('暖胎圈跑完再摆回发车格,胎是热的;暖胎圈自己从凉胎开始', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true });
    world.spawnAtStart(true);
    expect(world.vehicle.tyres.front).toBe(TYRE_HEAT.coolStartC);
    world.endFormation();
    for (const car of [world.vehicle, ...world.rivals]) expect(car.tyres.gripScale).toBe(1);
  });

  it('换胎把种类、磨损、温度一起换掉', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true });
    for (const car of [world.vehicle, world.rivals[0]!]) {
      car.condition.tireWear = 0.7;
      car.tyres.front = car.tyres.rear = 150;
      applyService(car, { refuelLitres: 0, changeTires: true, tyre: 'wet', repair: false, seconds: 8 });
      expect(car.tyre).toBe('wet');
      expect(car.condition.tireWear).toBe(0);
      expect(car.tyres.front).toBe(TYRE_HEAT.blanketC + TYRE_HEAT.wetWindowShiftC);
      expect(car.tyres.rear).toBe(car.tyres.front);
    }
  });

  it('雨胎在湿路上正常跑能待在窗口里,到了干路上会过热', () => {
    const drive = (damp: number): TyreHeat => {
      const tyres = new TyreHeat();
      tyres.suit(TYRE_HEAT.wetWindowShiftC);
      tyres.startRace(false);
      for (let i = 0; i < 60 * 60; i++) tyres.update(FIXED_DT, damp > 0 ? 0.8 : 0.9, 40, 0.1, 25, damp);
      return tyres;
    };
    expect(drive(0.8).gripScale).toBe(1);
    expect(drive(0).gripScale).toBeLessThan(0.99);
  });

  it('雨里倒带再照样开一遍,胎温和路面乘数也逐位一样', () => {
    const world = new World(new Rng(WET_SEED), 'race', { skipCountdown: true, rewind: true });
    const cars = [world.vehicle, ...world.rivals];
    const look = (): number[] => cars.flatMap((c) => [c.position.x, c.position.z, c.tyres.front, c.tyres.rear, c.gripScale, c.condition.tireWear]);
    const log: number[][] = [];
    const run = (from: number, to: number): void => {
      for (let i = from; i < to; i++) {
        world.update(pedals(i), FIXED_DT);
        log[i] = look();
      }
    };
    run(0, 600);
    const first = log.slice();
    expect(world.pressRewind()).toBe(true);
    world.releaseRewind();
    for (let i = 0; i < 2000 && world.rewinding; i++) {
      world.update(pedals(0), FIXED_DT);
      world.present(1);
    }
    const now = look();
    const at = first.findIndex((p) => p[0] === now[0] && p[1] === now[1]);
    expect(at).toBeGreaterThan(0);
    expect(now).toEqual(first[at]);
    run(at + 1, 600);
    expect(log[599]).toEqual(first[599]);
  }, 120000);
});
