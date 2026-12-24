import type { Rng } from '../core/rng';
import { RACE_FORMAT } from './tuning';

/** 对手车手。名字都是编的。 */
export interface Driver {
  readonly name: string;
  /** 解说喊的那个字。 */
  readonly surname: string;
  /** `style.css` 里的 `.flag-*`。 */
  readonly flag: string;
}

/** **顺序不能动,只能往后加**:解说录音按这里的号命名(`rival7-0.mp3`),走线习惯也按号来。 */
export const DRIVERS: readonly Driver[] = (
  [
    ['M', 'Keller', 'de'],
    ['R', 'Sato', 'jp'],
    ['L', 'Moretti', 'it'],
    ['J', 'Lindqvist', 'se'],
    ['A', 'Duarte', 'pt'],
    ['T', 'Novak', 'cz'],
    ['C', 'Bellamy', 'fr'],
    ['D', 'de Wit', 'nl'],
    ['S', 'Huber', 'at'],
    ['E', 'Laine', 'fi'],
    ['P', 'Maes', 'be'],
    ['K', 'Zielinski', 'pl'],
    ['F', 'Brennan', 'ie'],
    ['N', 'Holm', 'dk'],
    ['O', 'Dahl', 'no'],
    ['B', 'Farkas', 'hu'],
    ['W', 'Carter', 'us'],
    ['I', 'Ortega', 'es'],
    ['G', 'Murray', 'sct'],
    ['Y', 'Benali', 'ma'],
    ['V', 'Laurent', 'fr'],
  ] as const
).map(([initial, surname, flag]) => ({ name: `${initial}. ${surname}`, surname, flag }));

/** 各人的车号,和名单同序。号跟人走,不跟发车位走。 */
const NUMBERS = [11, 7, 63, 21, 88, 54, 3, 33, 72, 16, 98, 40, 5, 81, 19, 46, 77, 25, 60, 92, 14] as const;

/** 和玩家撞号的那位临时加一百,同场不出现两个一样的号。 */
export function carNumber(driver: number, player: number): number {
  const own = NUMBERS[driver % NUMBERS.length] as number;
  return own === player ? own + 100 : own;
}

/** 不指定时的阵容(测试、截图):名单上的前几个。 */
export const FIRST_LINEUP: readonly number[] = Array.from({ length: RACE_FORMAT.rivalCount }, (_, i) => i);

/** 抽一场的阵容:第 i 项是第 i 号对手(从杆位数起)由谁开。 */
export function drawLineup(rng: Rng): readonly number[] {
  const left = DRIVERS.map((_, i) => i);
  return FIRST_LINEUP.map(() => left.splice(rng.int(left.length), 1)[0] as number);
}

let present = FIRST_LINEUP;

/** 换场时调:排名表、车顶名牌、成绩单都从这里认人。 */
export function useLineup(lineup: readonly number[]): void {
  present = lineup;
}

export function driverOf(rival: number): Driver | undefined {
  return DRIVERS[present[rival] ?? -1];
}
