import { Color, type MeshStandardMaterial } from 'three';
import { NOISE_GLSL } from './carScuffs';
import { GROUND_Y } from './carShell';
import { HALF_BASE } from './carStyles';

/** 一辆车身上的泥:各个材质共用这几个 uniform,改一处全车跟着变。 */
export interface CarMud {
  /** 0 = 刚洗过,1 = 跑完一整条砂石赛段。 */
  readonly level: { value: number };
  /** 车轮上的:跑几百米就糊满了。 */
  readonly wheels: { value: number };
  /** 雨里的泥是湿的:深、反光。 */
  readonly wet: boolean;
  /** 糊在车上的细土(干了之后,比路面亮)和没干透的泥点,线性反照率。 */
  readonly dust: Color;
  readonly clod: Color;
}

export function createMud(road: readonly [number, number, number], loose: readonly [number, number, number], wet = false): CarMud {
  return { level: { value: 0 }, wheels: { value: 0 }, wet, dust: wet ? new Color(road[0] * 0.95, road[1] * 0.76, road[2] * 0.52) : new Color(...loose).multiplyScalar(0.92), clod: wet ? new Color(road[0] * 0.62, road[1] * 0.48, road[2] * 0.3) : new Color(...road).multiplyScalar(0.7) };
}

/*
 * 泥往哪儿糊,照砂石拉力赛中途的照片:前轮往后甩,所以前轮拱后沿是一道斜着往后上方去的界线,
 * 界线以后的整个侧面、门槛、车尾都盖满,越低越厚;车头和机盖几乎是干净的,只有下沿一圈。
 * 车尾后面是低压区,扬起来的土全被吸上去。
 */
const BODY = /* glsl */ `
  float high = mudAt.y + ${(-GROUND_Y).toFixed(3)};
  vec3 mudFace = normalize(cross(dFdx(mudAt), dFdy(mudAt)) + 1e-7);
  float flank = smoothstep(0.35, 0.7, abs(mudFace.x));
  float behind = ${HALF_BASE.toFixed(3)} - 0.16 - mudAt.z;
  float wander = scuffNoise(mudAt * vec3(2.1, 3.0, 2.3) + 3.0) - 0.5;
  // 前轮后面:越往后甩得越高。
  float reach = 0.42 + 0.62 * smoothstep(-0.05, 0.75, behind) + 0.16 * wander;
  float side = flank * smoothstep(-0.06, 0.12, behind) * (1.0 - smoothstep(reach - 0.22, reach + 0.16, high));
  float sill = (1.0 - smoothstep(0.2, 0.44 + 0.2 * wander, high));
  float tail = smoothstep(-1.55, -1.95, mudAt.z) * (1.0 - 0.55 * smoothstep(0.75, 1.35, high));
  float top = (1.0 - flank) * 0.16 * (0.6 + 0.8 * scuffNoise(mudAt * vec3(5.0, 5.0, 2.0)));
  float heavy = max(max(side, sill), max(tail * 0.9, top));
`;

const WHEEL = /* glsl */ `
  float heavy = 0.5 + 0.6 * (scuffNoise(mudAt * 9.0) - 0.5);
`;

const PAINTED = /* glsl */ `
  float speck = scuffNoise(mudAt * 74.0 + 7.0) * 0.5 + scuffNoise(mudAt * 190.0) * 0.3 + scuffNoise(mudAt * 13.0) * 0.2;
  float patchy = scuffNoise(mudAt * vec3(6.0, 9.0, 4.0) + 19.0);
  mudFilm = clamp(heavy * (0.5 + 0.62 * uMud) * (0.72 + 0.56 * patchy), 0.0, 0.93) * smoothstep(0.0, 0.5, uMud);
  // 泥点:厚的地方连成片,薄的地方只剩零星几颗。
  float gate = 0.9 - 0.3 * heavy * uMud;
  float edge = max(fwidth(speck), 0.05);
  mudClod = smoothstep(gate, gate + edge, speck) * step(0.05, heavy * uMud) * 0.6;
  vec3 mudTone = mix(uMudDust * (0.84 + 0.32 * speck), uMudClod, mudClod);
  mudCover = max(mudFilm, mudClod);
`;

/** 雨里的泥是一坨坨甩上来的:厚薄不匀,厚的地方鼓出来,薄的地方透着漆,被水冲出一道道往下淌的印子。 */
const CAKED = /* glsl */ `
  float cake = scuffNoise(mudAt * vec3(17.0, 15.0, 14.0) + 5.0) * 0.55 + scuffNoise(mudAt * vec3(43.0, 36.0, 39.0)) * 0.3 + speck * 0.15;
  float runs = scuffNoise(vec3(mudAt.x * 34.0, mudAt.y * 2.2, mudAt.z * 34.0) + 11.0);
  float thick = smoothstep(0.62 - 0.34 * heavy, 0.72 - 0.26 * heavy, cake) * smoothstep(0.0, 0.4, uMud);
  mudFilm *= 0.5 + 0.5 * smoothstep(0.25, 0.6, runs);
  mudCover = max(mudFilm, thick * 0.97);
  mudTone = mix(uMudDust * (0.7 + 0.5 * runs), uMudDust * (0.55 + 0.85 * cake), thick);
  mudHigh = thick * (0.004 + 0.012 * cake) * smoothstep(0.02, 0.3, heavy);
`;

/**
 * 给一个材质糊上泥。`attribute` 是撞变形之前的坐标,没有这个属性的件(车轮、玻璃)用 `position`。
 * 要在刮痕之后、缝隙和拉花之前调:后加的片段先执行,泥才盖得住贴纸。
 */
export function addMud(material: MeshStandardMaterial, mud: CarMud, kind: 'body' | 'wheel' | 'glass'): void {
  const base = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey.bind(material);
  const at = kind === 'body' ? 'aRest' : 'position';
  material.onBeforeCompile = (shader, renderer) => {
    const scuffed = kind === 'body';
    base(shader, renderer);
    shader.uniforms['uMud'] = kind === 'wheel' ? mud.wheels : mud.level;
    shader.uniforms['uMudDust'] = { value: mud.dust };
    shader.uniforms['uMudClod'] = { value: mud.clod };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMudAt;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvMudAt = ${at};`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `${scuffed ? '' : NOISE_GLSL}\nuniform float uMud;\nuniform vec3 uMudDust;\nuniform vec3 uMudClod;\nvarying vec3 vMudAt;\nvoid main() {\nfloat mudFilm = 0.0;\nfloat mudClod = 0.0;\nfloat mudCover = 0.0;\nfloat mudHigh = 0.0;`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        if (uMud > 0.0) {
          vec3 mudAt = vMudAt;
          ${kind === 'wheel' ? WHEEL : BODY}
          ${kind === 'wheel' && mud.wet ? 'heavy += 0.35;' : ''}
          ${kind === 'glass' ? 'heavy *= smoothstep(0.1, -0.35, mudAt.z) * 0.75;' : ''}
          ${PAINTED}
          ${mud.wet ? CAKED : ''}
          diffuseColor.rgb = mix(diffuseColor.rgb, mudTone, mudCover);
          ${kind === 'glass' ? 'diffuseColor.a = mix(diffuseColor.a, 0.96, mudCover);' : ''}
        }`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, ' + (mud.wet ? '0.46' : '0.94') + ', mudCover);')
      .replace(
        '#include <normal_fragment_maps>',
        mud.wet && kind !== 'glass'
          ? /* glsl */ `#include <normal_fragment_maps>
        {
          vec3 mx = dFdx(-vViewPosition);
          vec3 my = dFdy(-vViewPosition);
          vec3 m1 = cross(my, normal);
          vec3 m2 = cross(normal, mx);
          float det = dot(mx, m1);
          normal = normalize(abs(det) * normal - sign(det) * (dFdx(mudHigh) * m1 + dFdy(mudHigh) * m2));
        }`
          : '#include <normal_fragment_maps>',
      )
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - mudCover;')
      // 清漆被土盖住就不反光了,这一步没有的话泥像是画在漆底下。
      .replace(
        '#include <lights_physical_fragment>',
        '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - min(1.0, mudCover * 1.25);\n#endif',
      );
  };
  material.customProgramCacheKey = () => `${key()}-mud-${kind}${mud.wet ? '-wet' : ''}`;
}
