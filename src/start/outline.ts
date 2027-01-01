import { svg } from '../game/hudGlyphs';
import { SECTORS } from '../game/raceControl';
import type { TrackInfo } from './trackInfo';

/** 赛道平面图:一笔画出来,起点一道短线。 */
export function outline(info: TrackInfo): SVGSVGElement {
  const { outline: points } = info;
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 3) {
    const [x, y] = [points[i] ?? 0, -(points[i + 1] ?? 0)];
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  // 横竖都放得下:长的那边转成横的看得更清楚,但会和地球上的朝向对不上,所以不转。
  const scale = 100;
  // 四周留出写弯号的地方。
  const pad = Math.max(x1 - x0, (y1 - y0) * 1.6) * scale * 0.1;
  let d = '';
  for (let i = 0; i < points.length; i += 9) {
    d += `${i === 0 ? 'M' : 'L'}${((points[i] ?? 0) * scale).toFixed(1)},${(-(points[i + 1] ?? 0) * scale).toFixed(1)}`;
  }
  const map = svg('svg', {
    class: 'start-map',
    viewBox: `${x0 * scale - pad} ${y0 * scale - pad} ${(x1 - x0) * scale + pad * 2} ${(y1 - y0) * scale + pad * 2}`,
    role: 'img',
    'aria-label': 'Circuit map',
  });
  const [sx, sy, nx, ny] = [points[0] ?? 0, -(points[1] ?? 0), points[3] ?? 0, -(points[4] ?? 0)];
  const l = Math.hypot(nx - sx, ny - sy) || 1;
  const [px, py] = [(-(ny - sy) / l) * 5, ((nx - sx) / l) * 5];
  map.append(
    svg('path', { d: `${d}Z`, pathLength: '1', class: 'start-map-line' }),
    ...sectorMarks(points, scale),
    ...turnNumbers(info, scale, Math.max(x1 - x0, (y1 - y0) * 1.6) * scale),
    svg('path', { d: `M${sx * scale - px},${sy * scale - py}L${sx * scale + px},${sy * scale + py}`, class: 'start-map-start' }),
  );
  return map;
}

type Spot = { readonly x: number; readonly y: number; readonly nx: number; readonly ny: number };

/** 平面图上第 `i` 点和它的右手边(图上 y 朝下)。 */
function spotAt(points: Float32Array, i: number, scale: number): Spot {
  const n = points.length / 3;
  const at = (k: number): [number, number] => {
    const j = (((k % n) + n) % n) * 3;
    return [(points[j] ?? 0) * scale, -(points[j + 1] ?? 0) * scale];
  };
  const [x, y] = at(i);
  const [ax, ay] = at(i - 1);
  const [bx, by] = at(i + 1);
  const l = Math.hypot(bx - ax, by - ay) || 1;
  return { x, y, nx: -(by - ay) / l, ny: (bx - ax) / l };
}

/** 计时段的分界。 */
function sectorMarks(points: Float32Array, scale: number): SVGElement[] {
  return Array.from({ length: SECTORS - 1 }, (_, i) => {
    const { x, y, nx, ny } = spotAt(points, Math.round(((i + 1) / SECTORS) * (points.length / 3)), scale);
    return svg('path', { class: 'start-map-sector', d: `M${x - nx * 4},${y - ny * 4}L${x + nx * 4},${y + ny * 4}` });
  });
}

/** 弯号,写在弯的外侧。放不下的不写。`span` 是图的大小,字号跟着它走。 */
function turnNumbers(info: TrackInfo, scale: number, span: number): SVGElement[] {
  const size = span * 0.058;
  const { outline: points } = info;
  const placed: Spot[] = [];
  const labels: SVGElement[] = [];
  for (const turn of info.turns) {
    const spot = spotAt(points, turn.apex, scale);
    const out = (turn.right ? -1 : 1) * size * 1.25;
    const [x, y] = [spot.x + spot.nx * out, spot.y + spot.ny * out];
    let clear = placed.every((p) => Math.hypot(p.x - x, p.y - y) > size * 1.15);
    for (let i = 0; clear && i < points.length; i += 9) {
      clear = Math.hypot((points[i] ?? 0) * scale - x, -(points[i + 1] ?? 0) * scale - y) > size * 0.75;
    }
    if (!clear) continue;
    placed.push({ ...spot, x, y });
    const label = svg('text', { class: 'start-map-turn', x: x.toFixed(1), y: (y + size * 0.35).toFixed(1), 'font-size': size.toFixed(1), 'text-anchor': 'middle' });
    label.textContent = String(turn.number);
    labels.push(label);
  }
  return labels;
}
