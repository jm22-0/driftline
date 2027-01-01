/** 一个赛场在地球上怎么摆。 */
export interface Place {
  readonly seed: number;
  /** 赛道中心的纬度、经度。 */
  readonly at: readonly [number, number];
  /**
   * 赛道中心到最远处多少米:真的多大就画多大(`tests/unit/start.test.ts` 拿真赛道核)。
   * 以前放大了两倍半,看着像盖住了旁边整座城。
   */
  readonly reach: number;
  /** 周围的镇子:往东、往北多少公里、半径多少公里。照片上认出来的;荒漠里那两处是补的。 */
  readonly towns: readonly (readonly [number, number, number])[];
  /** 高清地表盖住哪一块:西、东、南、北(度)。`tools/earth/make_regions.py` 读这一列。 */
  readonly patch: readonly [number, number, number, number];
}

/** 卫星照片(`close-<种子>.jpg`)盖住赛场周围多大一块(公里见方)。`tools/earth/make_close.py` 读这个数。 */
export const CLOSE_KM = 60;

/** 和 `CURATED_TRACKS` 同一批赛场,按种子对应。 */
export const PLACES: readonly Place[] = [
  { seed: 110, at: [48.35, 8.42], reach: 1076, towns: [[-1.5, -0.6, 0.75], [-1.9, -1.9, 0.6], [2.2, 6.6, 1.1], [6.4, 0, 1.2], [3.2, -2.6, 0.7], [0.2, -5, 0.9], [-3.7, -4.3, 0.8]], patch: [2.1, 14.5, 44.6, 52.2] },
  { seed: 107, at: [57.08, -3.92], reach: 1060, towns: [[-7.9, 0.1, 0.7], [0.3, 8.3, 0.6], [2.6, 2.4, 0.5], [-2.4, 3.6, 0.6]], patch: [-11.4, 3.8, 53.4, 61] },
  { seed: 135, at: [31.27, -6.22], reach: 1047, towns: [[7, 0.4, 0.8], [7.6, -2.2, 0.9], [5.4, 4, 0.6], [2.7, -1.9, 0.6]], patch: [-11.1, -1.3, 27.7, 35.3] },
  { seed: 325, at: [35.25, -115.62], reach: 950, towns: [[2.6, -1.7, 0.8], [-2.1, 2.7, 0.45]], patch: [-121.3, -111.1, 31.7, 39.3] },
  { seed: 154, at: [32.935, 131.09], reach: 952, towns: [[2.9, 0, 1.5], [-1.9, 0.6, 1], [-4.2, 4.4, 1.2], [3.1, 1.9, 0.7], [0.3, 1.9, 0.6]], patch: [126.2, 136.2, 29.2, 36.8] },
  { seed: 1595, at: [51.05, -114.88], reach: 1088, towns: [[-12.5, 4.9, 0.3]], patch: [-120.9, -108.8, 47.2, 54.9] },
  { seed: 1504, at: [63.96, -19.95], reach: 962.5, towns: [[-9.4, -14.3, 0.9]], patch: [-28.6, -11.3, 60.2, 67.8] },
];

export function placeOf(seed: number): Place {
  const place = PLACES.find((p) => p.seed === seed);
  if (place === undefined) throw new Error(`赛场 ${seed} 没有摆在地球上`);
  return place;
}
