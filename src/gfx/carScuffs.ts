import {
  DataTexture,
  LinearMipmapLinearFilter,
  type MeshPhysicalMaterial,
  type MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  Vector2,
  Vector4,
} from 'three';

/*
 * 撞伤处的漆面:清漆哑掉,刮出底漆和裸金属。花纹按**变形前**的车身坐标取样
 * (`aRest`),钣金怎么皱,划痕都跟着走。`aDamage` 为 0 时画面和原来一样。
 */
const NOISE_GLSL = /* glsl */ `
varying float vDamage;
varying vec3 vRest;
float scuffHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float scuffNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(scuffHash(i), scuffHash(i + vec3(1, 0, 0)), f.x),
                 mix(scuffHash(i + vec3(0, 1, 0)), scuffHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(scuffHash(i + vec3(0, 0, 1)), scuffHash(i + vec3(1, 0, 1)), f.x),
                 mix(scuffHash(i + vec3(0, 1, 1)), scuffHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

/** 钣金上的细折:尖的脊、平的坡,比网格细得多,只能在像素里折。返回高度(米)。 */
const FOLD_GLSL = /* glsl */ `
float scuffFold(vec3 p) {
  float a = 1.0 - abs(2.0 * scuffNoise(p * vec3(6.5, 9.0, 6.5) + 7.0) - 1.0);
  float b = 1.0 - abs(2.0 * scuffNoise(p * vec3(17.0, 21.0, 15.0) + 2.0) - 1.0);
  return a * a * 0.016 + b * b * 0.0045;
}
vec3 scuffBend(vec3 n, vec3 sx, vec3 sy, vec2 dh) {
  vec3 r1 = cross(sy, n);
  vec3 r2 = cross(n, sx);
  float det = dot(sx, r1);
  return normalize(abs(det) * n - sign(det) * (dh.x * r1 + dh.y * r2));
}
`;

export function addScuffs(material: MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aDamage;\nattribute vec3 aRest;\nvarying float vDamage;\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDamage = aDamage;\nvRest = aRest;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE_GLSL}${FOLD_GLSL}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float scuff = clamp(vDamage, 0.0, 1.0);
        float primer = 0.0;
        float bare = 0.0;
        float haze = 0.0;
        // 绝大多数时候车是好的,别为它算这些噪声。
        if (scuff > 0.0) {
        /*
         * 一层一层磨穿:清漆先被拉毛发白,再露底漆,最狠处露铝。每一层都是**顺着刮的方向**
         * 的长条,而且成片 —— 均匀撒点读起来是灰尘,不是刮痕。侧面顺车长,头尾横着走。
         */
        vec3 along = abs(vRest.z) > 1.62 ? vRest.zyx : vRest;
        float swath = scuffNoise(along * vec3(3.0, 8.0, 1.3) + 1.7);
        float streak = scuffNoise(along * vec3(30.0, 62.0, 1.8)) * 0.62
          + scuffNoise(along * vec3(80.0, 190.0, 5.0)) * 0.38;
        float worn = scuff * (0.2 + 1.08 * swath) + 0.55 * (streak - 0.5) * smoothstep(0.03, 0.2, scuff);
        haze = smoothstep(0.3, 0.62, worn);
        primer = smoothstep(0.56, 0.62, worn);
        bare = smoothstep(0.74, 0.79, worn);
        // 折痕的棱上漆先崩掉,边缘是一小块一小块的。
        float edge = scuffFold(vRest) / 0.0205;
        float chip = smoothstep(0.80, 0.84, edge + 0.22 * (scuffNoise(vRest * 70.0) - 0.5)) * smoothstep(0.3, 0.6, scuff) * smoothstep(0.42, 0.6, swath);
        primer = max(primer, chip);
        bare = max(bare, chip * step(0.5, scuffNoise(vRest * 31.0 + 9.0)));
        // 蹭上来的水泥灰和轮胎黑。
        float grime = smoothstep(0.45, 0.8, scuffNoise(along * vec3(6.0, 12.0, 2.2) + 11.0)) * smoothstep(0.15, 0.7, scuff);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.72 + 0.07, haze * 0.7);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.29, 0.27), primer);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.43, 0.44) * (0.6 + 0.6 * streak), bare);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.12, 0.105), grime * 0.55);
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.6, max(haze * 0.7, primer));\nroughnessFactor = mix(roughnessFactor, 0.42, bare);',
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.0, primer);\nmetalnessFactor = mix(metalnessFactor, 0.9, bare);',
      )
      .replace(
        '#include <clearcoat_normal_fragment_begin>',
        /* glsl */ `#include <clearcoat_normal_fragment_begin>
        if (scuff > 0.0) {
          vec3 stepX = dFdx(vRest);
          vec3 stepY = dFdy(vRest);
          // 远处一个像素盖住几道折,淡掉,不然会闪。
          float fine = smoothstep(0.05, 1.0, scuff) * (1.0 - smoothstep(0.02, 0.07, length(stepX) + length(stepY)));
          float h0 = scuffFold(vRest);
          vec2 dh = vec2(scuffFold(vRest + stepX) - h0, scuffFold(vRest + stepY) - h0) * fine;
          vec3 sx = dFdx(-vViewPosition);
          vec3 sy = dFdy(-vViewPosition);
          normal = scuffBend(normal, sx, sy, dh);
          #ifdef USE_CLEARCOAT
            clearcoatNormal = scuffBend(clearcoatNormal, sx, sy, dh);
          #endif
        }`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - max(0.8 * haze, primer);\n#endif',
      );
  };
  material.customProgramCacheKey = () => 'car-scuffs';
}

export interface GlassDamage {
  /** 前、后、左、右各裂多少,0..1;左右到 1 是整块碎没了。 */
  readonly cracks: Vector4;
  /** 前后挡风玻璃上撞击点的左右位置(米)。 */
  readonly at: Vector2;
}

/**
 * 玻璃的裂纹。前后挡是夹胶玻璃:从一点放射的长裂纹加几圈同心圆,留在框里;侧窗是钢化
 * 玻璃:先满是碎纹,再整块掉光。画在材质里,因为六扇窗是同一个网格。
 */
export function addGlassCracks(material: MeshPhysicalMaterial): GlassDamage {
  const damage: GlassDamage = { cracks: new Vector4(), at: new Vector2() };
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uCracks'] = { value: damage.cracks };
    shader.uniforms['uCrackAt'] = { value: damage.at };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPane;\nvarying vec3 vPaneNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPane = position;\nvPaneNormal = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec4 uCracks;\nuniform vec2 uCrackAt;\nvarying vec3 vPane;\nvarying vec3 vPaneNormal;\n${CRACK_GLSL}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float crack = 0.0;
        if (dot(uCracks, vec4(1.0)) > 0.0) {
          vec3 pn = normalize(vPaneNormal);
          bool sideways = abs(pn.x) > max(abs(pn.y), abs(pn.z)) && abs(vPane.x) > 0.45;
          if (sideways) {
            float k = vPane.x > 0.0 ? uCracks.z : uCracks.w;
            if (k >= 1.0) discard;
            crack = k > 0.0 ? craze(vPane.zy * 34.0) * smoothstep(0.0, 0.15, k) : 0.0;
          } else {
            bool ahead = vPane.z > -0.35;
            float k = ahead ? uCracks.x : uCracks.y;
            float where = ahead ? uCrackAt.x : uCrackAt.y;
            // 斜着的玻璃沿 z 展开,圆才是圆的。
            vec2 q = vec2(vPane.x - where, vPane.z - (ahead ? 0.72 : -1.05));
            if (k > 0.0) {
              crack = web(q, k, 1.0);
              if (k > 0.45) crack = max(crack, web(q - vec2(where > 0.0 ? -0.52 : 0.52, -0.2), k - 0.4, 4.0));
            }
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.66, 0.66), crack);
          diffuseColor.a = mix(diffuseColor.a, 0.92, crack);
        }`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.7, crack);');
  };
  material.customProgramCacheKey = () => 'car-glass-cracks';
  return damage;
}

const CRACK_GLSL = /* glsl */ `
float paneHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float paneLine(float d, float width) {
  float px = max(fwidth(d), 1e-5);
  return (1.0 - smoothstep(width, width + px, abs(d))) * min(1.0, width / px * 1.6);
}
/** 从一点放射的裂纹,k 决定长多远。 */
float web(vec2 q, float k, float seed) {
  float r = length(q);
  float reach = 0.18 + 1.1 * clamp(k, 0.0, 1.0);
  float spokes = 15.0;
  float turn = atan(q.y, q.x) / 6.2831853 + 0.5;
  // 裂纹不是直的:越往外越弯,每条弯得不一样。
  float bent = turn * spokes + 0.13 * sin(r * 8.0 + seed) + 0.07 * sin(r * 21.0 + turn * 30.0);
  float id = floor(bent);
  float own = paneHash(vec2(id, seed));
  float ray = paneLine((fract(bent) - 0.5) * 6.2831853 / spokes * r, 0.0011) * step(r, reach * (0.35 + 0.65 * own));
  float ringAt = r * 17.0 + 0.8 * paneHash(vec2(id, seed + 3.0));
  float ring = paneLine((fract(ringAt) - 0.5) / 17.0, 0.0009) * step(paneHash(vec2(floor(ringAt), id)), 0.75 - r / (reach * 0.55));
  float core = 1.0 - smoothstep(0.025, 0.05 + 0.03 * k, r);
  return max(max(ray, ring), core * 0.8);
}
/** 钢化玻璃的碎纹:一格一格的小块。 */
float craze(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  float a = 9.0;
  float b = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 c = o + vec2(paneHash(cell + o), paneHash(cell + o + 17.0)) - f;
    float d = dot(c, c);
    if (d < a) { b = a; a = d; } else if (d < b) b = d;
  }
  return 0.25 + 0.75 * (1.0 - smoothstep(0.02, 0.14, sqrt(b) - sqrt(a)));
}
`;

/** 碎灯罩:几个撞击点放射出的裂纹 + 一层发白的雾。 */
export function crackedLensTexture(): DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const hubs: readonly (readonly [number, number])[] = [
    [34, 40],
    [92, 88],
    [104, 18],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let crack = false;
      let nearest = 1e9;
      let second = 1e9;
      for (let h = 0; h < hubs.length; h++) {
        const [hx, hy] = hubs[h] as readonly [number, number];
        const r = Math.hypot(x - hx, y - hy);
        if (r < nearest) {
          second = nearest;
          nearest = r;
        } else if (r < second) {
          second = r;
        }
        const spoke = ((Math.atan2(y - hy, x - hx) / (Math.PI * 2) + 0.5) * 9 + h * 0.3) % 1;
        if (r < 46 && Math.abs(spoke - 0.5) * r < 0.9) crack = true;
      }
      if (second - nearest < 1.6 || nearest < 5) crack = true;
      const o = (y * size + x) * 4;
      const v = crack ? 190 : 22;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = crack ? 235 : 120;
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(1 / 0.17, 1 / 0.17);
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.needsUpdate = true;
  return texture;
}
