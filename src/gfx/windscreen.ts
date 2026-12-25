import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  type Color,
  DoubleSide,
  Group,
  type Material,
  Mesh,
  MeshStandardMaterial,
  ShaderMaterial,
  Vector3,
} from 'three';
import { WIPERS } from '../game/tuning';
import { Part } from './carShell';
import { nightPuff } from './nightLight';

/*
 * 挡风玻璃上的雨:水珠一颗颗落上来,雨刮扫过就没了,再慢慢攒回来;跑得快了水珠被风往上推。
 *
 * 玻璃是一张微微鼓起的弯面。先在它上面铺一张平面坐标(左右、顺着玻璃往上),再拟合出弯面离
 * 平面多远。雨刮在平面坐标里转,顶点着色器把它贴到弯面上;一个点「多久之前被刮过」从雨刮的
 * 摆动直接反解,不用存状态,倒带也对。
 *
 * 侧窗和后窗也挂水珠,没有雨刮:平面坐标换成(车长方向, 高),跑起来水珠被风往车尾带。
 */

interface Bow {
  readonly origin: Vector3;
  readonly up: Vector3;
  readonly out: Vector3;
  /** 离平面多远 = a + b·x² + c·s + d·s²。 */
  readonly curve: readonly [number, number, number, number];
}

const v = new Vector3();
const n = new Vector3();
const m = new Vector3();

/** 从座舱壳里取出玻璃:朝前的那块,和其余几块(侧窗、后窗)。 */
function panes(shell: BufferGeometry): { front: number[]; rest: number[] } {
  const position = shell.getAttribute('position');
  const normal = shell.getAttribute('normal');
  const index = shell.getIndex();
  const front: number[] = [];
  const rest: number[] = [];
  for (const group of shell.groups) {
    if (group.materialIndex !== Part.Glass) continue;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const corners = [0, 1, 2].map((k) => (index === null ? i + k : index.getX(i + k)));
      n.set(0, 0, 0);
      for (const c of corners) n.add(v.fromBufferAttribute(normal, c));
      n.normalize();
      const picked = n.z > 0.3 && Math.abs(n.x) < 0.6 ? front : rest;
      for (const c of corners) picked.push(position.getX(c), position.getY(c), position.getZ(c));
    }
  }
  return { front, rest };
}

/** 四个未知数的最小二乘。 */
function solve(rows: readonly (readonly number[])[]): [number, number, number, number] {
  const table = Array.from({ length: 4 }, (_, i) => Array.from({ length: 5 }, (_, j) => rows.reduce((sum, r) => sum + (r[i] as number) * (r[j] as number), i === j ? 1e-9 : 0)));
  for (let i = 0; i < 4; i++) {
    const pivot = table[i] as number[];
    for (let k = 0; k < 4; k++) {
      if (k === i) continue;
      const row = table[k] as number[];
      const by = (row[i] as number) / (pivot[i] as number);
      for (let j = 0; j < 5; j++) row[j] = (row[j] as number) - by * (pivot[j] as number);
    }
  }
  return table.map((row, i) => (row[4] as number) / (row[i] as number)) as [number, number, number, number];
}

function measure(points: readonly number[]): Bow {
  let low = new Vector3(0, Infinity, 0);
  let high = new Vector3(0, -Infinity, 0);
  for (let i = 0; i < points.length; i += 3) {
    v.fromArray(points, i);
    if (Math.abs(v.x) > 0.12) continue;
    if (v.y < low.y) low = v.clone();
    if (v.y > high.y) high = v.clone();
  }
  low.x = 0;
  high.x = 0;
  const up = high.sub(low).normalize();
  const out = new Vector3(1, 0, 0).cross(up).negate();
  if (out.y < 0) out.negate();
  const rows: number[][] = [];
  for (let i = 0; i < points.length; i += 3) {
    v.fromArray(points, i).sub(low);
    const s = v.dot(up);
    rows.push([1, v.x * v.x, s, s * s, v.dot(out)]);
  }
  return { origin: low, up, out, curve: solve(rows) };
}

const vec = (c: readonly number[]): string => c.map((x) => x.toFixed(5)).join(', ');

const SWEEP = /* glsl */ `
  uniform float time;
  // 雨刮这一趟动不动。
  uniform float wiping;
  // 雨刮停在 0,扫到底是 1。
  float wiperAt() { return wiping * (0.5 - 0.5 * cos(time * ${((Math.PI * 2) / WIPERS.period).toFixed(5)})); }
`;

const DROPS = {
  vertexShader: /* glsl */ `
    ${nightPuff.declare}
    attribute vec3 spot;
    varying vec3 vPane;
    varying vec3 vLit;
    void main() {
      vPane = spot;
      vec4 at = modelMatrix * vec4(position, 1.0);
      vLit = puffLight(at.xyz);
      gl_Position = projectionMatrix * viewMatrix * at;
    }`,
  fragmentShader: /* glsl */ `
    ${SWEEP}
    uniform float flow;
    uniform float strength;
    uniform vec3 above;
    uniform vec3 below;
    varying vec3 vPane;
    varying vec3 vLit;
    vec2 vSpot;
    float hash(vec2 p) {
      vec3 q = fract(vec3(p.xyx) * 0.1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }
    // 这一点多少秒之前被刮过;雨刮够不着的地方返回很大的数。
    float dryFor(vec2 pivot, float blade) {
      if (wiping < 0.5) return 99.0;
      vec2 d = vSpot - pivot;
      float r = length(d);
      if (r < ${WIPERS.inner.toFixed(3)} || r > ${WIPERS.inner.toFixed(3)} + blade) return 99.0;
      float k = (atan(d.y, d.x) - ${WIPERS.rest.toFixed(4)}) / ${(WIPERS.swept - WIPERS.rest).toFixed(4)};
      if (k < 0.0 || k > 1.0) return 99.0;
      float a = acos(1.0 - 2.0 * k) / 6.2831853;
      float now = fract(time / ${WIPERS.period.toFixed(3)});
      return min(fract(now - a), fract(now + a)) * ${WIPERS.period.toFixed(3)};
    }
    // 一层水珠:xy 是珠子表面朝哪边斜,z 是盖住没有。
    vec3 drops(vec2 p, float size, float keep, float seed, float age) {
      vec2 q = p / size;
      vec2 cell = floor(q);
      float slot = hash(cell + seed);
      // 每颗在自己的时候冒出来:刚刮过一颗都没有。
      float born = hash(cell + seed + 17.0) * 7.0 / max(strength, 0.2);
      if (slot > keep * min(1.0, strength * 2.0) || age < born) return vec3(0.0);
      float beat = floor(time * 0.21 + slot * 9.0);
      vec2 mid = vec2(hash(cell + beat + seed), hash(cell - beat + seed + 5.0));
      float r = (0.16 + 0.24 * mid.x) * min(1.0, (age - born) * 3.0 + 0.35);
      vec2 d = fract(q) - (0.4 + 0.2 * mid);
      // 不是正圆。
      d += 0.05 * vec2(sin(q.y * 9.0 + slot * 20.0), sin(q.x * 8.0 + slot * 30.0));
      float l = length(d) / r;
      return vec3(d / r, 1.0 - smoothstep(0.82, 1.0, l));
    }
    void main() {
      vSpot = vPane.xy;
      bool side = vPane.z > 0.5;
      float age = side ? 99.0 : min(dryFor(vec2(${vec(WIPERS.pivots[0])}), ${WIPERS.blades[0].toFixed(3)}), dryFor(vec2(${vec(WIPERS.pivots[1])}), ${WIPERS.blades[1].toFixed(3)}));
      // 前挡风上往上爬,侧窗上往车尾走。
      vec2 run = side ? vec2(vSpot.x * 0.62 + flow, vSpot.y) : vec2(vSpot.x, vSpot.y * 0.62 - flow);
      vec3 big = drops(run, 0.017, 0.36, 3.0, age);
      vec3 mid = drops(vSpot, 0.0085, 0.42, 41.0, age);
      vec3 fine = drops(vSpot, 0.0042, 0.36, 83.0, age * 1.6);
      vec3 drop = big.z > 0.02 ? big : mid.z > 0.02 ? mid : fine;
      // 水珠是个小凸透镜,里面的景物是倒着的:上半暗、下半亮,边上一圈黑。
      float l = dot(drop.xy, drop.xy);
      vec3 seen = mix(above, below, smoothstep(-0.55, 0.45, drop.y));
      seen *= 1.0 - 0.65 * smoothstep(0.35, 0.95, l);
      seen += above * 1.1 * smoothstep(0.22, 0.0, length(drop.xy - vec2(-0.25, 0.45)));
      // 刮过之后留一层水膜,一两下就干。
      float smear = age < 1.0 ? 0.07 * (1.0 - age) : 0.0;
      float a = max(drop.z * 0.72, smear + 0.035 * min(1.0, strength * 2.0));
      gl_FragColor = vec4(mix(above * 0.8, seen, step(0.02, drop.z)) * vLit, a);
    }`,
};

/** 一片雨刮(臂加胶条),摆在平面坐标里:x 沿着刮臂往外,y 是宽,z 是离玻璃多高。 */
function wiperGeometry(length: number): BufferGeometry {
  const reach = WIPERS.inner + length;
  const positions: number[] = [];
  const box = (x0: number, x1: number, w: number, z0: number, z1: number, y = 0): void => {
    const g = new BoxGeometry(x1 - x0, w, z1 - z0, 14, 1, 1).toNonIndexed();
    g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
    positions.push(...(g.getAttribute('position').array as Float32Array));
    g.dispose();
  };
  box(WIPERS.inner, reach, 0.007, 0.002, 0.012);
  box(WIPERS.inner + 0.03, reach - 0.03, 0.013, 0.012, 0.019);
  box(-0.03, WIPERS.inner + length * 0.5, 0.016, 0.022, 0.032);
  box(-0.03, 0.03, 0.036, 0.004, 0.034);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.computeVertexNormals();
  return geometry;
}

export class Windscreen {
  readonly group = new Group();
  /** 水珠跟着玻璃一起变形。 */
  readonly glass: Mesh;
  private readonly time = { value: 0 };
  private readonly flow = { value: 0 };
  private readonly strength: { value: number };
  private readonly wiping = { value: 1 };
  private readonly most: number;
  private readonly materials: Material[] = [];

  /** `sky`、`road`:水珠里映出来的天和地。 */
  constructor(cabin: BufferGeometry, strength: number, sky: Color, road: Color) {
    this.group.name = 'windscreen';
    this.strength = { value: strength };
    this.most = strength;
    const { front: points, rest } = panes(cabin);
    const bow = measure(points);
    const geometry = new BufferGeometry();
    const all = [...points, ...rest];
    const spot = new Float32Array(all.length);
    const lifted = new Float32Array(all.length);
    const outward = new Vector3();
    for (let i = 0; i < all.length; i += 3) {
      v.fromArray(all, i);
      if (i < points.length) {
        n.copy(v).addScaledVector(bow.out, 0.0025).toArray(lifted, i);
        v.sub(bow.origin);
        spot.set([v.x, v.dot(bow.up), 0], i);
        continue;
      }
      // 每三个点一个面:沿这个面自己的法线抬起来。
      const face = i - (i % 9);
      outward.fromArray(all, face + 3).sub(n.fromArray(all, face));
      outward.cross(m.fromArray(all, face + 6).sub(n)).normalize();
      n.copy(v).addScaledVector(outward, 0.0025).toArray(lifted, i);
      // 后窗的左右两半和侧窗用同一套坐标会撞在一起,用 x 错开。
      spot.set(Math.abs(outward.x) > 0.5 ? [v.z, v.y, 1] : [v.x + 5, v.y, 1], i);
    }
    geometry.setAttribute('position', new BufferAttribute(lifted, 3));
    geometry.setAttribute('spot', new BufferAttribute(spot, 3));
    // 车损按法线挑往哪边凹。
    geometry.computeVertexNormals();
    const material = new ShaderMaterial({
      ...DROPS,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: {
        ...nightPuff.uniforms,
        time: this.time,
        flow: this.flow,
        wiping: this.wiping,
        strength: this.strength,
        above: { value: sky },
        below: { value: road },
      },
    });
    this.materials.push(material);
    this.glass = new Mesh(geometry, material);
    this.glass.renderOrder = 4;
    Object.assign(this.glass, { isLine2: true });
    this.group.add(this.glass);

    WIPERS.pivots.forEach((pivot, i) => {
      const blade = wiperGeometry(WIPERS.blades[i] ?? WIPERS.blades[0]);
      const rubber = new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.55 });
      rubber.onBeforeCompile = (shader) => {
        shader.uniforms['time'] = this.time;
        shader.uniforms['wiping'] = this.wiping;
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            /* glsl */ `#include <common>
            ${SWEEP}
            const vec3 wX = vec3(1.0, 0.0, 0.0);
            const vec3 wUp = vec3(${vec(bow.up.toArray())});
            const vec3 wOut = vec3(${vec(bow.out.toArray())});
            vec2 wiperTurn(vec2 p) {
              float a = mix(${WIPERS.rest.toFixed(4)}, ${WIPERS.swept.toFixed(4)}, wiperAt());
              return vec2(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a));
            }`,
          )
          .replace(
            '#include <beginnormal_vertex>',
            /* glsl */ `vec2 wn = wiperTurn(normal.xy);
            vec3 objectNormal = wX * wn.x + wUp * wn.y + wOut * normal.z;`,
          )
          .replace(
            '#include <begin_vertex>',
            /* glsl */ `vec2 wp = wiperTurn(position.xy) + vec2(${vec(pivot)});
            const vec4 wc = vec4(${vec(bow.curve)});
            float bowed = wc.x + wc.y * wp.x * wp.x + wc.z * wp.y + wc.w * wp.y * wp.y;
            vec3 transformed = vec3(${vec(bow.origin.toArray())}) + wX * wp.x + wUp * wp.y + wOut * (bowed + position.z);`,
          );
      };
      rubber.customProgramCacheKey = () => `wiper-${vec(pivot)}-${vec(bow.curve)}`;
      const mesh = new Mesh(blade, rubber);
      // 形状全在着色器里,包围球不对;影子也懒得配一份。
      mesh.frustumCulled = false;
      mesh.userData['damage'] = 'fixed';
      this.materials.push(rubber);
      this.group.add(mesh);
    });
  }

  /** `flow`:水珠被风推着爬了多远(米)。`share`:雨有最大时的几分之几;`wiping`:雨刮这一趟动不动。 */
  update(seconds: number, flow: number, share = 1, wiping = true): void {
    this.strength.value = this.most * share;
    this.wiping.value = wiping ? 1 : 0;
    this.time.value = seconds;
    this.flow.value = flow % 100;
  }
}
