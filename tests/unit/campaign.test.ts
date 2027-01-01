import { describe, expect, it } from 'vitest';
import {
  buyCar, buyRallyCar, type Campaign, careerSpec, carOf, carRefusal, classOf, fitPart, isOpen, lacksCar, legOf, lineupOf, newCampaign, ownsPart, parseCampaign, partPrice, partRefusal, type Outcome, settle, stageTarget, tierOf, toFinal,
} from '../../src/game/campaign';
import { CAREER_EVENTS, type CareerEvent, eventById } from '../../src/game/campaignEvents';
import { PART_OPTIONS, type PartId, STOCK_BUILD } from '../../src/game/carBuild';
import { performanceOf, STOCK_SPEC } from '../../src/game/carSpec';
import { CAR_MODELS, type CarId } from '../../src/game/garage';
import { CAMPAIGN } from '../../src/game/tuning';

const event = (id: string): CareerEvent => eventById(id) as CareerEvent;

/** 玩家拿第 `place` 名;拉力赛的时间是目标的 `ratio` 倍。 */
function outcome(e: CareerEvent, place: number, extra: Partial<Outcome> & { ratio?: number; leg?: number } = {}): Outcome {
  const lineup = lineupOf(e, 7);
  const ids = lineup.map((_, i) => `rival${i}`);
  ids.splice(place - 1, 0, 'player');
  const time = e.kind === 'rally' ? stageTarget([e.legs[extra.leg ?? 0] as CareerEvent['legs'][number]]) * (extra.ratio ?? 1.02) : 0;
  const results = e.kind === 'rally' ? [{ id: 'player', position: 1, time }] : ids.map((id, i) => ({ id, position: i + 1, time: 300 + i }));
  return { results, lineup, draw: 7, damage: 1, lapRatio: Infinity, ...extra };
}

/** 一口气跑完一场赛事的全部站。 */
function play(c: Campaign, e: CareerEvent, place = e.final === true ? 1 : e.place, ratio = 1.02): Campaign {
  let now = c;
  for (let leg = 0; leg < e.legs.length; leg++) now = settle(now, e, now.run, outcome(e, place, { leg, ratio })).campaign;
  return now;
}

describe('生涯赛事表', () => {
  it('每场都有奖金和赛道,编号不重复;每一级一场决赛,排在最后', () => {
    expect(new Set(CAREER_EVENTS.map(({ id }) => id)).size).toBe(CAREER_EVENTS.length);
    for (const e of CAREER_EVENTS) {
      expect(e.prize, e.id).toBeGreaterThan(0);
      expect(e.legs.every(({ seed }) => Number.isInteger(seed)), e.id).toBe(true);
    }
    for (const tier of [0, 1, 2]) {
      const list = CAREER_EVENTS.filter((e) => e.tier === tier);
      expect(list.filter((e) => e.final === true)).toEqual([list.at(-1)]);
      expect(CAMPAIGN.finalNeeds[tier as 0]).toBeLessThan(list.length);
    }
  });

  it('劲敌每场都在,决赛里排在最前;同场没有两个一样的车手', () => {
    for (const e of CAREER_EVENTS) {
      for (const draw of [1, 2, 99]) {
        const lineup = lineupOf(e, draw);
        expect(lineup).toHaveLength(7);
        expect(new Set(lineup).size).toBe(7);
        expect(lineup.indexOf(CAMPAIGN.nemesis)).toBe(e.final === true ? 0 : 3);
      }
    }
  });
});

describe('过关和奖金', () => {
  it('先开放三场,过一场补一场;不够名次没过关,但有钱拿', () => {
    const c = newCampaign();
    expect(CAREER_EVENTS.filter((e) => isOpen(c, e)).map(({ id }) => id)).toEqual(['c1', 'c2', 'c3']);
    const lost = settle(c, event('c1'), null, outcome(event('c1'), 8));
    expect([lost.passed, lost.campaign.money > 0]).toEqual([false, true]);
    expect(isOpen(lost.campaign, event('c4'))).toBe(false);
    const won = settle(c, event('c1'), null, outcome(event('c1'), 6));
    expect(won.passed).toBe(true);
    expect(isOpen(won.campaign, event('c4'))).toBe(true);
  });

  it('没跑完只有出场费;再跑一遍减半;额外奖金只发一次', () => {
    const e = event('c1');
    const out = outcome(e, 1, { damage: 0 });
    const first = settle(newCampaign(), e, null, out);
    expect(first.earned).toEqual([['Prize money', e.prize], ['No crash damage', e.prize * CAMPAIGN.bonusShare]]);
    const again = settle(first.campaign, e, null, out);
    expect(again.earned).toEqual([['Prize money', e.prize * CAMPAIGN.repeatShare]]);
    const dnf = settle(newCampaign(), e, null, { ...out, results: out.results.map((r) => (r.id === 'player' ? { ...r, time: 0 } : r)) });
    expect(dnf.passed).toBe(false);
    expect(dnf.earned).toEqual([['Start money', 400]]);
  });

  it('决赛要赢过劲敌才升级', () => {
    let c = newCampaign();
    for (const e of CAREER_EVENTS.filter((x) => x.tier === 0 && x.final !== true).slice(0, CAMPAIGN.finalNeeds[0])) c = play(c, e);
    expect(toFinal(c, 0)).toBe(0);
    const final = event('c9');
    expect(isOpen(c, final)).toBe(true);
    // 劲敌排第一,玩家第二:名次够了,人没赢过。
    expect(settle(c, final, null, outcome(final, 2)).passed).toBe(false);
    const up = settle(c, final, null, outcome(final, 1));
    expect([up.passed, up.promoted, tierOf(up.campaign)]).toEqual([true, 1, 1]);
  });

  it('多站的赛事:中途存得住、接得上,同一站重开只记一次', () => {
    const e = event('i5');
    const one = settle(newCampaign(), e, null, outcome(e, 2));
    expect([one.over, one.leg, one.campaign.money]).toEqual([false, 1, 0]);
    const saved = parseCampaign(JSON.parse(JSON.stringify(one.campaign)));
    expect(legOf(saved.run, e)).toBe(1);
    const redo = settle(one.campaign, e, null, outcome(e, 1));
    expect(redo.leg).toBe(1);
    expect(redo.table[0]?.points).toBe(25);
    const rally = event('i7');
    let c = newCampaign();
    for (let leg = 0; leg < 3; leg++) c = settle(c, rally, c.run, outcome(rally, 1, { leg, ratio: 1 })).campaign;
    expect(c.done['i7']?.passed).toBe(true);
    expect(c.done['i7']?.best).toBeCloseTo(stageTarget(rally.legs), 3);
    expect(c.run).toBeNull();
  });
});

describe('买车买件', () => {
  it('钱不够、级别不够都买不了;买下的件只花一次钱', () => {
    const poor = newCampaign();
    expect(fitPart(poor, 'HATCH', 'brakes', 1)).toBe(poor);
    expect(carRefusal({ ...poor, money: 1e6 }, 'MID')).toBe('tier');
    expect(partRefusal({ ...poor, money: 1e6 }, 'engine', 1)).toBe('tier');
    const rich = fitPart({ ...poor, money: 5000 }, 'HATCH', 'brakes', 1);
    expect(rich.money).toBe(5000 - partPrice('brakes', 1));
    const back = fitPart(fitPart(rich, 'HATCH', 'brakes', 0), 'HATCH', 'brakes', 1);
    expect([back.money, carOf(back).build.brakes]).toEqual([rich.money, 1]);
  });

  it('三级车一级比一级快,最高一级就是原厂车;第一级装满第一级的件也追不上第二级', () => {
    const at = (car: CarId, build = STOCK_BUILD) => performanceOf(careerSpec(car, build));
    expect(careerSpec('GT', STOCK_BUILD)).toBe(STOCK_SPEC);
    expect(at('HATCH').topSpeed).toBeLessThan(at('MID').topSpeed);
    expect(at('MID').topSpeed).toBeLessThan(at('GT').topSpeed);
    expect(at('HATCH').pull).toBeGreaterThan(at('MID').pull);
    expect(at('HATCH', { ...STOCK_BUILD, exhaust: 1 }).pull).toBeGreaterThan(at('MID').pull);
  });
});

describe('节奏:照着刚好过关的名次一路跑,不用重复刷', () => {
  const FAST: readonly PartId[] = ['tyres', 'brakes', 'suspension', 'exhaust', 'weight', 'engine'];
  /** 有钱就买眼下最便宜的性能件。 */
  function shop(c: Campaign, keep: number): { c: Campaign; bought: number } {
    let now = c;
    let bought = 0;
    for (;;) {
      const car = now.look.car;
      const options = FAST.flatMap((id) => PART_OPTIONS[id].map((_, level) => ({ id, level })))
        .filter(({ id, level }) => !ownsPart(now, car, id, level) && partRefusal(now, id, level) === null && now.money - partPrice(id, level) >= keep)
        .sort((a, b) => partPrice(a.id, a.level) - partPrice(b.id, b.level));
      const first = options[0];
      if (first === undefined) return { c: now, bought };
      now = fitPart(now, car, first.id, first.level);
      bought++;
    }
  }

  it('第一级:前几场大约一场买一件;打完时离第二台车不远', () => {
    let c = newCampaign();
    const log: string[] = [];
    let parts = 0;
    for (const e of CAREER_EVENTS.filter((x) => x.tier === 0)) {
      c = play(c, e);
      // 升了级就有新车新件卖,先看看离车还差多少。
      if (e.final === true) break;
      const spent = shop(c, 0);
      c = spent.c;
      parts += spent.bought;
      expect(spent.bought).toBeLessThanOrEqual(2);
      log.push(`${e.id} ${c.money} +${spent.bought}`);
    }
    expect(parts).toBeGreaterThanOrEqual(4);
    const cheapest = CAMPAIGN.cars.SALOON.price;
    expect(c.money).toBeGreaterThan(cheapest * 0.5);
    expect(c.money).toBeLessThan(cheapest * 1.1);
  });

  it('从头打到尾:总有没过关的场次能跑,三级的车和拉力车都买得到', () => {
    let c = newCampaign();
    const log: string[] = [];
    const has = (tier: number): boolean => Object.keys(c.cars).some((id) => classOf(id as CarId) === tier);
    for (let n = 0; n < CAREER_EVENTS.length; n++) {
      const tier = tierOf(c);
      // 先买这一级的车,再买拉力车,剩下的买件。
      const want = CAR_MODELS.filter(({ id }) => classOf(id) === tier).sort((a, b) => CAMPAIGN.cars[a.id].price - CAMPAIGN.cars[b.id].price)[0]?.id as CarId;
      if (!has(tier)) c = buyCar(c, want);
      else if (tier > 0) c = buyRallyCar(c);
      if (has(tier) && (tier === 0 || c.rallyCar)) c = shop(c, 0).c;
      const next = CAREER_EVENTS.find((e) => isOpen(c, e) && c.done[e.id]?.passed !== true && !lacksCar(c, e));
      if (next === undefined) break;
      c = play(c, next, undefined, Math.min(next.within ?? 1, 1.02));
      log.push(`${next.id} ${c.money} ${Object.keys(c.cars).join(',')}${c.rallyCar ? ' 拉力车' : ''}`);
    }
    expect(log).toHaveLength(CAREER_EVENTS.length);
    expect([has(0), has(1), has(2), c.rallyCar]).toEqual([true, true, true, true]);
  });
});

describe('生涯存档', () => {
  it('来回存取一样;坏掉的那一项按没有算', () => {
    const c = play(buyCar({ ...newCampaign(), money: 9000 }, 'HATCH'), event('c1'));
    expect(parseCampaign(JSON.parse(JSON.stringify(c)))).toEqual({ ...c, look: { ...c.look, build: newCampaign().look.build } });
    expect(parseCampaign(null)).toEqual(newCampaign());
    const odd = parseCampaign({ money: -5, cars: { WEDGE: 3, MID: { build: { engine: 3 }, parts: { brakes: [1, 9, 'x'] } } }, look: { car: 'WEDGE' }, done: { c1: { passed: 'yes' }, zzz: {} }, run: { event: 'i5' } });
    expect(odd.money).toBe(0);
    expect(odd.cars.WEDGE).toBeUndefined();
    // 没买过的发动机装不上。
    expect([odd.cars.MID?.build.engine, odd.cars.MID?.parts.brakes]).toEqual([0, [1]]);
    expect(odd.look.car).toBe('HATCH');
    expect(odd.done).toEqual({ c1: { passed: false, bonus: false, best: 0 } });
    expect(odd.run).toBeNull();
  });
});
