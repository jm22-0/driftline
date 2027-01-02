import { DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshStandardMaterial, NoColorSpace, type Object3D, RepeatWrapping, RGBAFormat, SRGBColorSpace, UnsignedByteType, Vector3 } from 'three';
import { STAGE_LOOK } from '../game/tuning';
import { WEAR_GLSL } from './wearGlsl';

/*
 * 拉力赛段的实拍地面:压实的土、碎石、干泥、岩壁四层叠成数组贴图,高度放在颜色的 alpha 里。
 *
 * 两层料按**高度**混:石子一颗颗从浮土里冒出来,而不是两张照片淡入淡出。路面再按同一份高度做视差,
 * 低机位掠过去看得见石头互相遮挡。没加载上就留着 `rallyStage.ts` 里程序化的那一版。
 */

const LAYERS = ['sandy_gravel_02', 'rocky_trail', 'brown_mud_dry', 'rock_face_03'] as const;
/** 下雨的时候:压实的土和干泥换成碾烂了的稠泥。 */
const WET_LAYERS = ['muddy_tracks', 'rocky_trail', 'brown_mud_03', 'rock_face_03'] as const;

export interface StagePhotos {
  readonly color: DataArrayTexture;
  readonly normal: DataArrayTexture;
  /** 各层的平均反照率(线性)。除掉它再乘上各地的土色。 */
  readonly mean: readonly Vector3[];
}

const photos = new Map<boolean, Promise<StagePhotos | null>>();

const linear = (v: number): number => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);

async function load(baseUrl: string, raining: boolean): Promise<StagePhotos | null> {
  const layers = raining ? WET_LAYERS : LAYERS;
  try {
    const kinds = ['color', 'normal', 'height'] as const;
    const images = await Promise.all(layers.flatMap((name) => kinds.map(async (kind) => {
      const response = await fetch(`${baseUrl}textures/stage/${name}-${kind}.webp`);
      if (!response.ok) throw new Error(`${name}-${kind}: ${response.status}`);
      return createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
    })));
    const side = images[0]?.width ?? 1;
    const size = side * side * 4;
    const color = new Uint8Array(size * layers.length);
    const normal = new Uint8Array(size * layers.length);
    const context = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true });
    if (context === null) return null;
    const mean: Vector3[] = [];
    layers.forEach((_, layer) => {
      const [c, n, h] = [0, 1, 2].map((k) => {
        const image = images[layer * 3 + k] as ImageBitmap;
        context.drawImage(image, 0, 0, side, side);
        image.close();
        return context.getImageData(0, 0, side, side).data;
      }) as [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray];
      const sum = new Vector3();
      for (let i = 0; i < size; i += 4) c[i + 3] = h[i] as number;
      // 平均色抽样就够。
      for (let i = 0; i < size; i += 4 * 61) sum.add(new Vector3(linear(c[i] as number), linear(c[i + 1] as number), linear(c[i + 2] as number)));
      mean.push(sum.divideScalar(Math.ceil(size / (4 * 61))));
      color.set(c, layer * size);
      normal.set(n, layer * size);
    });
    const make = (data: Uint8Array, srgb: boolean): DataArrayTexture => {
      const t = new DataArrayTexture(data, side, side, layers.length);
      t.format = RGBAFormat;
      t.type = UnsignedByteType;
      t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
      t.wrapS = t.wrapT = RepeatWrapping;
      t.generateMipmaps = true;
      t.minFilter = LinearMipmapLinearFilter;
      t.magFilter = LinearFilter;
      t.anisotropy = 8;
      t.needsUpdate = true;
      return t;
    };
    return { color: make(color, true), normal: make(normal, false), mean };
  } catch (error) {
    console.warn('赛段实拍地面没加载上,用程序化的:', error);
    return null;
  }
}

/** 每条赛段跑过几趟(按全长认)。退回菜单再进同一条也接着烂,关掉网页才算新的一天。 */
const passes = new Map<number, number>();
const worn = { value: STAGE_LOOK.wearAtStart as number };

/** 路面有多烂。`passed` 是刚刚又压过了一趟。 */
export function wearStage(length: number, passed: boolean): number {
  const count = (passes.get(length) ?? 0) + (passed ? 1 : 0);
  passes.set(length, count);
  worn.value = Math.min(1, STAGE_LOOK.wearAtStart + count * STAGE_LOOK.wearPerPass);
  return worn.value;
}

type Rgb = readonly [number, number, number];
export interface StageTones {
  readonly road: Rgb;
  readonly loose: Rgb;
  readonly soil: Rgb;
  readonly rock: Rgb;
  readonly turf: Rgb;
}

const f = (x: number): string => x.toFixed(4);
const v3 = (c: Rgb): string => `vec3(${c.map(f).join(', ')})`;

const COMMON = /* glsl */ `
uniform mediump sampler2DArray uStageColor;
uniform mediump sampler2DArray uStageNormal;
uniform vec3 uStageMean[4];
${WEAR_GLSL}
vec3 stageNormal = vec3(0.0, 0.0, 1.0);
float stageShade = 1.0;
float stageRough = 0.95;
// 同一张照片错开取两次,按大块噪声换着用,看不出一格一格的重复。
vec4 stageTexel(vec2 p, int layer, float swap, vec2 dx, vec2 dy) {
  // 换到头的地方只取一次:两张都取再乘零,等于白跑一半贴图。
  vec4 a = vec4(0.0);
  if (swap < 1.0) a = textureGrad(uStageColor, vec3(p, float(layer)), dx, dy);
  if (swap <= 0.0) return a;
  return mix(a, textureGrad(uStageColor, vec3(p.yx + vec2(0.37, 0.61), float(layer)), dx.yx, dy.yx), swap);
}
vec3 stageBump(vec2 p, int layer, float swap, vec2 dx, vec2 dy) {
  vec2 a = vec2(0.0);
  if (swap < 1.0) {
    a = textureGrad(uStageNormal, vec3(p, float(layer)), dx, dy).xy * 2.0 - 1.0;
    a.y = -a.y;
  }
  if (swap > 0.0) {
    vec2 b = textureGrad(uStageNormal, vec3(p.yx + vec2(0.37, 0.61), float(layer)), dx.yx, dy.yx).xy * 2.0 - 1.0;
    a = mix(a, vec2(-b.y, b.x), swap);
  }
  return vec3(a, 1.0);
}
// 照片除掉平均色:冷暖和深浅留着,整体颜色由各地的土定。
vec3 stageTone(vec4 texel, int layer) { return texel.rgb / max(uStageMean[layer], vec3(0.002)); }
/** 沿着 uv 两个方向的切线(没归一)和朝向。 */
mat3 stageFrame(vec2 p, vec3 n) {
  vec3 px = dFdx(-vViewPosition);
  vec3 py = dFdy(-vViewPosition);
  vec2 ux = dFdx(p);
  vec2 uy = dFdy(p);
  vec3 r1 = cross(py, n);
  vec3 r2 = cross(n, px);
  vec3 t = r1 * ux.x + r2 * uy.x;
  vec3 b = r1 * ux.y + r2 * uy.y;
  float s = inversesqrt(max(max(dot(t, t), dot(b, b)), 1e-12));
  return mat3(t * s, b * s, n);
}`;

const NORMAL = /* glsl */ `
#include <normal_fragment_maps>
normal = normalize(stageTbn * vec3(stageNormal.xy, 1.0));
`;
const MATTE = /* glsl */ `
#include <lights_physical_fragment>
// 干土没有镜面:掠射角下不能亮成一条白带。
#ifdef RAIN_ROAD
float matte = mix(0.6, 0.8, rainFilm);
// 浑的:看不到底,水面底下就是泥浆的颜色。
material.diffuseColor = mix(material.diffuseColor, material.diffuseColor * 1.9 + vec3(0.02, 0.014, 0.007), rainFilm);
#else
const float matte = 0.3;
#endif
material.specularColor *= matte;
material.specularColorBlended *= matte;
material.specularF90 = mix(0.25, 1.0, (matte - 0.3) / 0.7);
material.diffuseColor *= mix(1.0, stageShade, 0.35);`;
const HOLLOW = /* glsl */ `
#include <lights_fragment_end>
// 石缝里照不进天光。
reflectedLight.indirectDiffuse *= stageShade;`;

function uniforms(shader: { uniforms: Record<string, { value: unknown }> }, p: StagePhotos): void {
  shader.uniforms['uStageColor'] = { value: p.color };
  shader.uniforms['uStageNormal'] = { value: p.normal };
  shader.uniforms['uStageMean'] = { value: p.mean };
}

/** 两道轮辙(跟着走线偏,左右游移)和浮石有多厚。`p` = (横向, 沿路) 米。 */
const ROAD_SHAPE = (half: number): string => /* glsl */ `
uniform float uStageWorn;
float stageWorn = 0.0;
// 轮辙往哪边游移、第二道辙有多深:只跟沿路走了多远有关,一个像素算一次就够。
vec2 stageDrift(float arc) {
  return vec2(
    (wearNoise(vec2(arc * 0.045, 3.0)) - 0.5) * 0.9 + (wearNoise(vec2(arc * 0.21, 9.0)) - 0.5) * 0.25,
    smoothstep(0.35, 0.7, wearNoise(vec2(arc * 0.03, 21.0))));
}
float stageRuts(vec2 p, float line, vec2 drift) {
  float wander = drift.x;
  float d = p.x - line - wander;
  vec2 a = vec2(d - 0.82, d + 0.82) / mix(0.36, 0.23, stageWorn);
  float main = exp(-0.5 * a.x * a.x) + exp(-0.5 * a.y * a.y);
  float d2 = p.x - line * 1.9 + wander * 0.8 + 0.5;
  vec2 c = vec2(d2 - 0.82, d2 + 0.82) / mix(0.3, 0.2, stageWorn);
  float other = max(drift.y, stageWorn * 0.8) * (exp(-0.5 * c.x * c.x) + exp(-0.5 * c.y * c.y));
  return clamp(max(main, 0.7 * other), 0.0, 1.0);
}
float stageLoose(vec2 p, float ruts) {
  float side = abs(p.x) + (wearNoise(p * vec2(0.9, 0.5)) - 0.5) * 0.7;
  float drift = wearNoise(p * vec2(0.9, 0.22) + 7.0);
  float berm = smoothstep(1.5, ${f(half - 0.3)}, side);
  return clamp((1.0 - ruts) * (0.16 + 0.5 * drift + 0.5 * berm) - 0.25 * ruts, 0.0, 1.0);
}
float stageHeap(vec2 p, float line, vec2 drift) {
  float ruts = stageRuts(p, line, drift);
  float side = abs(p.x);
  // 轮子把碎石甩到辙两边,堆成一道一道的垄;路边那道最高。压得越多辙越深、垄越高,辙底也不再是平的。
  return -0.055 * ruts * (1.0 + 3.0 * stageWorn * (0.6 + 0.8 * wearNoise(p * vec2(0.6, 1.1) + 41.0))) + 0.05 * (1.0 + 1.8 * stageWorn) * stageLoose(p, ruts) + 0.07 * smoothstep(1.9, 3.0, side) * (0.5 + wearNoise(p * vec2(0.7, 0.35) + 19.0));
}`;

export function roadMaterial(p: StagePhotos, tones: StageTones, half: number, scale: number): MeshStandardMaterial {
  const L = STAGE_LOOK;
  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    uniforms(shader, p);
    shader.uniforms['uStageWorn'] = worn;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float wheelLine;\nvarying float vWheelLine;\nvarying vec2 vStage;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvWheelLine = wheelLine;\nvStage = uv * ${f(scale)};`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vWheelLine;\nvarying vec2 vStage;\nmat3 stageTbn;\n${COMMON}\n${ROAD_SHAPE(half)}`)
      .replace(
        '#include <map_fragment>',
        `{
  vec2 gp = vStage;
  vec2 dx = dFdx(gp);
  vec2 dy = dFdy(gp);
  float far = length(vViewPosition);
  stageTbn = stageFrame(gp, normalize(vNormal));
  vec2 drift = stageDrift(gp.y);
  // 弯里和刹车的地方比直道烂得快。
  stageWorn = uStageWorn * (0.55 + 0.45 * smoothstep(0.25, 1.0, abs(vWheelLine)));
  float ruts = stageRuts(gp, vWheelLine, drift);
  // 辙底的细料刨光以后,底下的石头一片片露出来。
  float loose = clamp(stageLoose(gp, ruts) + stageWorn * ruts * 1.3 * smoothstep(0.4, 0.65, wearNoise(gp * vec2(1.3, 0.7) + 51.0)), 0.0, 1.0);
  float swap = smoothstep(0.44, 0.56, wearNoise(gp * 0.33 + 2.0));
  float a = ${f(1 / L.packedTile)};
  float b = ${f(1 / L.looseTile)};
#ifdef RAIN_ROAD
  #define RELIEF_LAYER 0.0
  #define RELIEF_TILE a
#else
  #define RELIEF_LAYER 1.0
  #define RELIEF_TILE b
#endif
  // 视差:沿着视线往下找第一个碰到的石头。只在跟前做,远了一个像素就盖住整块石头。
  float deep = (1.0 - smoothstep(${f(L.reliefFrom)}, ${f(L.reliefTo)}, far)) * ${f(L.relief)};
  if (deep > 0.001) {
    vec3 eye = normalize(vViewPosition) * stageTbn;
    vec2 walk = -eye.xy / max(eye.z, 0.16) * deep * mix(0.35 + 0.65 * loose, 1.5, 1.0 - RELIEF_LAYER);
    float steps = ${f(L.reliefSteps)};
    float level = 1.0;
    float was = 0.0;
    vec2 at = gp;
    for (int i = 0; i < ${L.reliefSteps}; i++) {
      float h = textureGrad(uStageColor, vec3(at * RELIEF_TILE, RELIEF_LAYER), dx * RELIEF_TILE, dy * RELIEF_TILE).a;
      if (h >= level) {
        float over = h - level;
        at -= walk / steps * (over / max(over + was, 1e-4));
        break;
      }
      was = level - h;
      level -= 1.0 / steps;
      at += walk / steps;
    }
    gp = at;
  }
  vec4 packedT = stageTexel(gp * a, 0, RELIEF_LAYER < 0.5 && deep > 0.001 ? 0.0 : swap, dx * a, dy * a);
  vec4 looseT = stageTexel(gp * b, 1, deep > 0.001 ? 0.0 : swap * 0.5, dx * b, dy * b);
#ifdef RAIN_ROAD
  // 石子大半陷在泥里,只有路边堆得厚的地方还露着。
  float stones = smoothstep(0.0, 0.22, looseT.a + loose * 1.2 - 1.3 - 0.35 * packedT.a);
#else
  float stones = smoothstep(0.0, 0.22, looseT.a + loose * 1.5 - 1.12 - 0.25 * packedT.a);
#endif
  vec3 packedC = ${v3(tones.road)} * mix(vec3(1.0), stageTone(packedT, 0), 0.9);
  // 大块的深浅:压得实的地方泛白,积过水的地方发深。
  float broad = wearNoise(gp * vec2(0.3, 0.07) + 11.0) * 0.6 + wearNoise(gp * vec2(1.1, 0.4)) * 0.4;
  packedC *= (0.78 + 0.44 * broad) * (1.0 + 0.2 * ruts);
  vec3 looseC = ${v3(tones.loose)} * mix(vec3(1.0), stageTone(looseT, 1), 1.0);
  vec3 ground = mix(packedC, looseC, stones);
  float hole = smoothstep(0.68 - 0.1 * stageWorn, 0.82 - 0.08 * stageWorn, wearNoise(gp * vec2(0.55, 0.2) + 33.0)) * (0.5 + 0.5 * ruts);
  ground *= 1.0 - 0.34 * hole;
  // 新翻出来的土还潮着,比晒干的路面深。
  ground *= 1.0 - 0.5 * stageWorn * ruts * (0.5 + broad) * (1.0 - 0.6 * stones);
  // 路肩:碎石里长出草和土,边缘参差。
  float ragged = (wearNoise(gp * vec2(0.9, 0.5)) - 0.5) * 1.1 + (wearNoise(gp * 3.7) - 0.5) * 0.35;
  float c = ${f(1 / L.soilTile)};
  // 离路边远的地方草和土一点都露不出来。
  float beside = abs(gp.x) - ${f(half)} + ragged;
  vec4 soilT = vec4(0.0, 0.0, 0.0, 0.5);
  if (beside > -0.45) soilT = stageTexel(gp * c, 2, swap, dx * c, dy * c);
  float verge = smoothstep(-0.2, 0.5, beside + (soilT.a - 0.5) * 0.5 - stones * 0.25);
  vec3 earth = vec3(0.0);
  if (verge > 0.0) earth = mix(${v3(tones.soil)}, ${v3(tones.turf)}, smoothstep(0.35, 0.65, wearNoise(gp * vec2(0.8, 0.4) + 60.0))) * stageTone(soilT, 2);
  diffuseColor.rgb = mix(ground, earth, verge);
  vec3 n1 = vec3(0.0, 0.0, 1.0);
  vec3 n2 = n1;
  vec3 n3 = n1;
  if (stones < 1.0 && verge < 1.0) n1 = stageBump(gp * a, 0, RELIEF_LAYER < 0.5 && deep > 0.001 ? 0.0 : swap, dx * a, dy * a) * vec3(vec2(mix(1.7, ${f(L.packedBump)}, RELIEF_LAYER)), 1.0);
  if (stones > 0.0 && verge < 1.0) n2 = stageBump(gp * b, 1, deep > 0.001 ? 0.0 : swap * 0.5, dx * b, dy * b) * vec3(${f(L.looseBump)}, ${f(L.looseBump)}, 1.0);
  if (verge > 0.0) n3 = stageBump(gp * c, 2, swap, dx * c, dy * c);
  stageNormal = mix(mix(n1, n2, stones), n3, verge);
  // 车辙和碎石垄的大起伏。
  float heaped = (1.0 - verge) * (1.0 - smoothstep(40.0, 80.0, far));
  if (heaped > 0.0) {
    float e = 0.06;
    float h0 = stageHeap(vStage, vWheelLine, drift);
    vec2 slope = vec2(stageHeap(vStage + vec2(e, 0.0), vWheelLine, drift) - h0, stageHeap(vStage + vec2(0.0, e * 3.0), vWheelLine, drift) - h0) / vec2(e, e * 3.0);
#ifdef RAIN_ROAD
    slope *= 1.9;
#endif
    stageNormal.xy -= slope * heaped;
  }
  stageShade = mix(1.0, mix(0.72 + 0.28 * packedT.a, 0.35 + 0.75 * looseT.a, stones), 1.0 - verge) * mix(1.0, 0.45 + 0.6 * soilT.a, verge);
  stageShade = mix(stageShade, 0.85, smoothstep(30.0, 80.0, far));
  stageRough = mix(0.97, 0.88, ruts * (1.0 - verge));
#ifdef RAIN_ROAD
  // 稠泥:黄褐色,自己就是湿亮的。水只积在辙底和坑里,顺着泥的高低漫开,泥垄都露在外面。
  float mud = (1.0 - stones) * (1.0 - verge);
  diffuseColor.rgb *= mix(vec3(0.55), vec3(0.8, 0.63, 0.42), mud) * mix(1.0, 0.72 + 0.56 * packedT.a, mud);
  stageRough = mix(0.5, mix(0.42, 0.56, packedT.a), mud);
  rainPool = (clamp(ruts * 0.95 + hole * 0.8 - loose * 0.5, 0.0, 1.0) - 0.3 - (packedT.a - 0.4) * 1.7 - (broad - 0.5) * 0.9 - stones) * (1.0 - verge);
#endif
}`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = stageRough;')
      .replace('#include <normal_fragment_maps>', NORMAL)
      .replace('#include <lights_physical_fragment>', MATTE)
      .replace('#include <lights_fragment_end>', HOLLOW);
  };
  material.customProgramCacheKey = () => `driftline-stage-road-${JSON.stringify(tones)}`;
  return material;
}

export function bankMaterial(p: StagePhotos, tones: StageTones): MeshStandardMaterial {
  const L = STAGE_LOOK;
  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    uniforms(shader, p);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 bank;\nvarying vec2 vBank;\nvarying vec2 vStage;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBank = bank;\nvStage = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vBank;\nvarying vec2 vStage;\nmat3 stageTbn;\n${COMMON}`)
      .replace(
        '#include <map_fragment>',
        `{
  vec2 gp = vStage;
  vec2 dx = dFdx(gp);
  vec2 dy = dFdy(gp);
  float far = length(vViewPosition);
  stageTbn = stageFrame(gp, normalize(vNormal));
  float swap = smoothstep(0.44, 0.56, wearNoise(gp * 0.33 + 2.0));
  float a = ${f(1 / L.soilTile)};
  float b = ${f(1 / L.looseTile)};
  float c = ${f(1 / L.rockTile)};
  vec4 soilT = stageTexel(gp * a, 2, swap, dx * a, dy * a);
  float patches = wearNoise(gp * 0.45 + 31.0) * 0.6 + wearNoise(gp * 1.3 + 3.0) * 0.4;
  // 坡脚积着滚下来的碎石,坡面是土,石坎上露岩。
  float toe = 1.0 - smoothstep(0.15, 0.9, gp.y + (patches - 0.5) * 1.1);
  vec4 looseT = vec4(0.0);
  float slid = toe * 0.9 + (patches - 0.5) * 1.3 - 1.05;
  if (slid > -1.0) looseT = stageTexel(gp * b, 1, swap, dx * b, dy * b);
  vec4 rockT = vec4(0.0);
  float bare = vBank.x * 1.7 - 0.62 - soilT.a * 0.3 - vBank.y * 0.55 + (patches - 0.5) * 0.9;
  if (bare > -0.5) rockT = stageTexel(gp * c, 3, swap, dx * c, dy * c);
  float scree = smoothstep(0.0, 0.2, looseT.a + slid);
  float stone = smoothstep(0.0, 0.25, rockT.a * 0.5 + bare);
  float green = smoothstep(0.3, 0.6, vBank.y + (patches - 0.5) * 0.7 - (soilT.a - 0.5) * 0.3) * (1.0 - stone);
  vec3 soil = mix(${v3(tones.soil)}, ${v3(tones.turf)}, green) * stageTone(soilT, 2) * (0.75 + 0.5 * patches);
  vec3 col = mix(soil, ${v3(tones.loose)} * stageTone(looseT, 1) * 0.7, scree * (1.0 - green));
  col = mix(col, ${v3(tones.rock)} * stageTone(rockT, 3) * (0.8 + 0.4 * patches), stone);
  diffuseColor.rgb = col;
  stageNormal = stageBump(gp * a, 2, swap, dx * a, dy * a) * vec3(1.3, 1.3, 1.0);
  float shingle = scree * (1.0 - green);
  if (shingle > 0.0) stageNormal = mix(stageNormal, stageBump(gp * b, 1, swap, dx * b, dy * b), shingle);
  if (stone > 0.0) stageNormal = mix(stageNormal, stageBump(gp * c, 3, swap, dx * c, dy * c) * vec3(1.7, 1.7, 1.0), stone);
  stageShade = mix(0.45 + 0.65 * soilT.a, 0.5 + 0.55 * rockT.a, stone);
  stageShade = mix(stageShade, 0.85, smoothstep(30.0, 80.0, far));
}`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = stageRough;')
      .replace('#include <normal_fragment_maps>', NORMAL)
      .replace('#include <lights_physical_fragment>', MATTE)
      .replace('#include <lights_fragment_end>', HOLLOW);
  };
  material.customProgramCacheKey = () => `driftline-stage-bank-${JSON.stringify(tones)}`;
  return material;
}

/** 把程序化的路面和土坎换成实拍的。 */
export async function layStageGround(scene: Object3D, baseUrl: string, tones: StageTones, half: number, scale: number, raining: boolean): Promise<void> {
  const ready = await (photos.get(raining) ?? photos.set(raining, load(baseUrl, raining)).get(raining));
  if (ready == null) return;
  const bank = bankMaterial(ready, tones);
  scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    if (o.name === 'track-ribbon') o.material = roadMaterial(ready, tones, half, scale);
    else if (o.name === 'rally-bank') o.material = bank;
  });
}
