import { BufferAttribute, BufferGeometry, Color, LatheGeometry, Vector2 } from 'three';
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
 *   - 灯、格栅、车窗、缝线都是投影到车壳上的轮廓,由 `carShell.ts` 沿线切开。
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
const ARCH_R = VISUAL_WHEEL_R + 0.035;
/** 轮拱内墙的横向位置。 */
const ARCH_INNER = 0.62;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 底板离地高度。 */
const floorLine = curve([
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
    this.cabinRear = (style.roof[0] as readonly [number, number])[0];
    this.cabinFront = (style.roof[style.roof.length - 1] as readonly [number, number])[0];
  }

  /** 车头弧面在 (x, y) 处的 z。 */
  frontAt(x: number, y: number): number {
    const ax = Math.abs(x);
    // 机盖往后倒,两侧翼子板的前缘却是立着的:照中间那样倒,前轮会从翼子板顶上露出来。
    const lean = 1 - 0.8 * smooth(0.5, 0.86, ax);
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

const SECTION_PER = 4;

/** 下车身在 z 处的半截面(+X 一侧),从底部中线到顶部中线。 */
function bodyHalfSection(shape: BodyShape, z: number): Vector2[] {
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
  return smoothPolyline(
    [
      new Vector2(0, floor),
      new Vector2(w - 0.2, floor),
      new Vector2(w - 0.085, floor + 0.012),
      new Vector2(w - 0.05 - scoop * 0.35, floor + 0.07),
      new Vector2(w - 0.022 - scoop, floor + (wide - floor) * 0.58),
      new Vector2(w, wide),
      new Vector2(w - tuck * 0.32, wide + rise * 0.62),
      new Vector2(w - tuck * 0.75, belt - 0.018),
      new Vector2(w - tuck - 0.06, belt),
      new Vector2(w - tuck - 0.2, belt + (crown - belt) * 0.35),
      new Vector2(w * 0.35, crown - 0.004),
      new Vector2(0, crown),
    ],
    SECTION_PER,
  );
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
  return half.map((p, i) => {
    const a = half[Math.max(0, i - 1)] as Vector2;
    const b = half[Math.min(half.length - 1, i + 1)] as Vector2;
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const l = Math.hypot(tx, ty) || 1;
    // 从底部逆时针走,里侧在行进方向左边。
    return new Vector2(Math.max(0, p.x - (ty / l) * d), p.y + (tx / l) * d);
  });
}

const BODY_STATIONS = 52;
/** 两端弧面那一段的站位数。 */
const END_STATIONS = 28;
/** 从离端面这么远开始,站位往弧面上靠。翼子板上沿的弧面能退到轮心后面,短了
 * 够不着,几圈点挤在一处,翼子板上就戳出一个尖角。 */
const END_REACH = 1.05;
const FILLET = 0.045;
const FILLET_RINGS = 5;
const CAP_RINGS = 16;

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

  constructor(
    private readonly shape: BodyShape,
    front: boolean,
  ) {
    this.sign = front ? 1 : -1;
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
        if ((this.surface(p.x, p.y) - (this.from + this.sign * mid)) * this.sign - FILLET > 0) lo = mid;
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
    const rings: RingPoint[][] = [];
    for (let j = 1; j <= FILLET_RINGS; j++) {
      const a = (Math.PI / 2) * (j / FILLET_RINGS);
      const depth = this.sign * FILLET * (1 - Math.sin(a));
      rings.push(mirrorRing(inset(half, FILLET * (1 - Math.cos(a))).map((p) => [p.x, p.y, this.surface(p.x, p.y) - depth])));
    }
    const face = inset(half, FILLET);
    const cy = ((face[0] as Vector2).y + (face[face.length - 1] as Vector2).y) / 2;
    for (let j = 1; j <= CAP_RINGS; j++) {
      const q = 1 - j / CAP_RINGS;
      rings.push(mirrorRing(face.map((p) => [p.x * q, cy + (p.y - cy) * q, this.surface(p.x * q, cy + (p.y - cy) * q)])));
    }
    return rings;
  }
}

/** 下车身(腰线以下的整个钣金壳),切好轮拱、前脸、车尾、门缝。 */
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
  return shellGeometry(rings, bodyRegions(shape));
}

const height = (p: ShellPoint): number => p.y - GROUND_Y;

/** 正视图里一半的图形:从中线起画的多边形往对侧多伸一截,中线上才没有边。 */
const acrossCentre = (line: Line): Line => line.map(([x, y]) => [x === 0 ? -0.4 : x, y]);

function graphicRegions(list: readonly Graphic[], end: 1 | -1): Region[] {
  return list.flatMap((g) => {
    const shape = polygonField(acrossCentre(g.shape), g.round ?? 0);
    const clip = g.clip === undefined ? null : polygonField(g.clip);
    // 只投到自己那一端:车门前后也有微微朝前朝后的面,不拦的话进气口会印到轮子后面。
    const facing = (p: ShellPoint): number => Math.max(0.1 - p.nz * end, HALF_BASE - p.z * end);
    const base = (part: Part, keep: (p: ShellPoint) => number): Region => ({
      part,
      field: (p) => {
        const x = Math.abs(p.x);
        const y = height(p);
        const d = shape(x, y);
        const ring = g.outline === undefined ? d : Math.abs(d + g.outline.inset + g.outline.line / 2) - g.outline.line / 2;
        return Math.max(ring, facing(p), clip === null ? -1 : clip(x, y), keep(p));
      },
      ...(g.on === undefined ? {} : { on: g.on }),
      ...(g.detail === undefined ? {} : { detail: g.detail }),
      ...(g.recess === undefined ? {} : { recess: g.recess }),
    });
    // 格栅先切一圈黑色边框再往里凹:真车格栅和车漆之间总有一道框,也盖住凹口的棱。
    if (g.part === Part.Grille && g.on === undefined) {
      const frame = base(Part.Trim, () => -1);
      const mesh = base(Part.Grille, () => -1);
      return [
        { ...frame, field: (p) => frame.field(p) - GRILLE_FRAME, detail: 0.022, recess: undefined },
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
const SEAM = 0.008;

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
  for (const v of style.vents) {
    const f = polygonField(v.shape, v.round ?? 0);
    regions.push({ part: v.part, field: (p) => Math.max(f(p.z, height(p)), 0.3 - Math.abs(p.nx)), detail: 0.03 });
  }
  for (const door of style.doors) {
    const f = polygonField(door);
    regions.push({ part: Part.Trim, field: (p) => f(p.z, height(p)), band: SEAM });
    // 门把手:靠后沿、肩线下面一点的一道暗槽。
    const back = Math.min(...door.map((p) => p[0])) + 0.1;
    const y = shape.shoulder(back) - GROUND_Y - 0.1;
    const handle = polygonField([[back, y], [back + 0.13, y + 0.004], [back + 0.13, y + 0.018], [back, y + 0.014]], 0.004);
    regions.push({ part: Part.Trim, field: (p) => Math.max(handle(p.z, height(p)), 0.3 - Math.abs(p.nx)), detail: 0.025 });
  }
  // 机盖和尾盖的缝。
  const cowl = shape.cabinFront;
  const hood = polygonField([[-1, FRONT - 0.36], [0.4, FRONT - 0.39], [0.56, FRONT - 0.52], [0.66, HALF_BASE], [0.69, cowl + 0.02], [-1, cowl + 0.02]]);
  regions.push({ part: Part.Trim, field: (p) => (p.ny > 0 ? hood(Math.abs(p.x), p.z) : 1), band: SEAM });
  const deck = shape.cabinRear;
  if (deck > REAR + 0.45) {
    const lid = polygonField([[-1, deck], [0.62, deck], [0.66, REAR + 0.2], [-1, REAR + 0.2]]);
    regions.push({ part: Part.Trim, field: (p) => (p.ny > 0.2 ? lid(Math.abs(p.x), p.z) : 1), band: SEAM });
  }
  return regions;
}

/** 座舱在 z 处的车顶边(侧窗顶上那道棱)半宽。 */
function roofEdge(shape: BodyShape, z: number): number {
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
  const { glass, bow, tumblehome } = shape.style;
  void tumblehome;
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
  const side = (p: ShellPoint): number => {
    const slope = (shape.roof(p.z + 0.02) - shape.roof(p.z - 0.02)) / 0.04;
    return Math.max(
      (p.y - (shape.roof(p.z) - glass.top)) / Math.hypot(1, slope),
      Math.max(shape.shoulder(p.z), shape.crown(p.z)) + 0.02 - p.y,
      p.z - slant(glass.side.front, p.z, p.y),
      slant(glass.side.rear, p.z, p.y) - p.z,
      (p.h - SIDE_TOP) * 0.03,
    );
  };
  const screen = (p: ShellPoint): number => {
    const z = station(p);
    return Math.max(glass.screen - z, Math.abs(p.x) - (roofEdge(shape, z) - 0.05), (SIDE_TOP - p.h) * 0.03);
  };
  const back = (p: ShellPoint): number => {
    const z = station(p);
    return Math.max(z - glass.rear[0], glass.rear[1] - z, Math.abs(p.x) - (roofEdge(shape, z) - 0.055), (SIDE_TOP - p.h) * 0.03);
  };
  const regions: Region[] = [];
  /*
   * 每块玻璃四周留一圈黑色胶条:真车玻璃和车漆之间从来不是直接相接,没有这圈
   * 黑边,玻璃读起来像贴在壳子上的一块深色贴纸。
   */
  for (const [f, border] of [[side, 0.014], [screen, 0.02], [back, 0.022]] as const) {
    regions.push({ part: Part.Trim, field: f, detail: 0.04 });
    regions.push({ part: Part.Glass, field: (p) => f(p) + border, on: [Part.Trim] });
  }
  for (const z of glass.pillars) {
    regions.push({ part: Part.Trim, field: (p) => Math.max(Math.abs(p.z - z + (p.y - 0.6) * 0.06) - 0.028, side(p)), on: [Part.Glass], detail: 0.05 });
  }
  // 黑顶用亮面(和尾灯腔同一种烟熏黑),哑光黑读起来像没上漆。
  if (shape.style.blackRoof) {
    regions.push({ part: Part.TailHousing, field: (p) => Math.max((SIDE_TOP - p.h) * 0.03, glass.rear[0] - p.z, p.z - glass.screen - 0.02) });
  }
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

/**
 * 轮胎:Lathe 出带圆角胎肩的截面。圆柱的直角胎肩在侧光下是一圈白边,
 * 一眼就是玩具。轴沿 X。
 */
export function createTireGeometry(): BufferGeometry {
  const r = VISUAL_WHEEL_R;
  const w = TIRE_WIDTH / 2;
  const rimR = r * 0.76;
  const pts: Vector2[] = [];
  // 从内侧轮辋边出发,沿胎侧 → 胎肩 → 胎面 → 另一侧,LatheGeometry 绕 Y 旋转。
  const profile: [number, number][] = [
    [rimR, -w * 0.86],
    [r * 0.86, -w * 0.98],
    [r * 0.95, -w * 0.96],
    [r * 0.99, -w * 0.82],
    [r, -w * 0.5],
    [r, w * 0.5],
    [r * 0.99, w * 0.82],
    [r * 0.95, w * 0.96],
    [r * 0.86, w * 0.98],
    [rimR, w * 0.86],
  ];
  for (const [px, py] of profile) pts.push(new Vector2(px, py));
  // 72 段:40 段时胎面侧影是看得出的多边形,轮胎是离镜头最近的圆。
  const g = new LatheGeometry(pts, 72);
  g.rotateZ(Math.PI / 2);
  return g;
}

/** 胎面贴图的 v 坐标:LatheGeometry 的 v 按剖面点序号均分(10 个点)。 */
const TIRE_V = (i: number): number => i / 9;

/**
 * 轮胎贴图(灰度,同时当颜色和凹凸用):x 绕一圈,y 沿剖面。
 *
 * 光面的黑橡胶圈是「玩具轮」的头号特征。真胎面有纵向主沟、胎肩横向花纹块,
 * 胎侧有一圈凸起的字样带。这些全部按剖面序号落位,和 `createTireGeometry`
 * 的点序对齐。
 */
export function tirePixels(width = 512, height = 64): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      let lum = 150;
      const onTread = v > TIRE_V(3.6) && v < TIRE_V(5.4);
      const onShoulder = (v > TIRE_V(2.8) && v <= TIRE_V(3.6)) || (v >= TIRE_V(5.4) && v < TIRE_V(6.2));
      if (onTread) {
        // 三条纵向主沟。
        const t = (v - TIRE_V(3.6)) / (TIRE_V(5.4) - TIRE_V(3.6));
        for (const g of [0.22, 0.5, 0.78]) if (Math.abs(t - g) < 0.035) lum = 40;
      } else if (onShoulder) {
        // 胎肩横向花纹块:每圈 64 块,斜切。
        const side = v < 0.5 ? -1 : 1;
        const phase = (u * 64 + side * (v - 0.5) * 6) % 1;
        if (phase < 0.18) lum = 50;
      } else {
        // 胎侧:靠胎肩的一圈凸起字样带,用断续的块模拟字母。
        const band = (v > TIRE_V(1.4) && v < TIRE_V(2.0)) || (v > TIRE_V(7.0) && v < TIRE_V(7.6));
        if (band) {
          const k = Math.floor(u * 180);
          const word = Math.floor(u * 6) % 2 === 0;
          const letter = ((k * 2654435761) >>> 0) % 7 > 1;
          if (word && letter) lum = 185;
        }
      }
      const o = (y * width + x) * 4;
      data[o] = lum;
      data[o + 1] = lum;
      data[o + 2] = lum;
      data[o + 3] = 255;
    }
  }
  return data;
}

/** 轮辋外圈(一圈浅碗),轴沿 X,外侧朝 +X。 */
export function createRimBarrelGeometry(): BufferGeometry {
  const r = VISUAL_WHEEL_R * 0.76;
  const w = TIRE_WIDTH / 2;
  const pts = [
    new Vector2(r * 0.9, w * 0.4),
    new Vector2(r, w * 0.82),
    new Vector2(r * 1.02, w * 0.9),
    new Vector2(r * 0.97, w * 0.92),
    new Vector2(r * 0.93, w * 0.6),
    new Vector2(r * 0.9, -w * 0.8),
  ];
  const g = new LatheGeometry(pts, 32);
  g.rotateZ(-Math.PI / 2);
  return g;
}

/**
 * 轮辐:5 根宽辐条 + 轮毂,外侧面略向内凹(真轮毂的「碗深」)。
 * 一个四棱柱一根辐条,手写顶点;外侧朝 +X。
 */
export function createSpokesGeometry(style: CarStyle['wheel']): BufferGeometry {
  const rOuter = VISUAL_WHEEL_R * 0.72;
  const rHub = 0.055;
  const positions: number[] = [];
  const index: number[] = [];
  const box = (corners: readonly (readonly [number, number, number])[]): void => {
    // corners: 8 个点,0-3 外侧面,4-7 内侧面,同序。
    const base = positions.length / 3;
    for (const c of corners) positions.push(c[0], c[1], c[2]);
    const quads = [
      [0, 1, 2, 3],
      [7, 6, 5, 4],
      [0, 4, 5, 1],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 4, 0],
    ];
    for (const q of quads) {
      index.push(base + q[0]!, base + q[1]!, base + q[2]!, base + q[0]!, base + q[2]!, base + q[3]!);
    }
  };
  const angles: number[] = [];
  for (let s = 0; s < style.spokes; s++) {
    const angle = (s / style.spokes) * Math.PI * 2;
    if (style.twin) angles.push(angle - 0.2, angle + 0.2);
    else angles.push(angle);
  }
  const [tIn, tOut] = style.width;
  for (const angle of angles) {
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const pt = (r: number, t: number, x: number): [number, number, number] => [x, ca * r - sa * t, sa * r + ca * t];
    const xHubOut = 0.085;
    const xRimOut = 0.06;
    const depth = 0.03;
    box([
      pt(rHub, -tIn, xHubOut),
      pt(rOuter, -tOut, xRimOut),
      pt(rOuter, tOut, xRimOut),
      pt(rHub, tIn, xHubOut),
      pt(rHub, -tIn, xHubOut - depth),
      pt(rOuter, -tOut, xRimOut - depth),
      pt(rOuter, tOut, xRimOut - depth),
      pt(rHub, tIn, xHubOut - depth),
    ]);
  }
  // 轮毂盖:一个短八棱柱。
  const hub: [number, number, number][] = [];
  const n = 10;
  const hubBase = positions.length / 3;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    hub.push([0.095, Math.cos(a) * rHub, Math.sin(a) * rHub]);
    hub.push([0.045, Math.cos(a) * rHub * 1.15, Math.sin(a) * rHub * 1.15]);
  }
  for (const p of hub) positions.push(p[0], p[1], p[2]);
  const cOut = positions.length / 3;
  positions.push(0.1, 0, 0);
  for (let i = 0; i < n; i++) {
    const o0 = hubBase + i * 2;
    const o1 = hubBase + ((i + 1) % n) * 2;
    index.push(cOut, o0, o1);
    index.push(o0, o0 + 1, o1 + 1, o0, o1 + 1, o1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setIndex(index);
  const ng = g.toNonIndexed();
  fixOutward(ng);
  ng.computeVertexNormals();
  return ng;
}

/**
 * 小零件的绕序:每个三角形若法线背离 X 轴(轮子中心线)就翻过来。
 * 对辐条和轮毂这类「围着轴的凸件」够用,比逐个手排绕序可靠。
 */
function fixOutward(g: BufferGeometry): void {
  const p = g.getAttribute('position') as BufferAttribute;
  const arr = p.array as Float32Array;
  for (let i = 0; i < p.count; i += 3) {
    const o = i * 3;
    const ux = arr[o + 3]! - arr[o]!;
    const uy = arr[o + 4]! - arr[o + 1]!;
    const uz = arr[o + 5]! - arr[o + 2]!;
    const vx = arr[o + 6]! - arr[o]!;
    const vy = arr[o + 7]! - arr[o + 1]!;
    const vz = arr[o + 8]! - arr[o + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const cx = (arr[o]! + arr[o + 3]! + arr[o + 6]!) / 3;
    const cy = (arr[o + 1]! + arr[o + 4]! + arr[o + 7]!) / 3;
    const cz = (arr[o + 2]! + arr[o + 5]! + arr[o + 8]!) / 3;
    // 参照点:轮轴上、零件中段。
    const dot = nx * (cx - 0.04) + ny * cy + nz * cz;
    if (dot < 0) {
      for (let k = 0; k < 3; k++) {
        const t = arr[o + 3 + k]!;
        arr[o + 3 + k] = arr[o + 6 + k]!;
        arr[o + 6 + k] = t;
      }
    }
  }
}

/**
 * 轮拱内衬:半圆筒加一面内墙,黑色,挡住从轮拱开口看穿车身。+X 一侧;镜像用 `scale.x`。
 */
export function createArchLinerGeometry(): BufferGeometry {
  const r = ARCH_R + 0.004;
  const inner = ARCH_INNER;
  // 车身下半截往里收,内衬的下摆也要跟着窄,不然从门槛外面戳出来。
  const outer = (a: number): number => (Math.sin(a) > 0.25 ? CAR.bodyWidth / 2 - 0.012 : 0.79);
  const steps = 20;
  const positions: number[] = [];
  const index: number[] = [];
  // 从水平线再往下延一点,接住门槛。
  const from = -0.5;
  for (let i = 0; i <= steps; i++) {
    const a = from + (Math.PI - 2 * from) * (i / steps);
    positions.push(inner, Math.sin(a) * r, Math.cos(a) * r, outer(a), Math.sin(a) * r, Math.cos(a) * r);
  }
  for (let i = 0; i < steps; i++) {
    const a = i * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2, a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const hub = positions.length / 3;
  positions.push(inner, 0, 0);
  for (let i = 0; i < steps; i++) index.push(hub, i * 2, i * 2 + 2, hub, i * 2 + 2, i * 2);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** 车身漆以外各部件的固定颜色(不随主题变)。 */
export const CAR_COLORS = {
  trim: new Color(0.018, 0.019, 0.021),
  lamp: new Color(0.05, 0.054, 0.062),
  housing: new Color(0.014, 0.007, 0.007),
  reflector: new Color(0.62, 0.64, 0.68),
  glass: new Color(0.05, 0.06, 0.07),
  tire: new Color(0.04, 0.04, 0.045),
  /** 日行灯(线性 HDR):压在 bloom 阈值下,白天读作亮白而不是发光棒。 */
  daytimeLight: new Color(2.2, 2.3, 2.5),
  rim: new Color(0.2, 0.205, 0.215),
  disc: new Color(0.25, 0.25, 0.26),
  caliper: new Color(0.6, 0.06, 0.04),
  /** 尾灯基色(线性),亮度由 `setThrust` 乘上去。真车尾灯是红的。 */
  tailLamp: new Color(1, 0.04, 0.02),
} as const;
