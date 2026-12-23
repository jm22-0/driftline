import type { HudCar } from './hud';
import { svg } from './hudGlyphs';
import type { PitLane } from './pitLane';
import type { TrackSample } from './trackLayout';
import { MINIMAP_TUNING } from './tuning';

/** 右上角的赛道图:一条白线,玩家是红箭头,车头前面那一段点成浅蓝。 */
export class Minimap {
  readonly element: SVGSVGElement;
  private readonly samples: readonly TrackSample[];
  private readonly markers: SVGElement[] = [];
  private readonly shownX: number[] = [];
  private readonly shownZ: number[] = [];
  private shownYaw = Number.NaN;
  private nearest = -1;
  private readonly ahead: SVGPathElement;
  private readonly chevrons: SVGPathElement[] = [];
  private readonly centerX: number;
  private readonly centerZ: number;
  private readonly scale: number;

  constructor(samples: readonly TrackSample[], pit: PitLane | null, colors: readonly string[]) {
    const M = MINIMAP_TUNING;
    this.samples = samples;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of samples) {
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z);
      maxZ = Math.max(maxZ, s.z);
    }
    this.centerX = (minX + maxX) / 2;
    this.centerZ = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxZ - minZ, 1);
    this.scale = (M.viewBoxSize * (1 - M.paddingRatio * 2)) / span;

    let d = '';
    for (const s of samples) {
      d += `${d === '' ? 'M' : 'L'}${this.u(s.x).toFixed(1)},${this.v(s.z).toFixed(1)}`;
    }
    d += 'Z';

    this.element = svg('svg', {
      viewBox: `0 0 ${M.viewBoxSize} ${M.viewBoxSize}`,
      class: 'hud-minimap-svg',
    });
    const line = (className: string, color: string, width: number): SVGPathElement =>
      svg('path', {
        d,
        class: className,
        fill: 'none',
        stroke: color,
        'stroke-width': String(width),
        'stroke-linejoin': 'round',
      });
    this.ahead = line('hud-map-ahead', M.aheadColor, M.trackLineWidth + 2.5);
    this.ahead.setAttribute('pathLength', '1000');
    this.ahead.setAttribute('stroke-dasharray', `0 1000`);
    this.element.append(
      line('hud-map-path-bg', M.trackBgColor, M.trackBgWidth),
      line('hud-map-path-line', M.trackLineColor, M.trackLineWidth),
      this.ahead,
    );
    for (let i = 0; i < M.aheadChevrons; i++) {
      const chevron = svg('path', { class: 'hud-map-chevron', d: 'M-5.5,3 L0,-3 L5.5,3' });
      this.chevrons.push(chevron);
      this.element.append(chevron);
    }

    /*
     * 维修道入口标一个点,不画岔路:比例尺约 0.18 单位/米,维修道离中心线只有 2.6~4.7
     * 个单位,画出来整个压在赛道的线里面。玩家真正需要的只有一条:入口在哪儿。
     */
    const entry = pit === null ? undefined : samples[pit.entryRow % samples.length];
    const pitMark = svg('circle', { class: 'hud-map-pit-entry' });
    if (entry !== undefined) {
      pitMark.setAttribute('cx', this.u(entry.x).toFixed(1));
      pitMark.setAttribute('cy', this.v(entry.z).toFixed(1));
      pitMark.setAttribute('r', String(M.pitEntryRadius));
      pitMark.setAttribute('fill', M.pitEntryColor);
    }
    this.element.append(pitMark);
    if (entry !== undefined) {
      // 光一个色点会被认成一辆车。
      const letter = svg('text', {
        class: 'hud-map-pit-letter',
        x: this.u(entry.x).toFixed(1),
        y: (this.v(entry.z) + 3.4).toFixed(1),
        'text-anchor': 'middle',
      });
      letter.textContent = 'P';
      this.element.append(letter);
    }

    // 起跑线:横切赛道的一短划。
    const start = samples[0];
    if (start !== undefined) {
      const x = this.u(start.x);
      const y = this.v(start.z);
      const nx = -start.tangentZ * M.startLineLength;
      const ny = start.tangentX * M.startLineLength;
      this.element.append(
        svg('path', {
          class: 'hud-map-start-node',
          cx: x.toFixed(1),
          cy: y.toFixed(1),
          d: `M${(x - nx).toFixed(1)},${(y - ny).toFixed(1)} L${(x + nx).toFixed(1)},${(y + ny).toFixed(1)}`,
          stroke: M.startLineColor,
          'stroke-width': '3',
        }),
      );
    }

    // 对手先画、玩家最后画,重叠时自己的箭头永远在最上面。
    for (let i = colors.length - 1; i >= 1; i--) {
      const dot = svg('circle', {
        class: 'hud-map-rival',
        r: String(M.rivalDotRadius),
        fill: colors[i] ?? M.playerColor,
      });
      this.markers[i] = dot;
      this.element.append(dot);
    }
    const player = svg('path', {
      class: 'hud-map-player',
      // 朝向前方是 SVG 的 −Y。
      d: 'M0,-11 L8,8 L0,4 L-8,8 Z',
      fill: M.playerColor,
    });
    this.markers[0] = player;
    this.element.append(player);
  }

  update(cars: readonly HudCar[]): void {
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      const marker = this.markers[i];
      if (car === undefined || marker === undefined) {
        continue;
      }
      const dx = car.position.x - (this.shownX[i] ?? Infinity);
      const dz = car.position.z - (this.shownZ[i] ?? Infinity);
      const turned = i === 0 && !(Math.abs(car.yaw - this.shownYaw) < 0.03);
      // 挪了不到半米在图上不到十分之一个单位,看不出来。
      if (dx * dx + dz * dz < 0.25 && !turned) {
        continue;
      }
      this.shownX[i] = car.position.x;
      this.shownZ[i] = car.position.z;
      const at = `translate(${this.u(car.position.x).toFixed(1)} ${this.v(car.position.z).toFixed(1)})`;
      if (i === 0) {
        this.shownYaw = car.yaw;
        const degrees = Math.atan2(Math.sin(car.yaw), -Math.cos(car.yaw)) * (180 / Math.PI);
        marker.setAttribute('transform', `${at} rotate(${degrees.toFixed(1)})`);
        this.updateAhead(car.position.x, car.position.z);
      } else {
        marker.setAttribute('transform', at);
      }
    }
  }

  private updateAhead(x: number, z: number): void {
    const count = this.samples.length;
    let best = this.nearest;
    let bestSq = best < 0 ? Infinity : this.distanceSq(best, x, z);
    // 平时只在上次附近找;跳得远(重置、开局)才整圈扫。
    for (let step = -12; step <= 12 && this.nearest >= 0; step++) {
      const i = (this.nearest + step + count) % count;
      const d = this.distanceSq(i, x, z);
      if (d < bestSq) {
        bestSq = d;
        best = i;
      }
    }
    if (bestSq > 900) {
      for (let i = 0; i < count; i++) {
        const d = this.distanceSq(i, x, z);
        if (d < bestSq) {
          bestSq = d;
          best = i;
        }
      }
    }
    if (best === this.nearest) {
      return;
    }
    this.nearest = best;

    const M = MINIMAP_TUNING;
    const length = M.aheadRatio * 1000;
    this.ahead.setAttribute('stroke-dasharray', `${length} ${1000 - length}`);
    this.ahead.setAttribute('stroke-dashoffset', (-(best / count) * 1000).toFixed(1));
    for (let i = 0; i < this.chevrons.length; i++) {
      const at = this.samples[(best + Math.round(((i + 1) / this.chevrons.length) * M.aheadRatio * count)) % count];
      if (at === undefined) {
        continue;
      }
      const degrees = Math.atan2(at.tangentX, -at.tangentZ) * (180 / Math.PI);
      this.chevrons[i]?.setAttribute(
        'transform',
        `translate(${this.u(at.x).toFixed(1)} ${this.v(at.z).toFixed(1)}) rotate(${degrees.toFixed(0)})`,
      );
    }
  }

  private distanceSq(i: number, x: number, z: number): number {
    const s = this.samples[i];
    return s === undefined ? Infinity : (s.x - x) ** 2 + (s.z - z) ** 2;
  }

  private u(x: number): number {
    return MINIMAP_TUNING.viewBoxSize / 2 + (x - this.centerX) * this.scale;
  }

  private v(z: number): number {
    return MINIMAP_TUNING.viewBoxSize / 2 + (z - this.centerZ) * this.scale;
  }
}
