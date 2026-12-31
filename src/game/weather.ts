import { clamp } from '../core/mathx';
import { Rng } from '../core/rng';
import { RACE_FORMAT, RAIN, WEATHER, WEATHER_SHIFT } from './tuning';

/**
 * 赛道状态(B3,人类 2026-09 批准):气温、**路面温度**、路面湿度。
 *
 * ## 为什么是「路面温度」而不是「天气图标」
 *
 * 人类要的是「天气/路面温度」。这两个词在赛车里指的是同一件事的因和果:天气
 * 决定路温,而**路温才是直接决定抓地的那个量**。真实转播里念的也是路温不是
 * 气温 —— 20°C 的路面和 45°C 的路面,同一套胎能差出好几秒。
 *
 * 所以这里不做「晴/阴/雨」这种分类,做的是三个连续量:
 *
 * - `airTempC` 气温:只是背景信息,间接影响路温。
 * - `trackTempC` 路面温度:**抓地和磨损都挂在它上面**。
 * - `damp` 路面湿度 0..1:0 是干的,1 是湿透。它是独立于温度的一条,潮湿的
 *   凉路面和干燥的凉路面完全是两回事。
 *
 * ## 抓地对路温是**倒 U 形**,不是越热越好也不是越凉越好
 *
 * 轮胎有一个工作温度窗口:太凉橡胶硬、抓不住;太热橡胶发软起泡、同样抓不住,
 * 而且磨得飞快。所以曲线是以 `optimalTrackC` 为顶的抛物线,两边都掉。
 * 这条是真实的,也是「暖胎圈」和「轮胎过热掉速」这两件事的共同来源。
 *
 * ## 由 seed 决定;有的比赛中途会变天
 *
 * 和赛道、配色一样从 seed 推。中途变天见 `WeatherShift`:雨多大、路多湿都是**比赛时间的函数**,
 * 没有要一步步攒的状态,倒带、重放自然对得上。
 */
export interface Weather {
  /** 气温(摄氏度)。 */
  readonly airTempC: number;
  /** 路面温度(摄氏度)。抓地与磨损都挂在它上面。 */
  readonly trackTempC: number;
  /** 路面湿度 0..1。0 = 干,1 = 湿透。 */
  readonly damp: number;
}

/** 中性状态:抓地与磨损的缩放都恰好是 1。 */
export const NEUTRAL_WEATHER: Weather = {
  airTempC: WEATHER.neutralAirC,
  trackTempC: WEATHER.optimalTrackC,
  damp: 0,
};

/**
 * 按 seed 生成赛道状态。
 *
 * `sunElevation` 是太阳仰角(度),由 `Atmosphere` 定。路温跟着它走是有物理
 * 依据的:低角度的太阳单位面积得到的能量少,清晨/黄昏的路面就是凉的。
 * 把这两件事绑在一起,画面里"太阳很低"和读数上"路面很凉"才是同一回事,
 * 而不是各说各话。
 */
export function createWeather(rng: Rng, sunElevation: number): Weather {
  const airTempC = rng.range(WEATHER.airMinC, WEATHER.airMaxC);
  /*
   * 路面比气温高多少,取决于太阳晒得有多狠。正午的柏油能比气温高 20 度以上,
   * 这是真实现象(沥青黑体吸热),不是为了好玩编的。
   */
  const solar = clamp(
    (sunElevation - WEATHER.elevationRefLow) /
      Math.max(1, WEATHER.elevationRefHigh - WEATHER.elevationRefLow),
    0,
    1,
  );
  // 潮湿会把路面压回气温附近:水在蒸发,吸走热量。
  const damp =
    rng.next() < WEATHER.dampChance ? rng.range(WEATHER.dampMin, WEATHER.dampMax) : 0;
  const solarGain = WEATHER.trackGainMaxC * solar * (1 - damp * WEATHER.dampCoolingShare);
  return { airTempC, trackTempC: airTempC + solarGain, damp };
}

/** 中途变天:`start` 干着发车、`at` 秒之后开始下;`stop` 下着雨发车、`at` 秒之后停。 */
export interface WeatherShift {
  readonly kind: 'start' | 'stop';
  /** 发车之后多少秒。 */
  readonly at: number;
  /** 最湿的时候路面湿度多少。 */
  readonly peak: number;
}

/**
 * 这一场变不变天。`natural` 是种子定的湿度(见 `forecastDamp()`),`rng` 每场给一个新的:
 * 同一条赛道不该回回在同一秒下雨。
 */
export function planShift(natural: number, rng: Rng): WeatherShift | null {
  const S = WEATHER_SHIFT;
  const [roll, when, wet] = [rng.next(), rng.next(), rng.next()];
  const at = S.window[0] + (S.window[1] - S.window[0]) * when;
  if (rainOf(natural) > 0) {
    if (roll < S.stopChance) return { kind: 'stop', at, peak: natural };
    return roll < S.stopChance + S.lateChance ? { kind: 'start', at, peak: natural } : null;
  }
  return roll < S.startChance ? { kind: 'start', at, peak: S.peak[0] + (S.peak[1] - S.peak[0]) * wet } : null;
}

/** 发车 `seconds` 秒之后雨有多大,是最大时的几分之几。 */
export function rainShare(shift: WeatherShift, seconds: number): number {
  const t = clamp((seconds - shift.at) / WEATHER_SHIFT.fade, 0, 1);
  const eased = t * t * (3 - 2 * t);
  return shift.kind === 'start' ? eased : 1 - eased;
}

/** 发车 `seconds` 秒之后路有多湿。湿得快、干得慢,而且都比雨晚一步。 */
export function dampAt(shift: WeatherShift, seconds: number): number {
  const S = WEATHER_SHIFT;
  const late = Math.max(0, seconds - shift.at - S.lag);
  return shift.kind === 'start' ? shift.peak * (1 - Math.exp(-late / S.wetting)) : shift.peak * Math.exp(-late / S.drying);
}

/** 同样的天气、换一个湿度:湿的路面更凉。 */
export function dampened(weather: Weather, damp: number, out: { airTempC: number; trackTempC: number; damp: number }): void {
  const share = WEATHER.dampCoolingShare;
  out.airTempC = weather.airTempC;
  out.trackTempC = weather.airTempC + ((weather.trackTempC - weather.airTempC) * (1 - damp * share)) / (1 - weather.damp * share);
  out.damp = damp;
}

/** 这么湿的路面上雨有多大,0..1。 */
export function rainOf(damp: number): number {
  return damp < RAIN.fromDamp ? 0 : clamp(0.55 + (0.45 * (damp - RAIN.fromDamp)) / (WEATHER.dampMax - RAIN.fromDamp), 0, 1);
}

/**
 * 天气那一次取数排在最后(理由见 `World`),而天空最先造。这里照着取数顺序数过去,提前知道下不下雨:
 * `Stage` 取 6 次,然后每辆车一次、幽灵一次。`tests/unit/rain.test.ts` 守着两边不走样。
 */
export function forecastRain(seed: number): number {
  return rainOf(forecastDamp(seed));
}

export function forecastDamp(seed: number): number {
  const rng = new Rng(seed);
  for (let i = 0; i < 6 + 1 + RACE_FORMAT.rivalCount + 1; i++) rng.fork();
  return createWeather(rng.fork(), 0).damp;
}

/**
 * 侧向抓地缩放。倒 U 形的温度曲线 × 潮湿的折扣。
 *
 * 温度那一份有下限(`gripFloor`)。湿滑单独往下扣,量级照真实的湿沥青(见 `dampGripLoss`)。
 */
export function weatherGripScale(weather: Weather): number {
  const off = (weather.trackTempC - WEATHER.optimalTrackC) / WEATHER.trackSpreadC;
  const temperature = 1 - WEATHER.tempGripLoss * off * off;
  return Math.max(WEATHER.gripFloor, temperature) * wetGripScale(weather);
}

/** 只算湿滑的那一份,干地恰好是 1。 */
export function wetGripScale(weather: Weather): number {
  return 1 - WEATHER.dampGripLoss * clamp(weather.damp, 0, 1);
}

/**
 * 轮胎磨损速率缩放。**只有过热才加速磨损,凉路面不会**——凉胎是抓不住,
 * 不是磨得快;而热胎既抓不住又磨得快,这两件事在真实世界里就是不对称的。
 */
export function weatherWearScale(weather: Weather): number {
  const over = Math.max(0, weather.trackTempC - WEATHER.optimalTrackC) / WEATHER.trackSpreadC;
  return 1 + WEATHER.tempWearGain * over;
}
