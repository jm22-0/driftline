import { EquirectangularReflectionMapping, SRGBColorSpace, ShaderLib, type Texture, TextureLoader } from 'three';
import { SKY } from '../game/tuning';
import { capped } from './frugal';

/*
 * 实拍天空(Poly Haven `evening_road_01_puresky`,CC0,来源见 `public/textures/SOURCES.md`)。
 *
 * Preetham 天空的颜色梯度是对的,但它没有云 —— 一整片无纹理的渐变正是「CG 天空」
 * 最直接的破绽。照片既是背景,也是环境光的来源(`Atmosphere.buildEnvironment`):
 * Preetham 的天光太蓝,会把灰的沥青照成藏青。照片里的太阳藏在云后(峰值只有 ~20),
 * 所以直射光仍然另给;方位角转到和阴影一致。
 *
 * 原始 4k HDR 离线转成 sRGB JPG:线性值 / PHOTO_SKY_SCALE 后编码,地平线以下用地平线
 * 那一行填平(反正被地形挡住)。运行时 `backgroundIntensity` 把这个比例乘回来。
 */
export const PHOTO_SKY_SCALE = 16;
/** 照片里太阳所在的水平纹理坐标 u(离线从 HDR 峰值量出)。 */
export const PHOTO_SKY_SUN_U = 0.607;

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

export async function loadSkyPhoto(baseUrl: string, name = 'evening_road_01_puresky'): Promise<Texture | null> {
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
