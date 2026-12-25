import { describe, expect, it } from 'vitest';
import banter from '../../src/audio/banter.json';
import { Commentator, type Mouth } from '../../src/audio/commentator';
import lines from '../../src/audio/commentary.json';
import { type Moment, type MomentCar, type MomentPlayer, type MomentRow, type MomentScene, RaceMoments } from '../../src/audio/raceMoments';
import { Rng } from '../../src/core/rng';

/*
 * 一整场比赛里解说有多密。单看每件事都有冷却,新场面一多,冷却各管各的,合起来就没有安静的时候了 ——
 * 只有把整场跑一遍才看得出来。反过来压得太狠也不行:新场面会一句都轮不上。
 */

type Loose<T> = { -readonly [K in keyof T]: T[K] };
type Spell = readonly [from: number, to: number];

const LAP = 140;
const LAPS = 3;
const DT = 1 / 60;

/** 每句念多久:照现有一千句录音量的,平均差四分之一秒。 */
const SECONDS = new Map<string, number>();
const time = (group: string, list: readonly (readonly unknown[])[], text = 0): void => list.forEach((line, k) => SECONDS.set(`voice/${group}-${k}`, 0.36 + 0.042 * String(line[text]).length));
for (const [group, list] of Object.entries({ ...lines, ...banter.hello })) time(group, list);
for (const group of ['shouts', 'cheers', 'acks', 'backLead', 'backPartner'] as const) time(group, banter[group]);
for (const [group, list] of Object.entries(banter.replies)) time(`re-${group}`, list);
for (const [topic, talk] of Object.entries(banter.talks)) time(`talk-${topic}`, talk.lines, 1);

/**
 * 编一场七分钟的比赛:八台车,夜里,半路下一场雨又停,进一次站,换一次胎。`busy` 为 1 时五秒就出一件事。
 * 所有可选的数据都给。返回的函数把第 `t` 秒的样子喂给 `moments`,再告诉你玩家第几。
 */
function race(seed: number, busy: number): (t: number, moments: RaceMoments) => number {
  const rng = new Rng(seed);
  const some = (count: number, short: number, long: number, from = 12, to = LAP * LAPS - 8): Spell[] =>
    Array.from({ length: Math.max(1, Math.round(count * busy)) }, () => {
      const at = from + (to - from) * rng.next();
      return [at, at + short + (long - short) * rng.next()];
    });
  const on = (list: readonly Spell[], t: number): boolean => list.some(([from, to]) => t >= from && t < to);

  const attacks = some(11, 1.4, 2.4);
  const guards = some(8, 1.5, 3);
  const failed: Spell[] = [];
  const steps: { readonly at: number; readonly by: number }[] = [];
  for (const [, end] of attacks) {
    if (rng.next() < 0.55) steps.push({ at: end, by: rng.next() < 0.65 ? -1 : 1 });
    else failed.push([end, end + 1]);
  }
  for (const [at] of some(4, 0, 1)) steps.push({ at, by: rng.next() < 0.6 ? -1 : 1 });
  const [close, beside, slides, wides] = [some(12, 8, 18), some(8, 1.5, 3), some(10, 0.5, 1.2), some(5, 0.8, 2)];
  const [hits, knocks, heat, puddles] = [some(2, 0.02, 0.02), some(4, 0.02, 0.02), some(2, 10, 25, 150), some(8, 0.3, 0.8, 100, 260)];
  const stop: Spell = [LAP * 2 - 14, LAP * 2 + 12];
  const others = Array.from({ length: 7 }, (_, i) => ({
    gap: -60 + 260 * rng.next(),
    hits: i % 2 === 0 ? some(1, 0.02, 0.02) : [],
    off: some(1, 0.8, 2),
    pit: i % 2 === 0 ? some(1, 22, 28, 100, 330) : [],
    roll: i === 3 ? some(1, 2.2, 2.2) : [],
  }));

  const rows: Loose<MomentRow>[] = Array.from({ length: 8 }, (_, i) => ({ position: i === 0 ? 6 : i < 6 ? i : i + 1, laps: 0, gapToAhead: 40, gapToBehind: 40, distance: 0 }));
  const me = rows[0] as Loose<MomentRow>;
  const condition = { damage: 0, steerPull: 0 };
  const fuel = { fraction: 1 };
  const player: Loose<MomentPlayer> = { wallNormalSpeed: 0, bumpSpeed: 0, inPit: false, groundSpeed: 0, lateralSpeed: 0, looseShare: 0, condition, fuel };
  const rivals: Loose<MomentCar>[] = others.map(() => ({ wallNormalSpeed: 0, bumpSpeed: 0, groundSpeed: 40 }));
  const session = { phase: 'countdown', totalLaps: LAPS };
  const best = { isNewBestLap: false };
  const pit = { phase: 'idle' };
  const scene: Loose<MomentScene> = { session, standings: { rows }, race: best, pit, duelBraking: true };

  return (t, moments) => {
    session.phase = t < 0 ? 'countdown' : 'running';
    const at = Math.max(0, t);
    const lap = Math.floor(at / LAP);
    const into = at % LAP;
    const inPit = at >= stop[0] && at < stop[1];
    const servicing = at > stop[0] + 8 && at < stop[1] - 6;
    const corner = into % 13 < 4.5;
    const distance = at * 36;

    scene.lapFraction = into / LAP;
    scene.raining = at > 75 && at < 200 ? 0.6 : 0;
    scene.wetness = at < 80 ? 0 : at < 200 ? 0.6 * (1 - Math.exp((80 - at) / 32)) : 0.6 * Math.exp((200 - at) / 60);
    scene.dryLine = at > 235 && scene.wetness > 0.05;
    scene.unlit = !corner && into > 20 && into < 120;
    scene.duel = on(attacks, at) ? 'insidePass' : on(failed, at) ? 'failedPass' : on(guards, at) ? 'defendInside' : null;
    best.isNewBestLap = lap === 2;
    pit.phase = servicing ? 'servicing' : 'idle';

    me.laps = lap;
    me.position = Math.min(8, Math.max(1, steps.reduce((place, step) => (at >= step.at ? place + step.by : place), 6)));
    me.gapToAhead = on(beside, at) ? 2.5 : on(close, at) || on(attacks, at) ? 8 : 40;
    me.gapToBehind = on(guards, at) ? 7 : 45;
    me.distance = distance;

    player.inPit = inPit;
    player.groundSpeed = servicing ? 0 : inPit ? 20 : into > 6 && into < 14 ? 66 : corner ? 26 : 54;
    player.lateralSpeed = on(slides, at) && !inPit ? 7 : 0;
    player.looseShare = on(wides, at) ? 1 : 0;
    player.wallNormalSpeed = on(hits, at) ? 20 : 0;
    player.bumpSpeed = on(knocks, at) ? 9 : 0;
    player.tyreCompound = at < stop[1] - 7 ? 'wet' : 'dry';
    player.tyreHeat = at < 45 ? 'cold' : on(heat, at) ? 'overheated' : 'ready';
    player.aquaplaning = on(puddles, at);
    condition.damage = hits.some(([from]) => at > from) && at < stop[1] ? 0.3 : 0;
    condition.steerPull = condition.damage > 0 ? 0.01 : 0;
    fuel.fraction = at < stop[1] ? 1 - at / 330 : 1;

    others.forEach((other, i) => {
      const car = rivals[i] as Loose<MomentCar>;
      (rows[i + 1] as Loose<MomentRow>).distance = distance + other.gap;
      car.bumpSpeed = on(other.hits, at) ? 18 : 0;
      car.looseShare = on(other.off, at) ? 1 : 0;
      car.inPit = on(other.pit, at);
      car.overturned = on(other.roll, at);
    });
    moments.update(scene, player, rivals, DT);
    return me.position;
  };
}

/** 听完一整场:说话占几成、最长一段(中间没停满一秒)说了多久、每种事报了几回、说了几回。 */
function listen(seed: number, busy: number) {
  const step = race(seed, busy);
  const told = new Map<string, number>();
  const spoken = new Map<string, number>();
  const count = (map: Map<string, number>, name: string): void => void map.set(name, (map.get(name) ?? 0) + 1);
  const mouth: Mouth = {
    talking: false,
    say: (name) => {
      // 报了名字的那几句(`stop7`、`off7`)说的是同一件事。
      count(spoken, name.replace(/^voice\/|-\d+$/g, '').replace(/^stop\d+$/, 'rivalPit').replace(/^off\d+$/, 'unforced'));
      return SECONDS.get(name) ?? 2.4;
    },
    stop: () => {},
  };
  const box = new Commentator(mouth, new Rng(seed + 100), true, mouth, 110);
  const moments = new RaceMoments((moment) => {
    count(told, moment.kind);
    box.hear(moment);
  });
  let talking = 0;
  let quiet = 0;
  let stretch = 0;
  let longest = 0;
  const steps = LAP * LAPS * 60;
  for (let i = -120; i < steps; i++) {
    box.update(step(i * DT, moments), i >= 0, DT);
    if (i < 0) continue;
    if (box.speaking) {
      talking++;
      stretch = quiet >= 60 ? 1 : stretch + quiet + 1;
      quiet = 0;
      longest = Math.max(longest, stretch);
    } else quiet++;
  }
  return { share: talking / steps, longest: longest / 60, told, spoken };
}

describe('一整场比赛听下来', () => {
  const SEEDS = Array.from({ length: 12 }, (_, k) => k + 1);
  const mean = (list: readonly number[]): number => list.reduce((sum, x) => sum + x, 0) / list.length;
  const normal = SEEDS.map((seed) => listen(seed, 0.65));
  const hectic = SEEDS.map((seed) => listen(seed, 1));

  it('再忙也留得出喘气的空当:说话只占一半多一点,中间总停得下来', () => {
    expect(mean(normal.map((r) => r.share))).toBeLessThan(0.57);
    expect(mean(hectic.map((r) => r.share))).toBeLessThan(0.6);
    for (const games of [normal, hectic]) {
      expect(mean(games.map((r) => r.longest))).toBeLessThan(20);
      for (const { longest } of games) expect(longest).toBeLessThan(28);
    }
  });

  it('省的是闲聊,不是场上的事:每种新场面都听得到', () => {
    const all = [...normal, ...hectic];
    const heard = (kind: Moment['kind']): number => mean(all.map((r) => r.spoken.get(kind) ?? 0)) / mean(all.map((r) => r.told.get(kind) ?? 0));
    for (const kind of ['insidePass', 'defendInside', 'failedPass', 'aquaplane', 'dryTyres', 'rivalPit', 'playerPit', 'unforced', 'coldTyres', 'overheat', 'dryLine', 'damagePull', 'darkSection'] as const) {
      expect(heard(kind), kind).toBeGreaterThan(0.25);
    }
  });
});
