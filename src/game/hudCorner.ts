import { type Corner, cornerAhead, findCorners } from './cornerHints';
import { element } from './hudDom';
import { svg } from './hudGlyphs';
import type { TrackLayout } from './trackLayout';
import { CORNER_HINT } from './tuning';

/** 大弯提示:画面中间偏上,一支照着弯的样子拐的箭头,下面写转多少度。 */
export class HudCorner {
  readonly element = element('div', 'hud-corner');
  private readonly corners: readonly Corner[];
  private readonly total: number;
  private readonly road = svg('path', { class: 'hud-corner-road' });
  private readonly line = svg('path', { class: 'hud-corner-line' });
  private readonly head = svg('path', { class: 'hud-corner-head' });
  private readonly text = element('div', 'hud-corner-text');
  private shown: Corner | null = null;

  constructor(track: TrackLayout | null) {
    this.corners = track === null ? [] : findCorners(track);
    this.total = track?.totalLength ?? 1;
    const [width, height] = CORNER_HINT.box;
    const margin = 12;
    const art = svg('svg', { viewBox: `${-width / 2 - margin} ${-height / 2 - margin} ${width + margin * 2} ${height + margin * 2}`, class: 'hud-corner-art' });
    art.append(this.road, this.line, this.head);
    this.element.append(art, this.text);
  }

  /** `active` 为 false 时收起来(倒计时、完赛、在维修道里)。 */
  update(arc: number, speed: number, active: boolean): void {
    const corner = active ? cornerAhead(this.corners, arc, speed, this.total) : null;
    if (corner === this.shown) return;
    this.shown = corner;
    this.element.classList.toggle('is-on', corner !== null);
    // 收起来的时候留着图案,让它淡出去。
    if (corner !== null) this.draw(corner);
  }

  private draw({ path, degrees, right }: Corner): void {
    const n = path.length;
    let d = '';
    for (let i = 0; i < n; i += 2) d += `${i === 0 ? 'M' : 'L'}${(path[i] as number).toFixed(1)} ${(path[i + 1] as number).toFixed(1)}`;
    this.road.setAttribute('d', d);
    this.line.setAttribute('d', d);
    // 箭头朝最后几点的方向。
    const back = Math.max(0, n - 6);
    const [x, y] = [path[n - 2] as number, path[n - 1] as number];
    const angle = (Math.atan2(y - (path[back + 1] as number), x - (path[back] as number)) * 180) / Math.PI;
    this.head.setAttribute('d', 'M-5 -8 L9 0 L-5 8 Z');
    this.head.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle.toFixed(1)})`);
    this.text.textContent = `${degrees}° ${right ? 'Right' : 'Left'}`;
    this.element.classList.toggle('is-tight', degrees >= CORNER_HINT.tightDegrees);
  }
}
