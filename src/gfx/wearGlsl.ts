/**
 * 磨损、脏污、裂缝共用的着色器小函数。种子固定在着色器里,不碰世界 RNG。
 *
 * `thinMark` 是一条细痕的高斯掩码:远处细于像素时加宽并按比例变淡,不闪也不凭空变粗变黑。
 */
export const WEAR_GLSL = /* glsl */ `
float wearHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float wearNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wearHash(i), wearHash(i + vec2(1.0, 0.0)), f.x),
             mix(wearHash(i + vec2(0.0, 1.0)), wearHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float thinMark(float d, float width) {
  float w = max(width, fwidth(d) * 1.5);
  float x = d / w;
  return exp(-0.5 * x * x) * (width / w);
}`;
