import { formatLap } from '../game/hud';
import { element } from '../game/hudDom';
import { loadRecord } from '../game/records';
import { RALLY_STAGES } from '../game/rallyStages';
import { RALLY_ROAD } from '../game/tuning';
import { outline } from './outline';
import { trackInfo } from './trackInfo';

/** 启动界面的拉力赛那一页:三条赛段,点一条就出发。 */
export class RallyPanel {
  readonly root = element('section', 'start-rally');
  private readonly cards: HTMLButtonElement[] = [];
  private drawn = false;

  constructor(private readonly onStart: (seed: number) => void) {
    this.root.append(
      element('h3', '', 'Rally stages'),
      element('p', '', 'One car against the clock on gravel, with a co-driver calling every corner. Four-wheel-drive rally car supplied.'),
    );
    for (const stage of RALLY_STAGES) {
      const card = element('button', 'start-rally-stage');
      card.type = 'button';
      card.addEventListener('click', () => this.onStart(stage.seed));
      this.cards.push(card);
      this.root.append(card);
    }
  }

  focus(): void {
    this.cards[0]?.focus({ preventScroll: true });
  }

  /** 翻到这一页才画:三条路要各生成一遍。 */
  show(): void {
    if (this.drawn) return;
    this.drawn = true;
    RALLY_STAGES.forEach((stage, i) => {
      const info = trackInfo(stage.seed, RALLY_ROAD);
      const best = loadRecord(stage.seed)?.bestLapTime ?? null;
      const text = element('span', 'start-rally-text');
      text.append(
        element('span', 'start-rally-name', stage.name),
        element('span', '', `${stage.terrain}, ${(info.length / 1000).toFixed(1)} km`),
        element('span', '', `Target ${formatLap(stage.target)}${best === null ? '' : `, your best ${formatLap(best)}`}`),
      );
      this.cards[i]?.replaceChildren(outline(info), text);
    });
  }
}
