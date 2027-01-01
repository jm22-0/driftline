import { element } from './hudDom';
import { formatClock } from './hudTime';
import type { LapTimes } from './lapTimes';
import type { Standings } from './standings';
import { driverOf } from './drivers';
import { HUD_TUNING } from './tuning';

/** `player` → 0,`rival0` → 1 ……,与 `HudFrame.cars` 同序。 */
export function racerIndex(id: string): number {
  return id === 'player' ? 0 : Number(id.replace('rival', '')) + 1;
}

export function racerName(id: string): string {
  const index = racerIndex(id);
  return index === 0 ? 'YOU' : (driverOf(index - 1)?.name ?? `RIVAL ${index}`);
}

/** 排名表的一行。跟着车走,不跟着名次走:行本身滑到新位置,换位才看得见。 */
interface BoardRow {
  readonly root: HTMLDivElement;
  readonly position: HTMLSpanElement;
  readonly flash: HTMLSpanElement;
  readonly gap: HTMLSpanElement | null;
  readonly behind: HTMLSpanElement | null;
  /** 练习和排位:最快圈。正赛里是空的。 */
  readonly time: HTMLSpanElement;
  slot: number;
  offset: number;
  flashTick: boolean;
}

/** 时间差隔多少帧刷新一次:每帧都跳的小数没人读得清。 */
const GAP_INTERVAL = 15;
/** 行距与玩家行前后多留的空,单位 em,与 `style.css` 的行高对应。 */
const PITCH = 2.1;
const PLAYER_GAP_ABOVE = 0.55;
const PLAYER_GAP_BELOW = 1.25;

/** 左上角:大号名次、圈数、排名表。 */
export class HudBoard {
  readonly head: HTMLDivElement;
  readonly list: HTMLDivElement;
  readonly lapBadge: HTMLSpanElement;
  readonly lapLabel = element('span', 'hud-stat-label', 'LAP');

  private readonly posBox: HTMLDivElement;
  private readonly posBadge: HTMLSpanElement;
  private readonly posInfo: HTMLDivElement;
  private readonly posTotal: HTMLSpanElement;
  private readonly rows: BoardRow[] = [];
  /** 当前显示的名次顺序,存车的下标。和真实名次之间隔着迟滞。 */
  private readonly order: number[] = [];
  private readonly colors: readonly string[];

  private changedAt = -Infinity;
  private posKey = -1;
  private shownPosition = 0;
  private rollTick = false;
  private frames = 0;
  private gapKey = '';
  private behindKey = '';

  constructor(colors: readonly string[]) {
    this.colors = colors;
    this.head = element('div', 'hud-race');
    this.posBox = element('div', 'hud-pos-box');
    this.posBadge = element('span', 'hud-pos-badge', '1');
    this.posBox.append(this.posBadge);
    this.posInfo = element('div', 'hud-stat hud-stat-pos');
    this.posTotal = element('span', 'hud-stat-value hud-pos-total', '/ 1');
    this.posInfo.append(element('span', 'hud-stat-label', 'POSITION'), this.posTotal);
    const lapInfo = element('div', 'hud-stat');
    this.lapBadge = element('span', 'hud-stat-value hud-lap-badge', '1');
    lapInfo.append(this.lapLabel, this.lapBadge);
    this.head.append(this.posBox, this.posInfo, lapInfo);
    this.list = element('div', 'hud-board');
    // 没有对手车(flat 场地)时名次整个隐藏,不占位。
    this.setVisible(false);
  }

  /**
   * 表上现在写的名次。车顶名牌读这个而不是即时名次:表有迟滞,各读各的,
   * 两车并排时同一台车会在画面上同时写着 6 和 7。
   */
  placeOf(index: number): number {
    return this.order.indexOf(index) + 1;
  }

  update(standings: Standings | null, speedOf: (index: number) => number): void {
    this.frames++;
    const size = standings?.rows.length ?? 0;
    if (standings === null || size < 2) {
      this.setVisible(false);
      return;
    }
    // 刚从排位进正赛:成绩排的序和发车格一样,时间收起来。
    if (this.list.className !== 'hud-board') this.list.className = 'hud-board';

    let changed = false;
    const now = Date.now();
    if (this.order.length !== size) {
      this.order.length = 0;
      for (const row of standings.order) {
        this.order.push(racerIndex(row.id));
      }
      changed = true;
    } else if (now - this.changedAt >= HUD_TUNING.board.holdMs && this.reorder(standings)) {
      this.changedAt = now;
      changed = true;
    }

    if (changed) {
      this.layout();
    }
    this.updatePosition(this.order.indexOf(0) + 1, size);
    if (changed || this.frames % GAP_INTERVAL === 0) {
      this.updateGaps(standings, speedOf);
    }
  }

  /** 练习和排位:按最快圈排。头一名写圈时,别人写差多少。 */
  updateTimed(times: LapTimes): void {
    if (this.list.className !== 'hud-board is-timed') this.list.className = 'hud-board is-timed';
    const changed = this.order.length !== times.order.length || this.order.some((index, i) => index !== times.order[i]);
    if (changed) {
      this.order.splice(0, this.order.length, ...times.order);
      this.layout();
    }
    this.updatePosition(this.order.indexOf(0) + 1, this.order.length);
    const fastest = times.best[times.order[0] ?? 0] ?? 0;
    for (const [slot, index] of this.order.entries()) {
      const best = times.best[index] ?? 0;
      const text = best <= 0 ? '' : slot === 0 ? formatClock(best) : `+${(best - fastest).toFixed(3)}`;
      const { time } = this.row(index);
      if (time.textContent !== text) time.textContent = text;
    }
  }

  private reorder(standings: Standings): boolean {
    let swapped = false;
    // 冒泡到稳定为止:一次超两辆也要一步到位。
    for (let pass = 0; pass < this.order.length; pass++) {
      let moved = false;
      for (let i = 0; i + 1 < this.order.length; i++) {
        const a = this.order[i] as number;
        const b = this.order[i + 1] as number;
        const lead = (standings.rows[b]?.distance ?? 0) - (standings.rows[a]?.distance ?? 0);
        if (lead > HUD_TUNING.board.swapMargin) {
          this.order[i] = b;
          this.order[i + 1] = a;
          moved = true;
          swapped = true;
        }
      }
      if (!moved) {
        break;
      }
    }
    return swapped;
  }

  private layout(): void {
    const playerSlot = this.order.indexOf(0);
    for (let slot = 0; slot < this.order.length; slot++) {
      const index = this.order[slot] as number;
      const row = this.row(index);
      let offset = slot * PITCH;
      if (slot >= playerSlot && playerSlot > 0) {
        offset += PLAYER_GAP_ABOVE;
      }
      if (slot > playerSlot) {
        offset += PLAYER_GAP_BELOW;
      }
      if (offset !== row.offset) {
        row.offset = offset;
        row.root.style.transform = `translateY(${offset.toFixed(2)}em)`;
      }
      if (slot !== row.slot) {
        // 第一次摆放不闪:那不是超车。
        if (row.slot >= 0) {
          row.flashTick = !row.flashTick;
          row.flash.className = `hud-flash ${slot < row.slot ? 'is-up' : 'is-down'}-${row.flashTick ? 'a' : 'b'}`;
        }
        row.slot = slot;
        row.position.textContent = String(slot + 1);
      }
    }
  }

  private updatePosition(position: number, size: number): void {
    const key = position * 100 + size;
    this.setVisible(true);
    if (key === this.posKey) {
      return;
    }
    this.posKey = key;
    let roll = '';
    if (this.shownPosition > 0 && position !== this.shownPosition) {
      this.rollTick = !this.rollTick;
      roll = ` ${position < this.shownPosition ? 'roll-up' : 'roll-down'}-${this.rollTick ? 'a' : 'b'}`;
    }
    this.shownPosition = position;
    this.posBadge.textContent = String(position);
    this.posBadge.className = `hud-pos-badge${position === 1 ? ' hud-pos-lead' : ''}${roll}`;
    this.posTotal.textContent = `/ ${size}`;
  }

  /** 玩家行旁的红格是到前车的差距;领跑时变绿,换成领后车多少。 */
  private updateGaps(standings: Standings, speedOf: (index: number) => number): void {
    const player = this.rows[0];
    const slot = this.order.indexOf(0);
    if (player === undefined || player.gap === null || player.behind === null || slot < 0) {
      return;
    }
    const distance = (index: number): number => standings.rows[index]?.distance ?? 0;
    const behindIndex = this.order[slot + 1];
    const behind =
      behindIndex === undefined
        ? null
        : gapSeconds(distance(0) - distance(behindIndex), speedOf(behindIndex));
    const leading = slot === 0;
    const main = leading
      ? formatGap('−', behind ?? 0)
      : formatGap('+', gapSeconds(distance(this.order[slot - 1] as number) - distance(0), speedOf(0)));
    if (main !== this.gapKey) {
      this.gapKey = main;
      player.gap.textContent = main;
      player.gap.className = leading ? 'hud-board-gap is-lead' : 'hud-board-gap';
    }
    const small = leading || behind === null ? '' : formatGap('−', behind);
    if (small !== this.behindKey) {
      this.behindKey = small;
      player.behind.textContent = small;
    }
  }

  private row(index: number): BoardRow {
    const existing = this.rows[index];
    if (existing !== undefined) {
      return existing;
    }
    const isPlayer = index === 0;
    const root = element('div', isPlayer ? 'hud-board-row is-player' : 'hud-board-row');
    const position = element('span', 'hud-board-pos');
    const name = element(
      'span',
      'hud-board-name',
      racerName(isPlayer ? 'player' : `rival${index - 1}`),
    );
    const flag = element('span', isPlayer ? 'hud-flag hud-chip' : `hud-flag flag-${driverOf(index - 1)?.flag ?? 'de'}`);
    if (isPlayer) {
      flag.style.background = this.colors[0] ?? 'transparent';
    }
    const flash = element('span', 'hud-flash');
    const time = element('span', 'hud-board-time');
    root.append(position, name, flag, flash, time);
    let gap: HTMLSpanElement | null = null;
    let behind: HTMLSpanElement | null = null;
    if (isPlayer) {
      gap = element('span', 'hud-board-gap');
      behind = element('span', 'hud-board-behind');
      root.append(gap, behind);
    }
    const row: BoardRow = { root, position, flash, gap, behind, time, slot: -1, offset: -1, flashTick: false };
    this.list.append(root);
    this.rows[index] = row;
    return row;
  }

  private setVisible(visible: boolean): void {
    if (this.posBadge.hidden === !visible) {
      return;
    }
    this.posBadge.hidden = !visible;
    this.posBox.hidden = !visible;
    this.posInfo.hidden = !visible;
    this.list.hidden = !visible;
  }
}

/**
 * 距离换成秒:除以后面那辆的车速。慢下来时有下限 —— 停着的车按这个算法落后无穷久。
 */
function gapSeconds(metres: number, speed: number): number {
  return Math.min(99.99, Math.max(0, metres) / Math.max(HUD_TUNING.gapMinSpeed, speed));
}

function formatGap(sign: string, seconds: number): string {
  return `${sign} ${seconds.toFixed(2)}`;
}
