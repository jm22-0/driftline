import { DRIVERS } from '../game/drivers';
import { element } from '../game/hudDom';
import { CALENDAR, driverName, isOver, PLAYER, pointsFor, roundOf, type Season, standings } from '../game/season';

interface SeasonCallbacks {
  readonly onRace: () => void;
  readonly onNew: () => void;
}

const ORDINAL = ['1st', '2nd', '3rd'];
export const ordinal = (place: number): string => ORDINAL[place - 1] ?? `${place}th`;

/** 启动界面上的车手积分榜,和「跑下一站」「重新开始」两个按钮。 */
export class SeasonPanel {
  readonly root = element('section', 'start-season');
  private readonly title = element('h3', '');
  private readonly body = element('div', 'start-season-rows');
  private readonly race = element('button', 'start-race');
  private readonly again = element('button', 'start-season-new', 'Start a new season');

  constructor(callbacks: SeasonCallbacks) {
    let start = callbacks.onRace;
    this.race.type = 'button';
    this.again.type = 'button';
    this.race.addEventListener('click', () => start());
    // 跑了一半的赛季删了就没了:先问一句。
    this.again.addEventListener('click', () => {
      if (this.again.dataset['sure'] === '1') callbacks.onNew();
      else {
        this.again.dataset['sure'] = '1';
        this.again.textContent = 'This deletes the current season. Start over?';
      }
    });
    this.again.addEventListener('blur', () => this.calm());
    this.setStart = (fresh) => (start = fresh ? callbacks.onNew : callbacks.onRace);
    this.root.append(this.title, this.body, this.race, this.again);
  }

  private readonly setStart: (fresh: boolean) => void;

  private calm(): void {
    delete this.again.dataset['sure'];
    this.again.textContent = 'Start a new season';
  }

  focus(): void {
    this.race.focus({ preventScroll: true });
  }

  /** 赛历那一行右边写什么:跑过的写名次和得分,该跑的写 Next。 */
  mark(season: Season | null, round: number): string {
    const result = season?.results[round];
    if (season === null) return CALENDAR[round]?.night === true ? 'Night' : '';
    if (result === undefined) return round === roundOf(season) ? 'Next' : CALENDAR[round]?.night === true ? 'Night' : '';
    const place = result.order.indexOf(PLAYER) + 1;
    return place > result.finished ? 'DNF' : `${ordinal(place)}, ${pointsFor(result, PLAYER)} pts`;
  }

  show(season: Season | null): void {
    this.calm();
    const over = season !== null && isOver(season);
    const fresh = season === null || over;
    this.setStart(fresh);
    this.again.hidden = fresh || roundOf(season) === 0;
    this.race.textContent = fresh ? (over ? 'Start a new season' : 'Start the season') : `Race round ${roundOf(season) + 1}`;
    if (season === null) {
      this.title.textContent = `${CALENDAR.length} rounds, one champion`;
      this.body.replaceChildren(element('p', '', 'The same seven rivals at every circuit. First to eighth score 25, 18, 15, 12, 10, 8, 6 and 4 points.'));
      return;
    }
    const rows = standings(season);
    const started = roundOf(season) > 0;
    const champion = rows[0]?.driver ?? PLAYER;
    this.title.textContent = over ? (champion === PLAYER ? 'You are the champion' : `${driverName(champion)} is the champion`) : 'Driver standings';
    this.body.replaceChildren(
      ...rows.map(({ driver, points }, i) => {
        const row = element('div', driver === PLAYER ? 'start-season-row is-player' : 'start-season-row');
        row.append(
          element('span', '', started ? String(i + 1) : '–'),
          element('span', `start-flag ${driver === PLAYER ? 'is-own' : `flag-${DRIVERS[driver]?.flag ?? ''}`}`),
          element('span', 'start-season-name', driverName(driver)),
          element('span', 'start-season-points', String(points)),
        );
        return row;
      }),
    );
  }
}
