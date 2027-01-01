import { element } from './hudDom';
import type { Flag, RaceControl } from './raceControl';
import type { Turn } from './turns';

const FLAG_TEXT: Readonly<Record<Exclude<Flag, 'none'>, string>> = {
  safety: 'Safety car, no overtaking',
  inThisLap: 'Safety car in this lap',
  restart: 'No overtaking before the line',
  giveBack: 'Give the place back',
  takeBack: 'Take your place back',
  penalty: '5 second penalty',
  formation: 'Formation lap, Enter or tap here to skip',
  grid: 'Stop in your grid box',
  green: 'Track clear',
  yellow: 'Incident ahead',
  blue: 'Faster car behind',
  final: 'Final lap',
  chequered: 'Finish',
};

/** 安全车期间举的不是旗,是写着 SC 的牌子。 */
const BOARD: ReadonlySet<Flag> = new Set(['safety', 'inThisLap', 'restart']);

const PACE_CLASS = ['', ' is-purple', ' is-green', ' is-yellow'] as const;

/** 正上方的旗。 */
export class HudFlag {
  readonly element = element('div', 'hud-flagline');
  private readonly cloth = element('span', 'hud-flagcloth');
  private readonly text = element('span', '');
  private shown: Flag = 'none';
  private place = '';

  constructor(
    private readonly turns: readonly Turn[],
    private readonly spacing: number,
    private readonly length: number,
  ) {
    this.element.setAttribute('role', 'status');
    this.element.append(this.cloth, this.text);
  }

  update(control: RaceControl): void {
    const { flag } = control;
    const place = flag === 'yellow' ? this.nameOf(control.trouble) : '';
    if (flag === this.shown && place === this.place) return;
    this.shown = flag;
    this.place = place;
    this.element.classList.toggle('is-on', flag !== 'none');
    // 收起来时留着样子,让它淡出去。
    if (flag === 'none') return;
    this.element.classList.toggle('is-skip', flag === 'formation');
    this.cloth.className = `hud-flagcloth is-${flag}`;
    this.cloth.textContent = BOARD.has(flag) ? 'SC' : '';
    this.text.textContent = place === '' ? FLAG_TEXT[flag] : `${FLAG_TEXT[flag]}, ${place}`;
  }

  /** 离事故最近的弯。 */
  private nameOf(arc: number): string {
    let best = '';
    let nearest = Infinity;
    for (const turn of this.turns) {
      const d = Math.abs(turn.apex * this.spacing - arc);
      const gap = Math.min(d, this.length - d);
      if (gap < nearest) {
        nearest = gap;
        best = `Turn ${turn.number}`;
      }
    }
    return best;
  }
}

/** 本圈时间上面的三段:紫 = 全场最快,绿 = 自己最快,黄 = 没有更快。 */
export class HudSectors {
  readonly element = element('div', 'hud-sectors');
  private readonly cells = [1, 2, 3].map((n) => {
    const root = element('div', 'hud-sector');
    const time = element('span', 'hud-sector-time');
    root.append(element('span', 'hud-sector-no', `S${n}`), time);
    this.element.append(root);
    return { root, time, key: -1 };
  });

  update(control: RaceControl): void {
    for (let i = 0; i < this.cells.length; i++) {
      const cell = this.cells[i];
      const time = control.times[i] ?? 0;
      const pace = control.paces[i] ?? 0;
      const key = Math.round(time * 1000) * 4 + pace;
      if (cell === undefined || key === cell.key) continue;
      cell.key = key;
      cell.time.textContent = time > 0 ? time.toFixed(3) : '';
      cell.root.className = `hud-sector${PACE_CLASS[pace] ?? ''}`;
    }
  }
}
