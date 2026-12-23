import { Vector4 } from 'three';
import { HAZE_SPOTS } from './carEffects';

/** 景物最多被推开多远(热气半径的几成)。0.075 的时候车尾像隔着一层水(人类:「热浪太强烈了」)。 */
const HAZE_SHIFT = '0.026';

/**
 * 排气口后面的热浪:热空气折射率不一样,后面的景物会抖。
 *
 * 放在线性 HDR 里、bloom 之前:它是光线进镜头之前的事。只在几个小圆里采样偏移,
 * 圈外直接原样输出。
 */
export const HeatHazeShader = {
  name: 'HeatHazeShader',
  uniforms: {
    tDiffuse: { value: null },
    /** 每处:画面上的 x、y(0..1)、半径(画面高的几分之几)、强度。 */
    spots: { value: Array.from({ length: HAZE_SPOTS }, () => new Vector4()) },
    aspect: { value: 1 },
    time: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec4 spots[${HAZE_SPOTS}];
    uniform float aspect;
    uniform float time;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
    }
    void main() {
      vec2 shift = vec2(0.0);
      for (int i = 0; i < ${HAZE_SPOTS}; i++) {
        vec4 s = spots[i];
        if (s.w <= 0.0) continue;
        // 以半径为单位;热气往上走,所以圆往上拉长。
        vec2 d = (vUv - s.xy) * vec2(aspect, 1.0) / s.z;
        d.y = d.y > 0.0 ? d.y * 0.62 : d.y * 1.5;
        float inside = 1.0 - smoothstep(0.15, 1.0, length(d));
        if (inside <= 0.0) continue;
        vec2 q = d * 4.5 + vec2(float(i) * 7.0, -time * 7.0);
        vec2 wave = vec2(noise(q), noise(q + 31.7)) + 0.5 * vec2(noise(q * 2.3), noise(q * 2.3 + 11.1)) - 0.75;
        shift += wave * inside * s.w * s.z * ${HAZE_SHIFT} / vec2(aspect, 1.0);
      }
      gl_FragColor = texture2D(tDiffuse, clamp(vUv + shift, 0.0, 1.0));
    }`,
} as const;
