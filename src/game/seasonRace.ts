import type { RaceResult } from './raceSession';
import { CALENDAR, driverById, isOver, PLAYER, pointsFor, record, roundOf, saveSeason, type Season, standings, type Tally } from './season';

/** 一站跑完之后,结算画面要多写的那些。 */
export interface RoundSummary {
  /** 和名次同序:各得几分。 */
  readonly gained: readonly number[];
  readonly table: readonly Tally[];
  /** 刚跑完第几站(1 起)。 */
  readonly round: number;
  readonly over: boolean;
  /** 总排名前三在这场比赛里的编号(`player`、`rival3`)。最后一站演完,停着的车换成他们的。 */
  readonly topThree: readonly string[];
}

/** 结算画面向赛季要的两件事。 */
export interface SeasonRace {
  readonly record: (results: readonly RaceResult[]) => RoundSummary;
  readonly next: () => void;
}

/** 记下这一站并存盘。`season` 是进场时的那一份:重开再跑,覆盖的还是同一站。 */
export function seasonResults(season: Season, lineup: readonly number[], results: readonly RaceResult[]): RoundSummary {
  const round = roundOf(season);
  const order = results.map(({ id }) => driverById(id, lineup));
  const result = { order, finished: results.filter(({ time }) => time > 0).length };
  const after = record(season, round, result);
  saveSeason(after);
  const table = standings(after);
  return {
    gained: order.map((driver) => pointsFor(result, driver)),
    table,
    round: round + 1,
    over: isOver(after),
    topThree: table.slice(0, 3).map(({ driver }) => (driver === PLAYER ? 'player' : `rival${lineup.indexOf(driver)}`)),
  };
}

export const roundTitle = (round: number): string => `ROUND ${round} OF ${CALENDAR.length}`;
