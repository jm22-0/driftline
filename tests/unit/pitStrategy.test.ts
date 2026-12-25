import { beforeAll, describe, expect, it } from 'vitest';
import type { InputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { RacingPilot } from '../../src/game/racingPilot';
import { pitReason } from '../../src/game/pitStrategy';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

const idle: InputFrame = { throttle: 0, reverse: 0, steer: 0, airBrake: 0 };

describe('对手进站', () => {
  it('最后一圈只有开不动了才进;好车不进', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true });
    const car = world.rivals[0]!;
    expect(pitReason(car, 0, 0, 3, 0, 3000)).toBeNull();
    car.condition.zones.front = car.condition.zones.left = car.condition.zones.right = car.condition.zones.rear = 0.6;
    expect(pitReason(car, 0, 0, 3, 0, 3000)).toBe('damage');
    expect(pitReason(car, 0, 2, 3, 0, 3000)).toBeNull();
  });

  const run = (seed: number, rain: boolean): { world: World; seconds: number; stops: number[]; rejoined: boolean[] } => {
    const world = new World(new Rng(seed), 'race', { skipCountdown: true });
    const pilot = new RacingPilot((world as unknown as { track: ConstructorParameters<typeof RacingPilot>[0] }).track);
    const input = { ...idle };
    if (!rain) {
      const zones = world.rivals[2]!.condition.zones;
      zones.front = zones.rear = zones.left = zones.right = 0.6;
    }
    const stopped = world.rivals.map(() => 0);
    const rejoined = world.rivals.map(() => false);
    let step = 0;
    // 进站途中吃到的损伤,和每次进站从接管到交还的时间。
    let hurt = 0;
    const before = world.rivals.map(() => 0);
    const busy = world.rivals.map(() => 0);
    for (; step < 60 * 420; step++) {
      // 雨:直接让路面湿透,不靠找一个会变天的种子。
      if (rain && step === 600) {
        const w = world as unknown as { weather: { damp: number }; cars: { setWeather(x: unknown): void }[] };
        w.weather.damp = 0.8;
        for (const car of w.cars) car.setWeather(w.weather);
      }
      pilot.drive(world.vehicle, input, [world.vehicle, ...world.rivals]);
      world.update(input, FIXED_DT);
      world.crew!.cars.forEach((c, i) => {
        const damage = world.rivals[i]!.condition.damage;
        if (world.rivals[i]!.inPit && c.stage !== 'racing') {
          busy[i]! += FIXED_DT;
          hurt = Math.max(hurt, damage - before[i]!);
        }
        before[i] = damage;
        if (c.stop.stops > stopped[i]!) stopped[i] = c.stop.stops;
        if (stopped[i]! > 0 && c.stage === 'racing' && !world.rivals[i]!.inPit) rejoined[i] = true;
      });
      if (world.session!.phase === 'finished') break;
    }
    console.log('lane', busy.map((b) => b.toFixed(1)).join(), 'hurt', hurt.toFixed(3));
    expect(hurt).toBeLessThan(0.02);
    return { world, seconds: step * FIXED_DT, stops: stopped, rejoined };
  };

  it('撞坏的对手进站修好再回到赛道,好车大多不进', () => {
    const { world, stops, rejoined, seconds } = run(110, false);
    console.log('dry', seconds.toFixed(0), stops.join(), world.standings!.order.map((r) => `${r.id}:${r.laps}`).join(' '));
    expect(stops[2]).toBe(1);
    expect(rejoined[2]).toBe(true);
    expect(world.rivals[2]!.condition.damage).toBeLessThan(0.3);
    expect(stops.filter((s) => s > 0).length).toBeLessThanOrEqual(3);
  });

  it('下雨后对手进站换雨胎', () => {
    const { world, stops, rejoined } = run(110, true);
    const wet = world.rivals.filter((r) => r.tyre === 'wet').length;
    console.log('rain', stops.join(), wet, rejoined.join());
    expect(wet).toBeGreaterThanOrEqual(3);
  });
});

describe('玩家在车位里', () => {
  it('别人照开,不会一起松手', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true });
    for (let i = 0; i < 60 * 6; i++) world.update(idle, FIXED_DT);
    world.vehicle.condition.tireWear = 0.5;
    world.spawnAtPit('box');
    const stop = { ...idle, airBrake: 1 };
    let serviced = 0;
    let driven = 0;
    for (let i = 0; i < 60 * 12 && serviced < 180; i++) {
      world.update(stop, FIXED_DT);
      if (world.pit.phase !== 'servicing') continue;
      serviced++;
      if (world.rivalControls.some((c) => c.throttle > 0 || c.airBrake > 0)) driven++;
    }
    expect(serviced).toBe(180);
    expect(driven).toBe(180);
  });

  it('安全车停的地方让出快车道', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true, safety: true });
    expect(world.safety!.lateralAt(0)).toBeGreaterThan(world.pitLane!.boxLateralMin);
    expect(world.safety!.lateralAt(200)).toBeLessThan(world.pitLane!.lateralMin);
  });
});
