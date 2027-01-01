import { type BufferGeometry, CatmullRomCurve3, CylinderGeometry, PlaneGeometry, Quaternion, TubeGeometry, Vector3 } from 'three';
import { clamp, lerp } from '../core/mathx';

/** 头盔的各种料。原点在头的正中,+Z 朝前,单位米。 */
export interface HelmetParts {
  /** 白底漆、撞色漆、镜片、黑色的胶条和塑料件。 */
  readonly shell: BufferGeometry[];
  readonly crest: BufferGeometry[];
  readonly visor: BufferGeometry[];
  readonly trim: BufferGeometry[];
}

/**
 * 从下往上的横截面:[高, 前伸, 后伸, 半宽]。照封闭座舱用的全盔量的比例:下巴比额头多探出
 * 三厘米多,后脑最鼓的地方偏高,往下收进脖子。从球上推出来的怎么看都是球。
 */
const RINGS: readonly (readonly [number, number, number, number])[] = [
  [-0.138, 0.112, 0.078, 0.084],
  [-0.128, 0.146, 0.091, 0.096],
  [-0.1, 0.168, 0.1, 0.105],
  [-0.07, 0.169, 0.11, 0.111],
  [-0.035, 0.151, 0.122, 0.117],
  [0.02, 0.139, 0.134, 0.122],
  [0.06, 0.131, 0.138, 0.121],
  [0.088, 0.116, 0.132, 0.113],
  [0.112, 0.09, 0.112, 0.095],
  [0.128, 0.058, 0.08, 0.067],
  [0.1345, 0.038, 0.055, 0.046],
  [0.1385, 0, 0, 0],
];

const LOW = (RINGS[0] as (typeof RINGS)[number])[0];
const HIGH = (RINGS[RINGS.length - 1] as (typeof RINGS)[number])[0];

/** 壳面上的一点。`az` 从正前方往 +X 转,`h` 是高度,`lift` 是离壳面多远。 */
function surface(az: number, h: number, lift: number): Vector3 {
  const y = clamp(h, LOW, HIGH);
  let i = 0;
  while (i < RINGS.length - 2 && y > (RINGS[i + 1] as (typeof RINGS)[number])[0]) i++;
  const a = RINGS[i] as (typeof RINGS)[number];
  const b = RINGS[i + 1] as (typeof RINGS)[number];
  const t = (y - a[0]) / (b[0] - a[0]);
  const before = RINGS[Math.max(0, i - 1)] as (typeof RINGS)[number];
  const after = RINGS[Math.min(RINGS.length - 1, i + 2)] as (typeof RINGS)[number];
  // 过各个截面的光滑曲线:直线连起来会留下一圈圈的棱。最顶上那一格要收成圆头,按椭圆走。
  const at = (k: 1 | 2 | 3): number => {
    if (i === RINGS.length - 2) return a[k] * Math.sqrt(Math.max(0, 1 - t * t));
    const span = b[0] - a[0];
    const m0 = i === 0 ? b[k] - a[k] : ((b[k] - before[k]) / (b[0] - before[0])) * span;
    const m1 = ((after[k] - a[k]) / (after[0] - a[0])) * span;
    const s2 = t * t;
    const s3 = s2 * t;
    return (2 * s3 - 3 * s2 + 1) * a[k] + (s3 - 2 * s2 + t) * m0 + (3 * s2 - 2 * s3) * b[k] + (s3 - s2) * m1;
  };
  const front = at(1);
  const back = at(2);
  const half = at(3);
  const s = Math.sin(az);
  const c = Math.cos(az);
  // 下巴那一段俯视是尖的,眼睛以上是圆的。
  const point = c > 0 ? clamp((-0.02 - y) / 0.05, 0, 1) * 0.22 : 0;
  const x = half * Math.sign(s) * Math.abs(s) ** (1 + point);
  const z = c > 0 ? front * c ** (1 - point * 0.6) : back * c;
  // 底口前低后高。
  const tilt = -0.012 * c * clamp((-0.06 - y) / 0.07, 0, 1);
  const out = new Vector3(x / half ** 2 || 0, (y - 0.01) / 0.019, z / (c > 0 ? front : back) ** 2 || 0);
  if (!Number.isFinite(out.x) || !Number.isFinite(out.z)) out.set(0, 1, 0);
  return new Vector3(x, y + tilt, z).addScaledVector(out.normalize(), lift);
}

/** 由参数面铺一张网格,`u` 往 +X、`v` 往上时正面朝外。 */
function patch(nu: number, nv: number, at: (u: number, v: number) => Vector3): BufferGeometry {
  const g = new PlaneGeometry(1, 1, nu, nv);
  const p = g.getAttribute('position');
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const q = at(i / nu, 1 - j / nv);
      p.setXYZ(j * (nu + 1) + i, q.x, q.y, q.z);
    }
  }
  g.computeVertexNormals();
  return g;
}

const UP = new Vector3(0, 1, 0);

function bar(from: Vector3, to: Vector3, radius: number): BufferGeometry {
  const axis = to.clone().sub(from);
  const g = new CylinderGeometry(radius, radius, axis.length(), 14);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(UP, axis.normalize()));
  const mid = from.clone().add(to).multiplyScalar(0.5);
  return g.translate(mid.x, mid.y, mid.z);
}

/** 贴在壳面上的一条,两头可以收窄。 */
const band = (from: number, to: number, low: (u: number) => number, high: (u: number) => number, lift: number, nu = 28): BufferGeometry =>
  patch(nu, 4, (u, v) => surface(lerp(from, to, u), lerp(low(u), high(u), v), lift));

/** 一顶全盔:探出去的下巴护条、视窗和镜片、转轴、进气口、尾翼、颈托拉带。 */
export function createHelmet(): HelmetParts {
  const shell: BufferGeometry[] = [];
  const crest: BufferGeometry[] = [];
  const visor: BufferGeometry[] = [];
  const trim: BufferGeometry[] = [];

  // 高度在头顶要排密:那里一圈圈收得快,排稀了是个平顶。
  shell.push(patch(64, 48, (u, v) => surface(u * Math.PI * 2, lerp(LOW, HIGH, Math.sin((v * Math.PI) / 2)), 0)));
  trim.push(band(0, Math.PI * 2, () => LOW, () => LOW + 0.011, 0.003, 56));

  // 视窗:两端收成圆角。镜片比胶条鼓,上沿一道遮阳条。
  const PORT = 1.36;
  const round = (u: number): number => Math.sqrt(Math.max(0, 1 - Math.abs(u * 2 - 1) ** 7));
  const window = (half: number, low: number, high: number, lift: number): BufferGeometry => {
    const mid = (low + high) / 2;
    const reach = (high - low) / 2;
    return patch(36, 8, (u, v) => surface((u * 2 - 1) * half, mid + (v * 2 - 1) * reach * round(u), lift));
  };
  trim.push(window(PORT, -0.034, 0.07, 0.0015));
  visor.push(window(PORT - 0.05, -0.029, 0.065, 0.0055));
  crest.push(band(-1.12, 1.12, () => 0.046, () => 0.063, 0.0068));
  for (const s of [-1, 1]) {
    const at = surface(s * 1.4, 0.018, 0);
    trim.push(bar(at.clone().setX(at.x - s * 0.004), at.clone().setX(at.x + s * 0.008), 0.017));
    visor.push(bar(at.clone().setX(at.x + s * 0.006), at.clone().setX(at.x + s * 0.0095), 0.008));
  }

  // 下巴:正中一个大进气口,两侧各一道斜的。
  trim.push(band(-0.2, 0.2, () => -0.098, () => -0.078, 0.002, 8));
  visor.push(band(-0.17, 0.17, () => -0.095, () => -0.081, 0.003, 8));
  for (const s of [-1, 1]) {
    const from = s > 0 ? 0.36 : -0.72;
    visor.push(band(from, from + 0.36, (u) => -0.1 + 0.012 * (s > 0 ? u : 1 - u), (u) => -0.088 + 0.018 * (s > 0 ? u : 1 - u), 0.002, 8));
  }
  // 额头上两个进气道:贴着壳鼓起来,口子朝前。
  for (const s of [-1, 1]) {
    const hood = (v: number): number => 0.001 + 0.012 * Math.sin(Math.PI * clamp(1 - v, 0, 1) ** 0.6) * (1 - v * 0.4);
    trim.push(patch(8, 10, (u, v) => {
      const edge = Math.sqrt(Math.max(0, 1 - (u * 2 - 1) ** 4));
      return surface(s * 0.42 + (u - 0.5) * 0.36, 0.084 + v * 0.036, hood(v) * edge + 0.0008);
    }));
  }

  // 尾翼:后脑上一道往后挑的边,上下两面。
  const SPAN = 1.15;
  const wing = (u: number): number => Math.sqrt(Math.max(0, 1 - Math.abs(u * 2 - 1) ** 3));
  const tail = (u: number): Vector3 => surface(Math.PI + (u * 2 - 1) * SPAN, 0.052, 0.001 + 0.024 * wing(u));
  const root = (u: number, h: number): Vector3 => surface(Math.PI + (u * 2 - 1) * SPAN, h, 0.0008);
  crest.push(patch(26, 4, (u, v) => tail(u).lerp(root(u, 0.05 + 0.04 * wing(u)), v)));
  trim.push(patch(26, 4, (u, v) => root(u, 0.05 - 0.02 * wing(u)).lerp(tail(u), v)));

  // 涂装:头顶一宽两窄,绕过耳朵收到尾翼底下的一道,下巴下半截整个换色。
  const over = (center: number, width: number): BufferGeometry =>
    patch(4, 26, (u, v) => {
      // 从额头翻到后脑:按前后距离取点,头顶不会挤成一团。
      const z = lerp(0.104, -0.116, v);
      const x = center + (u - 0.5) * width * (0.85 + 0.3 * v);
      const az = Math.atan2(x, z);
      const far = Math.hypot(x, z);
      let low = 0.06;
      let high = HIGH;
      for (let k = 0; k < 22; k++) {
        const mid = (low + high) / 2;
        const p = surface(az, mid, 0);
        if (Math.hypot(p.x, p.z) > far) low = mid;
        else high = mid;
      }
      return surface(az, low, 0.0009);
    });
  crest.push(over(0, 0.034), over(0.03, 0.007), over(-0.03, 0.007));
  for (const s of [-1, 1]) {
    const a = s > 0 ? 1.5 : Math.PI * 2 - 1.5 - 1.5;
    const k = (u: number): number => (s > 0 ? u : 1 - u);
    crest.push(band(a, a + 1.5, (u) => -0.036 + 0.05 * k(u), (u) => 0.004 + 0.022 * k(u), 0.0009));
    trim.push(band(a, a + 1.5, (u) => -0.046 + 0.05 * k(u), (u) => -0.04 + 0.05 * k(u), 0.0009));
  }
  crest.push(band(-1.5, 1.5, () => LOW + 0.011, (u) => -0.108 - 0.019 * Math.abs(u * 2 - 1) ** 2, 0.0009));

  // 颈托的拉带:耳后的锚点往下、往后扣到肩上。
  for (const s of [-1, 1]) {
    const from = surface(s * 1.95, -0.062, 0);
    trim.push(bar(from.clone().setX(from.x - s * 0.002), from.clone().setX(from.x + s * 0.007), 0.0085));
    trim.push(new TubeGeometry(new CatmullRomCurve3([from.clone().setX(from.x + s * 0.005), new Vector3(s * 0.108, -0.13, -0.075), new Vector3(s * 0.088, -0.19, -0.1)]), 8, 0.0045, 6));
  }
  return { shell, crest, visor, trim };
}
