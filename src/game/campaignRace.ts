import { loadCampaign, money, nemesis, saveCampaign, settle, type Settlement, type Task, tierName } from './campaign';
import { formatClock } from './hudTime';
import type { RaceResult } from './raceSession';
import { PLAYER } from './season';

/** 结算画面上生涯那几行,文字都拼好了。 */
export interface CareerResult {
  readonly title: string;
  readonly verdict: string;
  readonly earned: readonly (readonly [string, string])[];
  readonly balance: string;
  readonly next: string;
}

/** 结算画面向生涯要的两件事。 */
export interface CareerRace {
  readonly settle: (results: readonly RaceResult[]) => CareerResult;
  readonly next: () => void;
}

/** 冲线那一刻的车况。 */
export interface Finish {
  readonly damage: number;
  readonly lapRatio: number;
}

/** 记账并存盘。 */
export function settleTask(task: Task, results: readonly RaceResult[], { damage, lapRatio }: Finish): CareerResult {
  const settled = settle(loadCampaign(), task.event, task.before, { results, lineup: task.lineup, draw: task.draw, damage, lapRatio });
  saveCampaign(settled.campaign);
  return describe(task, settled);
}

export function describe({ event }: Task, settled: Settlement): CareerResult {
  const { over, leg, passed, promoted, earned, campaign } = settled;
  const many = event.legs.length > 1;
  return {
    title: many ? `${event.name}, ${event.kind === 'rally' ? 'stage' : 'round'} ${leg} of ${event.legs.length}` : event.name,
    verdict: promoted !== null ? `Promoted to ${tierName(promoted)}` : over ? verdict(settled, event.final === true && event.place > 1, passed) : standing(settled),
    earned: earned.map(([what, sum]) => [what, `+${money(sum)}`]),
    balance: money(campaign.money),
    next: over ? 'Back to career' : event.kind === 'rally' ? `Drive stage ${leg + 1}` : `Go to round ${leg + 1}`,
  };
}

function verdict(settled: Settlement, duel: boolean, passed: boolean): string {
  if (passed) return `Event passed${settled.table.length > 0 || settled.target > 0 ? `. ${standing(settled)}` : ''}`;
  return duel ? `Not passed. Finish in the top three and ahead of ${nemesis()}` : `Not passed this time${settled.table.length > 0 || settled.target > 0 ? `. ${standing(settled)}` : ''}`;
}

/** 多站的赛事现在排第几,或者总时间比目标快慢多少。 */
function standing({ table, total, target }: Settlement): string {
  if (target > 0) return total > 0 ? `Total ${formatClock(total)}, target ${formatClock(target)}` : 'No stage time';
  const place = table.findIndex(({ driver }) => driver === PLAYER) + 1;
  return place > 0 ? `You are ${place}${['st', 'nd', 'rd'][place - 1] ?? 'th'} overall with ${table[place - 1]?.points ?? 0} points` : '';
}

