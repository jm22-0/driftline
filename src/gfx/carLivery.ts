import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, type MeshStandardMaterial, Vector2,
  Vector4 } from 'three';
import { type Design, DESIGNS } from '../game/garage';
import { GROUND_Y } from './carBody';
import { Part } from './carShell';
import { type CarStyle, RALLY } from './carStyles';
import { CAR } from '../game/tuning';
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

/** 贴纸上的名字,和围挡、广告牌是同一批编出来的赞助商。真车队和赞助商的名字、标志一个都不用。 */
const SPONSORS = ['APEX', 'GRIDLINE', 'SLIPSTREAM', 'HAIRPIN', 'TRACTION', 'CHICANE', 'GRIP', 'DRIFTLINE'] as const;
const STICKER_ROWS = 4;

let stickers: Uint8Array | null = null;

/** 赞助贴纸,两列四行,每格 4:1。R 是字,G 是底色块;单数的有底,双数的只有字。每台车都一样,只画一次。 */
export function sponsorPixels(): Uint8Array {
  if (stickers !== null) return stickers;
  const [w, h] = [SIZE, SIZE / STICKER_ROWS];
  const data = new Uint8Array(w * 2 * h * STICKER_ROWS * 4);
  SPONSORS.forEach((text, i) => {
    const canvas = new SignCanvas(data, w * 2, (i % 2) * w, Math.floor(i / 2) * h, w, h);
    const boxed = i % 2 === 1;
    if (boxed) canvas.fill([0, 255, 0], (x, y) => 14 - Math.hypot(Math.max(0, Math.abs(x - w / 2) - (w / 2 - 22)), Math.max(0, Math.abs(y - h / 2) - (h / 2 - 22))));
    // 字多的按宽度收,字少的按高度收。
    const size = Math.min(h * (boxed ? 0.56 : 0.7), ((w - 72) / textWidth(text, 100)) * 100);
    canvas.text(text, (w - textWidth(text, size)) / 2, (h - size) / 2, size, 0.2, [255, boxed ? 255 : 0, 0]);
  });
  stickers = data;
  return data;
}

const HALF = CAR.wheelBase / 2;

/** 贴哪儿:中心、宽(米)、第几家。侧面在门槛上方、后轮拱上方,车尾在牌照两边,机盖靠前一条。 */
const STICKER_GLSL = /* glsl */ `
uniform sampler2D sponsorMap;
uniform vec3 stickerTone;
uniform vec2 stickerAt;
vec2 stickAt = vec2(-1.0);
float stickWide = 1.0;
float stickId = 0.0;
void stick(vec2 from, float wide, float id) {
  if (abs(from.x) < wide * 0.5 && abs(from.y) < wide * 0.125) {
    stickAt = from / vec2(wide, wide * 0.25) + 0.5;
    stickWide = wide;
    stickId = id;
  }
}
`;

const STICKER_PAINT = /* glsl */ `
          {
            bool flank = side > 0.5 && abs(vRest.x) > 0.6;
            bool tail = ln.z < -0.6;
            vec2 plane = flank ? vec2(-vRest.z * sign(vRest.x), high) : tail ? vec2(-vRest.x, high) : vec2(vRest.x, -vRest.z);
            vec2 gx = dFdx(plane);
            vec2 gy = dFdy(plane);
            if (flank) {
              float mid = -liveryAt.x * sign(vRest.x);
              // Sash 那道斜线正从这里过。
              if (liveryAt.z != 2.0) {
                stick(plane - vec2(mid - 0.31, 0.31), 0.54, 0.0);
                stick(plane - vec2(mid + 0.31, 0.31), 0.54, 1.0);
              }
              stick(plane - vec2(${HALF.toFixed(3)} * sign(vRest.x), 0.775), 0.5, 2.0);
              stick(plane - vec2(-${HALF.toFixed(3)} * sign(vRest.x), 0.735), 0.4, 5.0);
            } else if (tail) {
              stick(vec2(abs(plane.x) - 0.5, plane.y - stickerAt.y) * vec2(sign(plane.x), 1.0), 0.3, plane.x < 0.0 ? 3.0 : 4.0);
            } else if (ln.y > 0.5 && vRest.z > 1.0) {
              stick(plane - vec2(0.0, -stickerAt.x), 0.4, 6.0);
            }
            if (stickAt.x >= 0.0) {
              stickId = mod(stickId + liveryAt.w, 8.0);
              vec2 grid = vec2(0.5, 0.25);
              vec2 uv = (vec2(mod(stickId, 2.0), floor(stickId * 0.5)) + stickAt) * grid;
              vec2 scale = grid / vec2(stickWide, stickWide * 0.25);
              vec2 mark = textureGrad(sponsorMap, uv, gx * scale, gy * scale).rg;
              float boxed = mod(stickId, 2.0);
              vec3 tone = boxed > 0.5 ? mix(stickerTone, dot(stickerTone, vec3(0.2126, 0.7152, 0.0722)) > 0.12 ? vec3(0.014) : vec3(0.7, 0.7, 0.68), mark.r) : liveryInk;
              float cover = boxed > 0.5 ? mark.g : mark.r;
              diffuseColor.rgb = mix(diffuseColor.rgb, tone, cover);
              decal = max(decal, cover);
            }
          }`;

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

/*
 * 整车涂装:`Works` 是车门往后斜切成第二种颜色、中间夹一道亮色;`Split` 是下半截换色,往车尾抬高。
 * 按车身坐标画,机盖、车顶、侧面连得上。落在换了色的地方,贴纸的字用车身原色。
 */
const TWO_TONE = /* glsl */ `
          if (liveryAt.z > 2.5) {
            vec3 body = diffuseColor.rgb;
            float cut = liveryAt.z < 3.5
              ? vRest.z + 0.55 * (high - 0.6) + 0.3
              : high - 0.43 + 0.1 * vRest.z;
            float aa = max(fwidth(cut), 1e-4);
            float second = smoothstep(aa, -aa, cut);
            float flash = smoothstep(aa, -aa, cut - 0.07) * (1.0 - smoothstep(aa, -aa, cut - 0.012));
            diffuseColor.rgb = mix(mix(body, liveryStripe, second), stickerTone, flash);
            liveryInk = mix(liveryStripe, body, second);
            decal = max(decal, max(second, flash));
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
  const layout = new Vector4(centre, rally ? PLATE_HEIGHT + 0.13 : PLATE_HEIGHT, rally ? RALLY_DESIGN : DESIGNS.indexOf(livery.design), livery.number % SPONSORS.length);
  // 第二种颜色:和车色隔开半个色环,深浅反着来,灰车用橙红。
  const accent = new Color().setHSL(hsl.s < 0.15 ? 0.03 : (hsl.h + 0.48) % 1, 0.85, hsl.l > 0.36 ? 0.16 : 0.42);
  const sponsors = new DataTexture(sponsorPixels(), SIZE * 2, SIZE);
  sponsors.magFilter = LinearFilter;
  sponsors.minFilter = LinearMipmapLinearFilter;
  sponsors.generateMipmaps = true;
  sponsors.anisotropy = 8;
  sponsors.needsUpdate = true;
  paint.addEventListener('dispose', () => sponsors.dispose());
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
    shader.uniforms['stickerTone'] = { value: accent };
    shader.uniforms['sponsorMap'] = { value: sponsors };
    const lamp = Math.min(...style.back.flatMap((g) => (g.part === Part.TailHousing ? g.shape.map(([, h]) => h) : [])));
    // 灯底下还有一大片格栅的车没有地方贴。
    const grille = style.back.some((g) => g.part === Part.Grille && g.shape.some(([x]) => x > 0.55) && g.shape.some(([x]) => x < 0.4) && g.shape.some(([, h]) => h > lamp - 0.095 && h < lamp));
    // 贴在机盖前沿往里一点:骑在缝上会被切成两截,还压住车标。
    shader.uniforms['stickerAt'] = { value: new Vector2(CAR.bodyLength / 2 - (style.lid?.front ?? 0.16) - 0.11, grille ? -9 : lamp - 0.055) };
    if (rally) shader.uniforms['rallyMap'] = { value: lettering };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `uniform sampler2D plateMap;\n${rally ? RALLY_GLSL : STICKER_GLSL}uniform vec4 liveryAt;\nuniform vec3 liveryStripe;\nvoid main() {`)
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
          vec3 liveryInk = liveryStripe;
          ${rally ? '' : TWO_TONE}
          ${rally ? RALLY_PAINT : STICKER_PAINT}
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
