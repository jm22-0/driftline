/*
 * 墙外地形(`terrainMesh.ts`)和墙内路肩(`trackMesh.ts`)共用的地表细节。
 *
 * 同一种碎石、同一种草色必须只有一份定义:护墙两边紧挨着,各写一份迟早会一边
 * 调了另一边没调,隔着一道墙变成两种地。
 */

/** 草地相对于主题岩土基色的乘子(线性)。荒漠是干草和沙土,几乎不变绿。 */
export function meadowTint(theme: string): readonly [number, number, number] {
  if (theme === '荒漠') return [0.95, 0.97, 0.8];
  if (theme === '火山') return [0.85, 1.05, 0.7];
  return [0.62, 0.9, 0.45];
}

/** 林道两边的草皮比赛道边修剪过的黄一些,乘在 `meadowTint` 上。 */
export const STAGE_TURF = [1.05, 0.84, 0.66] as const;

/** 碎石反照率(线性)。灰里带一点当地土色,火山是玄武岩碎石。 */
export function gravelColor(theme: string): readonly [number, number, number] {
  if (theme === '荒漠') return [0.25, 0.215, 0.165];
  if (theme === '火山') return [0.105, 0.1, 0.095];
  return [0.19, 0.18, 0.16];
}

/** 赛段坎上和坎外的裸土(线性)。 */
export function stageSoil(theme: string): readonly [number, number, number] {
  if (theme === '荒漠') return [0.31, 0.165, 0.09];
  if (theme === '火山') return [0.085, 0.07, 0.058];
  return [0.135, 0.1, 0.066];
}

export const GRAVEL_GLSL = /* glsl */ `
float gravelHash(vec2 p) {
  vec3 q = fract(vec3(mod(p, 1024.0).xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float gravelNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gravelHash(i), gravelHash(i + vec2(1.0, 0.0)), f.x),
             mix(gravelHash(i + vec2(0.0, 1.0)), gravelHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// 一层石子:每格一颗,颜色各异,石缝发暗。均值约 1。
float gravelStones(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = p - cell;
  float best = 8.0;
  float tone = 1.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 id = cell + o;
      vec2 d = o + vec2(gravelHash(id), gravelHash(id + 57.0)) - f;
      float dist = dot(d, d);
      if (dist < best) {
        best = dist;
        tone = 0.55 + 1.1 * gravelHash(id + 113.0);
      }
    }
  }
  return tone * mix(1.08, 0.62, smoothstep(0.1, 0.55, best));
}
float gravelTone(vec2 p) {
  float px = max(length(dFdx(p)), length(dFdy(p)));
  float coarse = mix(gravelStones(p * 27.0), 1.0, smoothstep(0.01, 0.037, px));
  float fine = mix(gravelStones(p * 58.0 + 7.3), 1.0, smoothstep(0.005, 0.018, px));
  // 石子看不清之后还得有一堆一堆的疏密,不然十来米外就平得像一张纸。
  float clumps = mix(gravelNoise(p * 2.6 + 3.1), 0.5, smoothstep(0.12, 0.4, px));
  float drifts = mix(gravelNoise(p * 1.1 + 8.7), 0.5, smoothstep(0.3, 0.9, px));
  return coarse * mix(1.0, fine, 0.6) * (0.8 + 0.4 * clumps) * (0.82 + 0.36 * drifts);
}
`;
