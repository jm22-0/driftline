import type { RaceShowScene } from './world';
import { driverOf } from './drivers';
import { element } from './hudDom';
import { GRID_SHOW } from './tuning';

/** 扫发车格时左下角的名牌:镜头正对着谁就写谁。 */
export class ShowCard {
  private readonly root = element('div', 'show-card');
  private readonly place = element('span', 'show-card-place');
  private readonly name = element('span', 'show-card-name');
  private readonly flag = element('span', 'hud-flag');
  private readonly hint = element('div', 'show-hint', 'Press any key to skip');
  private shown = -2;

  constructor(parent: HTMLElement) {
    this.root.append(this.place, this.name, this.flag);
    this.root.hidden = true;
    this.hint.hidden = true;
    parent.append(this.root, this.hint);
  }

  update(scene: RaceShowScene): void {
    const slot = scene.showing === 'grid' ? scene.filming : -1;
    const hinted = scene.showing === 'grid' && scene.showSeconds <= GRID_SHOW.cuts[1];
    if (this.hint.hidden === hinted) this.hint.hidden = !hinted;
    if (slot === this.shown) return;
    this.shown = slot;
    this.root.hidden = slot < 0;
    if (slot < 0) return;
    const driver = scene.filmed === 0 ? undefined : driverOf(scene.filmed - 1);
    this.place.textContent = String(slot + 1);
    this.name.textContent = driver?.name ?? 'You';
    this.flag.className = `hud-flag flag-${driver?.flag ?? 'none'}`;
    this.flag.hidden = driver === undefined;
    // 换人时重放一次滑入。
    this.root.classList.remove('is-in');
    void this.root.offsetWidth;
    this.root.classList.add('is-in');
  }
}
