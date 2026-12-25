import { describe, expect, it } from 'vitest';
import { type Moment, type MomentCar, type MomentPlayer, type MomentRow, type MomentScene, RaceMoments } from '../../src/audio/raceMoments';
import { RACE_CALL } from '../../src/game/tuning';

function race() {
  const told: Moment[] = [];
  const row = { position: 5, laps: 0, gapToAhead: 50, gapToBehind: 50 };
  const rows: MomentRow[] = [row];
  const session = { phase: 'countdown', totalLaps: 3 };
  const car = { wallNormalSpeed: 0, bumpSpeed: 0, onTrack: true, looseShare: 0, inPit: false, groundSpeed: 40, lateralSpeed: 0, condition: { damage: 0 }, fuel: { fraction: 1 } };
  const extra = { race: { isNewBestLap: false }, lapFraction: 0, showing: null as string | null };
  const rival = { wallNormalSpeed: 0, bumpSpeed: 0 };
  const moments = new RaceMoments((m) => told.push(m));
  const run = (seconds: number): void => {
    for (let i = 0; i < Math.round(seconds * 60); i++) moments.update({ session, standings: { rows }, ...extra }, car, [rival], 1 / 60);
  };
  run(1);
  session.phase = 'running';
  run(1);
  return { told, row, rows, session, car, rival, run, extra, moments };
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
    car.looseShare = 1;
    run(3);
    expect(kinds()).toEqual(['wide']);
    car.onTrack = true;
    car.looseShare = 0;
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

describe('新功能带来的场面', () => {
  /** 过了发车那阵子,只看之后报了什么。 */
  function settled() {
    const r = race();
    r.run(RACE_CALL.settle + 1);
    r.told.length = 0;
    const car = r.car as typeof r.car & Partial<MomentPlayer> & { overturned?: boolean; condition: { damage: number; steerPull?: number } };
    const scene = r.extra as typeof r.extra & { -readonly [K in 'pit' | 'duel' | 'wetness' | 'dryLine' | 'unlit']?: MomentScene[K] };
    const rival = r.rival as typeof r.rival & Partial<MomentCar> & { inPit?: boolean; onTrack?: boolean; looseShare?: number; groundSpeed?: number };
    const count = (kind: Moment['kind']): number => r.told.filter((m) => m.kind === kind).length;
    return { ...r, car, scene, rival, count };
  }
  type Setup = ReturnType<typeof settled>;

  const NEW: readonly Moment['kind'][] = ['rivalPit', 'playerPit', 'wetTyres', 'dryTyres', 'wrongTyres', 'insidePass', 'defendInside', 'failedPass', 'unforced', 'coldTyres', 'overheat', 'dryLine', 'aquaplane', 'damagePull', 'roofRun', 'darkSection'];

  it('可选的数据没给,一件都不报', () => {
    const { told, run } = settled();
    run(200);
    expect(told.filter((m) => NEW.includes(m.kind))).toEqual([]);
  });

  /** 成立、撤掉、冷却里再成立、冷却过后再成立。 */
  const cases: readonly [Moment['kind'], number, (s: Setup) => void, (s: Setup) => void][] = [
    ['playerPit', RACE_CALL.again.playerPit, (s) => (s.scene.pit = { phase: 'servicing' }), (s) => (s.scene.pit = { phase: 'idle' })],
    ['rivalPit', RACE_CALL.again.rivalPit, (s) => (s.rival.inPit = true), (s) => (s.rival.inPit = false)],
    ['insidePass', RACE_CALL.again.duel, (s) => (s.scene.duel = 'insidePass'), (s) => (s.scene.duel = null)],
    ['defendInside', RACE_CALL.again.duel, (s) => (s.scene.duel = 'defendInside'), (s) => (s.scene.duel = null)],
    ['failedPass', RACE_CALL.again.duel, (s) => (s.scene.duel = 'failedPass'), (s) => (s.scene.duel = null)],
    ['unforced', RACE_CALL.again.unforced, (s) => Object.assign(s.rival, { onTrack: false, looseShare: 1, groundSpeed: 30 }), (s) => Object.assign(s.rival, { onTrack: true, looseShare: 0 })],
    ['overheat', RACE_CALL.again.overheat, (s) => Object.assign(s.car, { tyreHeat: 'overheated' }), (s) => Object.assign(s.car, { tyreHeat: 'ready' })],
    ['dryLine', RACE_CALL.again.dryLine, (s) => Object.assign(s.scene, { dryLine: true }), (s) => Object.assign(s.scene, { dryLine: false })],
    ['aquaplane', RACE_CALL.again.aquaplane, (s) => Object.assign(s.car, { aquaplaning: true }), (s) => Object.assign(s.car, { aquaplaning: false })],
    ['damagePull', RACE_CALL.again.damagePull, (s) => (s.car.condition.steerPull = -0.02), (s) => (s.car.condition.steerPull = 0)],
    ['roofRun', RACE_CALL.again.roofRun, (s) => (s.car.overturned = true), (s) => (s.car.overturned = false)],
    ['darkSection', RACE_CALL.again.darkSection, (s) => Object.assign(s.scene, { unlit: true }), (s) => Object.assign(s.scene, { unlit: false })],
    [
      'wrongTyres',
      RACE_CALL.again.wrongTyres,
      (s) => {
        Object.assign(s.car, { tyreCompound: 'wet' });
        Object.assign(s.scene, { wetness: 0.05 });
      },
      (s) => Object.assign(s.scene, { wetness: 0.8 }),
    ],
  ];

  it.each(cases)('%s:一次只报一回,冷却里不重报', (kind, every, on, off) => {
    const s = settled();
    // 进站是看「从没进到进了」,得先见过没进站的样子。
    off(s);
    s.run(1);
    on(s);
    s.run(16);
    expect(s.count(kind)).toBe(1);
    off(s);
    s.run(0.5);
    on(s);
    s.run(Math.max(0, every - 20));
    expect(s.count(kind)).toBe(1);
    off(s);
    s.run(every);
    on(s);
    s.run(16);
    expect(s.count(kind)).toBe(2);
  });

  it('换胎只在换得对路时报', () => {
    for (const [from, to, wetness, kind] of [['dry', 'wet', 0.6, 'wetTyres'], ['wet', 'dry', 0, 'dryTyres'], ['dry', 'wet', 0, null], ['wet', 'dry', 0.6, null]] as const) {
      const s = settled();
      Object.assign(s.scene, { wetness });
      Object.assign(s.car, { tyreCompound: from });
      s.run(1);
      Object.assign(s.car, { tyreCompound: to });
      s.run(1);
      Object.assign(s.car, { tyreCompound: from });
      Object.assign(s.car, { tyreCompound: to });
      s.run(1);
      expect(s.told.filter((m) => m.kind === 'wetTyres' || m.kind === 'dryTyres').map((m) => m.kind)).toEqual(kind === null ? [] : [kind]);
    }
  });

  it('冷胎只在头一圈说,一场一次', () => {
    const s = settled();
    Object.assign(s.car, { tyreHeat: 'cold' });
    s.run(5);
    Object.assign(s.car, { tyreHeat: 'ready' });
    s.run(1);
    Object.assign(s.car, { tyreHeat: 'cold' });
    s.run(100);
    expect(s.count('coldTyres')).toBe(1);
    const late = settled();
    late.row.laps = 1;
    Object.assign(late.car, { tyreHeat: 'cold' });
    late.run(5);
    expect(late.count('coldTyres')).toBe(0);
  });

  it('对手是被碰出去的,不算它自己失误', () => {
    const s = settled();
    s.rival.bumpSpeed = 2;
    s.run(0.1);
    s.rival.bumpSpeed = 0;
    Object.assign(s.rival, { onTrack: false, looseShare: 1, groundSpeed: 30 });
    s.run(10);
    expect(s.count('unforced')).toBe(0);
  });

  it('冲出赛道看的是轮子踩没踩在草上:车开进草里,onTrack 一直是真的', () => {
    const s = settled();
    s.car.looseShare = 0.5;
    s.run(3);
    expect(s.told).toEqual([]);
    s.car.looseShare = 1;
    s.run(3);
    expect(s.told.map((m) => m.kind)).toEqual(['wide']);
  });

  it('在草上横着滑、翻过去横着滑,都不夸', () => {
    for (const bad of [{ looseShare: 1 }, { overturned: true }]) {
      const s = settled();
      Object.assign(s.car, { lateralSpeed: -8 }, bad);
      s.run(3);
      expect(s.count('slide')).toBe(0);
    }
  });

  /** 对手自己冲进草里 `seconds` 秒,再回到路上。 */
  const stray = (s: Setup, seconds: number, speed = 30): void => {
    Object.assign(s.rival, { looseShare: 1, groundSpeed: speed });
    s.run(seconds);
    s.rival.looseShare = 0;
  };

  it('对手自己冲出去,玩家看得见才说;看不见的不占冷却', () => {
    const s = settled();
    const place = { position: 4, laps: 0, gapToAhead: 50, gapToBehind: 50, distance: 1000 + RACE_CALL.inSight[1] + 1 };
    Object.assign(s.row, { distance: 1000 });
    s.rows.push(place);
    stray(s, 2);
    s.run(1);
    place.distance = 1000 - RACE_CALL.inSight[0] - 1;
    stray(s, 2);
    s.run(1);
    expect(s.count('unforced')).toBe(0);
    place.distance = 1060;
    stray(s, 2);
    expect(s.count('unforced')).toBe(1);
  });

  it('被碰出去的对手在草上颠着、慢下来又加速,都不赖它;回到路上好一阵之后自己再冲出去才算', () => {
    const s = settled();
    s.rival.bumpSpeed = 2;
    s.run(0.1);
    s.rival.bumpSpeed = 0;
    Object.assign(s.rival, { looseShare: 1, groundSpeed: 30 });
    s.run(1);
    s.rival.groundSpeed = 5;
    s.run(RACE_CALL.shoved + 1);
    s.rival.groundSpeed = 30;
    s.run(2);
    // 轮子离地的那几步读出来是 0。
    for (let i = 0; i < 12; i++) {
      s.rival.looseShare = 0.5;
      s.run(0.1);
      s.rival.looseShare = 1;
      s.run(1);
    }
    expect(s.count('unforced')).toBe(0);
    s.rival.looseShare = 0;
    s.run(RACE_CALL.shoved + 1);
    stray(s, 2);
    expect(s.count('unforced')).toBe(1);
  });

  it('倒带倒出、倒进维修道都不算出站、进站;真开出去才算', () => {
    const s = settled();
    s.car.inPit = true;
    s.rival.inPit = true;
    s.run(2);
    s.told.length = 0;
    s.moments.jump();
    s.car.inPit = false;
    s.rival.inPit = false;
    s.run(40);
    s.moments.jump();
    s.car.inPit = true;
    s.rival.inPit = true;
    s.run(2);
    expect(s.told.filter((m) => m.kind !== 'rewind')).toEqual([]);
    s.car.inPit = false;
    s.run(1);
    expect(s.told.at(-1)).toEqual({ kind: 'pitOut' });
  });

  it('倒带倒回对手已经在草上的时候:不知道怎么出去的,不说是它自己失误', () => {
    const s = settled();
    s.moments.jump();
    stray(s, 6);
    expect(s.count('unforced')).toBe(0);
    s.run(RACE_CALL.shoved + 1);
    stray(s, 2);
    expect(s.count('unforced')).toBe(1);
  });

  it('撞歪了:等撞车那几句说完才提;停一下、进出一趟维修道还是那一处伤,修好再撞歪才又说', () => {
    const s = settled();
    s.car.condition.steerPull = 0.02;
    s.run(RACE_CALL.pullAfter - 0.5);
    expect(s.count('damagePull')).toBe(0);
    s.run(1);
    expect(s.count('damagePull')).toBe(1);
    s.run(RACE_CALL.again.damagePull);
    s.car.groundSpeed = 2;
    s.run(2);
    s.car.groundSpeed = 40;
    s.run(20);
    s.car.inPit = true;
    s.run(5);
    s.car.inPit = false;
    s.run(20);
    expect(s.count('damagePull')).toBe(1);
    s.car.condition.steerPull = 0;
    s.run(1);
    s.car.condition.steerPull = 0.02;
    s.run(20);
    expect(s.count('damagePull')).toBe(2);
  });

  it('停在维修区里不说胎过热,开出去还烫着才说', () => {
    const s = settled();
    Object.assign(s.car, { tyreHeat: 'overheated', inPit: true, groundSpeed: 0 });
    s.run(10);
    expect(s.count('overheat')).toBe(0);
    Object.assign(s.car, { inPit: false, groundSpeed: 40 });
    s.run(5);
    expect(s.count('overheat')).toBe(1);
  });

  it('「开进暗段」只在开进去的时候说:冷却在半中间完了、停一下再走,都不补', () => {
    const s = settled();
    const dark = (on: boolean): void => void Object.assign(s.scene, { unlit: on });
    dark(true);
    s.run(5);
    dark(false);
    s.run(5);
    expect(s.count('darkSection')).toBe(1);
    dark(true);
    s.run(RACE_CALL.again.darkSection + 20);
    expect(s.count('darkSection')).toBe(1);
    dark(false);
    s.run(1);
    dark(true);
    s.run(5);
    expect(s.count('darkSection')).toBe(2);
    const slow = settled();
    slow.car.groundSpeed = 5;
    Object.assign(slow.scene, { unlit: true });
    slow.run(5);
    slow.car.groundSpeed = 40;
    slow.run(20);
    expect(slow.count('darkSection')).toBe(0);
  });

  it('「路干了还不换」:这一场真湿过、又干下来才说;从头就干、还在下都不说', () => {
    const on = (wetness: number, raining = 0): Setup => {
      const s = settled();
      Object.assign(s.car, { tyreCompound: 'wet' });
      Object.assign(s.scene, { wetness, raining });
      s.run(30);
      return s;
    };
    expect(on(RACE_CALL.slicksFaster - 0.05).count('wrongTyres')).toBe(0);
    const s = on(0.6);
    Object.assign(s.scene, { wetness: RACE_CALL.slicksFaster - 0.05, raining: 0.5 });
    s.run(30);
    expect(s.count('wrongTyres')).toBe(0);
    Object.assign(s.scene, { raining: 0 });
    s.run(30);
    expect(s.count('wrongTyres')).toBe(1);
    // 只是从维修道穿过去,没换胎:还是那一回。
    s.run(RACE_CALL.again.wrongTyres);
    s.car.inPit = true;
    s.run(5);
    s.car.inPit = false;
    s.run(30);
    expect(s.count('wrongTyres')).toBe(1);
  });

  it('头一圈就进站换了胎,新胎凉也不说冷胎', () => {
    const s = settled();
    s.car.inPit = true;
    s.run(5);
    s.car.inPit = false;
    Object.assign(s.car, { tyreHeat: 'cold' });
    s.run(20);
    expect(s.count('coldTyres')).toBe(0);
  });

  it('内线超车的词讲的是刹车和弯:踩下刹车才说,没等到就不说;别的动作不用等', () => {
    const s = settled();
    Object.assign(s.scene, { duel: 'insidePass', duelBraking: false });
    s.run(2);
    expect(s.count('insidePass')).toBe(0);
    Object.assign(s.scene, { duelBraking: true });
    s.run(1);
    expect(s.count('insidePass')).toBe(1);
    const straight = settled();
    Object.assign(straight.scene, { duel: 'insidePass', duelBraking: false });
    straight.run(2);
    Object.assign(straight.scene, { duel: 'defendInside' });
    straight.run(1);
    Object.assign(straight.scene, { duel: null, duelBraking: true });
    straight.run(1);
    expect(straight.told.map((m) => m.kind)).toEqual(['defendInside']);
  });
});
