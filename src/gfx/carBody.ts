import { type BufferGeometry, Color, Vector2 } from 'three';
import { smoothstep as smooth } from '../core/mathx';
import { CAR } from '../game/tuning';
import {
  curve,
  GROUND_Y,
  HOLE,
  type Line,
  Part,
  polygonField,
  type Region,
  type RingPoint,
  shellGeometry,
  type ShellPoint,
} from './carShell';
import { type CarStyle, FRONT, type Graphic, HALF_BASE, REAR } from './carStyles';

/*
 * 车身造型(程序化)。
 *
 * 思路和真车油泥模型一样:**先定几条特征线,再让面从线上长出来**。
 *
 *   - 车身是一根沿 Z 放样的管子,截面由中线高、肩线高、最大半宽拼出来。
 *   - 车头车尾不是把管子切平,而是和一张弧面相交:俯视往两侧收圆,侧视照保险杠
 *     的轮廓凹凸,交线再倒一圈圆角。真车的前脸就是这么一张包过去的面。
 *   - 灯、格栅、车窗都是投影到车壳上的轮廓,由 `carShell.ts` 沿线切开(缝线在 `carTrim.ts` 的着色器里画)。
 *
 * 局部坐标:+Z 车头,+X 车左,y = 0 是悬挂安装点,地面在 `GROUND_Y`。
 */

export { GROUND_Y, Part } from './carShell';

/**
 * 画出来的轮胎半径,**比物理的 `CAR.wheelRadius`(0.34)小**。
 *
 * 0.68 m 的轮胎直径配 1.15 m 的车高,轮子占了车高的六成 —— 这正是玩具车
 * (Hot Wheels 一类)的比例:轮子夸大。参照车 A110 的轮胎是 205/40R18 前、
 * 235/40R18 后,直径约 0.62–0.65 m。物理半径是验收过的手感参数,不动;只把
 * 画出来的轮子缩到真车尺寸,轮心按「接地点 + 画面半径」摆,轮子照样贴地。
 */
export const VISUAL_WHEEL_R = 0.325;
/** 静止时的轮心高度。 */
export const WHEEL_Y = VISUAL_WHEEL_R - CAR.suspensionRest;
/** 轮拱开口半径:比轮胎大一圈,悬挂压到底时轮胎也不顶进车身。 */
export const ARCH_R = VISUAL_WHEEL_R + 0.035;
/** 轮拱内墙的横向位置。 */
export const ARCH_INNER = 0.62;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** 底板离地高度。 */
export const floorLine = curve([
  [REAR, 0.24],
  [REAR + 0.5, 0.16],
  [REAR + 0.9, 0.13],
  [FRONT - 0.6, 0.12],
  [FRONT, 0.13],
]);

/** 俯视往两侧收圆多少:和物理的撞墙轮廓对得上(`CAR.wallOutline`)。 */
const FRONT_PLAN = curve([[0, 0], [0.3, 0.01], [0.55, 0.05], [0.7, 0.13], [0.8, 0.25], [0.88, 0.43], [0.95, 0.73]]);
const REAR_PLAN = curve([[0, 0], [0.45, 0.002], [0.65, 0.01], [0.78, 0.03], [0.85, 0.08], [0.93, 0.27]]);

/** 一种车型的特征线,插好值的。高度都换算到车身局部坐标。造型函数都拿它当第一个参数。 */
export class BodyShape {
  /** 中线(机盖、尾盖)和肩线的高度。 */
  readonly crown: (z: number) => number;
  readonly shoulder: (z: number) => number;
  readonly width: (z: number) => number;
  /** 车顶线。 */
  readonly roof: (z: number) => number;
  readonly cabinWidth: (z: number) => number;
  /** 座舱前后端。 */
  readonly cabinFront: number;
  readonly cabinRear: number;
  private readonly nose: (h: number) => number;
  private readonly tail: (h: number) => number;

  /** 灯口平面:坡度取那一带车身自己的平均坡度,和四周才接得顺。 */
  private readonly pods: readonly { readonly x: number; readonly cy: number; readonly r: number; readonly tall: number; readonly blend: number; readonly z: number; readonly turn: number; readonly lean: number }[];

  constructor(readonly style: CarStyle) {
    const lift = (line: Line): ((z: number) => number) => {
      const f = curve(line);
      return (z) => f(z) + GROUND_Y;
    };
    this.crown = lift(style.crown);
    this.shoulder = lift(style.shoulder);
    this.roof = lift(style.roof);
    this.cabinWidth = curve(style.cabin);
    // 轮拱处最宽(和轮胎外沿齐平),中间按车型收腰。
    this.width = curve([
      [REAR, 0.885],
      [REAR + 0.3, 0.905],
      [-HALF_BASE, CAR.bodyWidth / 2 + 0.025],
      [-0.6, style.waist + 0.01],
      [0.2, style.waist],
      [HALF_BASE, CAR.bodyWidth / 2 + 0.008],
      [FRONT - 0.3, 0.89],
      [FRONT, 0.87],
    ]);
    this.nose = curve(style.nose);
    this.tail = curve(style.tail);
    this.pods = (style.pods ?? []).map(({ x, h, r, tall = r, blend }) => {
      const cy = h + GROUND_Y;
      const reach = 1.3;
      return {
        x, cy, r, tall, blend,
        z: (2 * this.sheet(x, cy) + this.sheet(x, cy - tall) + this.sheet(x, cy + tall) + this.sheet(x - r, cy) + this.sheet(x + r, cy)) / 6,
        turn: (this.sheet(x - r * reach, cy) - this.sheet(x + r * reach, cy)) / (2 * r * reach),
        lean: (this.sheet(x, cy - tall * reach) - this.sheet(x, cy + tall * reach)) / (2 * tall * reach),
      };
    });
    this.cabinRear = (style.roof[0] as readonly [number, number])[0];
    this.cabinFront = (style.roof[style.roof.length - 1] as readonly [number, number])[0];
  }

  /** 车头弧面在 (x, y) 处的 z。 */
  frontAt(x: number, y: number): number {
    let z = this.sheet(x, y);
    const ax = Math.abs(x);
    /*
     * 圆灯是一只独立的圆罩,车身绕着它长:灯口范围里先换成一张朝外上方的平面,再微微鼓起,
     * 外面一圈才化回车身。直接从车身曲面上剪一块当灯罩,灯会跟着翼子板折过去。
     */
    for (const { x: cx, cy, r, tall, z: middle, turn, lean, blend } of this.pods) {
      const far = Math.hypot((ax - cx) / r, (y - cy) / tall);
      if (far >= blend) continue;
      const flat = middle - turn * (ax - cx) - lean * (y - cy) + 0.1 * r * (1 - Math.min(1, far) ** 2);
      z += (flat - z) * (1 - smooth(1.06, blend, far));
    }
    return z;
  }

  private sheet(x: number, y: number): number {
    const ax = Math.abs(x);
    // 机盖往后倒,两侧翼子板的前缘却是立着的:照中间那样倒,前轮会从翼子板顶上露出来。
    const [from, to, hold = 0.8] = this.style.upright ?? [0.5, 0.86];
    const lean = 1 - hold * smooth(from, to, ax);
    return FRONT - FRONT_PLAN(ax) - this.nose(y - GROUND_Y) * lean;
  }

  /** 车尾弧面在 (x, y) 处的 z。 */
  rearAt(x: number, y: number): number {
    return REAR + REAR_PLAN(Math.abs(x)) + this.tail(y - GROUND_Y);
  }
}

/** Catmull-Rom 细分一条折线,每段 `per` 个点(含起点,末段另含终点)。 */
function smoothPolyline(ctrl: readonly Vector2[], per: number): Vector2[] {
  const out: Vector2[] = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)] as Vector2;
    const p1 = ctrl[i] as Vector2;
    const p2 = ctrl[i + 1] as Vector2;
    const p3 = ctrl[Math.min(ctrl.length - 1, i + 2)] as Vector2;
    // 向心参数化:控制点疏密差得多时,均匀参数化会在拐角处打结。
    const k1 = Math.sqrt(p0.distanceTo(p1)) || 1e-3;
    const k2 = Math.sqrt(p1.distanceTo(p2)) || 1e-3;
    const k3 = Math.sqrt(p2.distanceTo(p3)) || 1e-3;
    const tangent = (a: number, b: number, c: number, d: number, in1: boolean): number =>
      in1
        ? (i === 0 ? c - b : ((b - a) / k1 - (c - a) / (k1 + k2) + (c - b) / k2) * k2)
        : (i === ctrl.length - 2 ? c - b : ((c - b) / k2 - (d - b) / (k2 + k3) + (d - c) / k3) * k2);
    const m1x = tangent(p0.x, p1.x, p2.x, p3.x, true);
    const m1y = tangent(p0.y, p1.y, p2.y, p3.y, true);
    const m2x = tangent(p0.x, p1.x, p2.x, p3.x, false);
    const m2y = tangent(p0.y, p1.y, p2.y, p3.y, false);
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const t2 = t * t;
      const t3 = t2 * t;
      const a = 2 * t3 - 3 * t2 + 1;
      const b = t3 - 2 * t2 + t;
      const c = -2 * t3 + 3 * t2;
      const d = t3 - t2;
      out.push(new Vector2(a * p1.x + b * m1x + c * p2.x + d * m2x, a * p1.y + b * m1y + c * p2.y + d * m2y));
    }
  }
  out.push((ctrl[ctrl.length - 1] as Vector2).clone());
  return out;
}

const SECTION_PER = 5;
/** 轮拱唇边翻出多少,门板折线前后到离车中心多远(米)。 */
const ARCH_LIP = 0.014;
const SWAGE_REACH = 0.95;

/** 下车身在 z 处的半截面(+X 一侧),从底部中线到顶部中线。 */
export function bodyHalfSection(shape: BodyShape, z: number): Vector2[] {
  const { bulge, tuck } = shape.style.side;
  const w = shape.width(z);
  const floor = floorLine(z) + GROUND_Y;
  const crown = shape.crown(z);
  const belt = shape.shoulder(z);
  // 最宽处在前后轮之间稍低(门板下半内收),过轮拱时跟着翼子板。
  const wide = Math.min(bulge + GROUND_Y, belt - 0.12);
  const rise = belt - wide;
  // 门板下半往里收一道,过轮拱处收平:侧面因此有一条明暗交界,不再是一整面鼓包。
  const scoop = 0.03 * (1 - smooth(0.45, 0.95, Math.abs(z)));
  // 腰线棱:棱上收、棱下凹,侧面才有一道跟着光走的线。两端化开。
  const line = wide + rise * 0.5;
  const crease = 0.02 * (shape.style.side.crease ?? 1) * (1 - smooth(0.9, 1.5, z)) * (1 - smooth(1.5, 1.95, -z));
  // 机盖和尾盖比两侧翼子板低,中间再鼓起一块:真车的盖板从来不是一张平滑的鼓面。
  const sunk = 0.026 * Math.max(smooth(0.5, 0.95, z) * (1 - smooth(1.75, 2.08, z)), smooth(0.9, 1.3, -z) * (1 - smooth(1.85, 2.08, -z)));
  // 独立圆灯的车,翼子板前段是一根包着灯筒的圆管,内侧也得有肉。
  const tube = shape.style.pods === undefined ? 0 : smooth(1.15, 1.6, z);
  const inner = w - tuck - 0.2 - 0.03 * tube;
  const half = smoothPolyline(
    [
      new Vector2(0, floor),
      new Vector2(w - 0.2, floor),
      new Vector2(w - 0.085, floor + 0.012),
      new Vector2(w - 0.05 - scoop * 0.35, floor + 0.07),
      new Vector2(w - 0.022 - scoop, floor + (wide - floor) * 0.58),
      new Vector2(w, wide),
      new Vector2(w - tuck * 0.18 - crease, line - 0.03),
      new Vector2(w - tuck * 0.24, line),
      new Vector2(w - tuck * 0.42, line + rise * 0.17),
      new Vector2(w - tuck * 0.75, belt - 0.018),
      new Vector2(w - tuck - 0.06, belt),
      new Vector2(inner, belt + (crown - belt) * (0.35 - 0.25 * tube) - sunk * (1 - tube)),
      new Vector2(inner * 0.76, crown - 0.004 - sunk * 0.95),
      new Vector2(inner * 0.66, crown - 0.002 - sunk * 0.15),
      new Vector2(0, crown),
    ],
    SECTION_PER,
  );
  const [ahead, astern, deep] = shape.style.side.swage ?? [0, 0, 0];
  const along = 0.5 - z / (2 * SWAGE_REACH);
  const swage = ahead + (astern - ahead) * along + GROUND_Y;
  const held = deep * (1 - smooth(0.78, 1, Math.abs(z) / SWAGE_REACH));
  const wheel = Math.abs(z) - HALF_BASE;
  // 空力套件的翼片是贴着没有唇边的后保险杠建的。
  const lip = ARCH_LIP * (shape.style.aero === undefined ? 1 : 1 - smooth(0.1, 0.25, -z - HALF_BASE));
  for (const p of half) {
    const flank = smooth(w - 0.16, w - 0.11, p.x);
    if (flank === 0) continue;
    // 门板下半的折线:线上是一道受光的棱,往下收进去再慢慢平回来。
    if (held > 0 && p.y < swage + 0.03) p.x -= held * flank * smooth(swage + 0.03, swage - 0.02, p.y) * (1 - 0.75 * smooth(0.02, 0.2, swage - p.y));
    // 轮拱外翻的唇边:没有它,轮拱就像在平板上剪出来的洞。
    const off = Math.max(0, Math.hypot(wheel, p.y - WHEEL_Y) - ARCH_R) / 0.055;
    p.x += lip * flank * Math.exp(-off * off);
  }
  return half;
}

/** 半截面 → 整圈(镜像),去掉中线上重复的两个点。 */
function mirrorRing(half: readonly RingPoint[]): RingPoint[] {
  const ring = [...half];
  for (let i = half.length - 2; i >= 1; i--) {
    const p = half[i] as RingPoint;
    ring.push([-p[0], p[1], p[2]]);
  }
  return ring;
}

/** 截面往里缩 `d`(沿截面自己的法线),给两端倒圆角用。 */
function inset(half: readonly Vector2[], d: number): Vector2[] {
  const moved = half.map((p, i) => {
    const a = half[Math.max(0, i - 1)] as Vector2;
    const b = half[Math.min(half.length - 1, i + 1)] as Vector2;
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const l = Math.hypot(tx, ty) || 1;
    // 从底部逆时针走,里侧在行进方向左边。
    return new Vector2(Math.max(0, p.x - (ty / l) * d), p.y + (tx / l) * d);
  });
  // 拐角处的点比 `d` 还密,往里一缩就前后调了个儿,端面上折出一条反着的细褶。调了个儿的并成一点。
  const groups: { from: number; to: number; at: Vector2 }[] = [];
  moved.forEach((p, i) => {
    let g = { from: i, to: i, at: p.clone() };
    for (let last = groups[groups.length - 1]; last !== undefined; last = groups[groups.length - 1]) {
      const a = half[last.to] as Vector2;
      const b = half[g.from] as Vector2;
      if ((b.x - a.x) * (g.at.x - last.at.x) + (b.y - a.y) * (g.at.y - last.at.y) > 0.05 * a.distanceToSquared(b)) break;
      const n = last.to - last.from + 1;
      const m = g.to - g.from + 1;
      g = { from: last.from, to: g.to, at: last.at.multiplyScalar(n).addScaledVector(g.at, m).divideScalar(n + m) };
      groups.pop();
    }
    groups.push(g);
  });
  // 首尾两点钉在中线上,左右两半才合得拢。
  (groups[0] as { at: Vector2 }).at.x = 0;
  (groups[groups.length - 1] as { at: Vector2 }).at.x = 0;
  return groups.flatMap((g) => Array.from({ length: g.to - g.from + 1 }, () => g.at.clone()));
}

/** 沿着这条折线重新摆一遍点,相邻两点至少隔 `gap`(米,总长不变时按比例)。挤在一处的点往里收时会拉出翻面的细条。 */
function spread(line: readonly Vector2[], gap: number): Vector2[] {
  const along = [0];
  const want = [0];
  for (let i = 1; i < line.length; i++) {
    const l = (line[i] as Vector2).distanceTo(line[i - 1] as Vector2);
    along.push((along[i - 1] as number) + l);
    want.push((want[i - 1] as number) + Math.max(l, gap));
  }
  const ratio = (along[along.length - 1] as number) / (want[want.length - 1] as number);
  let i = 0;
  return line.map((p, k) => {
    if (k === 0 || k === line.length - 1) return p.clone();
    const s = (want[k] as number) * ratio;
    while (i < line.length - 2 && (along[i + 1] as number) < s) i++;
    const a = along[i] as number;
    const b = along[i + 1] as number;
    return (line[i] as Vector2).clone().lerp(line[i + 1] as Vector2, b > a ? (s - a) / (b - a) : 0);
  });
}

const BODY_STATIONS = 80;
/** 两端弧面那一段的站位数。 */
const END_STATIONS = 36;
/** 从离端面这么远开始,站位往弧面上靠。翼子板上沿的弧面能退到轮心后面,短了
 * 够不着,几圈点挤在一处,翼子板上就戳出一个尖角。 */
const END_REACH = 1.05;
/** 端面和车身之间倒角的半径。独立圆灯的车机盖边上凹得急,倒角大了会在凹处自己折进去。 */
const filletOf = (style: CarStyle): number => (style.pods === undefined ? 0.036 : 0.02);
const FILLET_RINGS = 5;
const CAP_RINGS = 32;

/**
 * 端头一段的站位曲线:第 k 个截面点从 `from` 走到弧面(扣掉倒角)。
 *
 * 弧面两侧比中间靠后几十厘米,同一圈上的点 z 不同;高度要按**这个点自己的 z** 取,
 * 不然翼子板会跟着站位被拽低,轮拱从上面顶出来。`t` 是 0(离开直段)到 1(到弧面)。
 */
class EndZone {
  private static readonly TABLE = 72;
  private readonly sections: Vector2[][] = [];
  private readonly from: number;
  private readonly sign: 1 | -1;
  private readonly fillet: number;

  constructor(
    private readonly shape: BodyShape,
    front: boolean,
  ) {
    this.sign = front ? 1 : -1;
    this.fillet = filletOf(shape.style);
    this.from = this.sign * (FRONT - END_REACH);
    for (let i = 0; i <= EndZone.TABLE; i++) {
      this.sections.push(bodyHalfSection(shape, this.from + (this.sign * END_REACH * i) / EndZone.TABLE));
    }
  }

  surface(x: number, y: number): number {
    return this.sign > 0 ? this.shape.frontAt(x, y) : this.shape.rearAt(x, y);
  }

  private point(z: number, k: number): Vector2 {
    const u = clamp01(((z - this.from) * this.sign) / END_REACH) * EndZone.TABLE;
    const i = Math.min(EndZone.TABLE - 1, Math.floor(u));
    const a = (this.sections[i] as Vector2[])[k] as Vector2;
    const b = (this.sections[i + 1] as Vector2[])[k] as Vector2;
    return a.clone().lerp(b, u - i);
  }

  /** 第 k 条纵线碰到弧面的地方。 */
  private readonly limits: number[] = [];

  private limit(k: number): number {
    let z = this.limits[k];
    if (z === undefined) {
      // 二分:从直段往外走,第一次越过弧面的位置。
      let lo = 0;
      let hi = END_REACH;
      for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        const p = this.point(this.from + this.sign * mid, k);
        if ((this.surface(p.x, p.y) - (this.from + this.sign * mid)) * this.sign - this.fillet > 0) lo = mid;
        else hi = mid;
      }
      z = this.from + this.sign * lo;
      this.limits[k] = z;
    }
    return z;
  }

  get count(): number {
    return (this.sections[0] as Vector2[]).length;
  }

  /** 走到 `t` 时的半圈。 */
  ring(t: number): RingPoint[] {
    const out: RingPoint[] = [];
    for (let k = 0; k < this.count; k++) {
      const z = this.from + (this.limit(k) - this.from) * t;
      const p = this.point(z, k);
      out.push([p.x, p.y, z]);
    }
    return out;
  }

  /** 从倒角到端面中心的一串圈,从外往里。 */
  cap(): RingPoint[][] {
    const half = this.ring(1).map((p) => new Vector2(p[0], p[1]));
    const face = spread(inset(half, this.fillet), 0.006);
    const rings: RingPoint[][] = [];
    for (let j = 1; j <= FILLET_RINGS; j++) {
      const a = (Math.PI / 2) * (j / FILLET_RINGS);
      const depth = this.sign * this.fillet * (1 - Math.sin(a));
      rings.push(mirrorRing((j === FILLET_RINGS ? face : inset(half, this.fillet * (1 - Math.cos(a)))).map((p) => [p.x, p.y, this.surface(p.x, p.y) - depth])));
    }
    /*
     * 往中间一条线上收,不往一个点收:机盖比翼子板低的车,轮廓从中心看过去是凹的,
     * 往一点收会折出几百个翻面的三角,车头上一道虚线,灯里一根黑刺。
     * 这条线走在轮廓上下沿的正中间,所以什么轮廓都不会收到外面去;
     * 上下两排在线上逐点重合,`shellGeometry` 把它们焊起来。
     */
    const last = face.length - 1;
    const tip = 0.82 * Math.max(...face.map((p) => p.x));
    const between = (x: number): number => {
      let [low, high] = [Infinity, -Infinity];
      for (let k = 0; k < last; k++) {
        const p = face[k] as Vector2;
        const q = face[k + 1] as Vector2;
        if (x < Math.min(p.x, q.x) || x > Math.max(p.x, q.x)) continue;
        const y = Math.abs(q.x - p.x) < 1e-9 ? p.y : p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x);
        low = Math.min(low, y);
        high = Math.max(high, y);
      }
      return (low + high) / 2;
    };
    // 机盖边上翼子板陡然抬起,线跟着急拐,那一带的三角会斜得厉害,漆面上两道细褶。抹平一段。
    const middle = (x: number): number => {
      let sum = 0;
      for (let i = -4; i <= 4; i++) sum += between(Math.min(tip, Math.abs(x + i * 0.05)));
      return sum / 9;
    };
    // 轮廓最外侧正对线端的那一点。一边点多出来的全收到线端,成一把扇子,不会叠。
    const level = middle(tip);
    let turn = Math.floor(last / 2);
    for (let k = 0; k <= last; k++) {
      const p = face[k] as Vector2;
      if (p.x > tip && Math.abs(p.y - level) < Math.abs((face[turn] as Vector2).y - level)) turn = k;
    }
    const arm = Math.min(turn, last - turn);
    const reach = [0];
    for (let k = 1; k <= arm; k++) {
      const step = (i: number, j: number): number => (face[i] as Vector2).x - (face[j] as Vector2).x;
      reach.push((reach[k - 1] as number) + Math.max(0.01, (step(k, k - 1) + step(last - k, last - k + 1)) / 2));
    }
    const scale = tip / (reach[arm] as number);
    const goal = face.map((_, k) => {
      const x = (reach[Math.min(k, last - k, arm)] as number) * scale;
      return new Vector2(x, middle(x));
    });
    for (let j = 1; j <= CAP_RINGS; j++) {
      const t = j / CAP_RINGS;
      rings.push(
        mirrorRing(
          face.map((p, k) => {
            const g = goal[k] as Vector2;
            const x = j === CAP_RINGS ? g.x : p.x + (g.x - p.x) * t;
            const y = j === CAP_RINGS ? g.y : p.y + (g.y - p.y) * t;
            return [x, y, this.surface(x, y)];
          }),
        ),
      );
    }
    return rings;
  }
}

/** 下车身(腰线以下的整个钣金壳),切好轮拱、前脸、车尾、进气口。 */
export function createBodyGeometry(shape: BodyShape): BufferGeometry {
  const front = new EndZone(shape, true);
  const back = new EndZone(shape, false);
  const rings: RingPoint[][] = back.cap().reverse();
  for (let i = END_STATIONS; i >= 1; i--) rings.push(mirrorRing(back.ring(i / END_STATIONS)));
  const reach = FRONT - END_REACH;
  for (let i = 0; i <= BODY_STATIONS; i++) {
    const z = -reach + (2 * reach * i) / BODY_STATIONS;
    rings.push(mirrorRing(bodyHalfSection(shape, z).map((p) => [p.x, p.y, z])));
  }
  for (let i = 1; i <= END_STATIONS; i++) rings.push(mirrorRing(front.ring(i / END_STATIONS)));
  rings.push(...front.cap());
  return shellGeometry(rings, bodyRegions(shape), {
    rings: CAP_RINGS + 1,
    normal(sign, x, y, out) {
      const end = sign > 0 ? front : back;
      const e = 0.004;
      out.set(end.surface(x - e, y) - end.surface(x + e, y), end.surface(x, y - e) - end.surface(x, y + e), 2 * e).multiplyScalar(sign);
      // 中线上左右对称。
      if (x === 0) out.x = 0;
      out.normalize();
    },
  });
}

const height = (p: ShellPoint): number => p.y - GROUND_Y;

/** 正视图里一半的图形:从中线起画的多边形往对侧多伸一截,中线上才没有边。 */
const acrossCentre = (line: Line): Line => line.map(([x, y]) => [x === 0 ? -0.4 : x, y]);

function graphicRegions(list: readonly Graphic[], end: 1 | -1): Region[] {
  return list.flatMap((g) => {
    const shape = polygonField(acrossCentre(g.shape), g.round ?? 0);
    const clip = g.clip === undefined ? null : polygonField(g.clip);
    // 只投到自己那一端:车门前后也有微微朝前朝后的面,不拦的话进气口会印到轮子后面。
    // 车尾端面中部不看法线:端盖上有几条折叠的细三角,法线翻了,凹坑会在那里裂出黑刺。
    const cap = (p: ShellPoint): number => (end > 0 ? 1 : Math.max(Math.abs(p.x) - 0.7, FRONT - 0.2 + p.z, 0.36 - height(p)));
    const facing = (p: ShellPoint): number => Math.max(Math.min(0.1 - p.nz * end, cap(p)), HALF_BASE - p.z * end);
    const base = (part: Part, keep: (p: ShellPoint) => number): Region => ({
      part,
      field: (p) => {
        const x = Math.abs(p.x);
        const y = height(p);
        const d = shape(x, y);
        const ring = g.outline === undefined ? d : Math.abs(d + g.outline.inset + g.outline.line / 2) - g.outline.line / 2;
        return Math.max(ring, facing(p), clip === null ? -1 : clip(x, y), keep(p));
      },
      bound: (p) => Math.max(facing(p), keep(p)),
      ...(g.on === undefined ? {} : { on: g.on }),
      ...(g.detail === undefined ? {} : { detail: g.detail }),
      ...(g.recess === undefined ? {} : { recess: g.recess }),
    });
    // 格栅先切一圈黑色边框再往里凹:真车格栅和车漆之间总有一道框,也盖住凹口的棱。
    if (g.part === Part.Grille && g.on === undefined) {
      const frame = base(Part.Trim, () => -1);
      const mesh = base(Part.Grille, () => -1);
      return [
        { ...frame, field: (p) => frame.field(p) - GRILLE_FRAME, bound: (p) => facing(p) - GRILLE_FRAME, detail: 0.022, recess: undefined },
        { ...mesh, detail: 0.022, on: [Part.Trim] },
      ];
    }
    // 尾灯分左右两种材质,撞坏时能只灭一边。
    if (g.part === Part.TailLamp) {
      return [base(Part.TailLamp, (p) => -p.x), base(Part.TailLampRight, (p) => p.x)];
    }
    return [base(g.part, () => -1)];
  });
}

/** 格栅黑框的宽度(米)。 */
const GRILLE_FRAME = 0.011;

/** 座舱盆比机盖高度低多少(米)。 */
const CABIN_WELL = 0.7;

function bodyRegions(shape: BodyShape): Region[] {
  const { style } = shape;
  const regions: Region[] = [
    {
      part: HOLE,
      field: (p) => Math.max(Math.hypot(p.y - WHEEL_Y, Math.abs(p.z) - HALF_BASE) - ARCH_R, ARCH_INNER - 0.03 - Math.abs(p.x)),
    },
    // 底板和门槛下沿。
    { part: Part.Trim, field: (p) => Math.max(p.ny + 0.6, height(p) - 0.3) },
    { part: Part.Trim, field: (p) => Math.max(height(p) - 0.185, Math.abs(p.z) - HALF_BASE) },
    ...graphicRegions(style.face, 1),
    ...graphicRegions(style.back, -1),
  ];
  /*
   * 座舱口。车壳是一根封闭的管子,座舱底下原来横着一层车漆,座椅和仪表台都被它盖住。
   * 不开洞,往下压成一个盆 —— 地板和侧壁一起有了,车壳也仍然是闭合的。
   */
  const inside = (p: ShellPoint): number => Math.max(Math.abs(p.x) - (shape.cabinWidth(p.z) - 0.05), (0.45 - p.ny) * 0.2);
  // 前沿跟着风挡根部的弧走:走直线的话,弧鼓出去的那一块车漆会从玻璃底下露出来。
  const root = (x: number): number =>
    shape.cabinFront + style.bow[0] * Math.max(0, 1 - (x / shape.cabinWidth(shape.cabinFront)) ** 2);
  const cabin = (p: ShellPoint): number => Math.max(inside(p) - 0.045, p.z - (root(p.x) - 0.012 - 0.09 * Math.min(1, Math.abs(p.x) / shape.cabinWidth(shape.cabinFront)) ** 10), shape.cabinRear + 0.03 - p.z);
  const [well, sill] = [style.seat - 0.84, style.seat + 0.72];
  regions.push({ part: Part.Trim, field: cabin });
  regions.push({ part: Part.Trim, field: (p) => Math.max(inside(p) + 0.02, p.z - sill, well - p.z), on: [Part.Trim], recess: CABIN_WELL, recessAxis: 1 });
  // 侧面进气口:一圈黑框,里面的格栅往车里凹。
  for (const v of style.vents) {
    const f = polygonField(v.shape, v.round ?? 0);
    const field = (p: ShellPoint): number => Math.max(f(p.z, height(p)), 0.3 - Math.abs(p.nx));
    regions.push({ part: Part.Trim, field, detail: 0.025 });
    regions.push({ part: v.part, field: (p) => field(p) + 0.012, on: [Part.Trim], detail: 0.025, recess: v.recess, recessAxis: 0 });
  }
  // 机盖上的出风口:从上往下看的轮廓,往下凹。
  for (const v of style.hood ?? []) {
    const f = polygonField(v.shape, v.round ?? 0);
    const field = (p: ShellPoint): number => Math.max(f(Math.abs(p.x), p.z), 0.35 - p.ny);
    regions.push({ part: Part.Trim, field, detail: 0.02, recess: v.recess, recessAxis: 1 });
  }
  return regions;
}

/** 座舱在 z 处的车顶边(侧窗顶上那道棱)半宽。 */
export function roofEdge(shape: BodyShape, z: number): number {
  const rise = Math.max(0, shape.roof(z) - Math.min(shape.crown(z), shape.shoulder(z)));
  return shape.cabinWidth(z) - shape.style.tumblehome * rise;
}

/** 座舱半截面:底 → 侧窗 → 车顶棱 → 车顶。序号每段 SECTION_PER 格。 */
function cabinHalfSection(shape: BodyShape, z: number): Vector2[] {
  const base = Math.min(shape.crown(z), shape.shoulder(z));
  const roof = Math.max(base + 0.004, shape.roof(z));
  const w = shape.cabinWidth(z);
  const top = roofEdge(shape, z);
  const k = clamp01((roof - base) / 0.24);
  return smoothPolyline(
    [
      new Vector2(0, base - 0.14),
      new Vector2(w * 0.8, base - 0.14),
      new Vector2(w + 0.02, base - 0.1),
      new Vector2(w, base),
      new Vector2((w + top) / 2 + 0.012 * k, (base + roof - 0.06 * k) / 2),
      new Vector2(top, roof - 0.085 * k),
      new Vector2(top - 0.05 * k, roof - 0.034 * k),
      new Vector2(top * 0.6, roof - 0.01 * k),
      new Vector2(0, roof),
    ],
    SECTION_PER,
  );
}

/** 座舱截面序号:侧面从这里到这里,往上是车顶棱和车顶。 */
const SIDE_TOP = SECTION_PER * 5;

/** 座舱(玻璃 + 车顶 + 立柱)。 */
export function createCabinGeometry(shape: BodyShape): BufferGeometry {
  const { cabinFront: front, cabinRear: rear } = shape;
  const { glass, bow } = shape.style;
  // 站位按车顶线的弧长均分:掀背的车尾在二十厘米里落下半米,按 z 均分会折成几段。
  const fine = 400;
  const arc = [0];
  for (let i = 1; i <= fine; i++) {
    const z0 = rear + ((front - rear) * (i - 1)) / fine;
    const z1 = rear + ((front - rear) * i) / fine;
    arc.push((arc[i - 1] as number) + Math.hypot(z1 - z0, shape.roof(z1) - shape.roof(z0)));
  }
  const total = arc[fine] as number;
  const stations = Math.round(total / 0.042);
  /** 前后风挡中间往外鼓:侧边不动,中线挪出去。 */
  const bulge = (z: number, x: number): number => {
    const across = 1 - clamp01((x / shape.cabinWidth(z)) ** 2);
    const ahead = smooth(glass.screen - 0.35, front, z) * bow[0];
    const behind = smooth(glass.rear[0] + 0.3, rear, z) * bow[1];
    return (ahead - behind) * across;
  };
  const rings: RingPoint[][] = [];
  let at = 0;
  for (let i = 0; i <= stations; i++) {
    const goal = (total * i) / stations;
    while (at < fine && (arc[at + 1] as number) < goal) at++;
    const a = arc[at] as number;
    const b = arc[Math.min(fine, at + 1)] as number;
    const t = b > a ? (goal - a) / (b - a) : 0;
    const z = Math.min(front, rear + ((front - rear) * (at + t)) / fine);
    rings.push(mirrorRing(cabinHalfSection(shape, z).map((p) => [p.x, p.y, z + bulge(z, p.x)])));
  }

  /** 从鼓出去的位置还原站位。 */
  const station = (p: ShellPoint): number => {
    let z = p.z;
    for (let i = 0; i < 4; i++) z = p.z - bulge(z, p.x);
    return z;
  };
  const crest = Math.max(...shape.style.roof.map((q) => q[1])) + GROUND_Y;
  const slant = ([low, high]: readonly [number, number], z: number, y: number): number => {
    const base = shape.shoulder(z);
    return low + (high - low) * clamp01((y - base) / (crest - base));
  };
  // 两条边相交处倒圆,窗框才是一圈连续的弧,不是几条直线拼的尖角。
  const corner = (a: number, b: number, r = 0.05): number =>
    Math.max(a, b) < -r ? Math.max(a, b) : Math.hypot(Math.max(a + r, 0), Math.max(b + r, 0)) - r;
  const side = (p: ShellPoint): number => {
    const slope = (shape.roof(p.z + 0.02) - shape.roof(p.z - 0.02)) / 0.04;
    const top = (p.y - (shape.roof(p.z) - glass.top)) / Math.hypot(1, slope);
    // 只看肩线。拿机盖中线比高低的话,玻璃和车门之间会空出十几厘米的漆面,像玻璃罩搁在车身上。
    const sill = shape.shoulder(p.z) + 0.012 - p.y;
    const ahead = p.z - slant(glass.side.front, p.z, p.y);
    const behind = slant(glass.side.rear, p.z, p.y) - p.z;
    return Math.max(corner(corner(top, ahead), corner(sill, behind)), (p.h - SIDE_TOP) * 0.03);
  };
  const screen = (p: ShellPoint): number => {
    const z = station(p);
    return Math.max(corner(glass.screen - z, Math.abs(p.x) - (roofEdge(shape, z) - 0.05)), (SIDE_TOP - p.h) * 0.03);
  };
  const back = (p: ShellPoint): number => {
    const z = station(p);
    return Math.max(corner(Math.max(z - glass.rear[0], glass.rear[1] - z), Math.abs(p.x) - (roofEdge(shape, z) - 0.055)), (SIDE_TOP - p.h) * 0.03);
  };
  const regions: Region[] = [];
  /*
   * 每块玻璃四周留一圈黑色胶条:真车玻璃和车漆之间从来不是直接相接,没有这圈
   * 黑边,玻璃读起来像贴在壳子上的一块深色贴纸。
   */
  for (const [f, border] of [[side, 0.014], [screen, 0.02], [back, 0.022]] as const) {
    // 亮面黑,和真车窗框一样。皮纹塑料的贴图在这么窄的一圈上会拉成毛边。
    regions.push({ part: Part.TailHousing, field: f, detail: 0.025 });
    regions.push({ part: Part.Glass, field: (p) => f(p) + border, on: [Part.TailHousing] });
  }
  for (const z of glass.pillars) {
    // B 柱是亮面黑饰板。
    regions.push({ part: Part.TailHousing, field: (p) => Math.max(Math.abs(p.z - z + (p.y - 0.6) * 0.06) - 0.032, side(p)), on: [Part.Glass], detail: 0.03 });
  }
  // 黑顶用亮面(和尾灯腔同一种烟熏黑),哑光黑读起来像没上漆。
  if (shape.style.blackRoof) {
    regions.push({ part: Part.TailHousing, field: (p) => Math.max((SIDE_TOP - p.h) * 0.03, glass.rear[0] - p.z, p.z - glass.screen - 0.02) });
  }
  // 座舱壳的底板去掉,不然它横在座椅上面。
  regions.push({ part: HOLE, field: (p) => (p.h - SECTION_PER * 1.9) * 0.03 });
  return shellGeometry(rings, regions);
}

/**
 * 座舱地板的高度:座椅、仪表台都坐在它上面。
 * 跑车座舱地板几乎贴地(离地 ~0.2 m),腰线下 0.2 m 会让座椅从车顶戳出去。
 */
export function cabinFloorY(shape: BodyShape, z: number): number {
  return Math.min(GROUND_Y + 0.2, shape.crown(z) - 0.2);
}

/** 轮胎宽度(米)。 */
export const TIRE_WIDTH = 0.225;

/** 车身漆以外各部件的固定颜色(不随主题变)。 */
export const CAR_COLORS = {
  trim: new Color(0.018, 0.019, 0.021),
  lamp: new Color(0.05, 0.054, 0.062),
  housing: new Color(0.014, 0.007, 0.007),
  reflector: new Color(0.66, 0.61, 0.54),
  glass: new Color(0.05, 0.06, 0.07),
  tire: new Color(0.04, 0.04, 0.045),
  /** 日行灯(线性 HDR):压在 bloom 阈值下,白天读作亮白而不是发光棒。 */
  daytimeLight: new Color(2.2, 2.3, 2.5),
  /** 尾灯基色(线性),亮度由 `setBraking` 乘上去。真车尾灯是红的。 */
  tailLamp: new Color(1, 0.018, 0.012),
} as const;
