import { CAR } from '../game/tuning';

/*
 * 车型表。一台车 = 一组特征线 + 灯、尾翼、轮毂的选择,`carBody.ts` 照着放样。
 *
 * 只有造型不同:轴距、轮距、车长、俯视轮廓都和物理共用一套(撞墙判定读的是
 * `CAR.wallOutline`),所以 `width` 只有中段的收腰能改,两头和轮拱处不能动。
 * 每一种只借一类车的比例,不复制任何具体车型的造型特征或标识。
 */

type Line = readonly (readonly [number, number])[];

export const FRONT = CAR.bodyLength / 2;
export const REAR = -CAR.bodyLength / 2;
export const HALF_BASE = CAR.wheelBase / 2;

export interface CarStyle {
  /** 中线高度:机盖 → 风挡根部 → 尾盖。 */
  readonly crown: Line;
  /** 翼子板顶高度。 */
  readonly shoulder: Line;
  readonly width: Line;
  /** 车顶线,不含两端 —— 两端落在 `crown` 上。 */
  readonly roof: Line;
  readonly cabin: {
    readonly front: number;
    readonly rear: number;
    /** 座舱半宽 = 两端 + 中段加宽。溜背收成水滴,掀背和三厢几乎是方的。 */
    readonly endWidth: number;
    readonly bulge: number;
    /** 车顶比腰线窄多少。 */
    readonly tumblehome: number;
  };
  readonly glass: {
    /** 风挡下沿到上沿:z 大于它的是风挡。 */
    readonly screen: number;
    /** 侧窗前后沿。 */
    readonly side: readonly [number, number];
    /** 后窗前后沿。 */
    readonly rear: readonly [number, number];
    /** B 柱位置;没有就是一整块侧窗。 */
    readonly pillar?: number;
  };
  readonly blackRoof: boolean;
  /** 车门前后缝。 */
  readonly door: readonly [number, number];
  /** 座椅和仪表台整体前后挪多少。 */
  readonly seat: number;
  /**
   * 前脸。`cap` 是车头端面的底色;`mouths` 是上面开的格栅口,每个
   * [半宽, 下沿, 上沿],都是占端面轮廓的比例。`corner` 是车头两侧黑色进气口的
   * 上沿(截面序号)。
   */
  readonly nose: {
    readonly cap: 'trim' | 'paint';
    readonly mouths: readonly (readonly [number, number, number])[];
    readonly corner: number;
  };
  /** 侧面进气口:后轮前(中后置)/ 前轮后(前置,出风)/ 没有。 */
  readonly intake: 'rear' | 'front' | 'none';
  readonly headlight:
    | {
        readonly kind: 'strip';
        /** 灯组后沿到车头的距离、灯组长度。 */
        readonly back: number;
        readonly length: number;
        /** 截面序号:后沿处的中线、到前沿升多少、半高。 */
        readonly h: number;
        readonly rise: number;
        readonly half: number;
      }
    | { readonly kind: 'round'; readonly back: number; readonly h: number; readonly radius: number };
  readonly tail: 'bar' | 'slim' | 'round' | 'blocks';
  readonly wing: 'none' | 'duck' | 'gt' | 'roof';
  /** 排气尾管的横向位置。 */
  readonly exhaust: readonly number[];
  readonly wheel: {
    readonly spokes: number;
    /** 一组两根细辐条。 */
    readonly twin: boolean;
    /** 辐条根部、梢部半宽。 */
    readonly width: readonly [number, number];
    readonly color: readonly [number, number, number];
  };
}

const SILVER = [0.2, 0.205, 0.215] as const;
const BLACK = [0.03, 0.03, 0.033] as const;
const BRONZE = [0.17, 0.1, 0.045] as const;

/** 半宽:轮拱处最宽(和轮胎外沿齐平),头尾收圆;`waist` 是门槛处的收腰。 */
const widthWith = (waist: number): Line => [
  [REAR, 0.82],
  [REAR + 0.14, 0.92],
  [-HALF_BASE, CAR.bodyWidth / 2 + 0.03],
  [-0.55, waist + 0.01],
  [0.2, waist],
  [HALF_BASE, CAR.bodyWidth / 2 + 0.02],
  [FRONT - 0.3, 0.8],
  [FRONT, 0.55],
];

/** 中置双座跑车:机盖压得很低,座舱靠前,门后有进气口。玩家开的这台。 */
const MID: CarStyle = {
  crown: [
    [REAR, 0.36],
    [REAR + 0.1, 0.41],
    [REAR + 0.45, 0.43],
    [-1.3, 0.43],
    [0.85, 0.33],
    [1.5, 0.23],
    [FRONT - 0.2, 0.12],
    [FRONT, 0.0],
  ],
  // 前后轮上方各鼓一个包 —— 跑车的「肩」。
  shoulder: [
    [REAR, 0.36],
    [REAR + 0.12, 0.43],
    [-HALF_BASE - 0.1, 0.48],
    [-HALF_BASE + 0.45, 0.46],
    [0.1, 0.37],
    [HALF_BASE - 0.15, 0.39],
    [HALF_BASE + 0.35, 0.29],
    [FRONT - 0.15, 0.14],
    [FRONT, 0.02],
  ],
  width: widthWith(0.84),
  // 车高约 1.2 m(地面以上),最高点在轴距中点稍后。
  roof: [
    [-1.15, 0.65],
    [-0.65, 0.78],
    [-0.15, 0.81],
    [0.25, 0.75],
  ],
  cabin: { front: 0.95, rear: -1.55, endWidth: 0.42, bulge: 0.3, tumblehome: 0.17 },
  glass: { screen: 0.28, side: [0.2, -1.0], rear: [-0.95, -1.42] },
  blackRoof: false,
  door: [HALF_BASE - 0.42, -0.42],
  seat: 0,
  nose: { cap: 'trim', mouths: [[0.94, 0.03, 0.62]], corner: 19 },
  intake: 'rear',
  headlight: { kind: 'strip', back: 0.5, length: 0.44, h: 23, rise: 4, half: 0.95 },
  tail: 'bar',
  wing: 'none',
  exhaust: [-0.08, 0.08],
  wheel: { spokes: 5, twin: false, width: [0.03, 0.045], color: SILVER },
};

/** 中置跑车的赛道版:黑顶、大尾翼、黑轮毂。 */
const MID_TRACK: CarStyle = {
  ...MID,
  blackRoof: true,
  wing: 'gt',
  tail: 'slim',
  wheel: { spokes: 5, twin: true, width: [0.014, 0.018], color: BLACK },
};

/** 前置发动机 GT:长机盖,座舱整个退到后轮前,溜背一直收到车尾。 */
const GT: CarStyle = {
  crown: [
    [REAR, 0.37],
    [REAR + 0.1, 0.43],
    [REAR + 0.4, 0.46],
    [-1.2, 0.46],
    [0.45, 0.45],
    [1.3, 0.4],
    [FRONT - 0.25, 0.28],
    [FRONT, 0.1],
  ],
  shoulder: [
    [REAR, 0.37],
    [REAR + 0.12, 0.45],
    [-HALF_BASE - 0.1, 0.52],
    [-HALF_BASE + 0.45, 0.49],
    [0.0, 0.42],
    [HALF_BASE - 0.15, 0.45],
    [HALF_BASE + 0.35, 0.38],
    [FRONT - 0.15, 0.24],
    [FRONT, 0.09],
  ],
  width: widthWith(0.83),
  roof: [
    [-1.55, 0.66],
    [-1.1, 0.79],
    [-0.6, 0.86],
    [-0.2, 0.83],
    [0.1, 0.72],
  ],
  cabin: { front: 0.52, rear: -1.98, endWidth: 0.44, bulge: 0.29, tumblehome: 0.17 },
  glass: { screen: 0.0, side: [-0.08, -1.35], rear: [-1.22, -1.82] },
  blackRoof: false,
  door: [HALF_BASE - 0.62, -0.62],
  seat: -0.3,
  nose: { cap: 'paint', mouths: [[0.7, 0.1, 0.8]], corner: 15 },
  intake: 'front',
  headlight: { kind: 'strip', back: 0.46, length: 0.36, h: 22.2, rise: 1.2, half: 1.3 },
  tail: 'slim',
  wing: 'duck',
  exhaust: [-0.5, -0.4, 0.4, 0.5],
  wheel: { spokes: 10, twin: false, width: [0.012, 0.02], color: SILVER },
};

/** 后置发动机溜背:两只圆灯立在翼子板上,机盖陷在中间,车顶一条弧线落到车尾。 */
const CLASSIC: CarStyle = {
  crown: [
    [REAR, 0.38],
    [REAR + 0.1, 0.43],
    [REAR + 0.4, 0.46],
    [-1.3, 0.47],
    [0.8, 0.42],
    [1.4, 0.32],
    [FRONT - 0.2, 0.17],
    [FRONT, 0.03],
  ],
  shoulder: [
    [REAR, 0.38],
    [REAR + 0.12, 0.45],
    [-HALF_BASE - 0.1, 0.53],
    [-HALF_BASE + 0.45, 0.5],
    [0.1, 0.42],
    [HALF_BASE - 0.15, 0.45],
    [HALF_BASE + 0.35, 0.41],
    [FRONT - 0.2, 0.27],
    [FRONT, 0.05],
  ],
  width: widthWith(0.81),
  roof: [
    [-1.6, 0.6],
    [-1.1, 0.75],
    [-0.6, 0.86],
    [-0.1, 0.91],
    [0.2, 0.87],
    [0.45, 0.76],
  ],
  cabin: { front: 0.82, rear: -1.95, endWidth: 0.44, bulge: 0.29, tumblehome: 0.18 },
  glass: { screen: 0.33, side: [0.25, -1.15], rear: [-1.0, -1.6], pillar: -0.55 },
  blackRoof: false,
  door: [HALF_BASE - 0.45, -0.5],
  seat: 0.05,
  nose: { cap: 'paint', mouths: [[0.85, 0.04, 0.34]], corner: 13.5 },
  intake: 'none',
  headlight: { kind: 'round', back: 0.34, h: 25.5, radius: 0.105 },
  tail: 'bar',
  wing: 'duck',
  exhaust: [-0.42, 0.42],
  wheel: { spokes: 5, twin: true, width: [0.016, 0.022], color: SILVER },
};

/** 低趴超跑:座舱推到最前,前后翼子板高过机盖,后面一整片大尾翼。 */
const WEDGE: CarStyle = {
  crown: [
    [REAR, 0.35],
    [REAR + 0.1, 0.38],
    [REAR + 0.45, 0.4],
    [-1.2, 0.41],
    [0.95, 0.27],
    [1.5, 0.16],
    [FRONT - 0.2, 0.05],
    [FRONT, -0.04],
  ],
  shoulder: [
    [REAR, 0.35],
    [REAR + 0.12, 0.44],
    [-HALF_BASE - 0.1, 0.5],
    [-HALF_BASE + 0.45, 0.45],
    [0.1, 0.3],
    [HALF_BASE - 0.15, 0.39],
    [HALF_BASE + 0.35, 0.31],
    [FRONT - 0.15, 0.1],
    [FRONT, -0.02],
  ],
  width: widthWith(0.8),
  roof: [
    [-1.3, 0.53],
    [-0.7, 0.67],
    [-0.1, 0.735],
    [0.3, 0.71],
    [0.75, 0.52],
  ],
  cabin: { front: 1.2, rear: -1.75, endWidth: 0.36, bulge: 0.3, tumblehome: 0.2 },
  glass: { screen: 0.4, side: [0.34, -0.72], rear: [-0.95, -1.45] },
  blackRoof: true,
  door: [HALF_BASE - 0.42, -0.36],
  seat: 0.14,
  nose: { cap: 'trim', mouths: [[0.34, 0.1, 0.6], [0.94, 0.03, 0.2]], corner: 19 },
  intake: 'rear',
  headlight: { kind: 'strip', back: 0.62, length: 0.5, h: 22.6, rise: 2.4, half: 0.5 },
  tail: 'slim',
  wing: 'gt',
  exhaust: [-0.06, 0.06],
  wheel: { spokes: 7, twin: false, width: [0.016, 0.03], color: BRONZE },
};

/** 掀背钢炮:车顶又高又平,一直拉到车尾才直着落下来,顶上一片小扰流板。 */
const HATCH: CarStyle = {
  crown: [
    [REAR, 0.45],
    [REAR + 0.08, 0.49],
    [REAR + 0.4, 0.5],
    [-1.2, 0.49],
    [0.85, 0.47],
    [1.5, 0.41],
    [FRONT - 0.2, 0.3],
    [FRONT, 0.13],
  ],
  shoulder: [
    [REAR, 0.45],
    [REAR + 0.1, 0.5],
    [-HALF_BASE - 0.1, 0.54],
    [-HALF_BASE + 0.45, 0.52],
    [0.1, 0.47],
    [HALF_BASE - 0.15, 0.48],
    [HALF_BASE + 0.35, 0.42],
    [FRONT - 0.15, 0.29],
    [FRONT, 0.13],
  ],
  width: widthWith(0.86),
  roof: [
    [-1.98, 0.68],
    [-1.8, 0.9],
    [-1.3, 0.98],
    [-0.5, 1.01],
    [0.0, 0.98],
    [0.3, 0.88],
  ],
  cabin: { front: 0.95, rear: -2.07, endWidth: 0.6, bulge: 0.13, tumblehome: 0.13 },
  glass: { screen: 0.2, side: [0.12, -1.6], rear: [-1.8, -2.0], pillar: -0.6 },
  blackRoof: true,
  door: [HALF_BASE - 0.42, -0.55],
  seat: 0.05,
  nose: { cap: 'paint', mouths: [[0.8, 0.74, 0.9], [0.86, 0.05, 0.52]], corner: 17 },
  intake: 'none',
  headlight: { kind: 'strip', back: 0.4, length: 0.3, h: 21.4, rise: 0.4, half: 1.9 },
  tail: 'blocks',
  wing: 'roof',
  exhaust: [-0.5, 0.5],
  wheel: { spokes: 9, twin: false, width: [0.012, 0.022], color: BLACK },
};

/** 三厢房车赛车:车头、座舱、行李厢三段分明,行李厢盖上架一片尾翼。 */
const SALOON: CarStyle = {
  crown: [
    [REAR, 0.45],
    [REAR + 0.08, 0.51],
    [REAR + 0.4, 0.53],
    [-1.2, 0.52],
    [0.65, 0.48],
    [1.4, 0.43],
    [FRONT - 0.2, 0.32],
    [FRONT, 0.14],
  ],
  shoulder: [
    [REAR, 0.45],
    [REAR + 0.1, 0.52],
    [-HALF_BASE - 0.1, 0.55],
    [-HALF_BASE + 0.45, 0.53],
    [0.1, 0.47],
    [HALF_BASE - 0.15, 0.49],
    [HALF_BASE + 0.35, 0.44],
    [FRONT - 0.15, 0.31],
    [FRONT, 0.14],
  ],
  width: widthWith(0.85),
  roof: [
    [-1.3, 0.78],
    [-1.0, 0.92],
    [-0.5, 0.97],
    [-0.1, 0.94],
    [0.15, 0.85],
  ],
  cabin: { front: 0.72, rear: -1.72, endWidth: 0.58, bulge: 0.14, tumblehome: 0.14 },
  glass: { screen: 0.06, side: [-0.02, -1.22], rear: [-1.08, -1.6], pillar: -0.6 },
  blackRoof: false,
  door: [HALF_BASE - 0.5, -0.55],
  seat: -0.12,
  nose: { cap: 'paint', mouths: [[0.5, 0.62, 0.9], [0.9, 0.05, 0.42]], corner: 15 },
  intake: 'none',
  headlight: { kind: 'strip', back: 0.36, length: 0.28, h: 21.6, rise: 0.4, half: 1.6 },
  tail: 'round',
  wing: 'gt',
  exhaust: [-0.46, -0.36],
  wheel: { spokes: 10, twin: false, width: [0.01, 0.016], color: BRONZE },
};

/** 玩家的车。幽灵和玩家同一种。 */
export const PLAYER_STYLE = MID;

/**
 * 对手的车型,按发车名次从头排起。玩家排在最后,眼前几台要先看见差别,
 * 所以轮廓差得最远的排在队尾。
 */
const RIVAL_STYLES: readonly CarStyle[] = [WEDGE, GT, MID_TRACK, CLASSIC, SALOON, GT, HATCH];

export function rivalStyle(index: number): CarStyle {
  return RIVAL_STYLES[index % RIVAL_STYLES.length] ?? MID;
}

export const ALL_STYLES: Readonly<Record<string, CarStyle>> = { MID, MID_TRACK, GT, CLASSIC, WEDGE, HATCH, SALOON };
