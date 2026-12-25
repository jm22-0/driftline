import { FogExp2, type Mesh, type MeshStandardMaterial, PerspectiveCamera, type ShaderMaterial } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { type Moment, RaceMoments } from '../../src/audio/raceMoments';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { Stage } from '../../src/game/stage';
import { WEATHER_SHIFT } from '../../src/game/tuning';
import { type WeatherShift, createWeather, dampAt, dampened, planShift, rainOf, rainShare, weatherGripScale } from '../../src/game/weather';
import { World } from '../../src/game/world';

const START: WeatherShift = { kind: 'start', at: 50, peak: 0.8 };
const STOP: WeatherShift = { kind: 'stop', at: 50, peak: 0.8 };

describe('半路变天', () => {
  it('雨先来,路后湿;雨停了路慢慢干,干得比湿得慢', () => {
    expect(rainShare(START, 50)).toBe(0);
    expect(dampAt(START, 50 + WEATHER_SHIFT.lag)).toBe(0);
    expect(rainShare(START, 200)).toBe(1);
    expect(dampAt(START, 300)).toBeCloseTo(0.8, 2);
    expect(rainShare(STOP, 0)).toBe(1);
    expect(rainShare(STOP, 200)).toBe(0);
    expect(dampAt(STOP, 0)).toBe(0.8);
    const wet = dampAt(START, 110) / 0.8;
    const dried = 1 - dampAt(STOP, 110) / 0.8;
    expect(dried).toBeLessThan(wet);
    for (let t = 0; t < 300; t++) {
      expect(dampAt(START, t + 1)).toBeGreaterThanOrEqual(dampAt(START, t));
      expect(dampAt(STOP, t + 1)).toBeLessThanOrEqual(dampAt(STOP, t));
    }
  });

  it('湿了抓地就少,干了就回来;换成原来的湿度一点不变', () => {
    const base = createWeather(new Rng(3), 30);
    const out = { ...base };
    dampened(base, base.damp, out);
    expect(out.trackTempC).toBeCloseTo(base.trackTempC, 10);
    dampened(base, 0.8, out);
    const wet = weatherGripScale(out);
    dampened(base, 0, out);
    expect(weatherGripScale(out)).toBeGreaterThan(wet);
  });

  it('有的场变、有的场不变;变的时间留得出前后', () => {
    const plans = Array.from({ length: 400 }, (_, i) => planShift(i % 2 === 0 ? 0 : 0.7, new Rng(i)));
    const dry = plans.filter((_, i) => i % 2 === 0);
    const wet = plans.filter((_, i) => i % 2 === 1);
    expect(dry.filter((p) => p !== null).length / dry.length).toBeCloseTo(WEATHER_SHIFT.startChance, 0.8);
    expect(dry.some((p) => p?.kind === 'stop')).toBe(false);
    expect(new Set(wet.map((p) => p?.kind)).size).toBe(3);
    for (const p of plans) {
      if (p === null) continue;
      expect(p.at).toBeGreaterThanOrEqual(WEATHER_SHIFT.window[0]);
      expect(p.at).toBeLessThanOrEqual(WEATHER_SHIFT.window[1]);
      expect(rainOf(p.peak)).toBeGreaterThan(0);
    }
  });

  it('解说只报变化,开局什么样不报', () => {
    const told: string[] = [];
    const moments = new RaceMoments((m: Moment) => told.push(m.kind));
    const rows = [{ position: 1, laps: 0, gapToAhead: 0, gapToBehind: 5 }];
    const player = { wallNormalSpeed: 0, bumpSpeed: 0, onTrack: true, inPit: false, groundSpeed: 40, lateralSpeed: 0, condition: { damage: 0 }, fuel: { fraction: 1 }, overturned: false };
    const at = (raining: number, overturned = false): void =>
      moments.update({ session: { phase: 'running', totalLaps: 3 }, standings: { rows }, raining }, { ...player, overturned }, [], FIXED_DT);
    for (let i = 0; i < 60; i++) at(0);
    expect(told).not.toContain('rainStart');
    for (let i = 0; i < 60; i++) at(0.5);
    for (let i = 0; i < 60; i++) at(0);
    for (let i = 0; i < 60; i++) at(0, true);
    expect(told.filter((k) => ['rainStart', 'rainStop', 'roll'].includes(k))).toEqual(['rainStart', 'rainStop', 'roll']);
  });
});

describe('世界里的变天', () => {
  const early: WeatherShift = { kind: 'start', at: 1, peak: 0.8 };
  let world: World;
  beforeAll(async () => {
    await initPhysics();
    const rng = new Rng(110);
    const stage = new Stage(rng, 'race', false, rainOf(early.peak), early);
    world = new World(rng, 'race', { skipCountdown: true, safety: false, rewind: true, replay: true }, stage);
  }, 30000);

  it('干着发车,下起来之后路面、抓地、雨丝、雨刮一起变;倒带会倒干', () => {
    const input = createInputFrame();
    const go = (n: number): void => {
      for (let i = 0; i < n; i++) world.update(input, FIXED_DT);
      world.present(1);
    };
    const road = (): number => {
      let shade = 1;
      world.scene.traverse((o) => {
        if (o.userData['roadSurface'] === true) shade = ((o as Mesh).material as MeshStandardMaterial).color.r;
      });
      return shade;
    };
    const rain = world.scene.getObjectByName('rain');
    const screen = world.scene.getObjectByName('windscreen')?.children[0] as Mesh;
    const wiping = (): number => (screen.material as ShaderMaterial).uniforms['wiping']?.value as number;
    const density = (): number => (world.scene.fog as FogExp2).density;
    go(10);
    expect(world.raining).toBe(0);
    expect(rain?.visible).toBe(false);
    expect(wiping()).toBe(0);
    const [grip, shade, mist] = [world.vehicle.gripScale, road(), density()];
    go(60 * 14);
    expect(world.raining).toBeGreaterThan(0.2);
    expect(rain?.visible).toBe(true);
    expect(wiping()).toBe(1);
    expect(world.vehicle.gripScale).toBeLessThan(grip);
    expect(road()).toBeLessThan(shade);
    expect(density()).toBeGreaterThan(mist);
    const soaked = world.weather.damp;
    // 看录像时天气跟着录像走,不是一上来就是冲线那一刻的湿地。
    const wet = road();
    world.beginReplay(new PerspectiveCamera());
    for (const [time, raining, colour] of [[0.5, 0, shade], [14, world.raining, wet]] as const) {
      world.replay?.pose(time);
      world.presentReplay(time, 0);
      expect(world.raining).toBeCloseTo(raining, 1);
      expect(rain?.visible).toBe(raining > 0);
      expect(road()).toBeCloseTo(colour, 2);
    }
    world.endReplay();
    expect(world.weather.damp).toBe(soaked);
    world.pressRewind();
    go(60 * 3);
    expect(world.weather.damp).toBeLessThan(soaked);
    world.releaseRewind();
  }, 30000);
});
