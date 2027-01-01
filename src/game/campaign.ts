import { Rng } from '../core/rng';
import { offered, pace, type CarBuild, parseBuild, PART_IDS, PART_OPTIONS, type PartId, specOf, STOCK_BUILD } from './carBuild';
import { type CareerEvent, CAREER_EVENTS, eventById, type Leg, type Tier, TIERS } from './campaignEvents';
import type { CarSpec } from './carSpec';
import { drawLineup, DRIVERS } from './drivers';
import { CAR_MODELS, type CarChoice, type CarId, DEFAULT_CAR, parseCar } from './garage';
import { skyOf, stageTargetOf } from './rallyStages';
import { driverById, PLAYER, type RoundResult, type Tally, tallies } from './season';
import { CAMPAIGN } from './tuning';
import type { RaceResult } from './raceSession';

/*
 * 生涯:一台最慢的车起步,跑比赛挣钱,买件、买车、升级别。
 * 单场、赛季、拉力赛那几页不受它管,什么车什么件都能直接用。
 */

/** 生涯里的一台车:装着什么,买过什么。 */
export interface OwnedCar {
  readonly build: CarBuild;
  /** 每一栏买下了哪几档;原厂件不用写。 */
  readonly parts: Readonly<Partial<Record<PartId, readonly number[]>>>;
}

/** 跑到一半的多站赛事。 */
export interface Run {
  readonly event: string;
  /** 定对手阵容。 */
  readonly draw: number;
  readonly rounds: readonly RoundResult[];
  /** 拉力赛各段的用时(秒),没跑完是 0。 */
  readonly times: readonly number[];
  /** 到现在为止每一站都没撞坏车。 */
  readonly clean: boolean;
}

export interface Done {
  readonly passed: boolean;
  readonly bonus: boolean;
  /** 最好的名次;拉力赛是最短的总时间(秒)。0 = 还没跑完过。 */
  readonly best: number;
}

export interface Campaign {
  readonly money: number;
  readonly cars: Readonly<Partial<Record<CarId, OwnedCar>>>;
  readonly rallyCar: boolean;
  readonly look: CarChoice;
  readonly done: Readonly<Record<string, Done>>;
  readonly run: Run | null;
}

const FRESH: OwnedCar = { build: { ...STOCK_BUILD, rivals: 1 }, parts: {} };

export const newCampaign = (): Campaign => ({
  money: 0,
  cars: { [CAMPAIGN.firstCar]: FRESH },
  rallyCar: false,
  look: { ...DEFAULT_CAR, car: CAMPAIGN.firstCar, build: FRESH.build },
  done: {},
  run: null,
});

/** 现在开的车,连同装着的件。 */
export const carOf = (c: Campaign): CarChoice => ({ ...c.look, build: c.cars[c.look.car]?.build ?? FRESH.build });

export const passed = (c: Campaign, event: CareerEvent): boolean => c.done[event.id]?.passed === true;

const finalOf = (tier: Tier): CareerEvent => CAREER_EVENTS.find((e) => e.tier === tier && e.final === true) as CareerEvent;

/** 升到第几级了。 */
export function tierOf(c: Campaign): Tier {
  return !passed(c, finalOf(0)) ? 0 : !passed(c, finalOf(1)) ? 1 : 2;
}

/** 离这一级的最后一场还差几场。 */
export function toFinal(c: Campaign, tier: Tier): number {
  const won = CAREER_EVENTS.filter((e) => e.tier === tier && e.final !== true && passed(c, e)).length;
  return Math.max(0, CAMPAIGN.finalNeeds[tier] - won);
}

/** 现在能跑的:以前级别的全部、这一级过了关的,加上接下来的几场。 */
export function isOpen(c: Campaign, event: CareerEvent): boolean {
  const now = tierOf(c);
  if (event.tier !== now) return event.tier < now;
  if (passed(c, event)) return true;
  if (event.final === true) return toFinal(c, now) === 0;
  const waiting = CAREER_EVENTS.filter((e) => e.tier === now && e.final !== true && !passed(c, e));
  return waiting.indexOf(event) < CAMPAIGN.window;
}

/** 拉力赛要有拉力车,借车的那场除外。 */
export const lacksCar = (c: Campaign, event: CareerEvent): boolean => event.kind === 'rally' && event.loan !== true && !c.rallyCar;

/** 接着该跑这场的第几站(0 起)。 */
export const legOf = (run: Run | null, event: CareerEvent): number => (run?.event === event.id ? (event.kind === 'rally' ? run.times.length : run.rounds.length) : 0);

/** 这一场的阵容,从杆位数起。最后一场劲敌排最前,也就最快;别的场他在中间,让人先认得他。 */
export function lineupOf(event: CareerEvent, draw: number): readonly number[] {
  const field = drawLineup(new Rng(draw)).filter((driver) => driver !== CAMPAIGN.nemesis);
  const spot = event.final === true ? 0 : 3;
  const size = drawLineup(new Rng(draw)).length;
  return [...field.slice(0, spot), CAMPAIGN.nemesis, ...field.slice(spot)].slice(0, size);
}

/** 进场要带的:哪一场的第几站、对手是谁。进场之后存档再变也不影响它。 */
export interface Task {
  readonly event: CareerEvent;
  /** 第几站(0 起)。 */
  readonly leg: number;
  readonly before: Run | null;
  readonly draw: number;
  readonly lineup: readonly number[];
}

export function taskFor(c: Campaign, event: CareerEvent, luck: number): Task {
  const before = c.run?.event === event.id ? c.run : null;
  const draw = before?.draw ?? luck >>> 0;
  return { event, leg: legOf(before, event), before, draw, lineup: lineupOf(event, draw) };
}

export const nemesis = (): string => DRIVERS[CAMPAIGN.nemesis]?.name ?? '';

/** 生涯里的车分三级快慢;手感只动驱动力和限速,抓地和悬挂不碰。 */
export function classed(spec: CarSpec, tier: Tier): CarSpec {
  const { torque, limit } = CAMPAIGN.classes[tier];
  return tier === 2 ? spec : { ...spec, driveTorque: spec.driveTorque * torque, topSpeed: spec.topSpeed + limit };
}

export const classOf = (car: CarId): Tier => CAMPAIGN.cars[car].tier;

export const careerSpec = (car: CarId, build: CarBuild): CarSpec => classed(specOf(build), classOf(car));

/** 成绩按哪一套车分开记:生涯里的车慢一档,圈速另算。 */
export function paceKey(car: CarId, build: CarBuild, career: boolean): string {
  const grade = career ? classOf(car) : 2;
  return `${pace(build)}${grade === 2 ? '' : `~${grade}`}`;
}

// ── 买东西 ──

export const partPrice = (id: PartId, level: number): number => (id in CAMPAIGN.parts ? (CAMPAIGN.parts[id as keyof typeof CAMPAIGN.parts][level] ?? 0) : 0);

export const partTier = (id: PartId, level: number): Tier =>
  (id in CAMPAIGN.partTiers ? (CAMPAIGN.partTiers[id as keyof typeof CAMPAIGN.partTiers][level] ?? 0) : 0) as Tier;

export function ownsPart(c: Campaign, car: CarId, id: PartId, level: number): boolean {
  return c.cars[car] !== undefined && (level === 0 || partPrice(id, level) === 0 || c.cars[car]?.parts[id]?.includes(level) === true);
}

/** 买不了的时候说为什么;null 就是能买。 */
export type Refusal = 'tier' | 'money' | null;

const refusal = (c: Campaign, tier: Tier, price: number): Refusal => (tier > tierOf(c) ? 'tier' : price > c.money ? 'money' : null);

export const carRefusal = (c: Campaign, car: CarId): Refusal => refusal(c, classOf(car), CAMPAIGN.cars[car].price);
export const partRefusal = (c: Campaign, id: PartId, level: number): Refusal => refusal(c, partTier(id, level), partPrice(id, level));
export const rallyRefusal = (c: Campaign): Refusal => refusal(c, 1, CAMPAIGN.rallyCar);

export function buyCar(c: Campaign, car: CarId): Campaign {
  if (c.cars[car] !== undefined || carRefusal(c, car) !== null) return c;
  return { ...c, money: c.money - CAMPAIGN.cars[car].price, cars: { ...c.cars, [car]: FRESH }, look: { ...c.look, car } };
}

export function buyRallyCar(c: Campaign): Campaign {
  return c.rallyCar || rallyRefusal(c) !== null ? c : { ...c, money: c.money - CAMPAIGN.rallyCar, rallyCar: true };
}

/** 买下并装上。已经有的只装。 */
export function fitPart(c: Campaign, car: CarId, id: PartId, level: number): Campaign {
  const own = c.cars[car];
  if (own === undefined || !offered(car, id).includes(level)) return c;
  const had = ownsPart(c, car, id, level);
  if (!had && partRefusal(c, id, level) !== null) return c;
  const parts = had ? own.parts : { ...own.parts, [id]: [...(own.parts[id] ?? []), level] };
  return { ...c, money: had ? c.money : c.money - partPrice(id, level), cars: { ...c.cars, [car]: { build: { ...own.build, [id]: level }, parts } } };
}

/** 换开哪台、换漆换号。没买的车不能开。 */
export function dress(c: Campaign, look: CarChoice): Campaign {
  return { ...c, look: { ...look, car: c.cars[look.car] === undefined ? c.look.car : look.car } };
}

// ── 跑完一场 ──

export interface Outcome {
  readonly results: readonly RaceResult[];
  readonly lineup: readonly number[];
  readonly draw: number;
  /** 车身损伤,0–1。 */
  readonly damage: number;
  /** 最快一圈比目标时间,没有是 Infinity。 */
  readonly lapRatio: number;
}

/** 结算画面上要写的。 */
export interface Settlement {
  readonly campaign: Campaign;
  /** 这场赛事(多站的是全部站)跑完了没有。 */
  readonly over: boolean;
  /** 刚跑完的是第几站(1 起)。 */
  readonly leg: number;
  readonly passed: boolean;
  /** 这一场让玩家升了级。 */
  readonly promoted: Tier | null;
  readonly earned: readonly (readonly [string, number])[];
  /** 多站赛事的总积分榜。 */
  readonly table: readonly Tally[];
  /** 拉力赛:总时间和总目标(秒)。 */
  readonly total: number;
  readonly target: number;
}

export const stageTarget = (legs: readonly Leg[]): number => legs.reduce((sum, { seed, night, rain }) => sum + (stageTargetOf(seed, skyOf(night === true, rain === true)) ?? 0), 0);

/**
 * 记一站。`before` 是进场时那份跑到一半的记录:同一站重开再跑,覆盖的还是同一站。
 * 钱从现在的存档上加。
 */
export function settle(c: Campaign, event: CareerEvent, before: Run | null, outcome: Outcome): Settlement {
  const base: Run = before?.event === event.id ? before : { event: event.id, draw: outcome.draw, rounds: [], times: [], clean: true };
  const rally = event.kind === 'rally';
  const own = outcome.results.find(({ id }) => id === 'player');
  const time = own?.time ?? 0;
  const run: Run = {
    ...base,
    rounds: rally ? [] : [...base.rounds, { order: outcome.results.map(({ id }) => driverById(id, outcome.lineup)), finished: outcome.results.filter((r) => r.time > 0).length }],
    times: rally ? [...base.times, time] : [],
    clean: base.clean && time > 0 && outcome.damage <= CAMPAIGN.cleanDamage,
  };
  const leg = legOf(run, event);
  const over = leg >= event.legs.length;
  const table = event.kind === 'series' ? tallies(run.rounds, outcome.lineup) : [];
  const total = run.times.reduce((sum, t) => sum + t, 0);
  const target = rally ? stageTarget(event.legs.slice(0, leg)) : 0;
  const open = { leg, table, total, target, promoted: null };
  if (!over) return { ...open, campaign: { ...c, run }, over, passed: false, earned: [] };

  const finished = rally ? run.times.every((t) => t > 0) : event.kind === 'series' || time > 0;
  const order = event.kind === 'series' ? table.map(({ driver }) => driver) : (run.rounds.at(-1)?.order ?? []);
  const place = rally ? (total <= target ? 1 : 2) : order.indexOf(PLAYER) + 1;
  const within = total <= target * (event.within ?? 1);
  const beaten = event.final !== true || place <= order.indexOf(CAMPAIGN.nemesis);
  const ok = finished && (rally ? within : place <= event.place && beaten);
  const share = !finished ? CAMPAIGN.startShare : rally ? CAMPAIGN.stageShare[place === 1 ? 0 : within ? 1 : 2] : (CAMPAIGN.placeShare[place - 1] ?? CAMPAIGN.startShare);

  const old = c.done[event.id];
  const round = (sum: number): number => Math.round(sum / 50) * 50;
  const purse = round(event.prize * (share as number) * (old?.passed === true ? CAMPAIGN.repeatShare : 1));
  const won = finished && (event.bonus.kind === 'clean' ? run.clean : event.bonus.kind === 'win' ? place === 1 : outcome.lapRatio <= event.bonus.within);
  const extra = won && old?.bonus !== true ? round(event.prize * CAMPAIGN.bonusShare) : 0;
  const mark = rally ? total : place;
  const done: Done = {
    passed: ok || old?.passed === true,
    bonus: won || old?.bonus === true,
    best: !finished ? (old?.best ?? 0) : old === undefined || old.best === 0 ? mark : Math.min(old.best, mark),
  };
  const was = tierOf(c);
  const campaign: Campaign = { ...c, money: c.money + purse + extra, done: { ...c.done, [event.id]: done }, run: null };
  const earned: (readonly [string, number])[] = [[finished ? 'Prize money' : 'Start money', purse]];
  if (extra > 0) earned.push([bonusText(event.bonus), extra]);
  return { ...open, campaign, over, passed: ok, promoted: tierOf(campaign) > was ? tierOf(campaign) : null, earned };
}

export const bonusText = (bonus: CareerEvent['bonus']): string => (bonus.kind === 'clean' ? 'No crash damage' : bonus.kind === 'win' ? 'Win the event' : 'Fast lap');

/** 过关的条件,写给玩家看。 */
export function goalText(event: CareerEvent): string {
  if (event.kind === 'rally') return '';
  const place = event.place === 1 ? 'Win' : `Finish in the top ${event.place}`;
  return `${place}${event.kind === 'series' ? ' overall' : ''}${event.final === true ? `${event.place === 1 ? '' : ` and beat ${nemesis()}`}` : ''}`;
}

export const money = (sum: number): string => `${Math.round(sum).toLocaleString('en-US')} cr`;

// ── 存档 ──

const KEY = 'driftline:campaign';
const isObject = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw);
const whole = (raw: unknown, max: number): number => (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.min(max, Math.floor(raw)) : 0);

function parseRun(raw: unknown): Run | null {
  if (!isObject(raw)) return null;
  const event = eventById(raw['event']);
  const { draw, rounds, times } = raw;
  if (event === null || event.legs.length < 2 || typeof draw !== 'number' || !Number.isInteger(draw) || draw < 0 || !Array.isArray(rounds) || !Array.isArray(times)) return null;
  const field = new Set([PLAYER, ...lineupOf(event, draw)]);
  const good = (round: unknown): round is RoundResult => {
    if (!isObject(round) || !Array.isArray(round['order'])) return false;
    const order = round['order'] as unknown[];
    const { finished } = round;
    return order.length === field.size && new Set(order).size === field.size && order.every((d) => field.has(d as number)) && typeof finished === 'number' && Number.isInteger(finished) && finished >= 0 && finished <= order.length;
  };
  if (!rounds.every(good) || !times.every((t) => typeof t === 'number' && Number.isFinite(t) && t >= 0)) return null;
  const run: Run = { event: event.id, draw, rounds: event.kind === 'rally' ? [] : rounds.map(({ order, finished }) => ({ order, finished })), times: event.kind === 'rally' ? (times as number[]) : [], clean: raw['clean'] === true };
  return legOf(run, event) < event.legs.length ? run : null;
}

/** 逐项核对:坏掉的那一项按没有算,别的照留。 */
export function parseCampaign(raw: unknown): Campaign {
  const fresh = newCampaign();
  if (!isObject(raw)) return fresh;
  const cars: Partial<Record<CarId, OwnedCar>> = { ...fresh.cars };
  const given = isObject(raw['cars']) ? raw['cars'] : {};
  for (const { id } of CAR_MODELS) {
    const car = Object.hasOwn(given, id) ? given[id] : undefined;
    if (!isObject(car)) continue;
    const bought = isObject(car['parts']) ? car['parts'] : {};
    const parts: Partial<Record<PartId, readonly number[]>> = {};
    for (const part of PART_IDS) {
      const levels = Object.hasOwn(bought, part) ? bought[part] : undefined;
      if (!Array.isArray(levels)) continue;
      parts[part] = PART_OPTIONS[part].map((_, i) => i).filter((i) => i > 0 && levels.includes(i) && offered(id, part).includes(i));
    }
    const wanted = parseBuild(car['build']);
    const build = { ...FRESH.build } as Record<PartId, number>;
    for (const part of PART_IDS) if (part !== 'rivals' && (partPrice(part, wanted[part]) === 0 || parts[part]?.includes(wanted[part]) === true)) build[part] = wanted[part];
    cars[id] = { build, parts };
  }
  const done: Record<string, Done> = {};
  const marks = isObject(raw['done']) ? raw['done'] : {};
  for (const { id } of CAREER_EVENTS) {
    const mark = Object.hasOwn(marks, id) ? marks[id] : undefined;
    if (!isObject(mark)) continue;
    const { best } = mark;
    done[id] = { passed: mark['passed'] === true, bonus: mark['bonus'] === true, best: typeof best === 'number' && Number.isFinite(best) && best > 0 ? best : 0 };
  }
  const look = parseCar(isObject(raw['look']) ? raw['look'] : null);
  const car = cars[look.car] === undefined ? CAMPAIGN.firstCar : look.car;
  return { money: whole(raw['money'], 1e9), cars, rallyCar: raw['rallyCar'] === true, look: { ...look, car, build: FRESH.build }, done, run: parseRun(raw['run']) };
}

export function loadCampaign(): Campaign {
  try {
    return parseCampaign(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return newCampaign();
  }
}

export function saveCampaign(c: Campaign): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(c));
  } catch {
    // 存不下就只管这一次。
  }
}

export const tierName = (tier: Tier): string => TIERS[tier];
