import { clamp } from '../core/mathx';
import type { DamageZones } from './condition';
import { GlyphText, svg } from './hudGlyphs';
import { GEARBOX, HUD_TUNING } from './tuning';

/** 仪表组每帧要的读数。 */
export interface ClusterReadings {
  /** 车速(m/s)。 */
  readonly speed: number;
  readonly rpm: number;
  /** 挡位下标,0 = 一挡。 */
  readonly gear: number;
  readonly throttle: number;
  readonly airBrake: number;
  readonly reverse: number;
  /** 0..1。 */
  readonly fuel: number;
  readonly tireWear: number;
  readonly damage: DamageZones;
}

const WIDTH = 900;
const HEIGHT = 140;
const MID = WIDTH / 2;

/** 油门/刹车竖条的上端与高度。 */
const PEDAL_TOP = 40;
const PEDAL_HEIGHT = 74;

const ZONES = ['front', 'rear', 'left', 'right'] as const;

/**
 * 画面底部中间的仪表组:转速条、车速、挡位、踏板、油量、轮胎与车损。
 *
 * 没有底板:信息直接浮在画面上,只在背后垫一团没有边的暗影。深色卡片会把画面
 * 切成一块一块的,人类说那样「很劣质」。
 *
 * 每个读数都先量化成整数再比,没变就不碰 DOM。
 */
export class HudCluster {
  readonly element: SVGSVGElement;

  private readonly revs: SVGPathElement[] = [];
  private readonly speed: GlyphText;
  private readonly gear: GlyphText;
  private readonly throttle: SVGRectElement;
  private readonly brake: SVGRectElement;
  private readonly fuel: SVGPathElement;
  private readonly fuelGroup: SVGGElement;
  private readonly tires: SVGRectElement[] = [];
  private readonly zones: SVGPathElement[] = [];

  private lit = 0;
  private shifting = false;
  private kmh = -1;
  private shownGear = '';
  private throttleStep = -1;
  private brakeStep = -1;
  private fuelStep = -1;
  private tireStep = -1;
  private readonly zoneSteps = [-1, -1, -1, -1];

  constructor() {
    this.element = svg('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, class: 'hud-cluster' });

    this.buildRevs();

    this.speed = new GlyphText(MID - 20, 58, 33, 'end', 3);
    this.speed.element.setAttribute('class', 'hud-digits hud-speed-num');
    this.gear = new GlyphText(MID + 20, 52, 45, 'start', 1);
    this.gear.element.setAttribute('class', 'hud-digits hud-gear');
    this.element.append(
      this.speed.element,
      this.gear.element,
      svg('path', { class: 'hud-divider', d: `M${MID},46 V108` }),
      label('km/h', MID - 20, 113, 'end', 'readout-speed'),
      label('AUTO', MID + 20 + 31, 118, 'middle'),
    );

    this.brake = this.buildPedal(MID - 196, 'hud-pedal-brake', 'B');
    this.throttle = this.buildPedal(MID + 196, 'hud-pedal-throttle', 'T');
    [this.fuelGroup, this.fuel] = this.buildFuel(MID - 285);
    this.buildCar(MID + 285);

    this.speed.set('0');
    this.gear.set('1');
  }

  update(r: ClusterReadings): void {
    const T = HUD_TUNING.cluster;
    const kmh = Math.min(999, Math.round(r.speed * 3.6));
    if (kmh !== this.kmh) {
      this.kmh = kmh;
      this.speed.set(String(kmh));
    }
    const gear = r.reverse > 0 && r.throttle === 0 ? 'R' : String(r.gear + 1);
    if (gear !== this.shownGear) {
      this.shownGear = gear;
      this.gear.set(gear);
    }

    const lit = Math.round(clamp(r.rpm / GEARBOX.redlineRpm, 0, 1) * this.revs.length);
    while (this.lit < lit) {
      this.revs[this.lit++]?.setAttribute('class', 'hud-rev is-lit');
    }
    while (this.lit > lit) {
      this.revs[--this.lit]?.setAttribute('class', 'hud-rev');
    }
    const shifting = r.rpm >= T.shiftRpm;
    if (shifting !== this.shifting) {
      this.shifting = shifting;
      this.element.setAttribute('class', shifting ? 'hud-cluster is-shifting' : 'hud-cluster');
    }

    this.throttleStep = pedal(this.throttle, Math.max(r.throttle, r.reverse), this.throttleStep);
    this.brakeStep = pedal(this.brake, r.airBrake, this.brakeStep);

    const fuel = Math.round(clamp(r.fuel, 0, 1) * 100);
    if (fuel !== this.fuelStep) {
      this.fuelStep = fuel;
      this.fuel.setAttribute('stroke-dasharray', `${fuel} 200`);
      this.fuelGroup.setAttribute('class', fuel <= T.fuelLowPercent ? 'hud-fuel is-low' : 'hud-fuel');
    }

    const left = Math.round((1 - clamp(r.tireWear, 0, 1)) * 40);
    if (left !== this.tireStep) {
      this.tireStep = left;
      const height = (30 * left) / 40;
      for (const tire of this.tires) {
        const bottom = Number(tire.getAttribute('data-bottom'));
        tire.setAttribute('height', height.toFixed(1));
        tire.setAttribute('y', (bottom - height).toFixed(1));
        tire.setAttribute('class', left <= 12 ? 'hud-tire is-worn' : 'hud-tire');
      }
    }

    for (let i = 0; i < ZONES.length; i++) {
      const zone = ZONES[i] as (typeof ZONES)[number];
      const step = damageStep(r.damage[zone]);
      if (step !== this.zoneSteps[i]) {
        this.zoneSteps[i] = step;
        this.zones[i]?.setAttribute('class', `hud-zone hud-zone-${zone} is-level-${step}`);
      }
    }
  }

  /** 转速条:一排小格沿一道很平的弧铺开,最后几格是红线区。 */
  private buildRevs(): void {
    const T = HUD_TUNING.cluster;
    const half = 160;
    const step = (half * 2) / T.revSegments;
    for (let i = 0; i < T.revSegments; i++) {
      const x0 = -half + i * step;
      const x1 = x0 + step * 0.7;
      const top = (x: number): number => 14 + 14 * (x / half) ** 2;
      const red = (i + 1) / T.revSegments > T.shiftRpm / GEARBOX.redlineRpm;
      const segment = svg('path', {
        class: 'hud-rev',
        d:
          `M${(MID + x0).toFixed(1)},${top(x0).toFixed(1)} L${(MID + x1).toFixed(1)},${top(x1).toFixed(1)} ` +
          `V${(top(x1) + 13).toFixed(1)} L${(MID + x0).toFixed(1)},${(top(x0) + 13).toFixed(1)} Z`,
      });
      if (red) {
        const group = svg('g', { class: 'hud-rev-red' });
        group.append(segment);
        this.element.append(group);
      } else {
        this.element.append(segment);
      }
      this.revs.push(segment);
    }
  }

  private buildPedal(x: number, name: string, letter: string): SVGRectElement {
    const fill = svg('rect', {
      class: `hud-pedal ${name}`,
      x: String(x - 5),
      y: String(PEDAL_TOP + PEDAL_HEIGHT),
      width: '10',
      height: '0',
    });
    this.element.append(
      svg('rect', {
        class: 'hud-pedal-track',
        x: String(x - 5),
        y: String(PEDAL_TOP),
        width: '10',
        height: String(PEDAL_HEIGHT),
      }),
      fill,
      label(letter, x, PEDAL_TOP + PEDAL_HEIGHT + 15, 'middle'),
    );
    return fill;
  }

  private buildFuel(x: number): [SVGGElement, SVGPathElement] {
    const arc = `M${x - 34},100 A34,34 0 0 1 ${x + 34},100`;
    const group = svg('g', { class: 'hud-fuel' });
    // pathLength = 100:虚线长度直接就是百分比,不用算弧长。
    const fill = svg('path', { class: 'hud-fuel-fill', d: arc, pathLength: '100' });
    group.append(
      svg('path', { class: 'hud-fuel-track', d: arc }),
      fill,
      label('E', x - 47, 104, 'middle'),
      label('F', x + 47, 104, 'middle'),
      // 加油机。
      svg('path', {
        class: 'hud-icon',
        d: `M${x - 9},104 V84 Q${x - 9},81 ${x - 6},81 H${x + 2} Q${x + 5},81 ${x + 5},84 V104 Z M${x - 6},85 H${x + 2} V91 H${x - 6} Z M${x + 5},94 H${x + 8} V100 Q${x + 10},102 ${x + 12},100 V88 L${x + 8},84`,
      }),
    );
    this.element.append(group);
    return [group, fill];
  }

  /** 俯视的车:四条胎是磨损,四块车身是损伤。车头朝上,所以车的左边就在图的左边。 */
  private buildCar(x: number): void {
    const y = 76;
    const zones: Record<(typeof ZONES)[number], string> = {
      front: `M${x - 13},${y - 19} Q${x - 13},${y - 37} ${x},${y - 38} Q${x + 13},${y - 37} ${x + 13},${y - 19} Q${x},${y - 25} ${x - 13},${y - 19} Z`,
      rear: `M${x - 14},${y + 22} Q${x},${y + 28} ${x + 14},${y + 22} L${x + 13},${y + 36} Q${x},${y + 41} ${x - 13},${y + 36} Z`,
      left: `M${x - 14},${y - 16} L${x - 9},${y - 11} V${y + 14} L${x - 14},${y + 19} Q${x - 16},${y} ${x - 14},${y - 16} Z`,
      right: `M${x + 14},${y - 16} L${x + 9},${y - 11} V${y + 14} L${x + 14},${y + 19} Q${x + 16},${y} ${x + 14},${y - 16} Z`,
    };
    for (const zone of ZONES) {
      const path = svg('path', { class: `hud-zone hud-zone-${zone} is-level-0`, d: zones[zone] });
      this.zones.push(path);
      this.element.append(path);
    }
    // 座舱。
    this.element.append(
      svg('path', {
        class: 'hud-cabin',
        d: `M${x - 7},${y - 12} Q${x},${y - 17} ${x + 7},${y - 12} V${y + 14} Q${x},${y + 19} ${x - 7},${y + 14} Z`,
      }),
    );
    for (const [sx, top] of [
      [-1, y - 34],
      [1, y - 34],
      [-1, y + 6],
      [1, y + 6],
    ] as const) {
      const left = String(x + sx * 27 - 4);
      const tire = svg('rect', {
        class: 'hud-tire',
        x: left,
        y: String(top),
        width: '8',
        height: '30',
        'data-bottom': String(top + 30),
      });
      this.tires.push(tire);
      this.element.append(
        svg('rect', { class: 'hud-tire-track', x: left, y: String(top), width: '8', height: '30' }),
        tire,
      );
    }
  }
}

/** 损伤分档:0 没事,1 轻,2 中,3 重。 */
export function damageStep(damage: number): 0 | 1 | 2 | 3 {
  const [light, medium, heavy] = HUD_TUNING.cluster.damageLevels;
  return damage >= heavy ? 3 : damage >= medium ? 2 : damage >= light ? 1 : 0;
}

/** 踏板竖条,从下往上长。返回量化后的行程,调用方存着下次比。 */
function pedal(bar: SVGRectElement, value: number, shown: number): number {
  const step = Math.round(clamp(value, 0, 1) * PEDAL_HEIGHT);
  if (step !== shown) {
    bar.setAttribute('height', String(step));
    bar.setAttribute('y', String(PEDAL_TOP + PEDAL_HEIGHT - step));
  }
  return step;
}

function label(
  text: string,
  x: number,
  y: number,
  anchor: 'start' | 'middle' | 'end',
  extra = '',
): SVGTextElement {
  const element = svg('text', {
    class: extra === '' ? 'hud-label' : `hud-label ${extra}`,
    x: String(x),
    y: String(y),
    'text-anchor': anchor,
  });
  element.textContent = text;
  return element;
}
