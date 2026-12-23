/** 一个赛场在地球上怎么摆。 */
export interface Place {
  readonly seed: number;
  /** 赛道中心的纬度、经度。 */
  readonly at: readonly [number, number];
  /**
   * 赛道画多大(弧度,中心到最远处)。按真实比例画只有半个像素,只能放大;上限是**整圈都落在
   * 陆地上**,拿海岸线数据量过:原来五条一样大,摩洛哥、加州和九州那几条都伸进了海里。
   */
  readonly size: number;
  /** 高清地表盖住哪一块:西、东、南、北(度)。`tools/earth/make_regions.py` 读这一列。 */
  readonly patch: readonly [number, number, number, number];
}

/** 和 `CURATED_TRACKS` 同一批赛场,按种子对应。 */
export const PLACES: readonly Place[] = [
  { seed: 110, at: [48.3, 9.0], size: 0.028, patch: [-5, 23, 39, 57] },
  { seed: 107, at: [57.0, -3.9], size: 0.0122, patch: [-15, 7.5, 50.5, 63] },
  { seed: 135, at: [31.3, -5.4], size: 0.028, patch: [-18.5, 7.5, 22, 40.5] },
  { seed: 325, at: [35.9, -115.6], size: 0.028, patch: [-129.5, -101.5, 26.5, 45] },
  { seed: 154, at: [32.8, 131.2], size: 0.0092, patch: [123, 139.5, 26.5, 39] },
];

export function placeOf(seed: number): Place {
  const place = PLACES.find((p) => p.seed === seed);
  if (place === undefined) throw new Error(`赛场 ${seed} 没有摆在地球上`);
  return place;
}
