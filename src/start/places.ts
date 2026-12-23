/** 一个赛场在地球上怎么摆。 */
export interface Place {
  readonly seed: number;
  /** 赛道中心的纬度、经度。 */
  readonly at: readonly [number, number];
  /**
   * 赛道画多大(弧度,中心到最远处;0.00036 约 2.3 公里)。真的只有六百来米,照片上才三十个像素,
   * 所以放大了将近四倍;再大就看着像盖住了整个城市。镜头离多远跟着它走。
   */
  readonly size: number;
  /** 高清地表盖住哪一块:西、东、南、北(度)。`tools/earth/make_regions.py` 读这一列。 */
  readonly patch: readonly [number, number, number, number];
}

/** 卫星照片(`close-<种子>.jpg`)盖住赛场周围多大一块(公里见方)。`tools/earth/make_close.py` 读这个数。 */
export const CLOSE_KM = 60;

/** 和 `CURATED_TRACKS` 同一批赛场,按种子对应。 */
export const PLACES: readonly Place[] = [
  { seed: 110, at: [48.35, 8.42], size: 0.00036, patch: [2.1, 14.5, 44.6, 52.2] },
  { seed: 107, at: [57.08, -3.92], size: 0.00036, patch: [-11.4, 3.8, 53.4, 61] },
  { seed: 135, at: [31.27, -6.22], size: 0.00036, patch: [-11.1, -1.3, 27.7, 35.3] },
  { seed: 325, at: [35.25, -115.62], size: 0.00036, patch: [-121.3, -111.1, 31.7, 39.3] },
  { seed: 154, at: [32.935, 131.09], size: 0.00036, patch: [126.2, 136.2, 29.2, 36.8] },
];

export function placeOf(seed: number): Place {
  const place = PLACES.find((p) => p.seed === seed);
  if (place === undefined) throw new Error(`赛场 ${seed} 没有摆在地球上`);
  return place;
}
