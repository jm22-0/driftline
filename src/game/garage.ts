import { buildKey, type CarBuild, parseBuild, STOCK_BUILD } from './carBuild';

/**
 * 车库里能选的东西。**选车型只换样子,不换性能**:所有车共用一套物理,驾驶手感是验收过的;
 * 真实的 GT 赛事也用性能平衡(BoP)把各家的车拉到同一档。性能靠换件(`carBuild.ts`)。
 */

/** `gfx/carStyles.ts` 里的车型名。 */
export type CarId = 'MID' | 'MID_TRACK' | 'GT' | 'WEDGE' | 'CLASSIC' | 'HATCH' | 'SALOON';

export interface CarModel {
  readonly id: CarId;
  /** 名字是编的,不用真实厂家的。 */
  readonly name: string;
  readonly body: string;
  /** 认得出这台车的几处。 */
  readonly note: string;
}

export const CAR_MODELS: readonly CarModel[] = [
  { id: 'MID', name: 'Aurel S', body: 'Lightweight coupé', note: 'Low nose, oval twin lamps, ducktail' },
  { id: 'MID_TRACK', name: 'Korva RS', body: 'Track coupé', note: 'Black roof and a swan-neck wing' },
  { id: 'GT', name: 'Tessen GT', body: 'Long-bonnet coupé', note: 'Wide hips and a short tail' },
  { id: 'WEDGE', name: 'Vespro V', body: 'Supercar', note: 'The lowest car on the grid' },
  { id: 'CLASSIC', name: 'Reiter S', body: 'Fastback coupé', note: 'Engine in the back, sloping roofline' },
  { id: 'HATCH', name: 'Lund Sport', body: 'Hot hatch', note: 'Upright cabin with a roof spoiler' },
  { id: 'SALOON', name: 'Halden T', body: 'Touring saloon', note: 'Square arches from the eighties' },
];

export interface Paint {
  readonly name: string;
  /** 色相、饱和度、亮度,和 `gfx/palette.ts` 的车漆同一套口径。 */
  readonly hsl: readonly [number, number, number];
  /** 素色漆,不是金属漆。 */
  readonly solid?: boolean;
}

/** 第一格是原来的那台蓝车。 */
export const PAINTS: readonly Paint[] = [
  { name: 'Atlantic Blue', hsl: [0.615, 0.84, 0.22] },
  { name: 'Signal Red', hsl: [0.998, 0.97, 0.21], solid: true },
  { name: 'Racing Green', hsl: [0.41, 0.8, 0.14] },
  { name: 'Sunburst Yellow', hsl: [0.122, 0.97, 0.37], solid: true },
  { name: 'Burnt Orange', hsl: [0.055, 0.95, 0.38] },
  { name: 'Glacier White', hsl: [0.58, 0.08, 0.76], solid: true },
  { name: 'Liquid Silver', hsl: [0.6, 0.05, 0.48] },
  { name: 'Graphite', hsl: [0.6, 0.08, 0.17] },
  { name: 'Night Black', hsl: [0.62, 0.15, 0.06], solid: true },
  { name: 'Deep Violet', hsl: [0.76, 0.7, 0.2] },
];

export const DESIGNS = ['Plain', 'Stripes', 'Sash', 'Works', 'Split', 'Chevron', 'Wave', 'Shards', 'Arc'] as const;
export type Design = (typeof DESIGNS)[number];

export interface CarChoice {
  readonly car: CarId;
  /** `PAINTS` 里的第几个。 */
  readonly paint: number;
  readonly number: number;
  readonly design: Design;
  readonly build: CarBuild;
}

export const DEFAULT_CAR: CarChoice = { car: 'MID', paint: 0, number: 27, design: 'Plain', build: STOCK_BUILD };
export const MAX_NUMBER = 99;

/** 存的、网址里写的都可能是坏的:哪一项不对就用默认的那一项。 */
export function parseCar(raw: { readonly [K in keyof CarChoice]?: unknown } | null): CarChoice {
  const paint = Number(raw?.paint ?? Number.NaN);
  const number = Number(raw?.number ?? Number.NaN);
  return {
    car: CAR_MODELS.find((m) => m.id === raw?.car)?.id ?? DEFAULT_CAR.car,
    paint: Number.isInteger(paint) && paint >= 0 && paint < PAINTS.length ? paint : DEFAULT_CAR.paint,
    number: Number.isInteger(number) && number >= 1 && number <= MAX_NUMBER ? number : DEFAULT_CAR.number,
    design: DESIGNS.find((d) => d === raw?.design) ?? DEFAULT_CAR.design,
    build: parseBuild(raw?.build),
  };
}

const KEY = 'driftline:car';

export function loadCar(): CarChoice {
  try {
    return parseCar(JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as CarChoice | null);
  } catch {
    return DEFAULT_CAR;
  }
}

export function saveCar(choice: CarChoice): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    // 无痕模式存不了,下次重选就是。
  }
}

export function carKey({ car, paint, number, design, build }: CarChoice): string {
  return `${car}/${paint}/${number}/${design}/${buildKey(build)}`;
}
