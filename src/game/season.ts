import { Rng } from '../core/rng';
import { CURATED_TRACKS } from './curatedTracks';
import { drawLineup, DRIVERS } from './drivers';
import { SEASON } from './tuning';

/** 积分榜上的玩家。对手用名单里的号(`DRIVERS`),一季都是同一批人。 */
export const PLAYER = -1;

export interface Round {
  readonly seed: number;
  readonly night: boolean;
}

/** 一季跑哪几站。 */
export const CALENDAR: readonly Round[] = CURATED_TRACKS.map(({ seed }) => ({ seed, night: seed === SEASON.nightRound }));

/** 一站的成绩:按名次排的车手;`finished` 之后的都没跑完。 */
export interface RoundResult {
  readonly order: readonly number[];
  readonly finished: number;
}

export interface Season {
  /** 定这一季的对手和各人的状态。 */
  readonly draw: number;
  /** 第 i 项是第 i 站。没跑的还没有。 */
  readonly results: readonly RoundResult[];
}

export interface Tally {
  readonly driver: number;
  readonly points: number;
  readonly wins: number;
  /** 上一站之前排第几,1 起;只跑了一站时和现在一样。 */
  readonly before: number;
}

export const newSeason = (draw: number): Season => ({ draw: draw >>> 0, results: [] });

/** 该跑第几站(0 起)。等于 `CALENDAR.length` 就是跑完了。 */
export const roundOf = (season: Season): number => season.results.length;

export const isOver = (season: Season): boolean => roundOf(season) >= CALENDAR.length;

/** 这一季的七个对手。 */
export function fieldOf(season: Season): readonly number[] {
  return drawLineup(new Rng(season.draw));
}

/**
 * 某一站的发车顺序(从杆位数起)。对手快慢跟着发车位走,所以一季里强的人大多排在前面,
 * 但每一站都有人状态好、有人失常。
 */
export function lineupOf(season: Season, round: number): readonly number[] {
  const rng = new Rng(season.draw);
  const field = drawLineup(rng);
  const talent = field.map(() => rng.next());
  const form = new Rng((season.draw ^ Math.imul(round + 1, 0x9e3779b1)) >>> 0);
  const today = field.map((_, i) => (talent[i] as number) + (form.next() - 0.5) * SEASON.formSpread);
  return field.map((driver, i) => ({ driver, pace: today[i] as number })).sort((a, b) => b.pace - a.pace).map(({ driver }) => driver);
}

export function pointsFor(result: RoundResult, driver: number): number {
  const place = result.order.indexOf(driver);
  return place < 0 || place >= result.finished ? 0 : (SEASON.points[place] ?? 0);
}

/** 记一站。跑完又重开的,以最后一次为准。 */
export function record(season: Season, round: number, result: RoundResult): Season {
  if (round > season.results.length || round >= CALENDAR.length) return season;
  const results = [...season.results];
  results[round] = result;
  return { ...season, results };
}

/** 这几站的总排名。同分先比冠军多少,再比亚军,一路比下去(和真实的锦标赛一样)。 */
function ranking(results: readonly RoundResult[], field: readonly number[]): { driver: number; points: number; wins: number }[] {
  const rows = [PLAYER, ...field].map((driver) => ({
    driver,
    points: results.reduce((sum, result) => sum + pointsFor(result, driver), 0),
    places: results.map((result) => (result.order.indexOf(driver) < result.finished ? result.order.indexOf(driver) : Infinity)).sort((a, b) => a - b),
  }));
  rows.sort((a, b) => {
    if (a.points !== b.points) return b.points - a.points;
    for (let i = 0; i < a.places.length; i++) {
      const [p, q] = [a.places[i] as number, b.places[i] as number];
      if (p !== q) return p - q;
    }
    return 0;
  });
  return rows.map(({ driver, points, places }) => ({ driver, points, wins: places.filter((p) => p === 0).length }));
}

export const standings = (season: Season): readonly Tally[] => tallies(season.results, fieldOf(season));

export function tallies(results: readonly RoundResult[], field: readonly number[]): readonly Tally[] {
  const now = ranking(results, field);
  const then = ranking(results.slice(0, Math.max(1, results.length - 1)), field);
  return now.map((row) => ({ ...row, before: then.findIndex(({ driver }) => driver === row.driver) + 1 }));
}

/** 比赛里的编号(`player`、`rival3`)换成车手。 */
export function driverById(id: string, lineup: readonly number[]): number {
  return id === 'player' ? PLAYER : (lineup[Number(id.slice(5))] ?? PLAYER);
}

export const driverName = (driver: number): string => (driver === PLAYER ? 'YOU' : (DRIVERS[driver]?.name ?? ''));

const KEY = 'driftline:season';

/** 存的东西对不上(手改过、旧版本、赛历变了)就当没有赛季。 */
export function parseSeason(raw: unknown): Season | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { draw, results, calendar } = raw as Record<string, unknown>;
  if (typeof draw !== 'number' || !Number.isInteger(draw) || draw < 0 || !Array.isArray(results) || results.length > CALENDAR.length) return null;
  // 赛历后来加长过:已经跑完的那几站没变就接着跑。
  if (typeof calendar !== 'string' || calendar === '' || !`${calendarKey()} `.startsWith(`${calendar} `)) return null;
  const season = newSeason(draw);
  const field = new Set([PLAYER, ...fieldOf(season)]);
  const rounds: RoundResult[] = [];
  for (const item of results as unknown[]) {
    if (typeof item !== 'object' || item === null) return null;
    const { order, finished } = item as Record<string, unknown>;
    if (!Array.isArray(order) || order.length !== field.size || new Set(order).size !== field.size || !order.every((d) => field.has(d as number))) return null;
    if (typeof finished !== 'number' || !Number.isInteger(finished) || finished < 0 || finished > order.length) return null;
    rounds.push({ order: order as number[], finished });
  }
  return { draw, results: rounds };
}

const calendarKey = (): string => CALENDAR.map(({ seed, night }) => `${seed}${night ? 'n' : ''}`).join(' ');

export function loadSeason(): Season | null {
  try {
    return parseSeason(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return null;
  }
}

export function saveSeason(season: Season | null): void {
  try {
    if (season === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, JSON.stringify({ ...season, calendar: calendarKey() }));
  } catch {
    // 存不下就只管这一次。
  }
}
