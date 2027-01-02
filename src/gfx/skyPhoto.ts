import { EquirectangularReflectionMapping, SRGBColorSpace, ShaderLib, type Texture, TextureLoader } from 'three';
import { SKY } from '../game/tuning';
import { capped } from './frugal';

/*
 * 实拍天空(Poly Haven,CC0,来源见 `public/textures/SOURCES.md`)。
 *
 * Preetham 天空的颜色梯度是对的,但它没有云 —— 一整片无纹理的渐变正是「CG 天空」
 * 最直接的破绽。照片既是背景,也是环境光的来源(`Atmosphere.buildEnvironment`):
 * Preetham 的天光太蓝,会把灰的沥青照成藏青。编码时太阳被裁掉了,
 * 直射光另给;方位角转到和阴影一致。
 *
 * 原始 4k HDR 离线转成 sRGB JPG:线性值 / `scale` 后编码,地平线以下用地平线
 * 那一行填平(反正被地形挡住)。运行时 `backgroundIntensity` 把这个比例乘回来。
 */
export interface SkyLook {
  readonly file: string;
  /** 照片里线性值除以多少才编码的。 */
  readonly scale: number;
  /** 照片里太阳的水平纹理坐标 u 和仰角(度);仰角是 null 就用赛道自己那个低太阳。 */
  readonly sunU: number;
  readonly elevation: number | null;
  /** 照片原值乘多少。看得见的天和照亮场景的天是同一个数。 */
  readonly gain: number;
  /** 天光照在平地上有多少(除以 π,已乘 `gain`,线性)。 */
  readonly ground: readonly [number, number, number];
  /** 曝光:照相机按晒到太阳的路面测光。朝太阳那边的暖雾留几成。 */
  readonly exposure: number;
  readonly haze: number;
  /** 阳光的颜色,也是 HDR 里量的;null 按仰角算。 */
  readonly sun: readonly [number, number, number] | null;
}

/** 太阳在云后、快落山:影子长,路面大半靠天光。 */
export const EVENING: SkyLook = { file: 'evening_road_01_puresky', scale: 16, sunU: 0.607, elevation: null, gain: SKY.photoSkyIntensity, ground: SKY.skyOnGround, exposure: 1, haze: 1, sun: null };

/** 同一张傍晚的天,太阳从云缝里出来:天暗下去、太阳占上风,才有金色的长影子。 */
const GOLDEN: SkyLook = { ...EVENING, elevation: 18, gain: 0.9, ground: [0.82, 1, 1.18], exposure: 2.3, haze: 0.7 };

/*
 * 大白天的三片天。方位、仰角、天光都由 `tools/sky/make_sky.py` 从 HDR 里量出来;`gain` 按「太阳照在
 * 平地上的光是天光的三四倍」定(HDR 里量到 2.4 到 10 倍)。傍晚那张是反过来的:天光比太阳还强,
 * 路面灰、影子淡、车身没有明暗,全场白天都用它,是画面发平的头一个原因。
 */
const CUMULUS: SkyLook = { file: 'kloofendal_48d_partly_cloudy_puresky', scale: 8, sunU: 0.5951, elevation: 47.9, gain: 1.7, ground: [0.58, 0.8, 1.14], exposure: 1.5, haze: 0.35, sun: [1.01, 1.01, 0.93] };
const CLEAR: SkyLook = { file: 'qwantani_afternoon_puresky', scale: 5, sunU: 0.6002, elevation: 40.8, gain: 3.1, ground: [0.35, 0.52, 0.86], exposure: 1.5, haze: 0.35, sun: [1.05, 1, 0.92] };
const WISPS: SkyLook = { file: 'kloofendal_38d_partly_cloudy_puresky', scale: 8, sunU: 0.5997, elevation: 37.8, gain: 2.1, ground: [0.75, 0.92, 1.04], exposure: 1.5, haze: 0.35, sun: [1.04, 1, 0.9] };

/** 每条赛道(和拉力赛段)自己的天。阿苏是傍晚。 */
const SKY_OF: Readonly<Record<number, SkyLook>> = {
  110: CUMULUS, 107: WISPS, 135: CLEAR, 325: CLEAR, 154: GOLDEN, 1595: CUMULUS, 1504: WISPS,
  5: CUMULUS, 55: CLEAR, 20: WISPS,
};

export function skyLookOf(seed: number): SkyLook {
  return SKY_OF[seed] ?? ([CUMULUS, GOLDEN, CLEAR, WISPS][Math.abs(seed) % 4] as SkyLook);
}

/** 下雨用的阴天(`overcast_soil_puresky`,CC0),同样的做法,比例不同。没有太阳,不用对方位。 */
export const RAIN_SKY_SCALE = 6;

/*
 * 背景里的天往亮处收:太阳那半边照片有十几倍亮,屏幕的白只到两倍半,原样画就是一整片死白,
 * 再被光晕抹开,逆光时半个画面没有东西。按最亮的那个通道收,云的颜色和层次留得住;太阳本身
 * (`skySun` 以上)照旧超亮,光晕认的是它。只管看得见的背景,照亮场景的那一份不变。
 */
const PLAIN = 'texColor.rgb *= backgroundIntensity;';
for (const lib of [ShaderLib['background'], ShaderLib['backgroundCube']]) {
  if (lib === undefined || !lib.fragmentShader.includes(PLAIN)) throw new Error('three 的天空背景着色器变了,亮部收不住');
  lib.fragmentShader = lib.fragmentShader.replace(
    PLAIN,
    `${PLAIN}
  float skyTop = max( max( texColor.r, texColor.g ), texColor.b );
  float skyOver = max( skyTop - ${SKY.skyKnee.toFixed(3)}, 0.0 );
  float skyHeld = min( skyTop, ${SKY.skyKnee.toFixed(3)} ) + ${SKY.skyRange.toFixed(3)} * ( 1.0 - exp( - skyOver / ${SKY.skyRange.toFixed(3)} ) ) + max( skyTop - ${SKY.skySun.toFixed(3)}, 0.0 );
  texColor.rgb *= skyHeld / max( skyTop, 1e-4 );`,
  );
}

export async function loadSkyPhoto(baseUrl: string, name: string): Promise<Texture | null> {
  if (typeof document === 'undefined') return null;
  try {
    const texture = capped(await new TextureLoader().loadAsync(`${baseUrl}textures/${name}_sky.jpg`));
    texture.mapping = EquirectangularReflectionMapping;
    texture.colorSpace = SRGBColorSpace;
    return texture;
  } catch (error) {
    console.warn('实拍天空加载失败,退回 Preetham 天空:', error);
    return null;
  }
}
