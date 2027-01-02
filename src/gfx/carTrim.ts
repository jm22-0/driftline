import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  DataTexture,
  type Group,
  LinearFilter,
  type Material,
  Mesh,
  MeshStandardMaterial,
  TubeGeometry,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ARCH_R, type BodyShape, GROUND_Y, VISUAL_WHEEL_R, WHEEL_Y } from './carBody';
import type { Line } from './carShell';
import { PAINT } from '../game/tuning';
import { ALL_STYLES, baseOf, type CarStyle, FRONT, HALF_BASE, RALLY, REAR } from './carStyles';

/*
 * 车身上的小件:缝线、门把手、后视镜、雨刮、通风盖板、侧裙。
 *
 * 缝线不切进几何:几毫米宽的细带在比赛机位下不到一个像素,走一步断一段。
 * 这里把到缝线的距离烤成一张图,着色器按像素覆盖率画,远了只会变淡、不会断。
 */

type Point = readonly [number, number];

interface Kind {
  readonly mirror: 'stalk' | 'shell' | 'box';
  /** 外凸拉手(老车和家用车),否则是和车门齐平的。 */
  readonly pull: boolean;
}

const KINDS = new Map<CarStyle | undefined, Kind>([
  [ALL_STYLES['MID'], { mirror: 'stalk', pull: false }],
  [ALL_STYLES['MID_TRACK'], { mirror: 'stalk', pull: false }],
  [ALL_STYLES['WEDGE'], { mirror: 'stalk', pull: false }],
  [ALL_STYLES['GT'], { mirror: 'shell', pull: false }],
  [ALL_STYLES['CLASSIC'], { mirror: 'shell', pull: false }],
  [ALL_STYLES['HATCH'], { mirror: 'shell', pull: true }],
  [RALLY, { mirror: 'shell', pull: false }],
  [ALL_STYLES['SALOON'], { mirror: 'box', pull: true }],
]);

const kindOf = (style: CarStyle): Kind => KINDS.get(baseOf(style)) ?? { mirror: 'shell', pull: false };

const beltAt = (shape: BodyShape, z: number): number => shape.shoulder(z) - GROUND_Y;

/** 门把手中心 [z, 离地高度]:每扇门靠后沿、腰线下面一点。 */
function handleSpots(shape: BodyShape): Point[] {
  return shape.style.doors.map((door) => {
    const z = Math.min(...door.map((p) => p[0])) + 0.17;
    return [z, beltAt(shape, z) - 0.11];
  });
}

// ── 缝线 ────────────────────────────────────────────────────────────────

/** 折线的每个拐角换成圆角:真车的门缝没有尖角。 */
function fillet(points: Line, radius: number, closed: boolean): Point[] {
  const out: Point[] = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i] as Point;
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(p);
      continue;
    }
    const toward = (q: Point): Point => {
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const t = Math.min(radius, l * 0.48) / l;
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    };
    const a = toward(points[(i + n - 1) % n] as Point);
    const b = toward(points[(i + 1) % n] as Point);
    for (let s = 0; s <= 8; s++) {
      const t = s / 8;
      const u = 1 - t;
      out.push([u * u * a[0] + 2 * u * t * p[0] + t * t * b[0], u * u * a[1] + 2 * u * t * p[1] + t * t * b[1]]);
    }
  }
  if (closed) out.push(out[0] as Point);
  return out;
}

const oval = (z: number, v: number, rz: number, rv: number, power: number): Point[] =>
  Array.from({ length: 33 }, (_, i) => {
    const a = (i / 32) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [z + rz * Math.sign(c) * Math.abs(c) ** (2 / power), v + rv * Math.sign(s) * Math.abs(s) ** (2 / power)];
  });

/** 通道:0 两侧车身(z, 高度)、1 只有车左(油箱盖)、2 俯视的机盖和尾盖(z, |x|)。 */
type Seam = readonly [channel: 0 | 1 | 2, line: Point[]];

/** 风挡根部在横向 x 处的 z。风挡中间往前鼓,所以根部是一道弧。 */
function screenBase(shape: BodyShape, x: number): number {
  const across = Math.max(0, 1 - (x / shape.cabinWidth(shape.cabinFront)) ** 2);
  return shape.cabinFront + shape.style.bow[0] * across;
}

/** 通风盖板的半宽:两头正好收在 A 柱脚。 */
const cowlHalf = (shape: BodyShape): number => shape.cabinWidth(shape.cabinFront) - 0.035;

function seamLines(shape: BodyShape): Seam[] {
  const { style } = shape;
  const seams: Seam[] = style.doors.map((door) => [0, fillet(door, 0.11, true)]);
  // 后角往里收,钻到通风盖板底下;停在翼子板上的话,看着像划了一刀。
  const tuck = cowlHalf(shape) * 0.86;
  const corner = Math.min(0.69, cowlHalf(shape) + 0.035);
  const { lid } = style;
  const hood: Line = lid !== undefined ? [
    [FRONT - lid.front, 0], [FRONT - lid.front - 0.015, lid.half[0]], [FRONT - lid.front - 0.14, lid.half[1]], [HALF_BASE, lid.half[2]],
    [screenBase(shape, lid.half[2]) + 0.03, lid.half[2] + 0.02],
  ] : [
    [FRONT - 0.36, 0], [FRONT - 0.39, 0.4], [FRONT - 0.52, 0.56], [HALF_BASE, Math.min(0.66, corner)],
    [screenBase(shape, corner) + 0.075, corner], [screenBase(shape, tuck) + 0.03, tuck],
  ];
  seams.push([2, fillet(hood, lid === undefined ? 0.1 : 0.2, false)]);
  const deck = shape.cabinRear;
  if (deck > REAR + 0.45) {
    seams.push([2, fillet([[deck - 0.02, 0], [deck - 0.02, 0.62], [REAR + 0.2, 0.66], [REAR + 0.2, 0]], 0.09, false)]);
  }
  // 前后保险杠和翼子板的分界:从轮拱上沿走到车灯下面。
  for (const end of [1, -1] as const) {
    const h = beltAt(shape, end * (FRONT - 0.12)) - 0.09;
    seams.push([0, fillet([[end * (HALF_BASE + 0.3), 0.54], [end * (HALF_BASE + 0.46), h - 0.02], [end * FRONT, h]], 0.12, false)]);
  }
  const fuel = -HALF_BASE - 0.12;
  seams.push([1, oval(fuel, beltAt(shape, fuel) - 0.13, 0.07, 0.065, kindOf(style).pull ? 2 : 3)]);
  if (!kindOf(style).pull) {
    for (const [z, h] of handleSpots(shape)) seams.push([0, oval(z, h, 0.085, 0.024, 3)]);
  }
  return seams;
}

const TEX_W = 2048;
const TEX_H = 512;
const Z_SPAN = 4.4;
const V_SPAN = 1.45;
/** 距离图的量程(米)。 */
const REACH = 0.03;

function seamPixels(shape: BodyShape): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(TEX_W * TEX_H * 4).fill(255);
  const du = Z_SPAN / TEX_W;
  const dv = V_SPAN / TEX_H;
  // 侧面的缝到腰线为止,再往上是车窗框和后视镜。
  const limit = Array.from({ length: TEX_W }, (_, i) => beltAt(shape, (i + 0.5) * du - Z_SPAN / 2) + 0.004);
  for (const [channel, line] of seamLines(shape)) {
    for (let s = 0; s + 1 < line.length; s++) {
      const [az, av] = line[s] as Point;
      const [bz, bv] = line[s + 1] as Point;
      const ez = bz - az;
      const ev = bv - av;
      const len = ez * ez + ev * ev || 1;
      const i0 = Math.max(0, Math.floor((Math.min(az, bz) - REACH + Z_SPAN / 2) / du));
      const i1 = Math.min(TEX_W - 1, Math.ceil((Math.max(az, bz) + REACH + Z_SPAN / 2) / du));
      const j0 = Math.max(0, Math.floor((Math.min(av, bv) - REACH) / dv));
      const j1 = Math.min(TEX_H - 1, Math.ceil((Math.max(av, bv) + REACH) / dv));
      for (let j = j0; j <= j1; j++) {
        const v = (j + 0.5) * dv;
        for (let i = i0; i <= i1; i++) {
          if (channel !== 2 && v > (limit[i] as number)) continue;
          const z = (i + 0.5) * du - Z_SPAN / 2;
          const t = Math.min(1, Math.max(0, ((z - az) * ez + (v - av) * ev) / len));
          const along = z - az - ez * t;
          const across = v - av - ev * t;
          const o = (j * TEX_W + i) * 4 + channel;
          // 比已经写进去的还远:一条缝分几十段,框叠着框,大半像素到这儿就够了,不用开方。
          const held = ((data[o] as number) / 255) * REACH;
          if (along * along + across * across >= held * held) continue;
          const value = Math.round(Math.min(1, Math.hypot(along, across) / REACH) * 255);
          if (value < (data[o] as number)) data[o] = value;
        }
      }
    }
  }
  // 第四个通道是机盖的范围(0 = 在里面),碳纤维机盖照着它铺。
  const hood = (seamLines(shape).find(([channel]) => channel === 2)?.[1] ?? []).slice();
  const [first, last] = [hood[0], hood[hood.length - 1]];
  if (first !== undefined && last !== undefined) {
    const outline = [...hood, [last[0], -0.1] as const, [first[0], -0.1] as const];
    for (let j = 0; j < TEX_H; j++) {
      const v = (j + 0.5) * dv;
      const cuts: number[] = [];
      for (let k = 0; k < outline.length; k++) {
        const [az, av] = outline[k] as Point;
        const [bz, bv] = outline[(k + 1) % outline.length] as Point;
        if (av <= v !== bv <= v) cuts.push(az + ((bz - az) * (v - av)) / (bv - av));
      }
      cuts.sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k += 2) {
        const i1 = Math.min(TEX_W - 1, Math.round(((cuts[k + 1] as number) + Z_SPAN / 2) / du));
        for (let i = Math.max(0, Math.round(((cuts[k] as number) + Z_SPAN / 2) / du)); i <= i1; i++) data[(j * TEX_W + i) * 4 + 3] = 0;
      }
    }
  }
  return data;
}

/** 距离图的像素按车型留着:备料时造一辆拆一辆,贴图跟着放掉,开赛时不能再算一遍(几十毫秒一款)。 */
const seamData = new WeakMap<CarStyle, Uint8Array<ArrayBuffer>>();

/** 同款车共用一张距离图,最后一台释放时才丢掉。 */
const seamCache = new Map<CarStyle, { texture: DataTexture; users: number }>();

function seamTexture(shape: BodyShape, owner: Material): DataTexture {
  const { style } = shape;
  let entry = seamCache.get(style);
  if (entry === undefined) {
    const pixels = seamData.get(style) ?? seamPixels(shape);
    seamData.set(style, pixels);
    const texture = new DataTexture(pixels, TEX_W, TEX_H);
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearFilter;
    texture.needsUpdate = true;
    entry = { texture, users: 0 };
    seamCache.set(style, entry);
  }
  const held = entry;
  held.users++;
  const release = (): void => {
    owner.removeEventListener('dispose', release);
    if (--held.users > 0) return;
    held.texture.dispose();
    seamCache.delete(style);
  };
  owner.addEventListener('dispose', release);
  return held.texture;
}

const SEAM_GLSL = /* glsl */ `
uniform sampler2D seamMap;
varying vec3 vRestNormal;
/** 浅沟的坡度:到缝的距离是 s 时,高度随 s 怎么变。 */
float seamSlope(float s, float a, float b, float deep) {
  float t = clamp((s - a) / (b - a), 0.0, 1.0);
  return deep * 6.0 * t * (1.0 - t) / (b - a);
}
float seamDistance(vec2 uvSide, vec2 uvTop, vec3 n, float left) {
  vec4 a = texture2D(seamMap, uvSide);
  float side = mix(a.r, min(a.r, a.g), left);
  float top = texture2D(seamMap, uvTop).b;
  // 机盖两侧的斜坡也朝外,保险杠那条缝不能画到灯里侧去。
  side = mix(1.0, side, smoothstep(0.3, 0.5, abs(n.x)) * smoothstep(0.68, 0.72, uvTop.y * ${V_SPAN.toFixed(3)}));
  top = mix(1.0, top, smoothstep(0.1, 0.25, n.y));
  return min(side, top) * ${REACH.toFixed(4)};
}
`;

/** 换成裸碳的面板怎么上色:粗束斜纹布,一束大约 9 毫米,近看有明暗、远看是深灰。 */
const carbonGlsl = (style: CarStyle): string => /* glsl */ `
vec3 carbonCloth(vec3 p) {
  vec2 q = p.xz / 0.009;
  vec2 cell = floor(q);
  float warp = step(mod(cell.x - cell.y, 4.0), 1.5);
  float along = fract(warp > 0.5 ? q.x : q.y) - 0.5;
  float tow = mix(0.013, 0.036, warp) * (1.0 - 2.2 * along * along);
  float fade = smoothstep(0.35, 1.1, max(fwidth(q.x), fwidth(q.y)));
  return vec3(mix(tow, 0.02, fade));
}
float carbonRoof(vec3 p) {
  return smoothstep(0.0, 0.004, p.y - ${(style.reference.height - 0.13 + GROUND_Y).toFixed(3)});
}
`;

/** 黑车顶(用的是另一份材质)换成裸碳。要接在 `addScuffs` 后面。 */
export function addCarbonRoof(material: MeshStandardMaterial, style: CarStyle): void {
  const base = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${carbonGlsl(style)}\nvoid main() {`)
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, carbonCloth(vRest), carbonRoof(vRest));');
  };
  material.customProgramCacheKey = () => `car-scuffs-roof-${style.reference.height}`;
}

/** 在车漆上画缝线。要接在 `addScuffs` 后面:用它传下来的车身坐标 `vRest`。 */
export function addSeams(paint: MeshStandardMaterial, shape: BodyShape): void {
  const map = seamTexture(shape, paint);
  const carbon = shape.style.carbon ?? 0;
  const base = paint.onBeforeCompile.bind(paint);
  paint.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.uniforms['seamMap'] = { value: map };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRestNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRestNormal = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `#define CARBON ${carbon}\n${SEAM_GLSL}\n${carbonGlsl(shape.style)}\nvoid main() {`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        vec3 rn = normalize(vRestNormal);
        float seamH = vRest.y + ${(-GROUND_Y).toFixed(3)};
        vec2 uvSide = vec2(vRest.z / ${Z_SPAN.toFixed(2)} + 0.5, seamH / ${V_SPAN.toFixed(2)});
        vec2 uvTop = vec2(uvSide.x, abs(vRest.x) / ${V_SPAN.toFixed(2)});
        float seamLeft = step(0.0, vRest.x);
        float seamD = seamDistance(uvSide, uvTop, rn, seamLeft);
        // 一个像素在车身上盖多宽:缝比它细就按覆盖率变淡,不会一段有一段没有。
        float px = max(0.7 * length(fwidth(vRest)), 1e-5);
        float halfGap = max(0.0028, px * 0.3);
        float groove = clamp((min(seamD + 0.5 * px, halfGap) - max(seamD - 0.5 * px, -halfGap)) / px, 0.0, 1.0);
        groove *= 1.0 - smoothstep(0.02, 0.06, px);
        // 缝的下沿翻边接天光、上沿背光,读得出这是两块板而不是画上去的线。
        float above = seamDistance(uvSide + vec2(0.0, 0.004 / ${V_SPAN.toFixed(2)}), uvTop + vec2(0.001, 0.0), rn, seamLeft);
        float lip = clamp((seamD - above) / 0.004, -1.0, 1.0)
          * (1.0 - smoothstep(0.006, 0.011, seamD)) * (1.0 - smoothstep(0.003, 0.009, px));
        float carbon = 0.0;
        #if CARBON > 0
          carbon = (1.0 - texture2D(seamMap, uvTop).a) * smoothstep(0.3, 0.45, rn.y);
        #endif
        #if CARBON > 1
          carbon = max(carbon, carbonRoof(vRest));
        #endif
        #if CARBON > 0
          diffuseColor.rgb = mix(diffuseColor.rgb, carbonCloth(vRest), carbon);
        #endif
        diffuseColor.rgb *= (1.0 + 0.45 * lip) * (1.0 - 0.9 * groove);
        // 路上的灰:车身下沿一层薄的,轮子后面甩得最高。
        float aft = (vRest.z > ${(-HALF_BASE).toFixed(3)} ? ${(HALF_BASE - ARCH_R).toFixed(3)} : ${(-HALF_BASE - ARCH_R).toFixed(3)}) - vRest.z;
        float behind = step(0.0, aft) * (1.0 - smoothstep(0.0, 0.5, aft));
        float dustTop = 0.24 + 0.2 * behind;
        float dust = (1.0 - smoothstep(0.12, dustTop, seamH)) * (0.55 + 0.45 * scuffNoise(vRest * vec3(7.0, 9.0, 5.0)));
        dust *= ${PAINT.dust.toFixed(2)};
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.15, 0.135, 0.115), dust);`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor *= (1.0 - carbon) * (1.0 - dust);\nroughnessFactor = mix(roughnessFactor, 0.85, dust);',
      )
      // 缝两侧的板边是倒过角的:按距离场压一道浅沟,高光在两条边上一明一暗。
      .replace(
        '#include <clearcoat_normal_fragment_maps>',
        /* glsl */ `#include <clearcoat_normal_fragment_maps>
        float bevelFade = 1.0 - smoothstep(0.003, 0.012, px);
        /*
         * 坡度从车身坐标里算好再投到屏幕上。直接对高度求屏幕导数,相邻两个像素共用一个差值,
         * 细缝的边会断成一串亮点。
         */
        vec3 rise = vec3(0.0);
        if (seamD < 0.012) {
          const float e = 0.002;
          bool flank = abs(rn.x) > rn.y;
          vec2 dz = vec2(e / ${Z_SPAN.toFixed(2)}, 0.0);
          vec2 dv = vec2(0.0, e / ${V_SPAN.toFixed(2)});
          float along = seamDistance(uvSide + dz, uvTop + dz, rn, seamLeft) - seamDistance(uvSide - dz, uvTop - dz, rn, seamLeft);
          float over = seamDistance(uvSide + dv, uvTop + dv, rn, seamLeft) - seamDistance(uvSide - dv, uvTop - dv, rn, seamLeft);
          rise = vec3(flank ? 0.0 : over * sign(vRest.x), flank ? over : 0.0, along) / (2.0 * e);
          rise *= seamSlope(seamD, 0.001, 0.009, 0.0028);
        }
        // 轮拱口沿翻出来的一圈窄边。用几何压过一道宽沟,整块翼子板的倒影都跟着起皱。
        vec2 fromHub = vec2(vRest.y - ${WHEEL_Y.toFixed(4)}, abs(vRest.z) - ${HALF_BASE.toFixed(4)});
        float archD = length(fromHub) - ${ARCH_R.toFixed(4)};
        float lipSlope = -seamSlope(archD, 0.014, 0.026, 0.0035) * smoothstep(0.45, 0.7, abs(rn.x));
        rise += lipSlope * vec3(0.0, fromHub.x, fromHub.y * sign(vRest.z)) / max(length(fromHub), 0.1);
        rise *= bevelFade;
        vec3 sx = dFdx(-vViewPosition);
        vec3 sy = dFdy(-vViewPosition);
        vec3 r1 = cross(sy, normal);
        vec3 r2 = cross(normal, sx);
        float det = dot(sx, r1);
        vec3 bend = sign(det) * (dot(rise, dFdx(vRest)) * r1 + dot(rise, dFdy(vRest)) * r2);
        normal = normalize(abs(det) * normal - bend);
        #ifdef USE_CLEARCOAT
        clearcoatNormal = normalize(abs(det) * clearcoatNormal - bend);
        #endif`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>\nmaterial.specularColor *= 1.0 - 0.9 * groove;\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= (1.0 - groove) * (1.0 - dust);\nmaterial.clearcoatF0 = vec3(${PAINT.clearcoatF0});\n#endif
        // 金属片大多平躺着:正对着亮,侧过去只剩漆的底色。
        float flop = mix(1.0, mix(${PAINT.edge.toFixed(2)}, 1.0, saturate(dot(normal, normalize(vViewPosition)))), metalnessFactor);
        material.specularColorBlended *= flop;`,
      );
  };
  paint.customProgramCacheKey = () => `car-scuffs-seams${carbon === 0 ? '' : `-${carbon}-${shape.style.reference.height}`}`;
}

// ── 立体小件 ────────────────────────────────────────────────────────────

/** 查车壳表面:把三角形按 (u, v) 分桶,取该处最靠外的 w。 */
class Surface {
  private static readonly CELL = 0.06;
  private readonly tris: Float32Array;
  private uFrom = Infinity;
  private vFrom = Infinity;
  private rows = 0;
  /** 第 `c` 格里的三角形排在 `items` 的 `starts[c]` 到 `starts[c + 1]`。 */
  private readonly starts: Int32Array;
  private readonly items: Int32Array;

  /*
   * 两张壳一共十几万个三角形,每种车各扫两遍,而真来查的点只有几百个:
   * 装格子不给每个三角形分配对象,先数后填。
   */
  constructor(geometries: readonly BufferGeometry[], u: number, v: number, w: number) {
    const T = new Float32Array(geometries.reduce((sum, g) => sum + (g.getIndex()?.count ?? 0), 0) * 3);
    this.tris = T;
    let filled = 0;
    for (const g of geometries) {
      const position = g.getAttribute('position').array;
      const index = g.getIndex()?.array ?? [];
      for (let t = 0; t < index.length; t++) {
        const o = (index[t] as number) * 3;
        T[filled++] = position[o + u] as number;
        T[filled++] = position[o + v] as number;
        T[filled++] = position[o + w] as number;
      }
    }
    const count = T.length / 9;
    /** 每个三角形占哪几格:u 起止、v 起止。 */
    const spans = new Int32Array(count * 4);
    let uTo = -Infinity;
    let vTo = -Infinity;
    for (let t = 0; t < count; t++) {
      for (let a = 0; a < 2; a++) {
        const p = T[t * 9 + a] as number;
        const q = T[t * 9 + 3 + a] as number;
        const r = T[t * 9 + 6 + a] as number;
        spans[t * 4 + a * 2] = Math.floor(Math.min(p, q, r) / Surface.CELL);
        spans[t * 4 + a * 2 + 1] = Math.floor(Math.max(p, q, r) / Surface.CELL);
      }
      this.uFrom = Math.min(this.uFrom, spans[t * 4] as number);
      uTo = Math.max(uTo, spans[t * 4 + 1] as number);
      this.vFrom = Math.min(this.vFrom, spans[t * 4 + 2] as number);
      vTo = Math.max(vTo, spans[t * 4 + 3] as number);
    }
    this.rows = Math.max(0, vTo - this.vFrom + 1);
    this.starts = new Int32Array(Math.max(0, uTo - this.uFrom + 1) * this.rows + 1);
    const each = (visit: (cell: number, t: number) => void): void => {
      for (let t = 0; t < count; t++) {
        for (let i = spans[t * 4] as number; i <= (spans[t * 4 + 1] as number); i++) {
          for (let j = spans[t * 4 + 2] as number; j <= (spans[t * 4 + 3] as number); j++) visit((i - this.uFrom) * this.rows + j - this.vFrom, t);
        }
      }
    };
    const { starts } = this;
    each((cell) => (starts[cell + 1] = (starts[cell + 1] as number) + 1));
    for (let c = 1; c < starts.length; c++) starts[c] = (starts[c] as number) + (starts[c - 1] as number);
    const items = new Int32Array(starts[starts.length - 1] as number);
    this.items = items;
    const cursor = starts.slice();
    each((cell, t) => {
      items[cursor[cell] as number] = t * 9;
      cursor[cell] = (cursor[cell] as number) + 1;
    });
  }

  at(u: number, v: number, fallback: number): number {
    const T = this.tris;
    let best = -Infinity;
    const row = Math.floor(v / Surface.CELL) - this.vFrom;
    const cell = (Math.floor(u / Surface.CELL) - this.uFrom) * this.rows + row;
    if (!(row >= 0 && row < this.rows && cell >= 0 && cell + 1 < this.starts.length)) return fallback;
    for (let k = this.starts[cell] as number; k < (this.starts[cell + 1] as number); k++) {
      const o = this.items[k] as number;
      const ax = T[o] as number;
      const ay = T[o + 1] as number;
      const bx = (T[o + 3] as number) - ax;
      const by = (T[o + 4] as number) - ay;
      const cx = (T[o + 6] as number) - ax;
      const cy = (T[o + 7] as number) - ay;
      const det = bx * cy - cx * by;
      if (Math.abs(det) < 1e-10) continue;
      const s = ((u - ax) * cy - cx * (v - ay)) / det;
      const t = (bx * (v - ay) - (u - ax) * by) / det;
      if (s < -1e-4 || t < -1e-4 || s + t > 1.0001) continue;
      const w = (T[o + 2] as number) * (1 - s - t) + (T[o + 5] as number) * s + (T[o + 8] as number) * t;
      if (w > best) best = w;
    }
    return best === -Infinity ? fallback : best;
  }
}

/** 一排排顶点缝成面。`closed` 时每排首尾相接;朝向按 `out`(没给就按离中心向外)定。 */
function loft(rows: readonly (readonly Vector3[])[], closed: boolean, out?: Vector3): BufferGeometry {
  const n = (rows[0] as readonly Vector3[]).length;
  const position = new Float32Array(rows.length * n * 3);
  const centre = new Vector3();
  rows.forEach((row, i) => row.forEach((p, k) => {
    p.toArray(position, (i * n + k) * 3);
    centre.addScaledVector(p, 1 / (rows.length * n));
  }));
  const index: number[] = [];
  for (let i = 0; i + 1 < rows.length; i++) {
    for (let k = 0; k < (closed ? n : n - 1); k++) {
      const a = i * n + k;
      const b = i * n + ((k + 1) % n);
      index.push(a, b, a + n, b, b + n, a + n);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(rows.length * n * 2), 2));
  g.setIndex(index);
  g.computeVertexNormals();
  const normal = g.getAttribute('normal');
  let score = 0;
  const p = new Vector3();
  const m = new Vector3();
  for (let i = 0; i < normal.count; i++) {
    m.fromBufferAttribute(normal, i);
    score += m.dot(out ?? p.fromArray(position, i * 3).sub(centre));
  }
  if (score < 0) {
    flip(g);
    g.computeVertexNormals();
  }
  return g;
}

function flip(g: BufferGeometry): void {
  const index = g.getIndex();
  if (index === null) return;
  for (let t = 0; t < index.count; t += 3) {
    const b = index.getX(t + 1);
    index.setX(t + 1, index.getX(t + 2));
    index.setX(t + 2, b);
  }
}

/** 车左的零件镜像一份到车右。 */
function mirrored(g: BufferGeometry): BufferGeometry {
  const copy = g.clone().scale(-1, 1, 1);
  flip(copy);
  return copy;
}

function tube(points: Vector3[], radius: number, segments = points.length * 4): BufferGeometry {
  return new TubeGeometry(new CatmullRomCurve3(points), segments, radius, 6);
}

interface Bits {
  readonly paint: BufferGeometry[];
  readonly trim: BufferGeometry[];
  readonly glass: BufferGeometry[];
  readonly amber: BufferGeometry[];
}

interface Probes {
  /** (z, y) → x。 */
  readonly side: Surface;
  /** (x, z) → y。 */
  readonly top: Surface;
}

const UP = new Vector3(0, 1, 0);
const OUT = new Vector3(1, 0, 0);

function onSide(shape: BodyShape, probes: Probes, z: number, h: number, lift: number): Vector3 {
  const y = h + GROUND_Y;
  return new Vector3(probes.side.at(z, y, shape.width(z) - 0.05) + lift, y, z);
}

function onTop(shape: BodyShape, probes: Probes, x: number, z: number, lift: number): Vector3 {
  return new Vector3(x, probes.top.at(x, z, shape.crown(z)) + lift, z);
}

/** 贴着车门的一片圆角件。 */
function sidePatch(shape: BodyShape, probes: Probes, z: number, h: number, rz: number, rh: number, lift: number): BufferGeometry {
  const rows = [1, 0.7, 0.35, 0.02].map((s) =>
    Array.from({ length: 20 }, (_, i) => {
      const a = (i / 20) * Math.PI * 2;
      const c = Math.cos(a);
      const q = Math.sin(a);
      return onSide(shape, probes, z + s * rz * Math.sign(c) * Math.abs(c) ** 0.7, h + s * rh * Math.sign(q) * Math.abs(q) ** 0.7, lift);
    }),
  );
  return loft(rows, true, OUT);
}

function handles(shape: BodyShape, probes: Probes, bits: Bits): void {
  const { pull } = kindOf(shape.style);
  for (const [z, h] of handleSpots(shape)) {
    if (pull) {
      // 拉手后面的手窝是黑的,横杆两头接在门上、中间悬空。
      bits.trim.push(sidePatch(shape, probes, z, h - 0.004, 0.085, 0.03, 0.002));
      const at = (dz: number, lift: number): Vector3 => onSide(shape, probes, z + dz, h + 0.006, lift);
      const bar = tube([at(-0.082, 0.002), at(-0.062, 0.022), at(0, 0.027), at(0.062, 0.022), at(0.082, 0.002)], 0.01);
      (baseOf(shape.style) === ALL_STYLES['SALOON'] ? bits.trim : bits.paint).push(bar);
    } else {
      // 齐平式:外框是缝线,上半是和门一样的漆面,下缘一道手指伸进去的阴影。
      bits.trim.push(sidePatch(shape, probes, z + 0.012, h - 0.009, 0.056, 0.009, 0.0025));
      const rows = [-0.003, 0.006, 0.015].map((dh, i) =>
        Array.from({ length: 9 }, (_, k) => {
          const t = k / 8 - 0.5;
          return onSide(shape, probes, z + t * 0.14, h + dh, i === 1 ? 0.011 : 0.0015);
        }),
      );
      bits.paint.push(loft(rows, false, OUT));
    }
  }
}

function sill(shape: BodyShape, probes: Probes, bits: Bits): void {
  const half = HALF_BASE - VISUAL_WHEEL_R - 0.05;
  const rows: Vector3[][] = [];
  const n = 28;
  for (let i = -1; i <= n + 1; i++) {
    const z = -half + (2 * half * Math.min(n, Math.max(0, i))) / n;
    const x = onSide(shape, probes, z, 0.175, 0).x;
    // 多出来的首尾两排缩回车里,把端头封上。
    const out = i < 0 || i > n ? 0 : 1;
    const at = (dx: number, h: number): Vector3 => new Vector3(x + (dx > 0 ? dx * out : dx), h + GROUND_Y, z);
    // 下沿一道薄刃往外探,越往后探得越多;上面贴着车身收平。圆滚滚的一条像绑了根水管。
    const lip = 0.022 + 0.022 * (1 - Math.min(n, Math.max(0, i)) / n);
    rows.push([at(-0.05, 0.11), at(lip, 0.11), at(lip + 0.003, 0.115), at(lip, 0.124), at(0.016, 0.13), at(0.013, 0.168), at(0.006, 0.196), at(-0.015, 0.208)]);
  }
  const g = loft(rows, false, new Vector3(1, 0.3, 0));
  // 没装套件的车,门槛是车身色的;黑的那条只有赛道件才有。
  (shape.style.splitter === false ? bits.paint : bits.trim).push(g, mirrored(g));
}

/** 侧面进气口的轮廓在高度 h 处的前后两端。 */
function span(line: Line, h: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < line.length; i++) {
    const [az, ah] = line[i] as Point;
    const [bz, bh] = line[(i + 1) % line.length] as Point;
    if ((ah - h) * (bh - h) > 0 || ah === bh) continue;
    const z = az + ((bz - az) * (h - ah)) / (bh - ah);
    lo = Math.min(lo, z);
    hi = Math.max(hi, z);
  }
  return lo < hi ? [lo, hi] : null;
}

/** 进气口的立体部分:一圈唇边、车色的导流片、口里两根横筋。 */
function intakes(shape: BodyShape, probes: Probes, bits: Bits): void {
  for (const vent of shape.style.vents) {
    const outline = fillet(vent.shape, 0.04, true);
    const rim = outline.map(([z, h]) => onSide(shape, probes, z, h, 0.001));
    bits.trim.push(tube(rim, 0.007, rim.length * 2));
    const hs = vent.shape.map((p) => p[1]);
    const low = Math.min(...hs);
    const height = Math.max(...hs) - low;
    const end = Math.sign(vent.shape.reduce((sum, p) => sum + p[0], 0));
    // 导流片贴着离车身中部远的那条边,朝开口上方探出去。
    const blade: Vector3[][] = [[], [], [], []];
    for (let i = 0; i <= 10; i++) {
      const k = i / 10;
      const h = low + height * (0.04 + 0.92 * k);
      const s = span(vent.shape, h);
      if (s === null) continue;
      const edge = end > 0 ? s[1] : s[0];
      const stand = 0.03 * Math.sin(Math.PI * (0.12 + 0.76 * k));
      const root = onSide(shape, probes, edge + end * 0.014, h, -0.002);
      const tip = root.clone().add(new Vector3(stand, 0, -end * 0.045));
      (blade[0] as Vector3[]).push(root);
      (blade[1] as Vector3[]).push(tip);
      (blade[2] as Vector3[]).push(tip.clone().add(new Vector3(-0.008, 0, -end * 0.004)));
      (blade[3] as Vector3[]).push(root.clone().add(new Vector3(-0.012, 0, -end * 0.022)));
    }
    bits.paint.push(loft(blade.slice(0, 2), false, OUT));
    bits.trim.push(loft(blade.slice(1), false, new Vector3(0, 0, -end)));
    for (const k of [0.36, 0.66]) {
      const h = low + height * k;
      const s = span(vent.shape, h);
      if (s === null) continue;
      const slat = Array.from({ length: 5 }, (_, i) => {
        const z = s[0] + 0.025 + ((s[1] - s[0] - 0.05) * i) / 4;
        return onSide(shape, probes, z, h, vent.recess * 0.55);
      });
      bits.trim.push(tube(slat, 0.006));
    }
  }
}

/** 风挡根部的通风盖板:几道棱,雨刮停在它上沿。 */
function cowl(shape: BodyShape, probes: Probes, bits: Bits): void {
  const half = cowlHalf(shape);
  // [离根部多远, 抬多高, 在哪儿量车身高度]。玻璃根部是一级竖直的台阶,盖板要在台阶前面就抬到
  // 上沿那么高,不然台阶会从两排点中间穿出来。
  const profile: readonly (readonly [number, number, number?])[] = [
    [0.03, 0.001], [0.027, 0.006], [0.023, 0.003], [0.02, 0.007], [0.017, 0.004], [0.013, 0.008], [0.01, 0.006, -0.012], [-0.012, 0.006], [-0.024, 0.005],
  ];
  const rows = profile.map(([dz, lift, probe = dz]) =>
    Array.from({ length: 41 }, (_, i) => {
      // 两头加密:收尖的那一段短,格子粗了又成一刀切。
      const x = half * Math.sin(((i / 40) * 2 - 1) * Math.PI * 0.5);
      const taper = Math.sqrt(Math.max(0, 1 - Math.abs(x / half) ** 7));
      const base = screenBase(shape, x);
      const near = (d: number): number => base + (d > 0.01 ? 0.01 + (d - 0.01) * taper : d);
      const p = onTop(shape, probes, x, near(probe), Math.min(lift, 0.006) + Math.max(0, lift - 0.006) * taper);
      if (probe !== dz) {
        // 两头贴回车身,不留一截竖着的断面。
        const low = onTop(shape, probes, x, near(dz), 0.004).y;
        p.y = low + (p.y - low) * Math.min(1, taper * 5);
        p.z = near(dz);
      }
      return p;
    }),
  );
  bits.trim.push(loft(rows, false, UP));
}

function wipers(shape: BodyShape, probes: Probes, bits: Bits): void {
  // 左舵:两根都朝副驾那边收。[转轴 x, 胶条起点 x, 胶条终点 x]
  for (const [pivot, from, to] of [[0.44, 0.34, -0.14], [0.0, -0.1, -0.52]] as const) {
    const glass = (x: number, back: number, lift: number): Vector3 => onTop(shape, probes, x, screenBase(shape, x) - back, lift);
    const blade = Array.from({ length: 6 }, (_, i) => {
      const x = from + ((to - from) * i) / 5;
      return glass(x, 0.055 + 0.035 * (i / 5), 0.012);
    });
    bits.trim.push(tube(blade, 0.008));
    const mid = (from + to) / 2;
    bits.trim.push(tube([glass(pivot, 0.008, 0.012), glass((pivot + mid) / 2, 0.03, 0.028), glass(mid, 0.072, 0.02)], 0.007));
  }
}

interface MirrorSpec {
  readonly half: readonly [number, number, number];
  /** 截面超椭圆指数:2 是椭圆,越大越方。 */
  readonly power: number;
  readonly arm: number;
}

const MIRRORS: Record<Kind['mirror'], MirrorSpec> = {
  stalk: { half: [0.098, 0.046, 0.068], power: 3.2, arm: 0.013 },
  shell: { half: [0.1, 0.056, 0.074], power: 3.6, arm: 0.02 },
  box: { half: [0.085, 0.056, 0.05], power: 5.5, arm: 0.019 },
};

/** 左后视镜壳的中心。 */
function mirrorCentre(shape: BodyShape, b: number): Vector3 {
  const { style } = shape;
  // 三角窗的前角:车窗上沿和腰线在这里并拢。
  let corner = style.glass.side.front[0];
  while (corner > 0 && shape.roof(corner) - style.glass.top < shape.shoulder(corner) + 0.04) corner -= 0.01;
  const z = corner - 0.05;
  return new Vector3(0.885, shape.shoulder(z) + b + 0.045, z);
}

const signed = (v: number, e: number): number => Math.sign(v) * Math.abs(v) ** e;

/** 左后视镜的镜片:第一人称在它上面贴真的后视画面。 */
export function mirrorGlass(shape: BodyShape): { centre: Vector3; points: Vector2[]; halfWidth: number; halfHeight: number } {
  const spec = MIRRORS[kindOf(shape.style).mirror];
  const [a, b, d] = spec.half;
  const centre = mirrorCentre(shape, b);
  // 比镜片靠外 2 毫米,盖在它上面。
  centre.z += -d + 0.006;
  const [w, h] = [a * 0.8, b * 0.8];
  const points = Array.from({ length: 40 }, (_, i) => {
    const q = (i / 40) * Math.PI * 2;
    return new Vector2(w * signed(Math.cos(q), 2 / spec.power), h * signed(Math.sin(q), 2 / spec.power));
  });
  return { centre, points, halfWidth: w, halfHeight: h };
}

function mirrorAssembly(shape: BodyShape, probes: Probes, bits: Bits): void {
  const { style } = shape;
  const spec = MIRRORS[kindOf(style).mirror];
  const [a, b, d] = spec.half;
  const centre = mirrorCentre(shape, b);
  const { z } = centre;
  /** 壳上一点:t 从后端面(0)到鼻尖(1),angle 绕纵轴。 */
  const point = (t: number, angle: number, grow = 1, dz = 0): Vector3 => {
    const u = Math.max(0, (t - 0.3) / 0.7);
    const s = (t < 0.3 ? 0.95 + (0.05 * t) / 0.3 : Math.max(0.03, Math.sqrt(1 - u ** 2.2))) * grow;
    return new Vector3(
      centre.x + a * s * signed(Math.cos(angle), 2 / spec.power) - 0.012 * u,
      centre.y + b * s * signed(Math.sin(angle), 2 / spec.power) + 0.01 * u,
      centre.z + d * (2 * t - 1) + dz,
    );
  };
  const ring = (f: (angle: number) => Vector3): Vector3[] => Array.from({ length: 28 }, (_, i) => f((i / 28) * Math.PI * 2));
  const shellGeo = loft([0, 0.15, 0.3, 0.45, 0.6, 0.72, 0.83, 0.92, 0.97, 1].map((t) => ring((q) => point(t, q))), true);
  const back = new Vector3(0, 0, -1);
  // 镜框和缩进去的镜面:镜片嵌在壳里,不是贴在后头的一块片。
  const bezel = loft([ring((q) => point(0, q)), ring((q) => point(0, q, 0.86)), ring((q) => point(0, q, 0.84, 0.014))], true, back);
  const glass = loft([ring((q) => point(0, q, 0.85, 0.01)), ring((q) => point(0, q, 0.02, 0.008))], true, back);
  const lens = loft(
    [0.3, 0.45, 0.6, 0.72, 0.82].map((t) => [-0.012, 0, 0.012].map((q) => point(t, q, 1.03))),
    false,
    OUT,
  );

  // 支臂:从车门上沿斜着撑到壳的内下角。
  const footH = beltAt(shape, z + 0.02) - 0.025;
  const foot = onSide(shape, probes, z + 0.02, footH, -0.008);
  const head = new Vector3(centre.x - a * 0.55, centre.y - b * 0.55, centre.z + 0.01);
  const arm = loft(
    [0, 0.35, 0.7, 1].map((t) => {
      const p = foot.clone().lerp(head, t);
      p.y += Math.sin(t * Math.PI) * 0.008;
      const thick = spec.arm * (1.3 - 0.45 * Math.sin(t * Math.PI));
      return Array.from({ length: 10 }, (_, i) => {
        const q = (i / 10) * Math.PI * 2;
        return new Vector3(p.x, p.y + thick * 0.7 * Math.sin(q), p.z + thick * 1.6 * Math.cos(q));
      });
    }),
    true,
  );
  const base = sidePatch(shape, probes, z + 0.02, footH, 0.06, 0.016, 0.004);

  bits.paint.push(shellGeo, mirrored(shellGeo));
  for (const g of [bezel, arm, base]) bits.trim.push(g, mirrored(g));
  bits.glass.push(glass, mirrored(glass));
  bits.amber.push(lens, mirrored(lens));
}

interface Trim {
  readonly paint: BufferGeometry;
  readonly trim: BufferGeometry;
  readonly glass: BufferGeometry;
  readonly amber: BufferGeometry;
}

const masters = { parked: new WeakMap<CarStyle, Trim>(), bare: new WeakMap<CarStyle, Trim>() };

function build(shape: BodyShape, shells: readonly BufferGeometry[], parked: boolean): Trim {
  const probes: Probes = { side: new Surface(shells, 2, 1, 0), top: new Surface(shells, 0, 2, 1) };
  const bits: Bits = { paint: [], trim: [], glass: [], amber: [] };
  mirrorAssembly(shape, probes, bits);
  // 把手只在车左算,车右镜像。
  const left: Bits = { paint: [], trim: [], glass: [], amber: [] };
  handles(shape, probes, left);
  intakes(shape, probes, left);
  for (const g of left.paint) bits.paint.push(g, mirrored(g));
  for (const g of left.trim) bits.trim.push(g, mirrored(g));
  sill(shape, probes, bits);
  cowl(shape, probes, bits);
  if (parked) wipers(shape, probes, bits);
  const merge = (list: BufferGeometry[]): BufferGeometry => {
    const merged = mergeGeometries(list);
    for (const g of list) g.dispose();
    return merged;
  };
  return { paint: merge(bits.paint), trim: merge(bits.trim), glass: merge(bits.glass), amber: merge(bits.amber) };
}

/** 装上全部小件。`shells` 是还没变形的车壳网格,用来查表面在哪。 */
export function addTrim(
  parent: Group,
  shape: BodyShape,
  shells: readonly BufferGeometry[],
  paint: Material,
  trim: Material,
  /** 雨刮停在原位。下雨时换成会动的那副(`windscreen.ts`),这里就不装。 */
  parked = true,
): void {
  const kept = parked ? masters.parked : masters.bare;
  let master = kept.get(shape.style);
  if (master === undefined) {
    master = build(shape, shells, parked);
    kept.set(shape.style, master);
  }
  // 镜面压暗:全金属全白的镜子朝着天空会烧成一块白斑。
  const mirror = new MeshStandardMaterial({ color: new Color(0.11, 0.13, 0.16), roughness: 0.05, metalness: 1 });
  const amber = new MeshStandardMaterial({ color: new Color(0.75, 0.3, 0.02), roughness: 0.2, metalness: 0.1 });
  const add = (geometry: BufferGeometry, material: Material, shadow: boolean): void => {
    const mesh = new Mesh(geometry.clone(), material);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    mesh.userData['damage'] = 'decal';
    parent.add(mesh);
  };
  add(master.paint, paint, true);
  add(master.trim, trim, false);
  add(master.glass, mirror, false);
  add(master.amber, amber, false);
}
