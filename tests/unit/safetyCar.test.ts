import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { RacingPilot } from '../../src/game/racingPilot';
import { RaceSession } from '../../src/game/raceSession';
import { followSpeed, SafetyCar, type Runner } from '../../src/game/safetyCar';
import { Standings } from '../../src/game/standings';
import type { TrackLayout } from '../../src/game/trackLayout';
import { FORMATION, SAFETY_CAR } from '../../src/game/tuning';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

const DT = 1 / 60;
const SEED = 135;

interface Dot extends Runner {
  arc: number;
  groundSpeed: number;
  onTrack: boolean;
  wallNormalSpeed: number;
}

/** 只有弧长和速度的车,照着上限跑:看得出规则对不对,又不用真的跑几分钟物理。 */
class Field {
  readonly cars: Dot[];
  readonly standings: Standings;
  /** 弧长要小于半圈:再往后会被当成停在起跑线后面。 */
  readonly session = new RaceSession(3);
  /** 玩家不听上限,自己定速度。 */
  own: number | null = null;

  constructor(
    readonly safety: SafetyCar,
    readonly length: number,
    starts: readonly number[],
  ) {
    this.cars = starts.map((arc) => ({ arc, groundSpeed: 40, onTrack: true, inPit: false, wallNormalSpeed: 0, bumpSpeed: 0 }));
    this.standings = new Standings(starts.map((_, i) => (i === 0 ? 'player' : `rival${i - 1}`)), length);
    this.standings.reset(starts);
    this.session.begin({ skipCountdown: true });
    this.session.elapsed = 60;
  }

  run(seconds: number, until: () => boolean = () => false): number {
    let t = 0;
    for (; t < seconds && !until(); t += DT) {
      this.cars.forEach((car, i) => {
        const wanted = i === 0 && this.own !== null ? this.own : Math.min(45, this.safety.caps[i] as number);
        car.groundSpeed += Math.min(6 * DT, Math.max(-12 * DT, wanted - car.groundSpeed));
        car.arc = (car.arc + car.groundSpeed * DT) % this.length;
        this.standings.setArc(i, car.arc);
      });
      this.standings.update();
      this.session.update(DT, this.standings);
      this.safety.update(DT, this.cars, this.standings, this.session);
    }
    return t;
  }
}

let world: World;
// 造一个世界在慢机器上不止十秒,不够默认的钩子时限;给到单条测试的 30 秒。
beforeAll(() => {
  world = new World(new Rng(SEED), 'race', { safety: true });
}, 30_000);

function field(starts: readonly number[]): Field {
  const layout = world.track as TrackLayout;
  const lane = world.pitLane;
  if (lane === null) throw new Error('要有维修道');
  return new Field(new SafetyCar(starts.length, layout, lane), layout.totalLength, starts);
}

describe('安全车', () => {
  it('跟车的上限:离得远可以快,贴得近比前车慢', () => {
    expect(followSpeed(200, 20, 30)).toBeGreaterThan(30);
    expect(followSpeed(8, 20, 20)).toBeLessThan(20);
    expect(followSpeed(2, 0, 0)).toBe(0);
  });

  it('重撞之后停在路上才出动;轻碰、或者撞完开走了都不出动', () => {
    for (const [hit, stays, out] of [[SAFETY_CAR.accidentSpeed + 2, true, true], [SAFETY_CAR.accidentSpeed - 4, true, false], [SAFETY_CAR.accidentSpeed + 2, false, false]] as const) {
      const race = field([1000, 1050, 1100, 1500]);
      const victim = race.cars[1] as Dot;
      victim.wallNormalSpeed = hit;
      race.run(DT);
      victim.wallNormalSpeed = 0;
      for (let k = 0; k < 180; k++) {
        if (stays) victim.groundSpeed = 0;
        race.run(DT * 0.5);
      }
      // 领先的车可能还差大半圈,等它靠近出口。
      race.run(SAFETY_CAR.decideWithin, () => race.safety.active);
      expect(race.safety.active).toBe(out);
    }
  });

  it('从出动到放行:接上领先的车,后面排成一列,没有人换位置,补上圈数,放行后不再管', () => {
    const race = field([1100, 1160, 1300, 1500]);
    const { safety, session } = race;
    const order = race.standings.order.map((r) => r.id).join();
    safety.deploy(race.standings, session);
    expect(session.totalLaps).toBe(4);
    race.run(120, () => safety.phase === 'leading');
    expect(safety.phase).toBe('leading');
    race.run(200, () => safety.phase === 'thisLap');
    const leader = race.cars[3] as Dot;
    const gap = (((safety.arc - leader.arc) % race.length) + race.length) % race.length;
    expect(gap).toBeGreaterThan(8);
    expect(gap).toBeLessThan(45);
    race.cars.slice(0, 3).forEach((car, i) => {
      const ahead = (((race.cars[i + 1] as Dot).arc - car.arc + race.length) % race.length);
      expect(ahead).toBeGreaterThan(6);
      expect(ahead).toBeLessThan(60);
    });
    expect(safety.flashing).toBe(false);
    race.run(120, () => safety.phase === 'restart');
    race.run(60, () => !safety.active);
    expect(race.standings.order.map((r) => r.id).join()).toBe(order);
    // 领先的车刚过起跑线。
    expect(leader.arc).toBeLessThan(60);
    expect(safety.caps.every((cap) => cap === Infinity)).toBe(true);
    expect(session.penalty).toBe(0);
    race.run(60);
    expect(safety.gone).toBe(0);
  });

  it('玩家超车:给几秒让回去,让了就没事,不让就罚,罚时算进名次', () => {
    for (const yields of [true, false]) {
      const race = field([1200, 1230, 1400]);
      const { safety, session } = race;
      safety.deploy(race.standings, session);
      race.own = 55;
      race.run(20, () => safety.giveBack > 0);
      expect(safety.giveBack).toBeGreaterThan(0);
      race.own = yields ? 12 : 45;
      race.run(SAFETY_CAR.giveBackSeconds + 1);
      expect(session.penalty).toBe(yields ? 0 : SAFETY_CAR.penaltySeconds);
      expect(safety.giveBack).toBe(0);
    }
    const session = new RaceSession(1);
    session.begin({ skipCountdown: true });
    session.penalise('player', 5);
    const standings = new Standings(['player', 'rival0'], 1000);
    standings.reset([0, 0]);
    for (let k = 1; k <= 500; k++) {
      standings.setArc(0, (k * 2.1) % 1000);
      standings.setArc(1, (k * 2.09) % 1000);
      standings.update();
      session.update(DT, standings);
    }
    expect(session.results.map((r) => [r.id, r.position])).toEqual([['rival0', 1], ['player', 2]]);
  });

  it('对手超了玩家:位置还是玩家的,对手减速让,超回去不罚', () => {
    const race = field([1230, 1200, 1400]);
    const { safety, session } = race;
    safety.deploy(race.standings, session);
    race.run(1);
    // 玩家松油慢下来,后面那辆硬挤过去。
    race.own = 25;
    const thief = race.cars[1] as Dot;
    thief.arc = (race.cars[0] as Dot).arc + 12;
    race.run(DT);
    expect(safety.takeBack).toBe(true);
    race.own = 32;
    race.run(10, () => (race.cars[0] as Dot).arc - thief.arc > 10);
    expect((race.cars[0] as Dot).arc).toBeGreaterThan(thief.arc);
    race.run(DT * 2);
    expect(safety.takeBack).toBe(false);
    expect(safety.giveBack).toBe(0);
    expect(session.penalty).toBe(0);
  });

  it('玩家自己在路边停久了,位置就丢了,再超回去照样要让', () => {
    const race = field([1230, 1200, 1400]);
    const { safety } = race;
    safety.deploy(race.standings, race.session);
    race.run(1);
    const me = race.cars[0] as Dot;
    me.onTrack = false;
    race.own = 3;
    race.run(SAFETY_CAR.lostAfter + 5);
    expect(safety.takeBack).toBe(false);
    me.onTrack = true;
    me.arc = (race.cars[1] as Dot).arc - 20;
    race.own = 60;
    race.run(DT);
    me.groundSpeed = 60;
    race.run(10, () => safety.giveBack > 0);
    expect(safety.giveBack).toBeGreaterThan(0);
  });

  it('超停在路上的车不算违规', () => {
    const race = field([1200, 1260, 1400]);
    race.safety.deploy(race.standings, race.session);
    race.run(DT);
    race.own = 40;
    for (let k = 0; k < 300; k++) {
      (race.cars[1] as Dot).groundSpeed = 0;
      race.run(DT * 0.5);
    }
    expect(race.standings.rows[0]?.position).toBe(2);
    expect(race.safety.giveBack).toBe(0);
  });
});

describe('安全车和暖胎圈在真的物理里', () => {
  it('对手排着队跟在安全车后面,不超车也不追尾', () => {
    const safety = world.safety as SafetyCar;
    world.spawnAtStart();
    const session = world.session as RaceSession;
    session.begin({ skipCountdown: true });
    const me = new RacingPilot(world.track as TrackLayout, 0.8);
    const input = createInputFrame();
    const standings = world.standings as Standings;
    const step = (): void => {
      me.escort = safety.active ? { cap: safety.caps[0] as number, offset: Number.NaN } : null;
      me.drive(world.vehicle, input, world.rivals);
      world.update(input, DT);
    };
    for (let k = 0; k < 60 * 3; k++) step();
    // 还没到第一个弯,谁都没出事;真的撞停了的车是可以绕过去的,那样就看不出守没守规矩。
    safety.deploy(standings, session);
    safety.phase = 'leading';
    const front = standings.order[0]?.distance ?? 0;
    safety.gone = front + 90 - (safety.arcAt(0) > 1000 ? safety.arcAt(0) - (world.track as TrackLayout).totalLength : safety.arcAt(0));
    safety.speed = 30;
    // 刚压住的头几秒还有并排的,让他们理顺。
    for (let k = 0; k < 60 * 6; k++) step();
    const order = standings.order.map((r) => r.id).join();
    let hardest = 0;
    for (let k = 0; k < 60 * 14; k++) {
      step();
      for (const car of [world.vehicle, ...world.rivals]) hardest = Math.max(hardest, car.bumpSpeed);
    }
    expect(standings.order.map((r) => r.id).join()).toBe(order);
    expect(hardest).toBeLessThan(2);
    expect(world.control?.neutral).toBe(true);
    expect(world.control?.flag).toBe('safety');
  });

  it('暖胎圈:不计时,对手守着顺序走;跳过之后和直接倒计时逐位一样', () => {
    world.spawnAtStart();
    const state = (): number[] => [world.vehicle, ...world.rivals].flatMap((c) => [...c.position.toArray(), ...c.orientation.toArray(), ...c.velocity.toArray(), c.fuel.litres]);
    const fresh = state();
    world.spawnAtStart(true);
    const input = createInputFrame();
    for (let k = 0; k < 60 * 12; k++) world.update(input, DT);
    expect(world.forming).toBe(true);
    expect(world.control?.flag).toBe('formation');
    expect(world.session?.elapsed).toBe(0);
    expect(world.race?.lapTime).toBe(0);
    const [first] = world.rivals;
    expect(first?.groundSpeed ?? 0).toBeGreaterThan(FORMATION.pace * 0.5);
    expect(world.rivals.map((_, i) => world.standings?.rows[i + 1]?.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    world.endFormation();
    expect(world.session?.phase).toBe('countdown');
    expect(state()).toEqual(fresh);
  });
});
