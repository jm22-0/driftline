import { describe, expect, it } from 'vitest';
import { type Moment, RaceMoments } from '../../src/audio/raceMoments';
import { RACE_CALL } from '../../src/game/tuning';

function race() {
  const told: Moment[] = [];
  const row = { position: 5, laps: 0, gapToAhead: 50, gapToBehind: 50 };
  const session = { phase: 'countdown', totalLaps: 3 };
  const car = { wallNormalSpeed: 0, bumpSpeed: 0, onTrack: true, inPit: false, groundSpeed: 40, lateralSpeed: 0, condition: { damage: 0 }, fuel: { fraction: 1 } };
  const extra = { race: { isNewBestLap: false }, lapFraction: 0, showing: null as string | null };
  const rival = { wallNormalSpeed: 0, bumpSpeed: 0 };
  const moments = new RaceMoments((m) => told.push(m));
  const run = (seconds: number): void => {
    for (let i = 0; i < Math.round(seconds * 60); i++) moments.update({ session, standings: { rows: [row] }, ...extra }, car, [rival], 1 / 60);
  };
  run(1);
  session.phase = 'running';
  run(1);
  return { told, row, session, car, rival, run, extra, moments };
}

describe('比赛里值得喊一声的事', () => {
  it('发车喊一次,重开再喊一次', () => {
    const { told, session, run } = race();
    expect(told).toEqual([{ kind: 'start' }]);
    session.phase = 'countdown';
    run(1);
    session.phase = 'running';
    run(1);
    expect(told).toEqual([{ kind: 'start' }, { kind: 'start' }]);
  });

  it('扫发车格时不说话,车队动了才报暖胎圈', () => {
    const { told, session, extra, run } = race();
    told.length = 0;
    session.phase = 'formation';
    extra.showing = 'grid';
    run(3);
    expect(told).toEqual([]);
    extra.showing = null;
    run(3);
    expect(told).toEqual([{ kind: 'formation' }]);
  });

  it('名次守住了才报,来回换不报', () => {
    const { told, row, run } = race();
    for (let i = 0; i < 6; i++) {
      row.position = 4 + (i % 2);
      run(0.5);
    }
    expect(told).toHaveLength(1);
    row.position = 3;
    run(RACE_CALL.placeHold + 0.1);
    expect(told.at(-1)).toEqual({ kind: 'place', position: 3, by: 2 });
  });

  it('圈数:普通圈、最后一圈、完赛各一次,完赛之后不再说话', () => {
    const { told, row, car, run } = race();
    for (const laps of [1, 2, 3]) {
      row.laps = laps;
      run(1);
    }
    car.wallNormalSpeed = 30;
    run(1);
    expect(told.slice(1)).toEqual([
      { kind: 'lap', lap: 2, last: false },
      { kind: 'lap', lap: 3, last: true },
      { kind: 'finish', position: 5 },
    ]);
  });

  it('连着撞只报一次,轻轻蹭一下不报,分得清是谁', () => {
    const { told, car, rival, run } = race();
    car.bumpSpeed = 3;
    run(1);
    expect(told).toHaveLength(1);
    car.wallNormalSpeed = 28;
    run(1);
    car.wallNormalSpeed = 0;
    rival.bumpSpeed = 14;
    run(1);
    expect(told.slice(1)).toEqual([
      { kind: 'crash', hard: 1 },
      { kind: 'rivalCrash', car: 0, hard: 0.5 },
    ]);
  });

  it('缠斗一阵说一次,不会一直说', () => {
    const { told, row, run } = race();
    row.gapToAhead = 6;
    run(RACE_CALL.battleSeconds + 20);
    expect(told.slice(1)).toEqual([{ kind: 'battle', ahead: true }]);
  });

  it('冲出赛道、甩尾、并排、停住各喊一次,接着还那样也不重复喊', () => {
    const { told, car, row, run } = race();
    run(10);
    const kinds = (): string[] => told.splice(0).map((m) => m.kind);
    kinds();
    car.onTrack = false;
    run(3);
    expect(kinds()).toEqual(['wide']);
    car.onTrack = true;
    car.lateralSpeed = -8;
    run(3);
    expect(kinds()).toEqual(['slide']);
    car.lateralSpeed = 0;
    row.gapToAhead = 2;
    run(3);
    expect(kinds()).toEqual(['side']);
    row.gapToAhead = 50;
    car.groundSpeed = 0;
    run(5);
    expect(kinds()).toEqual(['stuck']);
  });

  it('刚发车挤成一堆不算并排', () => {
    const { told, row, run } = race();
    row.gapToAhead = 2;
    run(5);
    expect(told.map((m) => m.kind)).toEqual(['start']);
  });

  it('连过三台车喊成一次猛追;最后半圈喊冲刺;新的最佳圈代替普通过线', () => {
    const { told, row, run, extra } = race();
    for (const position of [4, 3 + 1, 2 + 1]) {
      row.position = position;
      run(3);
    }
    row.position = 8;
    run(30);
    for (const position of [7, 6, 5]) {
      row.position = position;
      run(3);
    }
    expect(told.at(-1)).toEqual({ kind: 'charge' });
    row.laps = 1;
    run(1);
    expect(told.at(-1)).toEqual({ kind: 'lap', lap: 2, last: false });
    row.laps = 2;
    extra.lapFraction = 0.3;
    run(1);
    expect(told.at(-1)).toEqual({ kind: 'lap', lap: 3, last: true });
    extra.lapFraction = 0.7;
    run(1);
    expect(told.at(-1)).toEqual({ kind: 'stretch' });
  });

  it('倒过带:打趣一句,名次圈数的变化不当成超车', () => {
    const { told, row, run, moments } = race();
    run(5);
    told.length = 0;
    row.position = 8;
    moments.jump();
    run(3);
    expect(told).toEqual([{ kind: 'rewind' }]);
    moments.jump();
    expect(told).toHaveLength(1);
  });
});
