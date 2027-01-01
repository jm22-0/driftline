import { formatLap } from '../game/hud';
import { element } from '../game/hudDom';
import { loadRecord } from '../game/records';
import { RALLY_STAGES, type Sky, SKIES, skyKey, SKY_NAMES, stageTargetOf } from '../game/rallyStages';
import { RALLY_ROAD } from '../game/tuning';
import { outline } from './outline';
import { trackInfo } from './trackInfo';

/** 启动界面的拉力赛那一页:三条赛段,点一条就出发。 */
export class RallyPanel {
  readonly root = element('section', 'start-rally');
  private readonly cards: HTMLButtonElement[] = [];
  private readonly times: HTMLElement[] = [];
  private readonly skies: HTMLButtonElement[] = [];
  private sky: Sky = 'day';
  private drawn = false;

  constructor(private readonly onStart: (seed: number, sky: Sky) => void) {
    this.root.append(
      element('h3', '', 'Rally stages'),
      element('p', '', 'One car against the clock on gravel, with a co-driver calling every corner. Four-wheel-drive rally car supplied.'),
    );
    const choice = element('div', 'start-time start-rally-sky');
    choice.setAttribute('role', 'group');
    choice.setAttribute('aria-label', 'Conditions');
    for (const sky of SKIES) {
      const button = element('button', '', SKY_NAMES[sky]);
      button.type = 'button';
      button.addEventListener('click', () => this.choose(sky));
      this.skies.push(button);
      choice.append(button);
    }
    this.root.append(choice);
    for (const stage of RALLY_STAGES) {
      const card = element('button', 'start-rally-stage');
      card.type = 'button';
      card.addEventListener('click', () => this.onStart(stage.seed, this.sky));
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
      const text = element('span', 'start-rally-text');
      const time = element('span', '');
      this.times.push(time);
      text.append(
        element('span', 'start-rally-name', stage.name),
        element('span', '', `${stage.terrain}, ${(info.length / 1000).toFixed(1)} km`),
        time,
      );
      this.cards[i]?.replaceChildren(outline(info), text);
    });
    this.choose(this.sky);
  }

  private choose(sky: Sky): void {
    this.sky = sky;
    this.skies.forEach((button, i) => button.setAttribute('aria-pressed', String(SKIES[i] === sky)));
    RALLY_STAGES.forEach(({ seed }, i) => {
      const best = loadRecord(seed, skyKey('', sky))?.bestLapTime ?? null;
      const time = this.times[i];
      if (time !== undefined) time.textContent = `Target ${formatLap(stageTargetOf(seed, sky) ?? 0)}${best === null ? '' : `, your best ${formatLap(best)}`}`;
    });
  }
}
