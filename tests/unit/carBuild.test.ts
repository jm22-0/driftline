import { beforeAll, describe, expect, it } from 'vitest';
import { FIXED_DT } from '../../src/core/loop';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { buildKey, type CarBuild, offered, pace, parseBuild, PART_IDS, PART_OPTIONS, specOf, STOCK_BUILD } from '../../src/game/carBuild';
import { type CarSpec, compoundGrip, performanceOf, rideLength, STOCK_SPEC } from '../../src/game/carSpec';
import { Course } from '../../src/game/course';
import type { GroundHit, GroundQuery } from '../../src/game/groundQuery';
import { initPhysics, Physics } from '../../src/game/physics';
import { RacingPilot } from '../../src/game/racingPilot';
import { generateTrack } from '../../src/game/trackLayout';
import { Vehicle } from '../../src/game/vehicle';
import { BodyShape } from '../../src/gfx/carBody';
import { ALL_STYLES, baseOf, styleOf } from '../../src/gfx/carStyles';
import { createCraft } from '../../src/gfx/craft';
import { createPalette } from '../../src/gfx/palette';
import { Mesh } from 'three';

const FULL: CarBuild = parseBuild('wing.3-front.2-engine.3-exhaust.2-tyres.2-brakes.2-suspension.2-weight.2');

const flat: GroundQuery = {
  sample(_x: number, _z: number, out: GroundHit): void {
    Object.assign(out, { height: 0, normalX: 0, normalY: 1, normalZ: 0, onTrack: true, inPit: false, lateral: 0, arc: 0, segment: 0, tangentX: 0, tangentZ: 1, wallLeft: Number.NEGATIVE_INFINITY, wallRight: Number.POSITIVE_INFINITY });
  },
} as GroundQuery;

/** 在真实物理里量:0–100、0–200、100–0、静止时的车高。 */
function measure(spec: CarSpec): { sprint: number; pull: number; braking: number; ride: number } {
  const physics = new Physics();
  const car = new Vehicle(flat, physics, undefined, spec);
  const input = createInputFrame();
  const step = (): void => car.update(input, FIXED_DT);
  for (let i = 0; i < 120; i++) step();
  const ride = car.clearance;
  input.throttle = 1;
  let sprint = 0;
  while (car.groundSpeed < 100 / 3.6 && sprint < 20) {
    step();
    sprint += FIXED_DT;
  }
  let pull = sprint;
  while (car.groundSpeed < 200 / 3.6 && pull < 60) {
    step();
    pull += FIXED_DT;
  }
  input.throttle = 0;
  input.airBrake = 1;
  while (car.groundSpeed > 100 / 3.6) step();
  const from = car.position.z;
  for (let i = 0; i < 600 && car.groundSpeed > 0.3; i++) step();
  return { sprint, pull, braking: car.position.z - from, ride };
}

beforeAll(initPhysics);

describe('改装件', () => {
  it('坏数据当原厂,网址和存档两种写法读出来一样', () => {
    expect(parseBuild(null)).toEqual(STOCK_BUILD);
    expect(parseBuild('wing.9-engine.x-foo.1')).toEqual(STOCK_BUILD);
    expect(parseBuild(buildKey(FULL))).toEqual(FULL);
    expect(parseBuild(JSON.parse(JSON.stringify(FULL)))).toEqual(FULL);
  });

  it('原厂就是 CAR 本身;只换外观不算换了车', () => {
    expect(specOf(STOCK_BUILD)).toBe(STOCK_SPEC);
    const looks = parseBuild('rims.3-finish.5-rivals.1');
    expect(specOf(looks)).toBe(STOCK_SPEC);
    expect(pace(looks)).toBe('');
    expect(pace(FULL)).not.toBe('');
  });

  it('车库里写的数和真实物理量出来的对得上', () => {
    const stock = measure(STOCK_SPEC);
    const spec = specOf(FULL);
    const tuned = measure(spec);
    const [a, b] = [performanceOf(STOCK_SPEC), performanceOf(spec)];
    for (const key of ['sprint', 'pull', 'braking'] as const) {
      expect(tuned[key], key).toBeLessThan(stock[key]);
      expect(Math.abs(b[key] / a[key] - tuned[key] / stock[key]), key).toBeLessThan(0.08);
    }
    expect(tuned.ride).toBeCloseTo(rideLength(spec), 2);
    expect(stock.ride - tuned.ride).toBeGreaterThan(0.02);
  });

  it('光头胎干地更抓、湿地更滑,换上雨胎和原厂一样', () => {
    const spec = specOf(FULL);
    expect(compoundGrip(spec, 'dry', 0)).toBeCloseTo(1.1);
    expect(compoundGrip(spec, 'dry', 1)).toBeLessThan(1);
    expect(compoundGrip(spec, 'wet', 1)).toBe(1);
    expect(compoundGrip(STOCK_SPEC, 'dry', 0.37)).toBe(1);
  });

  it('AI 开满改的车跑得完一圈,不会一路撞墙', () => {
    const rng = new Rng(325);
    const layout = generateTrack(rng.fork());
    const course = new Course(layout, rng.fork());
    const physics = new Physics();
    const car = new Vehicle(course, physics, undefined, specOf(FULL));
    const start = layout.samples[0]!;
    car.reset(start.x, start.z, Math.atan2(start.tangentX, start.tangentZ));
    const pilot = new RacingPilot(layout);
    const input = createInputFrame();
    let gone = 0;
    let last = car.arc;
    let hits = 0;
    for (let i = 0; i < 60 * 200 && gone < layout.totalLength; i++) {
      pilot.drive(car, input, []);
      car.update(input, FIXED_DT);
      if (car.wallImpact > 0 && car.wallNormalSpeed > 3) hits++;
      const step = car.arc - last;
      if (Math.abs(step) < 50) gone += step;
      last = car.arc;
    }
    expect(gone).toBeGreaterThanOrEqual(layout.totalLength);
    expect(hits).toBeLessThanOrEqual(1);
  });
});

describe('改装车的外观', () => {
  it('没换外观件就是原来那一份车型,换了也记得自己从哪来', () => {
    expect(styleOf({ car: 'GT', build: STOCK_BUILD })).toBe(ALL_STYLES.GT);
    expect(styleOf({ car: 'GT', build: parseBuild('engine.2-tyres.1') })).toBe(ALL_STYLES.GT);
    const style = styleOf({ car: 'GT', build: FULL });
    expect(style).not.toBe(ALL_STYLES.GT);
    expect(baseOf(style)).toBe(ALL_STYLES.GT);
    expect(styleOf({ car: 'GT', build: FULL })).toBe(style);
  });

  it.each(Object.keys(ALL_STYLES) as (keyof typeof ALL_STYLES & Parameters<typeof offered>[0])[])('%s:每一档都造得出来,网格没有坏数', (car) => {
    const palette = createPalette(new Rng(1));
    const most = Math.max(...PART_IDS.map((id) => PART_OPTIONS[id].length));
    for (let level = 1; level < most; level++) {
      const build = { ...STOCK_BUILD } as Record<(typeof PART_IDS)[number], number>;
      for (const id of PART_IDS) if (offered(car, id).includes(level)) build[id] = level;
      const style = styleOf({ car, build });
      expect(new BodyShape(style).style).toBe(style);
      const craft = createCraft(new Rng(1), palette, style, null, { number: 7, design: 'Plain' });
      craft.group.traverse((child) => {
        if (!(child instanceof Mesh)) return;
        const position = child.geometry.getAttribute('position');
        for (let i = 0; i < position.count; i++) {
          if (!Number.isFinite(position.getX(i) + position.getY(i) + position.getZ(i))) throw new Error(`${car} 第 ${level} 档有坏顶点`);
        }
      });
      expect(craft.parts.some((part) => part.name === 'wing' || part.name === 'bumper')).toBe(true);
      craft.dispose();
    }
  });
});
