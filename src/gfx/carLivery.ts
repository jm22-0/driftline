import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, type MeshStandardMaterial, Vector3 } from 'three';
import { type Design, DESIGNS } from '../game/garage';
import { GROUND_Y } from './carBody';
import { type CarStyle, RALLY } from './carStyles';
import { SignCanvas, textWidth } from './signText';

export interface Livery {
  readonly number: number;
  readonly design: Design;
}

const SIZE = 512;
const K = SIZE / 256;
/** 号码牌的边长和中心离地高度(米)。真实 GT 车门上的号牌大约 40 厘米见方。 */
const PLATE = 0.4;
const PLATE_HEIGHT = 0.575;

/** 白底黑字的号码牌。R 是底、G 是字,边角留空。 */
export function platePixels(number: number): Uint8Array {
  const data = new Uint8Array(SIZE * SIZE * 4);
  const canvas = new SignCanvas(data, SIZE, 0, 0, SIZE, SIZE);
  const text = String(number);
  const size = (text.length > 2 ? 104 : text.length > 1 ? 140 : 170) * K;
  canvas.fill([255, 0, 0], (x, y) => {
    const [dx, dy] = [Math.max(0, Math.abs(x - SIZE / 2) - 100 * K), Math.max(0, Math.abs(y - SIZE / 2) - 100 * K)];
    return 20.5 * K - Math.hypot(dx, dy);
  });
  canvas.text(text, (SIZE - textWidth(text, size, 0)) / 2, (SIZE - size) / 2, size, 0.2, [255, 255, 0], 0);
  return data;
}

/** 拉力车的字:上半张是侧面的大字,下半张是车头和尾翼的小字。R 是字。 */
export function rallyPixels(): Uint8Array {
  const data = new Uint8Array(SIZE * 2 * SIZE * 4);
  const big = new SignCanvas(data, SIZE * 2, 0, SIZE / 2, SIZE * 2, SIZE / 2);
  const small = new SignCanvas(data, SIZE * 2, 0, 0, SIZE * 2, SIZE / 2);
  const put = (canvas: SignCanvas, text: string, size: number, weight: number): void =>
    canvas.text(text, (SIZE * 2 - textWidth(text, size)) / 2, (SIZE / 2 - size) / 2, size, weight, [255, 0, 0]);
  put(big, 'DRIFTLINE', 138, 0.22);
  put(small, 'RALLY TEAM', 120, 0.19);
  return data;
}

/*
 * 拉力涂装:车身原色在前,车门往后一道斜切的白、一道细的橙红,再到车尾是深色;大字压在侧裙上方。
 * 全部按车身坐标画,三段在机盖、车顶、侧面连得上。
 */
const RALLY_GLSL = /* glsl */ `
uniform sampler2D rallyMap;
// 中心、宽(米);字图宽高比 4:1。
float rallyWord(vec2 at, float wide, float row) {
  vec2 uv = at / vec2(wide, wide * 0.25) + 0.5;
  vec2 within = step(abs(uv - 0.5), vec2(0.495));
  return texture2D(rallyMap, vec2(uv.x, (uv.y + row) * 0.5)).r * within.x * within.y;
}
`;

const RALLY_PAINT = /* glsl */ `
          {
            // 斜切:越高越靠后。
            float cut = vRest.z + 0.62 * (high - 0.6);
            float aa = max(fwidth(cut), 1e-4);
            float white = smoothstep(aa, -aa, cut - 0.02);
            float flash = white * smoothstep(-aa, aa, cut + 0.13);
            float dark = smoothstep(aa, -aa, cut + 0.98);
            vec3 tone = mix(vec3(0.66, 0.66, 0.64), vec3(0.72, 0.1, 0.012), flash);
            tone = mix(tone, vec3(0.014, 0.016, 0.022), dark);
            // 门槛一条深的,把三段拉到一起。
            float skirt = step(vRest.z, 1.3) * smoothstep(soft, -soft, high - 0.3 - 0.05 * smoothstep(0.9, -1.2, vRest.z));
            diffuseColor.rgb = mix(diffuseColor.rgb, tone, white);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.014, 0.016, 0.022), skirt);
            decal = max(decal, max(white, skirt));
            // 侧面:号码牌后面的大字。
            float word = rallyWord(vec2((-0.44 - vRest.z) * sign(vRest.x), high - 0.53), 0.74, 1.0) * side * step(0.6, abs(vRest.x));
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.016, 0.018, 0.026), vec3(0.64), dark), word);
            // 机盖:一行横着的字,从车头正面看是正的。
            float bonnet = rallyWord(vec2(vRest.x, (1.62 - vRest.z) * 1.0), 0.86, 1.0) * (1.0 - side) * step(0.9, vRest.z) * step(0.6, high);
            diffuseColor.rgb = mix(diffuseColor.rgb, liveryStripe, bonnet);
            // 车尾门。
            float boot = rallyWord(vec2(-vRest.x, high - 0.56), 0.8, 0.0) * (1.0 - side) * step(vRest.z, -1.6);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.64), boot);
            decal = max(decal, max(word, max(bonnet, boot)));
          }`;

/** 图案编号:`DESIGNS` 的序号之外,拉力车自己的那一套。 */
const RALLY_DESIGN = 9;

/**
 * 车门号码牌和拉花,画在车漆里而不是贴一片面:按变形前的车身坐标(`vRest`)取样,
 * 撞瘪了跟着皱,刮痕和掉漆也会盖在它上面。
 *
 * 要在 `addScuffs`、`addSeams` 之后调:后加的片段排在前面执行,先有图案再磨掉。
 */
export function addLivery(paint: MeshStandardMaterial, style: CarStyle, livery: Livery): void {
  const plate = new DataTexture(platePixels(livery.number), SIZE, SIZE);
  plate.magFilter = LinearFilter;
  plate.minFilter = LinearMipmapLinearFilter;
  plate.generateMipmaps = true;
  plate.anisotropy = 8;
  plate.needsUpdate = true;
  paint.addEventListener('dispose', () => plate.dispose());

  const door = (style.doors[0] ?? []).map(([z]) => z);
  const centre = door.length === 0 ? 0 : (Math.min(...door) + Math.max(...door)) / 2;
  // 浅色的车配深色拉花,不然看不见。
  const hsl = paint.color.getHSL({ h: 0, s: 0, l: 0 });
  const stripe = hsl.l > 0.36 ? new Color(0.012, 0.013, 0.016) : new Color(0.62, 0.62, 0.6);
  const rally = style === RALLY;
  const layout = new Vector3(centre, rally ? PLATE_HEIGHT + 0.13 : PLATE_HEIGHT, rally ? RALLY_DESIGN : DESIGNS.indexOf(livery.design));
  let lettering: DataTexture | null = null;
  if (rally) {
    lettering = new DataTexture(rallyPixels(), SIZE * 2, SIZE);
    lettering.magFilter = LinearFilter;
    lettering.minFilter = LinearMipmapLinearFilter;
    lettering.generateMipmaps = true;
    lettering.anisotropy = 8;
    lettering.needsUpdate = true;
    paint.addEventListener('dispose', () => lettering?.dispose());
  }

  const base = paint.onBeforeCompile.bind(paint);
  const key = paint.customProgramCacheKey.bind(paint);
  paint.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.uniforms['plateMap'] = { value: plate };
    shader.uniforms['liveryAt'] = { value: layout };
    shader.uniforms['liveryStripe'] = { value: stripe };
    if (rally) shader.uniforms['rallyMap'] = { value: lettering };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `uniform sampler2D plateMap;\n${rally ? RALLY_GLSL : ''}uniform vec3 liveryAt;\nuniform vec3 liveryStripe;\nvoid main() {`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float decal = 0.0;
        {
          vec3 ln = normalize(vRestNormal);
          float high = vRest.y + ${(-GROUND_Y).toFixed(3)};
          float soft = max(fwidth(vRest.x) + fwidth(vRest.z) + fwidth(vRest.y), 1e-4) * 0.6;
          float side = smoothstep(0.45, 0.6, abs(ln.x));
          if (liveryAt.z == 1.0) {
            // 前后贯通的两道:只落在朝上的面和头尾。
            float across = abs(abs(vRest.x) - 0.15);
            decal = (1.0 - smoothstep(0.08 - soft, 0.08 + soft, across)) * (1.0 - side);
          } else if (liveryAt.z == 2.0) {
            // 腰线下面斜着往后抬的一道,上面跟一条细的。
            float line = high - 0.33 + 0.07 * vRest.z;
            float wide = 1.0 - smoothstep(0.045 - soft, 0.045 + soft, abs(line));
            float thin = 1.0 - smoothstep(0.008 - soft, 0.008 + soft, abs(line - 0.068));
            decal = max(wide, thin) * side;
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, liveryStripe, decal);
          ${rally ? RALLY_PAINT : ''}
          vec2 at = vec2((liveryAt.x - vRest.z) * sign(vRest.x), high - liveryAt.y) / ${PLATE.toFixed(2)} + 0.5;
          vec4 plate = texture2D(plateMap, at);
          vec2 within = step(abs(at - 0.5), vec2(0.5));
          // 后视镜这些能掉的件有自己的原点,不拦的话号码牌会印到镜壳上。
          float on = plate.r * within.x * within.y * side * step(0.6, abs(vRest.x));
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.7, 0.7, 0.68), vec3(0.012), plate.g), on);
          decal = max(decal, on);
        }`,
      )
      // 贴纸不是金属漆,也没有漆里的颗粒。
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(mix(normal, nonPerturbedNormal, decal));')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - decal;');
  };
  paint.customProgramCacheKey = () => `${key()}-livery${rally ? '-rally' : ''}`;
}
