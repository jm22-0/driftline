import { EquirectangularReflectionMapping, SRGBColorSpace, type Texture, TextureLoader } from 'three';

/*
 * 实拍天空(Poly Haven `evening_road_01_puresky`,CC0,来源见 `public/textures/SOURCES.md`)。
 *
 * Preetham 天空的颜色梯度是对的,但它没有云 —— 一整片无纹理的渐变正是「CG 天空」
 * 最直接的破绽。这里只把照片当**背景**,光照与环境反射(IBL)仍然由 Preetham 天空
 * 烘出来:那条链路的强度、阴影比、bloom 阈值都已经和人类一起调定,换掉它等于全部
 * 重调。照片里的太阳藏在云后(峰值只有 ~20),所以和程序化太阳的仰角差几度看不出来;
 * 方位角则在 `Atmosphere.useSkyPhoto` 里转到和阴影一致。
 *
 * 原始 4k HDR 离线转成 sRGB JPG:线性值 / PHOTO_SKY_SCALE 后编码,地平线以下用地平线
 * 那一行填平(反正被地形挡住)。运行时 `backgroundIntensity` 把这个比例乘回来。
 */
export const PHOTO_SKY_SCALE = 16;
/** 照片里太阳所在的水平纹理坐标 u(离线从 HDR 峰值量出)。 */
export const PHOTO_SKY_SUN_U = 0.607;

/** 下雨用的阴天(`overcast_soil_puresky`,CC0),同样的做法,比例不同。没有太阳,不用对方位。 */
export const RAIN_SKY_SCALE = 6;

export async function loadSkyPhoto(baseUrl: string, name = 'evening_road_01_puresky'): Promise<Texture | null> {
  if (typeof document === 'undefined') return null;
  try {
    const texture = await new TextureLoader().loadAsync(`${baseUrl}textures/${name}_sky.jpg`);
    texture.mapping = EquirectangularReflectionMapping;
    texture.colorSpace = SRGBColorSpace;
    return texture;
  } catch (error) {
    console.warn('实拍天空加载失败,退回 Preetham 天空:', error);
    return null;
  }
}
