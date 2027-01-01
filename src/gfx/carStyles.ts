import { buildKey } from '../game/carBuild';
import type { CarChoice, CarId } from '../game/garage';
import { CAR } from '../game/tuning';
import { type Line, Part } from './carShell';

/*
 * 车型表。每一款对着**一台现实中的车**定尺寸(`reference`):车高、机盖高、腰线高、
 * 风挡根部和车顶前沿的位置、溜背落到哪儿。轴距、轮距、车长和俯视轮廓由物理定死
 * (撞墙判定读 `CAR.wallOutline`),所以前后位置按轴距等比换算,高度用真车的值。
 *
 * 只借比例和布局,不画任何厂家的标识。
 *
 * **所有高度都是离地高度(米)**,方便和真车数据对。前轮轴在 z = +1.3,后轮轴 −1.3,
 * 车头 +2.1,车尾 −2.1。
 */

export const FRONT = CAR.bodyLength / 2;
export const REAR = -CAR.bodyLength / 2;
export const HALF_BASE = CAR.wheelBase / 2;

/** 画在车头/车尾端面上的一个图形。坐标是正视图的 (|x|, 离地高度),左右镜像。 */
export interface Graphic {
  readonly part: Part;
  readonly shape: Line;
  /** 外扩的圆角半径。 */
  readonly round?: number;
  /** 只要轮廓往里 `inset` 处宽 `line` 的一圈(LED 灯带)。 */
  readonly outline?: { readonly inset: number; readonly line: number };
  /** 再裁一刀:只留这个多边形里的部分。 */
  readonly clip?: Line;
  readonly recess?: number;
  readonly on?: readonly Part[];
  /** 小图形要先把网格切细。 */
  readonly detail?: number;
}

export interface CarStyle {
  readonly reference: { readonly car: string; readonly height: number };
  /** 中线高度:机盖 → 风挡根部 → 尾盖。 */
  readonly crown: Line;
  /** 肩线(翼子板顶)高度。 */
  readonly shoulder: Line;
  /** 门槛处收腰到多宽(半宽)。 */
  readonly waist: number;
  /** 侧面:最宽处离地多高、肩线比最宽处往里收多少。方正的老车收得少。 */
  readonly side: { readonly bulge: number; readonly tuck: number; /** 腰线棱有多硬,不写是 1。 */ readonly crease?: number };
  /** 车头/车尾端面的侧视轮廓:[离地高度, 往车里退多少]。 */
  readonly nose: Line;
  /** 独立圆灯罩:圆心(正视图)、半径、到几倍半径处化回车身。 */
  readonly pods?: readonly { readonly x: number; readonly h: number; readonly r: number; /** 正视图里的半高,不写就和 `r` 一样。 */ readonly tall?: number; readonly blend: number }[];
  /** 翼子板前缘从离中线多远开始立起来、到多远立直、立到几成(不写是 0.8;写高了灯上面会鼓出一道额头)。圆灯的车立得早,灯才不会躺在斜面上。 */
  readonly upright?: readonly [number, number, number?];
  /** 机盖前沿离车头多远,前沿、车灯旁、轮心处各有多宽(半宽)。不写就是通用的那条缝。 */
  readonly lid?: { readonly front: number; readonly half: readonly [number, number, number] };
  readonly tail: Line;
  /** 座舱侧视轮廓,从后窗底沿到风挡底沿。 */
  readonly roof: Line;
  /** 座舱底部半宽。 */
  readonly cabin: Line;
  /** 侧窗内倾(每米高往里收多少米)、前后风挡中间往外鼓多少。 */
  readonly tumblehome: number;
  readonly bow: readonly [number, number];
  readonly glass: {
    /** 风挡上沿、后窗上沿和下沿的 z。 */
    readonly screen: number;
    readonly rear: readonly [number, number];
    /** 侧窗前后边界:每条是 [腰线处 z, 车顶处 z]。前边界一般就是 A 柱,给得靠前即可。 */
    readonly side: { readonly front: readonly [number, number]; readonly rear: readonly [number, number] };
    /** B 柱中心 z(可以有几根)。 */
    readonly pillars: readonly number[];
    /** 侧窗顶沿离车顶线多远。 */
    readonly top: number;
  };
  readonly blackRoof: boolean;
  /** 车门侧视轮廓 [z, 离地高度];高出肩线的部分自然没有。 */
  readonly doors: readonly Line[];
  /** 座椅和仪表台整体前后挪多少。 */
  readonly seat: number;
  /** 座椅中缝和护翼的撞色。 */
  readonly upholstery: readonly [number, number, number];
  readonly face: readonly Graphic[];
  readonly back: readonly Graphic[];
  /** 侧面的黑色件或进气口 [z, 离地高度]。 */
  readonly vents: readonly { readonly part: Part; readonly shape: Line; readonly round?: number; readonly recess: number }[];
  /** 机盖上的出风口 [|x|, z],左右镜像。 */
  readonly hood?: readonly { readonly shape: Line; readonly round?: number; readonly recess: number }[];
  /** 改装过的车从哪一款改来的。原厂车没有。 */
  readonly base?: CarStyle;
  /**
   * 装 Blender 建的空力套件(`gfx/carAero.ts`)。模型拿不到时退回 `splitter` 那一套。
   * `body` 是除尾翼以外的全部,`wing` 只要尾翼。
   */
  readonly aero?: 'all' | 'body' | 'wing';
  readonly wing: 'none' | 'gt' | 'deck' | 'roof' | 'rally';
  /** 前唇、侧裙这类赛道套件。`race` 再加翼片、拉杆和加深的侧裙。 */
  readonly splitter: boolean | 'race';
  /** 哪几块换成裸碳:1 机盖,2 再加车顶。 */
  readonly carbon?: 0 | 1 | 2;
  /** 大灯颜色、玻璃膜是第几档(`EXTRAS`)。没写就是原厂。 */
  readonly lamps?: number;
  readonly tint?: number;
  readonly exhaust: { readonly x: readonly number[]; readonly height: number; readonly radius: number; readonly burnt?: boolean };
  readonly wheel: {
    /** 辐条排布,造型在 `carWheels.ts`。 */
    readonly kind: 'twin' | 'ten' | 'five' | 'y' | 'fork' | 'mesh' | 'austin' | 'gravel';
    /** 轮圈和辐条侧面的漆色(线性)。 */
    readonly color: readonly [number, number, number];
    /** 辐条正面和外唇:车亮面轮毂比侧面亮,单色轮毂和 `color` 一样。 */
    readonly face: readonly [number, number, number];
    readonly caliper: readonly [number, number, number];
    /** 碳陶刹车盘:颜色深得多。 */
    readonly ceramic?: boolean;
    /** 中央锁止螺母,否则 5 颗螺栓。 */
    readonly centerLock?: boolean;
  };
}

const SILVER = [0.2, 0.205, 0.215] as const;
const BLACK = [0.03, 0.03, 0.033] as const;
const BRONZE = [0.17, 0.1, 0.045] as const;
const GUNMETAL = [0.07, 0.075, 0.085] as const;
const MACHINED = [0.45, 0.46, 0.48] as const;
const RED = [0.55, 0.02, 0.012] as const;
const BLUE = [0.015, 0.07, 0.42] as const;
const YELLOW = [0.8, 0.45, 0.01] as const;
const GRAPHITE = [0.09, 0.09, 0.095] as const;

const box = (x0: number, x1: number, y0: number, y1: number): Line => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** 圆灯:一个小方块外扩 `r`。 */
const disc = (x: number, y: number, r: number): Pick<Graphic, 'shape' | 'round'> => ({
  shape: [[x - 0.002, y - 0.002], [x + 0.002, y - 0.002], [x + 0.002, y + 0.002], [x - 0.002, y + 0.002]],
  round: r,
});

/** 正视图里的椭圆:灯躺在斜面上,正面看就比实际矮。 */
const ellipse = (x: number, y: number, rx: number, ry: number): Line =>
  Array.from({ length: 28 }, (_, i) => {
    const a = (i / 28) * Math.PI * 2;
    return [x + Math.cos(a) * rx, y + Math.sin(a) * ry];
  });

/** 中后置双座:Alpine A110(2017),高 1.252 m。机盖低、座舱靠前、溜背落到鸭尾。玩家开的这台。 */
const MID: CarStyle = {
  reference: { car: 'Alpine A110 (2017)', height: 1.252 },
  crown: [[-2.1, 0.93], [-1.75, 0.93], [-1.2, 0.95], [0.6, 0.9], [1.05, 0.86], [1.5, 0.755], [1.85, 0.64], [2.1, 0.54]],
  shoulder: [[-2.1, 0.9], [-1.8, 0.93], [-1.3, 0.955], [-0.8, 0.915], [-0.1, 0.87], [0.7, 0.855], [1.25, 0.835], [1.5, 0.8], [1.7, 0.74], [1.9, 0.655], [2.1, 0.56]],
  waist: 0.86,
  side: { bulge: 0.6, tuck: 0.075, crease: 0.5 },
  upright: [0.36, 0.66, 0.5],
  pods: [
    { x: 0.675, h: 0.655, r: 0.086, blend: 1.75 },
    { x: 0.475, h: 0.595, r: 0.056, blend: 1.5 },
  ],
  nose: [[0.12, 0.09], [0.17, 0.04], [0.22, 0.045], [0.36, 0.036], [0.41, 0.002], [0.46, 0.014], [0.52, 0.06], [0.6, 0.175], [0.7, 0.37], [0.8, 0.58]],
  lid: { front: 0.22, half: [0.28, 0.36, 0.5] },
  tail: [[0.2, 0.16], [0.34, 0.06], [0.48, 0.012], [0.545, 0], [0.585, 0.034], [0.73, 0.05], [0.76, 0.03], [0.84, 0.045], [0.93, 0.03], [1.0, 0.03]],
  roof: [[-1.72, 0.93], [-1.3, 1.055], [-0.85, 1.175], [-0.4, 1.24], [-0.05, 1.252], [0.25, 1.215], [0.62, 1.06], [1.02, 0.855]],
  cabin: [[-1.75, 0.46], [-1.2, 0.62], [-0.5, 0.745], [0.2, 0.765], [0.7, 0.73], [1.02, 0.66]],
  tumblehome: 0.5,
  bow: [0.2, 0.1],
  glass: { screen: 0.27, rear: [-0.72, -1.52], side: { front: [1.0, 0.4], rear: [-0.98, -0.62] }, pillars: [], top: 0.075 },
  blackRoof: true,
  doors: [[[0.72, 0.3], [0.78, 0.55], [0.7, 1.2], [-0.42, 1.2], [-0.46, 0.8], [-0.34, 0.42], [-0.2, 0.3]]],
  seat: 0,
  upholstery: [0.2, 0.075, 0.03],
  face: [
    { part: Part.Lamp, ...disc(0.675, 0.655, 0.082), recess: 0.09, detail: 0.018 },
    { part: Part.Lamp, ...disc(0.475, 0.595, 0.052), recess: 0.09, detail: 0.018 },
    { part: Part.Grille, shape: [[0, 0.2], [0.5, 0.2], [0.555, 0.29], [0.47, 0.36], [0, 0.375]], round: 0.015, recess: 0.09 },
    { part: Part.Grille, shape: [[0.645, 0.215], [0.765, 0.245], [0.785, 0.43], [0.7, 0.4]], round: 0.015, recess: 0.064 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.165) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0, 0.755], [0.62, 0.755], [0.8, 0.735], [0.82, 0.82], [0.6, 0.835], [0, 0.835]], round: 0.008, recess: 0.065, detail: 0.03 },
    { part: Part.Trim, shape: [[0, 0], [1, 0], [1, 0.36], [0.62, 0.36], [0.5, 0.47], [0, 0.47]] },
    { part: Part.Paint, shape: [[0, 0.577], [0.26, 0.577], [0.27, 0.717], [0, 0.717]], round: 0.01, recess: 0.042, detail: 0.025 },
    { part: Part.Grille, shape: [[0, 0.495], [0.4, 0.495], [0.46, 0.55], [0, 0.55]], round: 0.008, recess: 0.05 },
    { part: Part.Trim, shape: [[0, 0.435], [0.11, 0.435], [0.19, 0.39], [0.54, 0.39], [0.6, 0.2], [0, 0.2]], recess: 0.23, on: [Part.Paint, Part.Trim], detail: 0.03 },
  ],
  vents: [{ part: Part.Grille, shape: [[-0.52, 0.86], [-0.7, 0.86], [-0.8, 0.72], [-0.62, 0.6]], round: 0.01, recess: 0.07 }],
  hood: [
    { shape: [[0, 1.62], [0.27, 1.605], [0.33, 1.62], [0.3, 1.67], [0, 1.688]], round: 0.008, recess: 0.05 },
    { shape: [[0.2, 1.31], [0.44, 1.34], [0.41, 1.44], [0.25, 1.42]], round: 0.01, recess: 0.055 },
  ],
  aero: 'all',
  wing: 'none',
  splitter: true,
  exhaust: { x: [0], height: 0.37, radius: 0.055 },
  wheel: { kind: 'fork', color: BLACK, face: [0.045, 0.045, 0.05], caliper: BLUE },
};

/** 中置双座的赛道版:Porsche 718 Cayman GT4,高 1.269 m。黑顶、三个进气口、大尾翼。 */
const MID_TRACK: CarStyle = {
  reference: { car: 'Porsche 718 Cayman GT4', height: 1.269 },
  crown: [[-2.1, 0.9], [-1.8, 0.93], [-1.3, 0.96], [0.6, 0.91], [1.05, 0.87], [1.3, 0.83], [1.5, 0.765], [1.85, 0.645], [2.1, 0.57]],
  shoulder: [[-2.1, 0.88], [-1.8, 0.93], [-1.3, 0.965], [-0.8, 0.93], [-0.1, 0.885], [0.7, 0.87], [1.25, 0.86], [1.6, 0.79], [1.9, 0.67], [2.1, 0.58]],
  waist: 0.85,
  side: { bulge: 0.58, tuck: 0.09, crease: 0.4 },
  nose: [[0.12, 0.05], [0.16, 0.012], [0.21, 0.03], [0.37, 0.03], [0.42, 0.0], [0.47, 0.01], [0.53, 0.055], [0.6, 0.13], [0.7, 0.3], [0.85, 0.56]],
  lid: { front: 0.16, half: [0.3, 0.47, 0.55] },
  tail: [[0.2, 0.14], [0.34, 0.04], [0.46, 0.002], [0.49, 0], [0.53, 0.036], [0.68, 0.05], [0.71, 0.05], [0.8, 0.13], [0.9, 0.2], [1.0, 0.2]],
  roof: [[-1.78, 0.93], [-1.35, 1.06], [-0.9, 1.18], [-0.4, 1.255], [-0.05, 1.269], [0.3, 1.235], [0.7, 1.06], [1.08, 0.86]],
  cabin: [[-1.8, 0.5], [-1.2, 0.64], [-0.5, 0.74], [0.2, 0.755], [0.7, 0.72], [1.08, 0.64]],
  tumblehome: 0.5,
  bow: [0.22, 0.12],
  glass: { screen: 0.32, rear: [-0.8, -1.5], side: { front: [1.05, 0.42], rear: [-1.18, -0.86] }, pillars: [-0.52], top: 0.07 },
  blackRoof: true,
  doors: [[[0.74, 0.3], [0.8, 0.55], [0.74, 1.2], [-0.5, 1.2], [-0.52, 0.8], [-0.36, 0.4], [-0.24, 0.3]]],
  seat: 0.02,
  upholstery: [0.32, 0.012, 0.012],
  face: [
    { part: Part.Lamp, shape: [[0.56, 0.62], [0.68, 0.58], [0.79, 0.62], [0.83, 0.74], [0.77, 0.84], [0.66, 0.78]], round: 0.03, recess: 0.11, detail: 0.028 },
    { part: Part.Grille, shape: [[0, 0.17], [0.36, 0.17], [0.4, 0.36], [0, 0.38]], round: 0.015, recess: 0.096 },
    { part: Part.Grille, shape: [[0.48, 0.18], [0.76, 0.22], [0.8, 0.42], [0.5, 0.37]], round: 0.015, recess: 0.08 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.14) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0, 0.715], [0.66, 0.7], [0.83, 0.68], [0.83, 0.8], [0.62, 0.79], [0, 0.755]], round: 0.008, recess: 0.065, detail: 0.03 },
    { part: Part.Grille, shape: [[0.55, 0.42], [0.78, 0.44], [0.78, 0.52], [0.58, 0.5]], round: 0.01, recess: 0.03 },
    { part: Part.Trim, shape: [[0, 0], [1, 0], [1, 0.32], [0.6, 0.32], [0.48, 0.45], [0, 0.45]] },
    { part: Part.Paint, shape: [[0, 0.517], [0.26, 0.517], [0.27, 0.657], [0, 0.657]], round: 0.01, recess: 0.042, detail: 0.025 },
    { part: Part.Trim, shape: [[0, 0.395], [0.52, 0.395], [0.58, 0.2], [0, 0.2]], recess: 0.23, on: [Part.Paint, Part.Trim], detail: 0.03 },
  ],
  vents: [{ part: Part.Grille, shape: [[-0.6, 0.88], [-0.76, 0.86], [-0.84, 0.66], [-0.66, 0.6]], round: 0.012, recess: 0.08 }],
  wing: 'gt',
  splitter: true,
  exhaust: { x: [-0.075, 0.075], height: 0.333, radius: 0.052 },
  wheel: { kind: 'twin', color: BLACK, face: GRAPHITE, caliper: RED },
};

/** 前置长头双座:Toyota GR Supra(A90),高 1.292 m。座舱退到后轮前,车顶一条弧线落到短尾。 */
const GT: CarStyle = {
  reference: { car: 'Toyota GR Supra (A90)', height: 1.292 },
  crown: [[-2.1, 0.98], [-1.8, 0.99], [-1.3, 1.0], [0.3, 0.95], [0.75, 0.925], [1.3, 0.86], [1.75, 0.76], [2.1, 0.64]],
  shoulder: [[-2.1, 0.95], [-1.85, 0.99], [-1.35, 1.01], [-0.8, 0.95], [-0.2, 0.9], [0.7, 0.88], [1.25, 0.87], [1.65, 0.79], [1.95, 0.69], [2.1, 0.62]],
  waist: 0.84,
  side: { bulge: 0.62, tuck: 0.095, crease: 0.7 },
  nose: [[0.12, 0.05], [0.17, 0.014], [0.23, 0.034], [0.45, 0.034], [0.505, 0], [0.56, 0.008], [0.62, 0.045], [0.68, 0.12], [0.76, 0.28], [0.9, 0.55]],
  lid: { front: 0.16, half: [0.3, 0.45, 0.58] },
  tail: [[0.2, 0.18], [0.34, 0.07], [0.5, 0.008], [0.55, 0], [0.59, 0.036], [0.73, 0.052], [0.77, 0.034], [0.86, 0.05], [0.95, 0.0], [1.05, 0.0]],
  roof: [[-1.88, 0.985], [-1.5, 1.09], [-1.1, 1.2], [-0.65, 1.28], [-0.35, 1.292], [-0.05, 1.25], [0.35, 1.09], [0.74, 0.92]],
  cabin: [[-1.9, 0.44], [-1.4, 0.58], [-0.8, 0.72], [-0.2, 0.76], [0.4, 0.735], [0.74, 0.67]],
  tumblehome: 0.52,
  bow: [0.18, 0.1],
  glass: { screen: -0.02, rear: [-1.0, -1.72], side: { front: [0.72, 0.1], rear: [-1.3, -1.02] }, pillars: [-0.72], top: 0.075 },
  blackRoof: false,
  doors: [[[0.5, 0.3], [0.56, 0.6], [0.46, 1.25], [-0.72, 1.25], [-0.76, 0.85], [-0.58, 0.42], [-0.46, 0.3]]],
  seat: -0.3,
  upholstery: [0.3, 0.015, 0.015],
  face: [
    { part: Part.Lamp, shape: [[0.46, 0.63], [0.62, 0.6], [0.8, 0.63], [0.84, 0.74], [0.8, 0.77], [0.62, 0.71]], round: 0.016, recess: 0.11, detail: 0.028 },
    { part: Part.Grille, shape: [[0, 0.19], [0.36, 0.19], [0.44, 0.3], [0.3, 0.44], [0, 0.46]], round: 0.015, recess: 0.096 },
    { part: Part.Grille, shape: [[0.52, 0.22], [0.76, 0.24], [0.79, 0.46], [0.7, 0.48], [0.5, 0.32]], round: 0.014, recess: 0.08 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.16) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0.42, 0.8], [0.62, 0.76], [0.82, 0.76], [0.84, 0.85], [0.6, 0.86]], round: 0.01, recess: 0.065, detail: 0.03 },
    { part: Part.Trim, shape: [[0.68, 0.38], [0.8, 0.4], [0.8, 0.66], [0.72, 0.62]], round: 0.01, recess: 0.045, detail: 0.025 },
    { part: Part.Trim, shape: [[0, 0], [1, 0], [1, 0.3], [0.64, 0.33], [0.5, 0.43], [0, 0.43]] },
    { part: Part.Paint, shape: [[0, 0.587], [0.26, 0.587], [0.27, 0.727], [0, 0.727]], round: 0.01, recess: 0.042, detail: 0.025 },
    { part: Part.Trim, shape: [[0, 0.385], [0.36, 0.385], [0.42, 0.2], [0, 0.2]], recess: 0.23, on: [Part.Paint, Part.Trim], detail: 0.03 },
    { part: Part.Trim, shape: [[0.48, 0.255], [0.65, 0.255], [0.635, 0.37], [0.495, 0.37]], round: 0.012, recess: 0.09, on: [Part.Paint, Part.Trim], detail: 0.025 },
  ],
  vents: [{ part: Part.Grille, shape: [[0.86, 0.72], [0.62, 0.66], [0.64, 0.62], [0.88, 0.58]], round: 0.008, recess: 0.06 }],
  wing: 'none',
  splitter: false,
  exhaust: { x: [-0.56, 0.56], height: 0.31, radius: 0.052 },
  wheel: { kind: 'ten', color: GUNMETAL, face: MACHINED, caliper: RED },
};

/** 后置发动机溜背:Porsche 911(992),高 1.298 m。圆灯立在翼子板上,机盖陷在中间。 */
const CLASSIC: CarStyle = {
  reference: { car: 'Porsche 911 Carrera (992)', height: 1.298 },
  crown: [[-2.1, 0.88], [-1.9, 0.92], [-1.4, 0.97], [0.3, 0.95], [0.7, 0.925], [0.94, 0.9], [1.2, 0.855], [1.5, 0.785], [1.7, 0.715], [1.9, 0.62], [2.02, 0.55], [2.1, 0.49]],
  shoulder: [[-2.1, 0.85], [-1.8, 0.92], [-1.35, 0.955], [-0.8, 0.915], [-0.1, 0.88], [0.6, 0.885], [1.0, 0.905], [1.37, 0.877], [1.6, 0.82], [1.83, 0.735], [2.0, 0.635], [2.1, 0.55]],
  waist: 0.84,
  side: { bulge: 0.6, tuck: 0.1, crease: 0.35 },
  upright: [0.5, 0.8],
  pods: [{ x: 0.65, h: 0.65, r: 0.12, tall: 0.098, blend: 2 }],
  lid: { front: 0.1, half: [0.22, 0.4, 0.5] },
  nose: [[0.12, 0.06], [0.165, 0.015], [0.22, 0.02], [0.34, 0.006], [0.42, 0], [0.48, 0.014], [0.54, 0.05], [0.6, 0.13], [0.66, 0.24], [0.72, 0.36], [0.8, 0.53], [0.9, 0.75]],
  tail: [[0.2, 0.14], [0.34, 0.04], [0.45, 0.002], [0.48, 0], [0.52, 0.034], [0.66, 0.05], [0.69, 0.04], [0.76, 0.1], [0.84, 0.19], [0.92, 0.3]],
  roof: [[-1.76, 0.94], [-1.49, 1.01], [-1.21, 1.11], [-0.94, 1.19], [-0.6, 1.262], [-0.15, 1.298], [0.14, 1.265], [0.4, 1.125], [0.74, 0.905]],
  cabin: [[-1.76, 0.54], [-1.4, 0.63], [-0.9, 0.715], [-0.2, 0.755], [0.4, 0.735], [0.74, 0.67]],
  tumblehome: 0.48,
  bow: [0.2, 0.12],
  glass: { screen: 0.12, rear: [-0.86, -1.5], side: { front: [0.7, 0.2], rear: [-1.34, -0.94] }, pillars: [-0.5], top: 0.07 },
  blackRoof: false,
  doors: [[[0.72, 0.28], [0.79, 0.55], [0.74, 1.25], [-0.48, 1.25], [-0.53, 0.85], [-0.36, 0.44], [-0.2, 0.28]]],
  seat: -0.1,
  upholstery: [0.3, 0.27, 0.23],
  face: [
    { part: Part.Lamp, shape: ellipse(0.65, 0.65, 0.115, 0.093), recess: 0.1, detail: 0.02 },
    { part: Part.Grille, shape: [[0, 0.2], [0.34, 0.2], [0.38, 0.29], [0, 0.3]], round: 0.016, recess: 0.08 },
    { part: Part.Grille, shape: [[0.5, 0.2], [0.72, 0.215], [0.76, 0.33], [0.53, 0.31]], round: 0.018, recess: 0.08 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.16) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0, 0.715], [0.6, 0.71], [0.82, 0.69], [0.84, 0.76], [0.62, 0.765], [0, 0.76]], round: 0.004, recess: 0.065, detail: 0.03 },
    { part: Part.Grille, shape: [[0, 0.785], [0.5, 0.785], [0.46, 0.84], [0, 0.84]], round: 0.006, recess: 0.02 },
    { part: Part.Trim, shape: [[0, 0], [1, 0], [1, 0.3], [0.7, 0.32], [0.6, 0.42], [0, 0.42]] },
    { part: Part.Paint, shape: [[0, 0.507], [0.26, 0.507], [0.27, 0.647], [0, 0.647]], round: 0.01, recess: 0.042, detail: 0.025 },
    { part: Part.Trim, shape: [[0, 0.365], [0.28, 0.365], [0.34, 0.2], [0, 0.2]], recess: 0.23, on: [Part.Paint, Part.Trim], detail: 0.03 },
    { part: Part.Trim, shape: [[0.37, 0.255], [0.56, 0.255], [0.54, 0.385], [0.39, 0.385]], round: 0.012, recess: 0.09, on: [Part.Paint, Part.Trim], detail: 0.025 },
  ],
  vents: [],
  wing: 'none',
  splitter: false,
  exhaust: { x: [-0.46, 0.46], height: 0.32, radius: 0.055 },
  wheel: { kind: 'five', color: SILVER, face: MACHINED, caliper: GRAPHITE, centerLock: true },
};

/** 低趴楔形超跑:Lamborghini Huracán,高 1.165 m。机盖和风挡几乎一条直线。 */
const WEDGE: CarStyle = {
  reference: { car: 'Lamborghini Huracán', height: 1.165 },
  crown: [[-2.1, 0.92], [-1.8, 0.93], [-1.2, 0.93], [0.6, 0.85], [1.2, 0.8], [1.44, 0.735], [1.65, 0.655], [1.9, 0.55], [2.1, 0.47]],
  shoulder: [[-2.1, 0.88], [-1.85, 0.93], [-1.3, 0.95], [-0.8, 0.9], [-0.2, 0.82], [0.6, 0.79], [1.2, 0.795], [1.5, 0.75], [1.75, 0.655], [1.95, 0.55], [2.1, 0.48]],
  waist: 0.83,
  side: { bulge: 0.55, tuck: 0.1, crease: 0.7 },
  nose: [[0.1, 0.08], [0.15, 0.012], [0.2, 0.026], [0.34, 0.026], [0.395, 0], [0.43, 0.03], [0.5, 0.14], [0.58, 0.3], [0.7, 0.5]],
  lid: { front: 0.16, half: [0.2, 0.44, 0.56] },
  tail: [[0.2, 0.22], [0.34, 0.07], [0.45, 0.004], [0.475, 0], [0.51, 0.04], [0.63, 0.045], [0.68, 0.036], [0.8, 0.05], [0.9, 0.0], [1.0, 0.0]],
  roof: [[-1.8, 0.94], [-1.3, 1.02], [-0.8, 1.1], [-0.35, 1.155], [-0.05, 1.165], [0.25, 1.12], [0.7, 0.95], [1.2, 0.765]],
  cabin: [[-1.85, 0.4], [-1.2, 0.54], [-0.5, 0.7], [0.1, 0.745], [0.7, 0.7], [1.2, 0.56]],
  tumblehome: 0.62,
  bow: [0.24, 0.08],
  glass: { screen: 0.26, rear: [-0.75, -1.3], side: { front: [1.12, 0.36], rear: [-0.86, -0.5] }, pillars: [], top: 0.065 },
  blackRoof: true,
  doors: [[[0.74, 0.28], [0.78, 0.55], [0.7, 1.15], [-0.4, 1.15], [-0.48, 0.75], [-0.3, 0.36], [-0.2, 0.28]]],
  seat: 0.14,
  upholstery: [0.22, 0.3, 0.02],
  face: [
    { part: Part.Lamp, shape: [[0.5, 0.5], [0.7, 0.475], [0.82, 0.535], [0.86, 0.675], [0.73, 0.61], [0.54, 0.548]], round: 0.01, recess: 0.11, detail: 0.028 },
    { part: Part.Grille, shape: [[0.24, 0.17], [0.62, 0.15], [0.8, 0.22], [0.8, 0.36], [0.5, 0.33], [0.34, 0.36]], round: 0.012, recess: 0.128 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.135) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0.42, 0.7], [0.8, 0.68], [0.84, 0.78], [0.44, 0.78]], round: 0.008, recess: 0.065, detail: 0.03 },
    { part: Part.Grille, shape: [[0, 0.49], [0.66, 0.49], [0.76, 0.62], [0, 0.635]], round: 0.012, recess: 0.06 },
    { part: Part.Trim, shape: [[0, 0], [1, 0], [1, 0.34], [0.72, 0.36], [0.6, 0.45], [0, 0.45]] },
    { part: Part.Paint, shape: [[0, 0.654], [0.25, 0.654], [0.26, 0.794], [0, 0.794]], round: 0.01, recess: 0.042, detail: 0.025 },
    { part: Part.Trim, shape: [[0, 0.34], [0.56, 0.34], [0.62, 0.2], [0, 0.2]], recess: 0.23, on: [Part.Paint, Part.Trim], detail: 0.03 },
    { part: Part.Trim, shape: [[0.18, 0.355], [0.43, 0.355], [0.42, 0.46], [0.19, 0.46]], round: 0.012, recess: 0.09, on: [Part.Paint, Part.Trim], detail: 0.025 },
  ],
  vents: [
    { part: Part.Grille, shape: [[-0.52, 0.8], [-0.86, 0.86], [-0.84, 0.62], [-0.62, 0.5]], round: 0.01, recess: 0.1 },
  ],
  wing: 'none',
  splitter: true,
  exhaust: { x: [-0.36, -0.25, 0.25, 0.36], height: 0.405, radius: 0.044 },
  wheel: { kind: 'y', color: BRONZE, face: BRONZE, caliper: YELLOW },
};

/** 掀背:Volkswagen Golf GTI(Mk7),高 1.442 m。车头高、车顶平,车尾几乎直着落下来。 */
const HATCH: CarStyle = {
  reference: { car: 'Volkswagen Golf GTI (Mk7)', height: 1.442 },
  crown: [[-2.1, 0.98], [-1.8, 1.0], [-1.2, 1.0], [0.5, 1.0], [1.0, 0.985], [1.4, 0.92], [1.8, 0.81], [2.1, 0.69]],
  shoulder: [[-2.1, 0.96], [-1.8, 0.985], [-1.2, 0.985], [-0.4, 0.96], [0.6, 0.945], [1.2, 0.925], [1.6, 0.85], [1.9, 0.745], [2.1, 0.66]],
  waist: 0.89,
  side: { bulge: 0.64, tuck: 0.075, crease: 0.7 },
  nose: [[0.14, 0.06], [0.2, 0.014], [0.26, 0.032], [0.43, 0.03], [0.485, 0], [0.56, 0.014], [0.62, 0.055], [0.74, 0.115], [0.8, 0.21], [0.9, 0.47], [1.0, 0.7]],
  lid: { front: 0.12, half: [0.44, 0.58, 0.66] },
  upright: [0.5, 0.86, 0.5],
  tail: [[0.2, 0.1], [0.34, 0.02], [0.53, 0.002], [0.57, 0], [0.61, 0.042], [0.74, 0.05], [0.78, 0.045], [0.9, 0.06], [0.95, 0.09], [1.05, 0.13]],
  roof: [[-1.88, 0.99], [-1.8, 1.16], [-1.7, 1.32], [-1.6, 1.385], [-1.2, 1.42], [-0.5, 1.442], [-0.05, 1.425], [0.25, 1.36], [0.62, 1.19], [1.02, 0.98]],
  cabin: [[-1.88, 0.68], [-1.55, 0.735], [-0.8, 0.79], [0.1, 0.795], [0.65, 0.76], [1.02, 0.69]],
  tumblehome: 0.36,
  bow: [0.16, 0.06],
  glass: { screen: 0.27, rear: [-1.65, -1.85], side: { front: [0.98, 0.3], rear: [-1.36, -1.2] }, pillars: [-0.42, -1.04], top: 0.085 },
  blackRoof: true,
  doors: [
    [[0.74, 0.32], [0.78, 0.6], [0.72, 1.4], [-0.41, 1.4], [-0.41, 0.32]],
    [[-0.425, 0.32], [-0.425, 1.4], [-1.24, 1.4], [-1.2, 0.86], [-0.88, 0.6], [-0.84, 0.32]],
  ],
  seat: 0.05,
  upholstery: [0.28, 0.02, 0.025],
  face: [
    { part: Part.Trim, shape: [[0, 0.655], [0.52, 0.655], [0.52, 0.735], [0, 0.735]], round: 0.004 },
    { part: Part.Lamp, shape: [[0.5, 0.65], [0.72, 0.655], [0.82, 0.69], [0.82, 0.8], [0.7, 0.775], [0.5, 0.74]], round: 0.01, recess: 0.11, detail: 0.028 },
    { part: Part.Grille, shape: [[0, 0.24], [0.46, 0.24], [0.54, 0.42], [0, 0.42]], round: 0.014, recess: 0.08 },
    { part: Part.Grille, shape: [[0.62, 0.26], [0.78, 0.28], [0.8, 0.46], [0.66, 0.42]], round: 0.012, recess: 0.03 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.19) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0.46, 0.77], [0.82, 0.75], [0.84, 0.92], [0.5, 0.91]], round: 0.012, recess: 0.065, detail: 0.03 },
    { part: Part.Trim, shape: [[0, 0], [1, 0], [1, 0.24], [0.76, 0.26], [0.66, 0.37], [0, 0.37]] },
    { part: Part.Paint, shape: [[0, 0.622], [0.26, 0.622], [0.27, 0.762], [0, 0.762]], round: 0.01, recess: 0.042, detail: 0.025 },
    { part: Part.Trim, shape: [[0, 0.375], [0.4, 0.375], [0.46, 0.2], [0, 0.2]], recess: 0.23, on: [Part.Paint, Part.Trim], detail: 0.03 },
    { part: Part.Trim, shape: [[0.5, 0.245], [0.66, 0.245], [0.65, 0.355], [0.51, 0.355]], round: 0.012, recess: 0.09, on: [Part.Paint, Part.Trim], detail: 0.025 },
  ],
  vents: [],
  wing: 'roof',
  splitter: false,
  exhaust: { x: [-0.58, 0.58], height: 0.3, radius: 0.045 },
  wheel: { kind: 'austin', color: GUNMETAL, face: MACHINED, caliper: RED },
};

/**
 * 拉力车:宽体小两厢,高 1.36 m(不含离地加高)。短机盖、座舱靠前、方轮眉、车顶进气斗和双层大尾翼。
 * 只在拉力赛段上开,不进车库(车库里的车共用一套公路赛的性能)。
 * 比例照几台 WRC / S2000 赛车的照片,不照哪一家的脸。
 */
export const RALLY: CarStyle = {
  reference: { car: 'WRC 小两厢(几台照片综合)', height: 1.39 },
  crown: [[-2.1, 0.99], [-1.8, 1.01], [-1.2, 1.01], [0.5, 1.0], [0.95, 0.985], [1.4, 0.93], [1.8, 0.835], [2.1, 0.72]],
  shoulder: [[-2.1, 0.965], [-1.8, 0.99], [-1.2, 0.99], [-0.4, 0.955], [0.6, 0.94], [1.2, 0.93], [1.6, 0.865], [1.9, 0.775], [2.1, 0.69]],
  waist: 0.86,
  side: { bulge: 0.66, tuck: 0.085, crease: 0.9 },
  nose: [[0.14, 0.05], [0.2, 0], [0.27, 0.01], [0.45, 0.02], [0.52, 0.006], [0.6, 0.03], [0.7, 0.085], [0.8, 0.18], [0.88, 0.35], [0.95, 0.56]],
  lid: { front: 0.14, half: [0.42, 0.55, 0.64] },
  upright: [0.5, 0.86, 0.5],
  tail: [[0.2, 0.12], [0.32, 0.03], [0.52, 0], [0.6, 0.012], [0.66, 0.05], [0.78, 0.06], [0.95, 0.085], [1.05, 0.12]],
  roof: [[-1.84, 0.995], [-1.74, 1.16], [-1.64, 1.3], [-1.52, 1.35], [-1.1, 1.378], [-0.4, 1.39], [0.05, 1.37], [0.32, 1.305], [0.68, 1.145], [1.06, 0.975]],
  cabin: [[-1.84, 0.66], [-1.5, 0.71], [-0.8, 0.765], [0.1, 0.775], [0.65, 0.745], [1.06, 0.68]],
  tumblehome: 0.4,
  bow: [0.17, 0.07],
  glass: { screen: 0.34, rear: [-1.58, -1.8], side: { front: [1.02, 0.36], rear: [-1.42, -1.2] }, pillars: [-0.36], top: 0.085 },
  blackRoof: false,
  doors: [[[0.78, 0.32], [0.8, 0.6], [0.74, 1.35], [-0.38, 1.35], [-0.38, 0.32]]],
  seat: -0.02,
  upholstery: [0.03, 0.03, 0.035],
  face: [
    { part: Part.Grille, shape: [[0, 0.63], [0.44, 0.64], [0.47, 0.715], [0, 0.705]], round: 0.01, recess: 0.06 },
    { part: Part.Lamp, shape: [[0.49, 0.665], [0.66, 0.672], [0.81, 0.72], [0.82, 0.86], [0.72, 0.835], [0.52, 0.755]], round: 0.012, recess: 0.09, detail: 0.028 },
    { part: Part.Grille, shape: [[0, 0.25], [0.5, 0.25], [0.6, 0.33], [0.5, 0.53], [0, 0.53]], round: 0.02, recess: 0.09 },
    { part: Part.Grille, shape: [[0.67, 0.3], [0.79, 0.32], [0.8, 0.52], [0.65, 0.54]], round: 0.014, recess: 0.04 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.215) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0.62, 0.79], [0.83, 0.77], [0.84, 1.0], [0.7, 1.02], [0.64, 0.9]], round: 0.012, recess: 0.06, detail: 0.03 },
    { part: Part.Trim, shape: [[0, 0], [1, 0], [1, 0.25], [0.74, 0.27], [0.6, 0.37], [0, 0.37]] },
    { part: Part.Paint, shape: [[0, 0.63], [0.27, 0.63], [0.28, 0.77], [0, 0.77]], round: 0.01, recess: 0.03, detail: 0.025 },
    { part: Part.Trim, shape: [[0.64, 0.42], [0.8, 0.44], [0.8, 0.54], [0.66, 0.53]], round: 0.012, recess: 0.04, detail: 0.025 },
  ],
  vents: [],
  hood: [
    { shape: [[0.14, 1.28], [0.4, 1.3], [0.38, 1.42], [0.18, 1.41]], round: 0.01, recess: 0.05 },
    { shape: [[0.16, 1.02], [0.36, 1.03], [0.35, 1.1], [0.18, 1.095]], round: 0.01, recess: 0.04 },
  ],
  wing: 'rally',
  splitter: false,
  exhaust: { x: [0.42], height: 0.31, radius: 0.055, burnt: true },
  wheel: { kind: 'gravel', color: [0.6, 0.6, 0.58], face: [0.62, 0.62, 0.6], caliper: GRAPHITE },
};

/** 三厢房车赛车:BMW M3(E30),高 1.37 m。方头方尾,三段分明,四只圆灯,尾箱上一片翼。 */
const SALOON: CarStyle = {
  reference: { car: 'BMW M3 (E30)', height: 1.37 },
  crown: [[-2.1, 0.955], [-1.8, 0.985], [-1.3, 0.985], [0.4, 0.95], [0.85, 0.935], [1.4, 0.89], [1.85, 0.835], [2.1, 0.8]],
  shoulder: [[-2.1, 0.935], [-1.8, 0.955], [-1.2, 0.95], [-0.4, 0.925], [0.6, 0.905], [1.3, 0.875], [1.8, 0.82], [2.1, 0.78]],
  waist: 0.872,
  side: { bulge: 0.66, tuck: 0.05, crease: 0.6 },
  nose: [[0.14, 0.03], [0.24, 0], [0.43, 0], [0.47, 0.012], [0.52, 0.045], [0.62, 0.07], [0.76, 0.09], [0.84, 0.14], [0.95, 0.4]],
  lid: { front: 0.1, half: [0.6, 0.66, 0.67] },
  tail: [[0.2, 0.05], [0.3, 0], [0.48, 0], [0.56, 0.05], [0.76, 0.06], [0.92, 0.07], [1.0, 0.09]],
  roof: [[-1.58, 0.975], [-1.34, 1.12], [-1.06, 1.3], [-0.86, 1.35], [-0.4, 1.37], [0.02, 1.355], [0.2, 1.295], [0.5, 1.115], [0.82, 0.935]],
  cabin: [[-1.6, 0.7], [-1.1, 0.755], [-0.3, 0.775], [0.4, 0.76], [0.82, 0.715]],
  tumblehome: 0.3,
  bow: [0.09, 0.05],
  glass: { screen: 0.16, rear: [-1.1, -1.5], side: { front: [0.78, 0.2], rear: [-1.34, -1.08] }, pillars: [-0.46], top: 0.07 },
  blackRoof: false,
  doors: [[[0.62, 0.3], [0.62, 1.3], [-0.45, 1.3], [-0.45, 0.3]]],
  seat: -0.12,
  upholstery: [0.24, 0.13, 0.05],
  face: [
    { part: Part.Trim, shape: [[0, 0.59], [0.74, 0.59], [0.74, 0.77], [0, 0.77]], round: 0.008 },
    { part: Part.Lamp, ...disc(0.64, 0.68, 0.072), on: [Part.Trim], recess: 0.065, detail: 0.014 },
    { part: Part.Lamp, ...disc(0.465, 0.68, 0.066), on: [Part.Trim], recess: 0.065, detail: 0.014 },
    { part: Part.Grille, shape: [[0, 0.61], [0.36, 0.61], [0.36, 0.75], [0, 0.75]], on: [Part.Trim], recess: 0.03 },
    // 原车中间那对双格栅是注册商标,游戏要上架,不能照着做:换成一根横贯的镀铬条。
    { part: Part.Reflector, shape: [[0, 0.676], [0.35, 0.676], [0.35, 0.686], [0, 0.686]], on: [Part.Grille, Part.Trim], detail: 0.012 },
    { part: Part.Grille, shape: [[0, 0.22], [0.5, 0.22], [0.54, 0.36], [0, 0.36]], round: 0.01, recess: 0.08 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.16) },
  ],
  back: [
    { part: Part.TailHousing, shape: [[0.36, 0.64], [0.8, 0.64], [0.8, 0.8], [0.36, 0.8]], round: 0.006, recess: 0.065, detail: 0.03 },
    { part: Part.Trim, shape: box(-1, 1, 0, 0.27) },
    { part: Part.Paint, shape: [[0, 0.642], [0.27, 0.642], [0.28, 0.782], [0, 0.782]], round: 0.01, recess: 0.042, detail: 0.025 },
    { part: Part.Trim, shape: [[0, 0.355], [0.32, 0.355], [0.38, 0.2], [0, 0.2]], recess: 0.23, on: [Part.Paint, Part.Trim], detail: 0.03 },
  ],
  vents: [],
  wing: 'deck',
  splitter: true,
  exhaust: { x: [0.45, 0.54], height: 0.265, radius: 0.038 },
  wheel: { kind: 'mesh', color: SILVER, face: MACHINED, caliper: GRAPHITE },
};

/** 玩家的车。幽灵和玩家同一种。 */
export const PLAYER_STYLE = MID;

/**
 * 对手的车型,按发车名次从头排起。玩家排在最后,眼前几台要先看见差别,
 * 所以轮廓差得最远的排在队尾。
 */
const RIVAL_STYLES: readonly CarStyle[] = [WEDGE, GT, MID_TRACK, CLASSIC, SALOON, GT, HATCH];

/** 玩家挑了对手的车型,对手就换成空出来的那台。 */
export function rivalStyle(index: number, player: CarStyle = MID): CarStyle {
  const style = RIVAL_STYLES[index % RIVAL_STYLES.length] ?? MID;
  return style === baseOf(player) ? MID : style;
}

export interface CabinShift {
  readonly y: number;
  readonly z: number;
  /** 左右收窄几成:座舱比 `MID` 窄的车,门板会戳出车身。 */
  readonly width: number;
}

/**
 * 精细座舱是照 `MID` 做的,坐进别的车要挪多少(米):前后跟座椅走,高低取车顶和风挡根部两处
 * 高度差的平均 —— 只跟车顶,仪表台会陷进机舱;只跟风挡根部,头会顶到车顶。往前不能越过车顶前沿,
 * 不然遮阳板和顶灯会伸到风挡外面。
 */
export function cabinShift(style: CarStyle): CabinShift {
  const cowl = ({ roof }: CarStyle): number => roof[roof.length - 1]?.[1] ?? 0;
  const beam = ({ cabin }: CarStyle): number => Math.max(...cabin.map(([, x]) => x));
  return { width: Math.min(1, (beam(style) / beam(MID)) ** 2), y: (style.reference.height - MID.reference.height + cowl(style) - cowl(MID)) / 2, z: Math.min(style.seat, style.glass.screen - MID.glass.screen + 0.03) };
}

export const ALL_STYLES: Readonly<Record<string, CarStyle>> & Readonly<Record<CarId, CarStyle>> = { MID, MID_TRACK, GT, CLASSIC, WEDGE, HATCH, SALOON };

/** 选的是哪一款车,不管改没改过。按车型查表的地方用它。 */
export const baseOf = (style: CarStyle): CarStyle => style.base ?? style;

const WINGS = [null, 'none', 'deck', 'gt'] as const;
const RIMS = [null, 'twin', 'ten', 'five', 'y', 'fork', 'mesh', 'austin'] as const;
const WHITE = [0.62, 0.62, 0.6] as const;
const GOLD = [0.42, 0.26, 0.07] as const;
/** 轮圈漆色和辐条正面的颜色。车亮面只有银色和枪灰有,别的都是整只一个色。 */
const FINISHES: readonly (readonly [CarStyle['wheel']['color'], CarStyle['wheel']['face']] | null)[] = [
  null,
  [SILVER, MACHINED],
  [GUNMETAL, GUNMETAL],
  [BLACK, [0.045, 0.045, 0.05]],
  [BRONZE, BRONZE],
  [GOLD, GOLD],
  [WHITE, WHITE],
  [RED, RED],
];
/** 车库里轮毂色块的颜色(线性),和上面同序。 */
export const FINISH_SWATCHES = FINISHES.map((f) => f?.[0] ?? null);

const built = new Map<string, CarStyle>();

/** 玩家这台车画成什么样。没改过外观就是原来那一份,各处按它存的母版照样能用。 */
export function styleOf({ car, build }: Pick<CarChoice, 'car' | 'build'>): CarStyle {
  const base = ALL_STYLES[car];
  const looks = buildKey(build, ['wing', 'front', 'rims', 'finish', 'exhaust', 'brakes', 'weight', 'lamps', 'tint']);
  if (looks === '') return base;
  const key = `${car}/${looks}`;
  let style = built.get(key);
  if (style === undefined) {
    const wing = WINGS[build.wing] ?? null;
    const kind = RIMS[build.rims] ?? null;
    const finish = FINISHES[build.finish] ?? null;
    // 套件里没换掉的那一半留着。
    const [body, tail] = [build.front === 0, wing === null];
    const { aero, ...plain } = base;
    const next: CarStyle = {
      ...plain,
      base,
      ...(aero === undefined || !(body || tail) ? {} : { aero: body && tail ? 'all' : body ? 'body' : 'wing' }),
      wing: wing ?? base.wing,
      splitter: build.front === 0 ? base.splitter : build.front === 2 ? 'race' : true,
      carbon: build.weight as 0 | 1 | 2,
      lamps: build.lamps,
      tint: build.tint,
      exhaust: { ...base.exhaust, radius: base.exhaust.radius * (1 + build.exhaust * 0.13), burnt: build.exhaust === 2 },
      wheel: {
        ...base.wheel,
        ...(kind === null ? {} : { kind, centerLock: false }),
        ...(finish === null ? {} : { color: finish[0], face: finish[1] }),
        ...(build.brakes === 0 ? {} : build.brakes === 1 ? { caliper: RED } : { caliper: YELLOW, ceramic: true }),
      },
    };
    built.set(key, next);
    style = next;
  }
  return style;
}
