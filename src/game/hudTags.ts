import { racerName } from './hudBoard';
import { element } from './hudDom';
import { HUD_TUNING } from './tuning';

/** 一辆车投到屏幕上的位置。与 `HudFrame.cars` 同序,调用方每帧就地改写。 */
export interface HudTag {
  x: number;
  y: number;
  /** 到相机的距离(米)。 */
  distance: number;
  /** 在相机前方且落在画面里。 */
  visible: boolean;
}

interface TagNode {
  readonly root: HTMLDivElement;
  readonly position: HTMLSpanElement;
  readonly name: HTMLSpanElement;
  car: number;
  place: number;
  opacity: number;
  x: number;
  y: number;
}

/** 两块名牌靠得比这个近(像素)就把后一块往上挪。 */
const CROWD_X = 130;
const CROWD_Y = 24;

/** 最近几辆车头顶上的名牌。 */
export class HudTags {
  readonly element: HTMLDivElement;

  private readonly nodes: TagNode[] = [];
  private readonly picked: number[] = [];

  constructor() {
    this.element = element('div', 'hud-tags');
    for (let i = 0; i < HUD_TUNING.tags.max; i++) {
      const root = element('div', 'hud-tag');
      const position = element('span', 'hud-tag-pos');
      const name = element('span', 'hud-tag-name');
      root.append(position, name);
      root.hidden = true;
      this.element.append(root);
      this.nodes.push({ root, position, name, car: -1, place: 0, opacity: -1, x: NaN, y: NaN });
    }
  }

  /** `placeOf` 返回某辆车的名次。 */
  update(tags: readonly HudTag[], placeOf: (car: number) => number): void {
    const T = HUD_TUNING.tags;
    this.picked.length = 0;
    // 下标 0 是玩家自己,不挂。
    for (let n = 0; n < T.max; n++) {
      let best = -1;
      let nearest: number = T.range;
      for (let i = 1; i < tags.length; i++) {
        const tag = tags[i];
        if (tag !== undefined && tag.visible && tag.distance < nearest && !this.picked.includes(i)) {
          best = i;
          nearest = tag.distance;
        }
      }
      if (best < 0) {
        break;
      }
      this.picked.push(best);
    }

    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i] as TagNode;
      const car = this.picked[i];
      const tag = car === undefined ? undefined : tags[car];
      if (car === undefined || tag === undefined) {
        if (!node.root.hidden) {
          node.root.hidden = true;
        }
        continue;
      }
      if (node.root.hidden) {
        node.root.hidden = false;
      }
      if (node.car !== car) {
        node.car = car;
        node.name.textContent = racerName(`rival${car - 1}`);
      }
      const place = placeOf(car);
      if (node.place !== place) {
        node.place = place;
        node.position.textContent = String(place);
      }
      const opacity = Math.round(
        10 * Math.min(1, Math.max(0, (T.range - tag.distance) / (T.range - T.fadeFrom))),
      );
      if (node.opacity !== opacity) {
        node.opacity = opacity;
        node.root.style.opacity = String(opacity / 10);
      }
      const x = Math.round(tag.x * 2) / 2;
      let y = Math.round(tag.y * 2) / 2;
      for (let j = 0; j < i; j++) {
        const other = this.nodes[j] as TagNode;
        if (Math.abs(other.x - x) < CROWD_X && Math.abs(other.y - y) < CROWD_Y) {
          y = other.y - CROWD_Y;
        }
      }
      if (node.x !== x || node.y !== y) {
        node.x = x;
        node.y = y;
        node.root.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -100%)`;
      }
    }
  }
}
