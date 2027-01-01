/**
 * 精选赛道(M5)。
 *
 * `generateTrack()` 保证任何 seed 都能生成出「合格」的赛道,但合格不等于
 * 有代表性——退化成近似正圆的赛道也合格。这份列表是从一批候选里手动挑出来
 * 的几条,方法和实测数据见 `scripts/curate-tracks.ts` 的类注释与
 * `docs/HANDOFF.md` 对应小节:`layout.attempts === 1`(控制点随机幅度没被
 * 收紧过)、总长落在验收过的量级、三套环境主题(`gfx/palette.ts`)都至少
 * 覆盖到一条。
 *
 * **`targetLapTime` 的数据来源(2026-12 第二次改)**:252 马力的 Alpine A110 在霍根海姆
 * GP 赛道(4.574 km)的圈速 2:01.9(sport auto 2019 年 4 月的对比测试,经 fastestlaps.com
 * 转录),即 26.65 秒/公里。
 *
 * **七条加起来**等于这个配速 × 总长(36.316 公里);每条各分多少按实测:同一个水平的 AI(难度 1.1)
 * 带着各场自己的天气跑飞驰圈,用时 × 1.282。只按长度分的话弯多的、湿的赛道达不到,直道多的随便破。
 * 2026-12 之前的数是按另一条赛道的长度算的(少走了一次 `fork()`),Aso 差了 8 秒。
 *
 * 原来用的是同一台车在纽北的 23.19 秒/公里。纽北是二十公里的高速弯,而赛道生成器重做之后
 * 有了发卡弯和减速弯(第一百一十六节),形状接近霍根海姆这种专用赛车场,纽北配速有几条
 * 根本跑不出来。
 *
 * 2026-12 赛道从三公里出头加长到五公里左右(人类要求,真实国际赛车场大多 4.5~6 公里),直道占比高了,
 * AI 比配速快得更多,系数从 1.051 涨到这么大。
 *
 * 2027-01 加的两条(Three Peaks 弯最多,Hekla 直道最长)按同一个 AI 的干地飞驰圈乘原来五条的平均系数,
 * 再微调到总和不变。
 *
 * **这不是精确预测**:这台车的加速和尾速都比真 A110 强(原因见 `CAR.driveTorque`),赛道
 * 也不是霍根海姆的复刻。是否合理仍要人类试玩后定。
 */

export interface CuratedTrack {
  seed: number;
  /** 展示名。 */
  name: string;
  /**
   * 摆在地球上的哪里(经纬度在 `start/places.ts`)。**赛道和这些地方都是虚构的对应**:赛道由代码生成,只按地貌
   * (荒漠/高原/火山)挑了现实里长得像的地方,不是任何真实赛道。
   */
  place: string;
  country: string;
  /** HUD 国旗样式名,见 `style.css` 的 `.flag-*`。 */
  flag: string;
  /** 地貌,显示给玩家。 */
  terrain: string;
  /** 主题的内部键,和 `gfx/palette.ts` 一致,不显示给玩家。 */
  theme: string;
  /** 目标单圈时间(秒)。 */
  targetLapTime: number;
}

export const CURATED_TRACKS: readonly CuratedTrack[] = [
  { seed: 110, name: 'Hohenwald Ring', place: 'Black Forest', country: 'Germany', flag: 'de', terrain: 'Highland', theme: '高原岩地', targetLapTime: 160.79 },
  { seed: 107, name: 'Glen Cairn', place: 'Cairngorms', country: 'Scotland', flag: 'sct', terrain: 'Highland', theme: '高原岩地', targetLapTime: 155.53 },
  { seed: 135, name: 'Atlas Circuit', place: 'High Atlas', country: 'Morocco', flag: 'ma', terrain: 'Desert', theme: '荒漠', targetLapTime: 144.57 },
  { seed: 325, name: 'Mojave Speedway', place: 'Mojave Desert', country: 'United States', flag: 'us', terrain: 'Desert', theme: '荒漠', targetLapTime: 114.52 },
  { seed: 154, name: 'Aso Caldera', place: 'Kyushu', country: 'Japan', flag: 'jp', terrain: 'Volcano', theme: '火山', targetLapTime: 109.20 },
  // 存档里的锦标赛按这个次序认站,新的只能往后加。
  { seed: 1595, name: 'Three Peaks Park', place: 'Rocky Mountains', country: 'Canada', flag: 'ca', terrain: 'Highland', theme: '高原岩地', targetLapTime: 169.3 },
  { seed: 1504, name: 'Hekla Raceway', place: 'Mount Hekla', country: 'Iceland', flag: 'is', terrain: 'Volcano', theme: '火山', targetLapTime: 113.9 },
];

export function getCuratedTrack(seed: number): CuratedTrack | null {
  return CURATED_TRACKS.find((track) => track.seed === seed) ?? null;
}
