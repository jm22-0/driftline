import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { StateTape } from '../../src/core/stateTape';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { Pace, RaceControl } from '../../src/game/raceControl';
import { RaceSession } from '../../src/game/raceSession';
import { Standings } from '../../src/game/standings';
import { generateTrack } from '../../src/game/trackLayout';
import { RACE_CONTROL } from '../../src/game/tuning';
import { findTurns } from '../../src/game/turns';

const LENGTH = 3000;
const DT = 1 / 60;

/** 两台车各按自己的速度跑,不碰物理。 */
function setup(): {
  control: RaceControl;
  session: RaceSession;
  cars: { arc: number; groundSpeed: number; onTrack: boolean }[];
  run: (seconds: number, speeds: readonly [number, number]) => void;
} {
  const control = new RaceControl(2, LENGTH);
  const standings = new Standings(['player', 'rival0'], LENGTH);
  const session = new RaceSession(3);
  session.begin({ skipCountdown: true });
  const cars = [0, 0].map(() => ({ arc: 0, groundSpeed: 0, onTrack: true }));
  standings.reset([0, 0]);
  const run = (seconds: number, speeds: readonly [number, number]): void => {
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      cars.forEach((car, k) => {
        car.groundSpeed = speeds[k] as number;
        car.arc = (car.arc + car.groundSpeed * DT) % LENGTH;
      });
      cars.forEach((car, k) => standings.setArc(k, car.arc));
      standings.update();
      session.update(DT, standings);
      control.update(DT, cars, standings, session, false);
    }
  };
  return { control, session, cars, run };
}

describe('计时段', () => {
  it('第一个过的是紫,比全场慢、但是自己第一次的是绿,没更快的是黄', () => {
    const { control, run } = setup();
    run(21, [50, 40]);
    expect(control.paces[0]).toBe(Pace.Purple);
    expect(control.times[0]).toBeCloseTo(20, 1);
    const other = setup();
    other.run(26, [40, 50]);
    expect(other.control.paces[0]).toBe(Pace.Green);
  });

  it('过线之后上一圈的成绩留几秒再擦', () => {
    const { control, run } = setup();
    run(60.5, [50, 40]);
    expect(control.times.every((t) => t > 0)).toBe(true);
    run(RACE_CONTROL.sectorHold, [50, 40]);
    expect(control.times).toEqual([0, 0, 0]);
    run(20, [40, 40]);
    expect(control.paces[0]).toBe(Pace.Yellow);
  });
});

describe('旗语', () => {
  it('前面的车停住了举黄旗,清走了挥绿旗', () => {
    const { control, session, run } = setup();
    run(RACE_CONTROL.graceSeconds + 1, [30, 45]);
    expect(control.flag).toBe('none');
    run(RACE_CONTROL.raiseAfter + 0.1, [30, 0]);
    expect(control.flag).toBe('yellow');
    expect(control.lightAt(control.trouble - 50, session.elapsed)).toBe('yellow');
    run(RACE_CONTROL.clearAfter + 0.1, [30, 45]);
    expect(control.flag).toBe('green');
  });

  it('身后的车停住了不关玩家的事', () => {
    const { control, run } = setup();
    run(RACE_CONTROL.graceSeconds + 1, [45, 30]);
    run(3, [45, 0]);
    expect(control.flag).toBe('none');
  });

  it('快被套圈时举蓝旗', () => {
    const { control, run } = setup();
    let blue = false;
    for (let i = 0; i < 700 && !blue; i++) {
      run(0.1, [20, 75]);
      blue = control.flag === 'blue';
    }
    expect(blue).toBe(true);
  });

  it('状态跟着倒带退回去', () => {
    const { control, run } = setup();
    const tape = new StateTape(4).add(control);
    run(21, [50, 40]);
    const step = tape.record();
    const before = [...control.times];
    run(20, [50, 40]);
    tape.record();
    tape.load(step);
    expect(control.times).toEqual(before);
  });
});

describe('弯号', () => {
  it.each(CURATED_TRACKS.map((t) => [t.name, t.seed] as const))('%s:从起跑线数起,依次变大', (_, seed) => {
    const rng = new Rng(seed);
    const layout = generateTrack(rng);
    const { turns } = findTurns(layout.samples, layout.spacing);
    expect(turns.length).toBeGreaterThan(4);
    turns.forEach((turn, i) => {
      expect(turn.number).toBe(i + 1);
      if (i > 0) expect(turn.apex).toBeGreaterThan((turns[i - 1] as { apex: number }).apex);
    });
  });
});
