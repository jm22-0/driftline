import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { LapTimes } from '../../src/game/lapTimes';
import { initPhysics } from '../../src/game/physics';
import { nextSession, rollingArc } from '../../src/game/raceEvent';
import { RacingPilot } from '../../src/game/racingPilot';
import { gridPose } from '../../src/game/startGrid';
import type { TrackLayout } from '../../src/game/trackLayout';
import { RACE_FORMAT, TIMED } from '../../src/game/tuning';
import { forecastDamp } from '../../src/game/weather';
import { World } from '../../src/game/world';

const DT = 1 / 60;
const SEED = 154;

/** 让电脑替玩家开,直到 `done`。返回走了多少秒。 */
function drive(world: World, pilot: RacingPilot, done: () => boolean, limit: number): number {
  const frame = createInputFrame();
  for (let t = 0; t < limit; t += DT) {
    if (done()) return t;
    pilot.drive(world.vehicle, frame, world.rivals);
    world.update(frame, DT);
  }
  throw new Error(`${limit} 秒还没到`);
}

describe('成绩表', () => {
  const row = (distance: number): { id: string; distance: number; laps: number; position: number; gapToLeader: number; gapToAhead: number; gapToBehind: number } =>
    ({ id: '', distance, laps: 0, position: 0, gapToLeader: 0, gapToAhead: 0, gapToBehind: 0 });

  it('过第一次线才开始掐,只留最快的一圈', () => {
    const times = new LapTimes(3);
    const rows = [row(-800), row(-100), row(500)];
    times.reset(rows, 1000);
    const at = (now: number, a: number, b: number): void => {
      (rows[1] as { distance: number }).distance = a;
      (rows[2] as { distance: number }).distance = b;
      times.update(rows, 1000, now);
    };
    at(5, 1, 900);
    at(10, 200, 1001);
    expect(times.best).toEqual([0, 0, 0]);
    at(40, 1001, 1900);
    at(50, 1400, 2001);
    expect(times.best).toEqual([0, 35, 40]);
    expect(times.order).toEqual([1, 2, 0]);
    at(90, 2001, 3001);
    expect(times.best).toEqual([0, 35, 40]);
    times.set(0, 34);
    times.set(0, 39);
    expect(times.order).toEqual([0, 1, 2]);
    expect(times.best[0]).toBe(34);
  });
});

it('练习之后是排位,排位之后是正赛,正赛和计时赛后面没有了', () => {
  expect([nextSession('practice'), nextSession('qualifying'), nextSession('race'), nextSession('trial')]).toEqual(['qualifying', 'race', null, null]);
});

it('计时的几节:玩家在线前起步,八台车沿赛道散开', () => {
  const arcs = Array.from({ length: 8 }, (_, i) => rollingArc(4800, i, 8));
  expect(arcs[0]).toBe(4800 - TIMED.rollFrom);
  const gaps = arcs.map((arc, i) => ((arcs[(i + 1) % 8] as number) - arc + 4800) % 4800);
  for (const gap of gaps.slice(0, 7)) expect(gap).toBeCloseTo((4800 * TIMED.spread) / 7, 6);
  // 玩家身后那一段最空。
  expect(gaps[7]).toBeCloseTo(4800 * (1 - TIMED.spread), 6);
});

describe('在赛道上', () => {
  beforeAll(() => initPhysics());

  it('计时赛少了七辆车,天气还是这条赛道的天气', () => {
    for (const seed of [SEED, 107]) {
      const world = new World(new Rng(seed), 'race', { skipCountdown: true, alone: true });
      expect(world.rivals.length).toBe(0);
      expect(world.weather.damp, String(seed)).toBe(forecastDamp(seed));
    }
  });

  it('排位跑两圈就收,成绩定发车格,正赛照这个顺序排', () => {
    const world = new World(new Rng(SEED), 'race', { skipCountdown: true });
    const track = world.track as TrackLayout;
    world.startEvent('weekend');
    expect(world.format).toBe('practice');
    expect(world.session?.totalLaps).toBe(Infinity);
    world.nextSession();
    expect(world.format).toBe('qualifying');
    const pilot = new RacingPilot(track, 1, 0, 0);
    drive(world, pilot, () => world.race?.outLap === false, 60);
    expect(world.race?.laps).toBe(0);
    const from = world.session?.elapsed ?? 0;
    drive(world, pilot, () => world.session?.phase === 'finished', 260);
    const { times, session } = world;
    if (times === null || session === null) throw new Error('没有成绩表');
    expect(session.results.map(({ id }) => id)).toEqual(times.order.map((i) => (i === 0 ? 'player' : `rival${i - 1}`)));
    // 每个对手都来得及跑出一圈,而且像样。
    for (const best of times.best) {
      expect(best).toBeGreaterThan(70);
      expect(best).toBeLessThan(120);
    }
    expect(session.elapsed - from).toBeGreaterThan((times.best[0] ?? 0) * 2 - 0.1);

    const order = [...times.order];
    world.nextSession();
    expect(world.format).toBe('race');
    expect(world.timed).toBe(false);
    order.forEach((car, slot) => {
      const pose = gridPose(track, slot);
      const { position } = [world.vehicle, ...world.rivals][car] as typeof world.vehicle;
      expect(Math.hypot(position.x - pose.x, position.z - pose.z)).toBeLessThan(0.01);
    });
    expect(world.session?.totalLaps).toBe(RACE_FORMAT.lapCount);
    expect(world.poleRival).toBe((order[0] ?? 0) - 1);
    expect(world.upcoming).toBeNull();
  });

  it('跳过排位:没有成绩,从最后一位发车', () => {
    const world = new World(new Rng(SEED), 'race', { skipCountdown: true });
    world.startEvent('weekend');
    world.nextSession();
    world.nextSession();
    const pose = gridPose(world.track as TrackLayout, world.rivals.length);
    expect(Math.hypot(world.vehicle.position.x - pose.x, world.vehicle.position.z - pose.z)).toBeLessThan(0.01);
  });

  it('计时赛:场上只有自己,一直跑下去,每圈都是新胎和同样的油', () => {
    const world = new World(new Rng(SEED), 'race', { skipCountdown: true, alone: true });
    world.startEvent('trial');
    expect(world.rivals).toHaveLength(0);
    const fuel = world.vehicle.fuel.litres;
    const pilot = new RacingPilot(world.track as TrackLayout, 1, 0, 0);
    drive(world, pilot, () => world.race?.laps === 1, 200);
    expect(world.vehicle.fuel.litres).toBeCloseTo(fuel, 2);
    expect(world.vehicle.condition.tireWear).toBeLessThan(0.001);
    const first = world.race?.lastLapTime ?? 0;
    expect(first).toBeGreaterThan(70);
    drive(world, pilot, () => world.race?.laps === 2, 200);
    expect(world.session?.phase).toBe('running');
    // 倒带、冷胎都没有,两圈应该差不多。
    expect(Math.abs((world.race?.lastLapTime ?? 0) - first)).toBeLessThan(3);
  });
});
