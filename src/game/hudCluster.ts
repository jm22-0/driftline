import { clamp } from '../core/mathx';
import type { DamageZones } from './condition';
import { GlyphText, svg } from './hudGlyphs';
import { GEARBOX, HUD_TUNING, TYRE_HEAT } from './tuning';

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
  /** 前后轴胎温(°C)。缺省时四个胎都按窗口内画,旧的调用点不受影响。 */
  readonly tyreFront?: number;
  readonly tyreRear?: number;
  readonly brakeHeat: number;
  readonly damage: DamageZones;
  /** 车体总损伤 0..1。 */
  readonly damageTotal: number;
  /** 撞歪带来的前轮偏角(弧度)。 */
  readonly steerPull: number;
  /** 后轮滑移率,正 = 空转。 */
  readonly wheelSlip: number;
  readonly offTrack: boolean;
  /** 本次行驶里程(米)。 */
  readonly tripMetres: number;
}

/** 维修道状态里指示灯关心的两项。 */
export interface LimiterState {
  readonly inLane: boolean;
  readonly limited: boolean;
}

/*
 * 坐标是照参考图量的:x = 0 在车速与挡位之间的分隔线上,整组左右不对称
 * (左边多一套胎/车/油),viewBox 左右对称是为了让分隔线落在屏幕正中。
 */
const HALF_WIDTH = 730;
const HEIGHT = 135;

const BRACKET_TOP = 25;
const BRACKET_BOTTOM = 120;

const CAR_X = -590;
const FUEL_X = -454;
const FUEL_Y = 76;
const FUEL_RADIUS = 40;

const ZONES = ['front', 'rear', 'left', 'right', 'roof'] as const;

type LampName = 'fuel' | 'brake' | 'tyre' | 'pit' | 'tc' | 'steer' | 'track' | 'damage';

/** 指示灯图标,画在以灯心为原点、半径 17 的圆里。 */
const LAMPS: Readonly<Record<LampName, { x: number; y: number; icon: string; tone: string }>> = {
  fuel: { x: -361, y: 50, tone: 'amber', icon: 'M-7,9 V-9 H3 V9 Z M-5,-6 H1 V-1 H-5 Z M3,0 H6 V6 Q8,9 9,5 V-4 L5,-8 M-9,9 H5' },
  brake: { x: -319, y: 50, tone: 'red', icon: 'M0,-8 A8,8 0 1 1 -0.1,-8 M-9,-9 Q-14,0 -9,9 M9,-9 Q14,0 9,9 M0,-4 V1 M0,4 V4.5' },
  tyre: { x: -361, y: 93, tone: 'amber', icon: 'M-7,-8 Q-12,0 -9,7 M7,-8 Q12,0 9,7 M-10,9 L-6,7 L-2,9 L2,7 L6,9 L10,7 M0,-7 V0 M0,3 V3.5' },
  pit: { x: -319, y: 93, tone: 'blue', icon: 'M-10,7 A11,11 0 1 1 10,7 M0,2 L6,-5 M-8,10 H8' },
  tc: { x: 318, y: 50, tone: 'amber', icon: 'M-8,1 L-6,-7 H6 L8,1 Z M-8,1 H8 V4 H-8 Z M-5,7 q3,2 0,5 M4,7 q3,2 0,5' },
  steer: { x: 360, y: 50, tone: 'red', icon: 'M0,-10 A10,10 0 1 1 -0.1,-10 M-10,-1 Q0,-4 10,-1 M0,0 V10 M0,-2 V2' },
  track: { x: 318, y: 93, tone: 'amber', icon: 'M-8,-10 V-5 M-8,-2 V3 M-8,6 V10 M-2,5 V-4 L1,-8 H7 L10,-4 V5 Z M-2,-2 H10 M0,5 V8 M8,5 V8' },
  damage: { x: 360, y: 93, tone: 'red', icon: 'M0,-10 L11,8 H-11 Z M0,-4 V2 M0,5 V5.5' },
};

/**
 * 画面底部中间的仪表组,从左到右:刹车温度、车身与四轮、油量与里程、指示灯、
 * 刹车、转速条与车速挡位、油门、指示灯。
 *
 * 没有整块底板(只有车速背后一小块梯形):深色卡片会把画面切成一块一块的。
 * 不往任何每帧更新的元素上挂 SVG filter —— Safari 会在 CPU 上重绘。
 *
 * 每个读数都先量化成整数再比,没变就不碰 DOM。
 */
/** 胎温偏离窗口时的色调:冷蓝、热红,窗口内不加类(白)。 */
function tyreTint(celsius: number): string {
  if (celsius < TYRE_HEAT.windowLoC) return 'is-cold';
  if (celsius > TYRE_HEAT.windowHiC) return 'is-hot';
  return '';
}

export class HudCluster {
  readonly element: SVGSVGElement;

  private readonly revs: SVGPathElement[] = [];
  private readonly speed: GlyphText;
  private readonly gear: GlyphText;
  private readonly gearPop: SVGGElement;
  private readonly throttle: SVGRectElement;
  private readonly brake: SVGRectElement;
  private readonly heat: SVGRectElement;
  private readonly fuel: SVGPathElement;
  private readonly fuelGroup: SVGGElement;
  private readonly odometer: SVGTextElement;
  private readonly tyreLife: SVGTextElement;
  private readonly body: SVGTextElement;
  private bodyStep = -1;
  private readonly tires: SVGRectElement[] = [];
  private readonly zones: SVGPathElement[] = [];
  private readonly lamps: Record<LampName, { node: SVGGElement; on: boolean; until: number }>;

  private lit = 0;
  private shifting = false;
  private kmh = -1;
  private shownGear = '';
  private popTick = false;
  private throttleStep = -1;
  private brakeStep = -1;
  private heatStep = -1;
  private fuelStep = -1;
  private tireStep = -1;
  private tintFront = '';
  private tintRear = '';
  private odoStep = -1;
  private readonly zoneSteps = ZONES.map(() => -1);
  private readonly zoneTicks = ZONES.map(() => false);

  constructor() {
    this.element = svg('svg', {
      viewBox: `${-HALF_WIDTH} 0 ${HALF_WIDTH * 2} ${HEIGHT}`,
      class: 'hud-cluster',
    });

    // 左翼:手机上整个藏掉。
    const wing = svg('g', { class: 'cl-wing' });
    this.heat = this.buildBracket(wing, -675, -1, 'hud-pedal-heat', -691);
    wing.append(
      // 刹车盘。
      svg('path', { class: 'hud-icon', d: 'M-714,63 A10,10 0 1 1 -714.1,63 M-714,69 A4,4 0 1 1 -714.1,69 M-729,66 Q-733,73 -729,80' }),
    );
    this.tyreLife = text('TYRE 100%', CAR_X, 134, 'middle', 'hud-label hud-tyre-life');
    this.body = text('BODY 100%', CAR_X, 20, 'middle', 'hud-label hud-body');
    this.buildCar(wing);
    [this.fuelGroup, this.fuel] = this.buildFuel(wing);
    this.odometer = text('000000.0', FUEL_X, 118, 'middle', 'hud-odo');
    wing.append(svg('rect', { class: 'hud-odo-back', x: String(FUEL_X - 46), y: '101', width: '92', height: '23' }), this.odometer);

    const lamps = {} as HudCluster['lamps'];
    const leftLamps = svg('g', { class: 'cl-lamps-left' });
    const rightLamps = svg('g', { class: 'cl-lamps-right' });
    for (const name of Object.keys(LAMPS) as LampName[]) {
      const spec = LAMPS[name];
      const node = svg('g', { class: `hud-lamp hud-lamp-${name} is-${spec.tone}`, transform: `translate(${spec.x} ${spec.y})` });
      node.append(svg('circle', { r: '18' }), svg('path', { d: spec.icon }));
      (spec.x < 0 ? leftLamps : rightLamps).append(node);
      lamps[name] = { node, on: false, until: 0 };
    }
    this.lamps = lamps;
    this.element.append(wing, leftLamps, rightLamps);

    this.brake = this.buildBracket(this.element, -245, -1, 'hud-pedal-brake', -256);
    this.throttle = this.buildBracket(this.element, 245, 1, 'hud-pedal-throttle', 256);
    this.element.append(
      // 刹车与油门的图标。
      svg('path', { class: 'hud-icon', d: 'M-281,64 A8,8 0 1 1 -281.1,64 M-291,63 Q-296,72 -291,81 M-271,63 Q-266,72 -271,81' }),
      svg('path', { class: 'hud-icon', d: 'M270,63 Q276,72 270,81 M292,63 Q286,72 292,81 M277,67 L285,77 M281,70 v4' }),
      svg('path', { class: 'hud-plate', d: 'M-205,62 H205 L172,116 H-172 Z' }),
    );

    this.buildRevs();

    this.speed = new GlyphText(-18, 52, 26, 'end', 3, 2.5);
    this.speed.element.setAttribute('class', 'hud-digits hud-speed-num');
    this.gear = new GlyphText(20, 49, 44, 'start', 1, 2.9);
    this.gear.element.setAttribute('class', 'hud-digits hud-gear');
    this.gearPop = svg('g', { class: 'hud-gear-pop' });
    this.gearPop.append(this.gear.element);
    this.element.append(
      this.speed.element,
      this.gearPop,
      svg('path', { class: 'hud-divider', d: 'M0,38 V106' }),
      text('km/h', -18, 100, 'end', 'hud-label readout-speed'),
      text('AUTO', 106, 100, 'middle', 'hud-label'),
    );

    this.speed.set('0');
    this.gear.set('1');
  }

  update(r: ClusterReadings, pit: LimiterState | null): void {
    const T = HUD_TUNING.cluster;
    const kmh = Math.min(999, Math.round(r.speed * 3.6));
    if (kmh !== this.kmh) {
      this.kmh = kmh;
      this.speed.set(String(kmh));
    }
    const gear = r.reverse > 0 && r.throttle === 0 ? 'R' : String(r.gear + 1);
    if (gear !== this.shownGear) {
      if (this.shownGear !== '') {
        this.popTick = !this.popTick;
        this.gearPop.setAttribute('class', `hud-gear-pop pop-${this.popTick ? 'a' : 'b'}`);
      }
      this.shownGear = gear;
      this.gear.set(gear);
    }

    const lit = Math.round(clamp(r.rpm / GEARBOX.redlineRpm, 0, 1) * this.revs.length);
    while (this.lit < lit) {
      const segment = this.revs[this.lit++];
      segment?.setAttribute('class', `${segment.getAttribute('class')} is-lit`);
    }
    while (this.lit > lit) {
      const segment = this.revs[--this.lit];
      segment?.setAttribute('class', (segment.getAttribute('class') ?? '').replace(' is-lit', ''));
    }
    const shifting = r.rpm >= T.shiftRpm;
    if (shifting !== this.shifting) {
      this.shifting = shifting;
      this.element.setAttribute('class', shifting ? 'hud-cluster is-shifting' : 'hud-cluster');
    }

    this.throttleStep = gauge(this.throttle, Math.max(r.throttle, r.reverse), this.throttleStep);
    this.brakeStep = gauge(this.brake, r.airBrake, this.brakeStep);
    this.heatStep = gauge(this.heat, r.brakeHeat, this.heatStep);

    const fuel = Math.round(clamp(r.fuel, 0, 1) * 100);
    if (fuel !== this.fuelStep) {
      this.fuelStep = fuel;
      this.fuel.setAttribute('stroke-dasharray', `${fuel} 200`);
      this.fuelGroup.setAttribute('class', fuel <= T.fuelLowPercent ? 'hud-fuel is-low' : 'hud-fuel');
    }

    const odo = Math.floor(r.tripMetres / 100);
    if (odo !== this.odoStep) {
      this.odoStep = odo;
      this.odometer.textContent = (odo / 10).toFixed(1).padStart(8, '0');
    }

    this.updateTyres(r.tireWear, r.tyreFront ?? TYRE_HEAT.warmStartC, r.tyreRear ?? TYRE_HEAT.warmStartC);
    this.updateZones(r.damage);
    this.updateBody(r.damageTotal);
    this.updateLamps(r, pit, fuel);
  }

  private updateTyres(wear: number, front: number, rear: number): void {
    const left = Math.round((1 - clamp(wear, 0, 1)) * 100);
    const tintFront = tyreTint(front);
    const tintRear = tyreTint(rear);
    if (left === this.tireStep && tintFront === this.tintFront && tintRear === this.tintRear) {
      return;
    }
    this.tireStep = left;
    this.tintFront = tintFront;
    this.tintRear = tintRear;
    this.tyreLife.textContent = `TYRE ${left}%`;
    const height = (37 * left) / 100;
    const worn = wear >= HUD_TUNING.lamps.tyreWorn;
    for (const tire of this.tires) {
      const bottom = Number(tire.getAttribute('data-bottom'));
      tire.setAttribute('height', height.toFixed(1));
      tire.setAttribute('y', (bottom - height).toFixed(1));
      // 磨坏的胎优先显示,琥珀色照旧;温度只在没磨坏时换色,免得两种含义叠在一起读不出来。
      const tint = tire.getAttribute('data-axle') === 'front' ? tintFront : tintRear;
      tire.setAttribute('class', worn ? 'hud-tire is-worn' : tint === '' ? 'hud-tire' : `hud-tire ${tint}`);
    }
  }

  /** 车身还剩几成。原来这儿只有轮胎的百分比,撞了不掉,玩家以为车撞不坏。 */
  private updateBody(total: number): void {
    const left = Math.round((1 - clamp(total, 0, 1)) * 100);
    if (left === this.bodyStep) return;
    this.bodyStep = left;
    this.body.textContent = `BODY ${left}%`;
    this.body.setAttribute('class', `hud-label hud-body is-level-${damageStep(total)}`);
  }

  private updateZones(damage: DamageZones): void {
    for (let i = 0; i < ZONES.length; i++) {
      const zone = ZONES[i] as (typeof ZONES)[number];
      const step = damageStep(damage[zone] ?? 0);
      const before = this.zoneSteps[i] as number;
      if (step === before) {
        continue;
      }
      this.zoneSteps[i] = step;
      // 只有变得更糟才跳一下:修好不该也闪。
      let pulse = '';
      if (before >= 0 && step > before) {
        this.zoneTicks[i] = !this.zoneTicks[i];
        pulse = ` is-hit-${this.zoneTicks[i] ? 'a' : 'b'}`;
      }
      this.zones[i]?.setAttribute('class', `hud-zone hud-zone-${zone} is-level-${step}${pulse}`);
    }
  }

  private updateLamps(r: ClusterReadings, pit: LimiterState | null, fuel: number): void {
    const L = HUD_TUNING.lamps;
    const now = Date.now();
    this.lamp('fuel', fuel <= HUD_TUNING.cluster.fuelLowPercent, now);
    this.lamp('brake', r.brakeHeat >= L.brakeHot, now);
    this.lamp('tyre', r.tireWear >= L.tyreWorn, now);
    this.lamp('pit', pit !== null && (pit.inLane || pit.limited), now);
    this.lamp('tc', r.wheelSlip >= L.slip && r.throttle > 0, now, L.latchMs);
    this.lamp('steer', Math.abs(r.steerPull) >= L.steerPull, now);
    this.lamp('track', r.offTrack, now, L.latchMs);
    this.lamp('damage', r.damageTotal >= L.damage, now);
  }

  private lamp(name: LampName, active: boolean, now: number, latch = 0): void {
    const lamp = this.lamps[name];
    if (active) {
      lamp.until = now + latch;
    }
    const on = active || now < lamp.until;
    if (on !== lamp.on) {
      lamp.on = on;
      lamp.node.setAttribute('class', `hud-lamp hud-lamp-${name} is-${LAMPS[name].tone}${on ? ' is-on' : ''}`);
    }
  }

  /** 细括号加一根从下往上长的实条。`side` 是括号开口朝向:−1 横划向左。 */
  private buildBracket(
    parent: SVGElement,
    x: number,
    side: -1 | 1,
    name: string,
    barCentre: number,
  ): SVGRectElement {
    const fill = svg('rect', {
      class: `hud-pedal ${name}`,
      x: String(barCentre - 6),
      y: String(BRACKET_BOTTOM - 2),
      width: '12',
      height: '0',
    });
    const cap = x + side * 28;
    const tick = x + side * 14;
    parent.append(
      svg('path', {
        class: 'hud-bracket',
        d: `M${cap},${BRACKET_TOP} H${x} V${BRACKET_BOTTOM} H${cap} M${x},57 H${tick} M${x},88 H${tick}`,
      }),
      fill,
    );
    return fill;
  }

  /** 转速条:一排细齿沿一道很平的弧铺开。 */
  private buildRevs(): void {
    const T = HUD_TUNING.cluster;
    const half = 208;
    const step = (half * 2) / T.revSegments;
    const top = (x: number): number => 12 + 18 * (x / half) ** 2;
    const group = svg('g', { class: 'hud-revs' });
    for (let i = 0; i < T.revSegments; i++) {
      const x0 = -half + i * step;
      const x1 = x0 + step * 0.78;
      const red = (i + 1) / T.revSegments > T.shiftRpm / GEARBOX.redlineRpm;
      const segment = svg('path', {
        class: red ? 'hud-rev is-zone' : 'hud-rev',
        d:
          `M${x0.toFixed(1)},${top(x0).toFixed(1)} L${x1.toFixed(1)},${top(x1).toFixed(1)} ` +
          `V${(top(x1) + 16).toFixed(1)} L${x0.toFixed(1)},${(top(x0) + 16).toFixed(1)} Z`,
      });
      group.append(segment);
      this.revs.push(segment);
    }
    this.element.append(group);
  }

  private buildFuel(parent: SVGElement): [SVGGElement, SVGPathElement] {
    const x = FUEL_X;
    const y = FUEL_Y;
    const r = FUEL_RADIUS;
    const arc = `M${x - r},${y} A${r},${r} 0 0 1 ${x + r},${y}`;
    const group = svg('g', { class: 'hud-fuel' });
    // pathLength = 100:虚线长度直接就是百分比,不用算弧长。
    const fill = svg('path', { class: 'hud-fuel-fill', d: arc, pathLength: '100' });
    const d = r * Math.SQRT1_2;
    group.append(
      svg('path', { class: 'hud-fuel-track', d: arc }),
      fill,
      svg('path', {
        class: 'hud-bracket',
        d:
          `M${x - r},${y} h11 M${x + r},${y} h-11 M${x},${y - r} v10 ` +
          `M${(x - d).toFixed(1)},${(y - d).toFixed(1)} l6,6 M${(x + d).toFixed(1)},${(y - d).toFixed(1)} l-6,6`,
      }),
      text('E', x - r - 11, y + 5, 'middle', 'hud-label'),
      text('F', x + r + 11, y + 5, 'middle', 'hud-label'),
      svg('circle', { class: 'hud-fuel-hub', cx: String(x), cy: String(y - 2), r: '18' }),
      svg('path', {
        class: 'hud-fuel-pump',
        d: `M${x - 8},${y + 8} V${y - 13} H${x + 3} V${y + 8} Z M${x - 5},${y - 10} V${y - 4} H${x} V${y - 10} Z`,
      }),
      svg('path', {
        class: 'hud-icon',
        d: `M${x + 3},${y - 3} h3 v7 q2,4 4,0 v-10 l-4,-4 M${x - 10},${y + 9} h15`,
      }),
    );
    parent.append(group);
    return [group, fill];
  }

  /** 俯视的车:四根竖条是胎的余量,四块车身是损伤。车头朝上,所以车的左边就在图的左边。 */
  private buildCar(parent: SVGElement): void {
    const x = CAR_X;
    const zones: Record<(typeof ZONES)[number], string> = {
      front: `M${x - 23},41 Q${x},24 ${x + 23},41 L${x + 20},45 Q${x},32 ${x - 20},45 Z M${x - 15},48 Q${x},41 ${x + 15},48 L${x + 10},62 Q${x},58 ${x - 10},62 Z`,
      rear: `M${x - 11},94 Q${x},99 ${x + 11},94 L${x + 14},105 Q${x},111 ${x - 14},105 Z M${x - 22},106 Q${x},122 ${x + 22},106 L${x + 19},103 Q${x},115 ${x - 19},103 Z`,
      left: `M${x - 24},47 L${x - 16},53 L${x - 24},59 Z M${x - 21},59 H${x - 18} V89 H${x - 21} Z M${x - 24},89 L${x - 16},95 L${x - 24},101 Z`,
      right: `M${x + 24},47 L${x + 16},53 L${x + 24},59 Z M${x + 21},59 H${x + 18} V89 H${x + 21} Z M${x + 24},89 L${x + 16},95 L${x + 24},101 Z`,
      // 座舱:车顶塌了它变色。
      roof: `M${x - 9},66 Q${x},62 ${x + 9},66 V71 H${x + 11} V79 H${x - 11} V71 H${x - 9} Z`,
    };
    for (const zone of ZONES) {
      const path = svg('path', { class: `hud-zone hud-zone-${zone} is-level-0`, d: zones[zone] });
      this.zones.push(path);
      parent.append(path);
    }
    parent.append(
      // 发动机:中置,紧跟在座舱后面。
      svg('path', {
        class: 'hud-cabin',
        d: `M${x - 12},81 H${x + 12} V87 H${x + 8} V91 H${x - 8} V87 H${x - 12} Z`,
      }),
      this.tyreLife,
      this.body,
    );
    for (const [sx, top] of [
      [-1, 26],
      [1, 26],
      [-1, 82],
      [1, 82],
    ] as const) {
      const left = String(x + sx * 44 - 6.5);
      const tire = svg('rect', {
        class: 'hud-tire',
        x: left,
        y: String(top),
        width: '13',
        height: '37',
        'data-bottom': String(top + 37),
        // 车图上方那两个是前轮。
        'data-axle': top < 50 ? 'front' : 'rear',
      });
      this.tires.push(tire);
      parent.append(
        svg('rect', { class: 'hud-tire-track', x: left, y: String(top), width: '13', height: '37' }),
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

/** 括号里的实条。返回量化后的高度,调用方存着下次比。 */
function gauge(bar: SVGRectElement, value: number, shown: number): number {
  const full = BRACKET_BOTTOM - BRACKET_TOP - 5;
  const step = Math.round(clamp(value, 0, 1) * full);
  if (step !== shown) {
    bar.setAttribute('height', String(step));
    bar.setAttribute('y', String(BRACKET_BOTTOM - 2 - step));
  }
  return step;
}

function text(
  content: string,
  x: number,
  y: number,
  anchor: 'start' | 'middle' | 'end',
  className: string,
): SVGTextElement {
  const element = svg('text', {
    class: className,
    x: String(x),
    y: String(y),
    'text-anchor': anchor,
  });
  element.textContent = content;
  return element;
}
