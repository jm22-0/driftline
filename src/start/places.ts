/** 一个赛场在地球上怎么摆。 */
export interface Place {
  readonly seed: number;
  /** 赛道中心的纬度、经度。 */
  readonly at: readonly [number, number];
  /**
   * 赛道画多大(弧度,中心到最远处;0.0085 约 55 公里)。按真实比例画只有半个像素,只能放大,
   * 但占掉半个国家就假了,所以画小、把镜头推近。整圈都要落在陆地上(拿海岸线数据量过)。
   */
  readonly size: number;
  /** 高清地表盖住哪一块:西、东、南、北(度)。`tools/earth/make_regions.py` 读这一列。 */
  readonly patch: readonly [number, number, number, number];
}

/** 和 `CURATED_TRACKS` 同一批赛场,按种子对应。 */
export const PLACES: readonly Place[] = [
  { seed: 110, at: [48.2, 8.3], size: 0.0085, patch: [2.1, 14.5, 44.6, 52.2] },
  { seed: 107, at: [57.0, -3.85], size: 0.0085, patch: [-11.4, 3.8, 53.4, 61] },
  { seed: 135, at: [31.3, -6.2], size: 0.0085, patch: [-11.1, -1.3, 27.7, 35.3] },
  { seed: 325, at: [35.3, -116.2], size: 0.0085, patch: [-121.3, -111.1, 31.7, 39.3] },
  { seed: 154, at: [32.8, 131.2], size: 0.0085, patch: [126.2, 136.2, 29.2, 36.8] },
];

export function placeOf(seed: number): Place {
  const place = PLACES.find((p) => p.seed === seed);
  if (place === undefined) throw new Error(`赛场 ${seed} 没有摆在地球上`);
  return place;
}
