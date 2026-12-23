import { DataTexture, LinearMipmapLinearFilter, type MeshStandardMaterial, RepeatWrapping, SRGBColorSpace } from 'three';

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

export function addScuffs(material: MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aDamage;\nattribute vec3 aRest;\nvarying float vDamage;\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDamage = aDamage;\nvRest = aRest;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float scuff = clamp(vDamage, 0.0, 1.0);
        float primer = 0.0;
        float bare = 0.0;
        // 绝大多数时候车是好的,别为它算六层噪声。
        if (scuff > 0.0) {
        // 划痕:沿车长拉长的细纹;掉漆:成片的斑块。越靠撞击处越密。
        // 侧面的刮痕顺着车长,头尾端面上的横着走。
        vec3 along = abs(vRest.z) > 1.55 ? vRest.zyx : vRest;
        float streakN = scuffNoise(along * vec3(38.0, 60.0, 4.0)) * 0.7
          + scuffNoise(along * vec3(90.0, 150.0, 12.0)) * 0.3;
        float patchN = scuffNoise(vRest * vec3(7.0, 11.0, 7.0)) * 0.78 + scuffNoise(vRest * 27.0) * 0.22;
        float cluster = scuffNoise(vRest * 4.5 + 3.0);
        primer = smoothstep(0.0, 0.06, streakN - 0.80 + 0.17 * scuff * cluster) * step(0.04, scuff);
        bare = smoothstep(0.0, 0.03, patchN - 0.86 + 0.19 * scuff * cluster * cluster) * step(0.04, scuff);
        diffuseColor.rgb *= 1.0 - 0.35 * scuff * patchN;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.23, 0.22, 0.21), primer);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.165, 0.17), bare);
        // 撞得最狠处的深划痕:刮到黑色基材,给凹坑一点看得清的明暗。
        float gouge = smoothstep(0.62, 0.68, scuffNoise(along * vec3(9.0, 34.0, 2.6) + 5.0))
          * smoothstep(0.55, 0.9, scuff)
          // 只在车门上:头尾端盖的朝向杂,同一张噪声在那里会碎成黑点。
          * (1.0 - smoothstep(1.0, 1.3, abs(vRest.z)));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.018), gouge);
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.62, min(1.0, scuff * 0.7 + primer));\nroughnessFactor = mix(roughnessFactor, 0.55, bare);',
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.1, primer);\nmetalnessFactor = mix(metalnessFactor, 0.6, bare);',
      )
      .replace(
        '#include <lights_physical_fragment>',
        '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - max(min(0.85, scuff * 1.1), max(primer, bare));\n#endif',
      );
  };
  material.customProgramCacheKey = () => 'car-scuffs';
}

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
