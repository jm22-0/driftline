import { describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { DRIVERS } from '../../src/game/drivers';
import type { RacingLine } from '../../src/game/racingLine';
import { RacingPilot } from '../../src/game/racingPilot';
import { temperamentOf } from '../../src/game/temperament';
import { type TrackLayout, generateTrack } from '../../src/game/trackLayout';
import { RACING_AI, TEMPERAMENT } from '../../src/game/tuning';
import type { Vehicle } from '../../src/game/vehicle';

interface Inside {
  line: RacingLine;
  passing: Vehicle | null;
  guardSide: number;
  lateSteps: number;
  liftSteps: number;
  wideSteps: number;
  wideSide: number;
  lapseRest: number;
}

const inside = (pilot: RacingPilot): Inside => pilot as unknown as Inside;

/** 在赛道第 `arc` 米、横向 `lateral` 米处摆一辆以 `speed` 直行的桩车。 */
function car(layout: TrackLayout, arc: number, speed: number, lateral = 0): Vehicle {
  const n = layout.samples.length;
  const s = layout.samples[((Math.round(arc / layout.spacing) % n) + n) % n]!;
  const yaw = Math.atan2(s.tangentX, s.tangentZ);
  return {
    arc,
    lateral,
    groundSpeed: speed,
    lateralSpeed: 0,
    yaw,
    position: { x: s.x - s.tangentZ * lateral, y: 0, z: s.z + s.tangentX * lateral },
    velocity: { x: Math.sin(yaw) * speed, y: 0, z: Math.cos(yaw) * speed },
    gripScale: 1,
    planGrip: 1,
    condition: { brakeScale: 1 },
    wheelViews: [],
  } as unknown as Vehicle;
}

/** 随便哪条赛道上找一段够长、尽头接着弯的直道,返回起点和弯的位置(米)。 */
function findStraight(length: number): { layout: TrackLayout; start: number; corner: number } {
  for (let seed = 1; seed < 60; seed++) {
    const layout = generateTrack(new Rng(seed));
    const { curvature } = inside(new RacingPilot(layout)).line;
    let run = 0;
    for (let i = 0; i < curvature.length; i++) {
      if ((curvature[i] ?? 0) <= RACING_AI.passMaxCurvature) run++;
      else if (run * layout.spacing >= length) return { layout, start: (i - run) * layout.spacing, corner: i * layout.spacing };
      else run = 0;
    }
  }
  throw new Error('没有找到够长的直道');
}

const { layout, start, corner } = findStraight(260);
const cautious = DRIVERS.findIndex((_, i) => temperamentOf(i).guard >= TEMPERAMENT.guardFrom);

describe('超车', () => {
  it('直道上吸着尾流、自己明明更快:还没贴上就抽头', () => {
    const pilot = new RacingPilot(layout);
    const me = car(layout, start + 10, 35);
    const slow = car(layout, start + 10 + RACING_AI.passStart + 5, 35);
    pilot.drive(me, createInputFrame(), [me, slow]);
    expect(inside(pilot).passing).toBe(slow);
  });

  it('到了刹车区还差得远就放弃', () => {
    const pilot = new RacingPilot(layout);
    const me = car(layout, corner - 30, 75);
    const ahead = car(layout, corner - 30 + 12, 45);
    pilot.drive(me, createInputFrame(), [me, ahead]);
    expect(inside(pilot).passing).toBeNull();
  });
});

describe('防守', () => {
  /** 在直道上找一个会起意守线的位置。 */
  function defend(): { pilot: RacingPilot; arc: number } {
    for (let arc = corner - 180; arc < corner - 20; arc += 5) {
      const pilot = new RacingPilot(layout, RACING_AI.defaultAggression, cautious);
      const me = car(layout, arc, 30);
      pilot.drive(me, createInputFrame(), [me, car(layout, arc - 9, 33)]);
      if (inside(pilot).guardSide !== 0) return { pilot, arc };
    }
    throw new Error('这条直道上一次都没守');
  }

  it('只挪一次:后车左右晃、掉远,守的那一侧都不变', () => {
    const { pilot, arc } = defend();
    const side = inside(pilot).guardSide;
    for (let i = 0; i < 60; i++) {
      const me = car(layout, arc, 30);
      const chaser = car(layout, arc - (i % 20 < 10 ? 9 : 60), 33, i % 2 === 0 ? 4 : -4);
      pilot.drive(me, createInputFrame(), [me, chaser]);
      expect(inside(pilot).guardSide).toBe(side);
    }
  });

  it('身边已经并着车就不往里横', () => {
    const { arc } = defend();
    const pilot = new RacingPilot(layout, RACING_AI.defaultAggression, cautious);
    const me = car(layout, arc, 30);
    pilot.drive(me, createInputFrame(), [me, car(layout, arc - 2, 33, 4), car(layout, arc - 9, 33)]);
    expect(inside(pilot).guardSide).toBe(0);
  });
});

describe('犯错', () => {
  function run(pressed: boolean): number[] {
    const out: number[] = [];
    const temper = temperamentOf(cautious);
    const pilot = new RacingPilot(layout, RACING_AI.defaultAggression, cautious, 1234);
    const me = car(layout, corner - 40, 40);
    const state = inside(pilot);
    const lapse = (
      pilot as unknown as { lapse(v: Vehicle, t: typeof temper, o: ReturnType<typeof createInputFrame>, s: number, p: boolean, c: boolean): void }
    ).lapse.bind(pilot);
    for (let n = 0; n < 400; n++) {
      state.lapseRest = state.lateSteps = state.liftSteps = state.wideSteps = 0;
      const input = createInputFrame();
      input.airBrake = 1;
      lapse(me, temper, input, 40, pressed, true);
      // 刹晚和丢油门当步就扣掉一步,看输入有没有被改。
      out.push(state.wideSteps > 0 ? 1 : input.airBrake === 0 ? 2 : state.liftSteps > 0 ? 3 : 0);
    }
    return out;
  }

  it('同样的种子一模一样;偶尔才犯,被咬着时更多,也会跑大', () => {
    const calm = run(false);
    expect(run(false)).toEqual(calm);
    const made = (list: number[]): number => list.filter((k) => k !== 0).length;
    expect(made(calm)).toBeGreaterThan(0);
    expect(made(calm)).toBeLessThan(400 * 0.2);
    expect(made(run(true))).toBeGreaterThan(made(calm));
    expect(run(true)).toContain(1);
  });
});
