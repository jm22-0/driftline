/**
 * 暗角和调色,链上最后一级,在显示空间(sRGB)里做。
 *
 * 真实照片的暗部偏冷(天光)、亮部偏暖(阳光);再加一点点反差和饱和度。最后抖掉不到一级的误差,
 * 天空和夜里的大片渐变才没有一圈一圈的色带。
 */
export const GradeShader = {
  name: 'GradeShader',
  uniforms: {
    tDiffuse: { value: null },
    offset: { value: 1 },
    darkness: { value: 1 },
    split: { value: 0 },
    saturation: { value: 1 },
    contrast: { value: 0 },
    olive: { value: 0 },
    haze: { value: 0 },
    depth: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float offset;
    uniform float darkness;
    uniform float split;
    uniform float saturation;
    uniform float contrast;
    uniform float olive;
    uniform float haze;
    uniform float depth;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 c = texel.rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = max(mix(vec3(l), c, saturation), 0.0);
      // 只动比红、蓝都高出来的那份绿,别的颜色不受影响。
      float leaf = max(c.g - max(c.r, c.b), 0.0) * olive;
      c += leaf * vec3(1.0, -0.2, 0.6);
      // S 形曲线,黑和白两头不动。
      c = mix(c, c * c * (3.0 - 2.0 * c), contrast);
      // 镜头里的散光把最暗的地方托起来一点,亮的地方不动。
      vec3 dim = 1.0 - clamp(c, 0.0, 1.0);
      c += haze * dim * dim * dim * dim;
      // 白天的反差:中间调往下收,暗的更沉,亮的几乎不动。按亮度整体缩放,颜色不会跟着变艳。
      float y = clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.001, 1.0);
      float deep = pow(y, 1.12);
      deep += (deep < 0.4 ? 1.4 : 0.5) * (deep - 0.4) * deep * (1.0 - deep);
      c *= mix(1.0, deep / y, depth);
      // 纯黑、纯白不染色,只染中间。
      float tint = split * 4.0 * l * (1.0 - l);
      c += tint * mix(vec3(-0.7, 0.05, 1.0), vec3(1.0, 0.25, -0.9), smoothstep(0.2, 0.7, l));
      vec2 uv = (vUv - 0.5) * offset;
      c = mix(c, vec3(1.0 - darkness), dot(uv, uv));
      float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      gl_FragColor = vec4(c + (grain - 0.5) / 255.0, texel.a);
    }`,
};
