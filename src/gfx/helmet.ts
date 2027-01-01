import { type BufferGeometry, CatmullRomCurve3, CylinderGeometry, PlaneGeometry, Quaternion, TubeGeometry, Vector3 } from 'three';
import { clamp, lerp } from '../core/mathx';

/** 头盔的各种料。原点在头的正中,+Z 朝前,单位米。 */
export interface HelmetParts {
  /** 白底漆、撞色漆、镜片、黑色的胶条和塑料件、金属件。 */
  readonly shell: BufferGeometry[];
  readonly crest: BufferGeometry[];
  readonly visor: BufferGeometry[];
  readonly trim: BufferGeometry[];
  readonly metal: BufferGeometry[];
}

/** 轮廓是照耐力赛车手真头盔的近侧面照片量的,量的时候用像素;这是一个像素多少米(全长 32 厘米)。 */
const PX = 0.32 / 900;
/** 照片上的高度换成离头正中多高。 */
const up = (row: number): number => (465 - row) * PX;

/**
 * 从下往上的横截面:[照片上的行, 前缘的列, 后缘的列, 半宽(米)]。
 * 真头盔不是球:下巴几乎竖直、占总高近四成;眼睛那一段往后斜二十几度,一直连到额头;
 * 后脑最鼓的地方和转轴一样高,往下收进脖子。
 */
const TRACED: readonly (readonly [number, number, number, number])[] = [
  [850, 116, 842, 0.089],
  [800, 104, 868, 0.096],
  [750, 97, 898, 0.102],
  [700, 92, 926, 0.107],
  [650, 90, 949, 0.111],
  [600, 92, 966, 0.1145],
  [566, 102, 976, 0.117],
  [545, 124, 981, 0.1185],
  [500, 143, 988, 0.121],
  [450, 165, 991, 0.123],
  [400, 187, 989, 0.1235],
  [350, 211, 981, 0.1225],
  [300, 237, 965, 0.119],
  [250, 268, 936, 0.1125],
  [200, 308, 893, 0.1015],
  [160, 352, 842, 0.087],
  [130, 400, 788, 0.0705],
  [105, 456, 719, 0.0505],
  [88, 516, 649, 0.029],
  [80, 575, 575, 0],
];

const RINGS = TRACED.map(([row, front, back, half]) => [up(row), (575 - front) * PX, (back - 575) * PX, half] as const);

const LOW = up(850);
const HIGH = up(80);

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
  const reach = c > 0 ? front : back;
  const out = new Vector3(s / half, (y - 0.01) / 0.019, c / reach);
  if (!Number.isFinite(out.x) || !Number.isFinite(out.z)) out.set(0, 1, 0);
  return new Vector3(half * s, y, reach * c).addScaledVector(out.normalize(), lift);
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
  const g = new CylinderGeometry(radius, radius, axis.length(), 28);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(UP, axis.normalize()));
  const mid = from.clone().add(to).multiplyScalar(0.5);
  return g.translate(mid.x, mid.y, mid.z);
}

/** 绕一整圈的面:接缝放在后脑,两头的法线取平均,不留折痕。 */
function wrap(nv: number, at: (az: number, v: number) => Vector3): BufferGeometry {
  const nu = 72;
  const g = patch(nu, nv, (u, v) => at(Math.PI * (u * 2 - 1), v));
  const n = g.getAttribute('normal');
  const a = new Vector3();
  const b = new Vector3();
  for (let j = 0; j <= nv; j++) {
    const first = j * (nu + 1);
    a.fromBufferAttribute(n, first).add(b.fromBufferAttribute(n, first + nu)).normalize();
    n.setXYZ(first, a.x, a.y, a.z);
    n.setXYZ(first + nu, a.x, a.y, a.z);
  }
  return g;
}

/** 过一串 [x, y] 的光滑曲线。 */
function curve(points: readonly (readonly [number, number])[]): (x: number) => number {
  const line = new CatmullRomCurve3(points.map(([x, y]) => new Vector3(x, y, 0)), false, 'centripetal');
  const table = line.getPoints(120);
  return (x) => {
    let i = 1;
    while (i < table.length - 1 && (table[i] as Vector3).x < x) i++;
    const a = table[i - 1] as Vector3;
    const b = table[i] as Vector3;
    return lerp(a.y, b.y, clamp((x - a.x) / Math.max(1e-6, b.x - a.x), 0, 1));
  };
}

/** 壳面上沿一条路画的带子。路是 [方位角, 行],`width` 给每一处的半宽(米)。 */
function ribbon(path: readonly (readonly [number, number])[], width: (u: number) => number, lift: number, side: number): BufferGeometry {
  const line = new CatmullRomCurve3(path.map(([az, row]) => new Vector3(az, up(row) * 8, 0)), false, 'centripetal');
  const at = (u: number): Vector3 => {
    const q = line.getPoint(clamp(u, 0, 1));
    return new Vector3(q.x, q.y / 8, 0);
  };
  const g = patch(72, 3, (u, v) => {
    // 左边那一条反着走,正面才朝外。
    const t = side > 0 ? u : 1 - u;
    const q = at(t);
    const a = at(t - 0.004);
    const b = at(t + 0.004);
    const around = 0.13;
    const dx = (b.x - a.x) * around;
    const dy = b.y - a.y;
    const n = Math.hypot(dx, dy) || 1;
    const w = (v * 2 - 1) * width(t);
    return surface(side * (q.x - ((dy / n) * w) / around), q.y + (dx / n) * w, lift);
  });
  return g;
}

/** 贴在壳面上的一条,上下沿各自给高度。 */
const band = (from: number, to: number, low: (u: number) => number, high: (u: number) => number, lift: number, nu = 28): BufferGeometry =>
  patch(nu, 4, (u, v) => surface(lerp(from, to, u), lerp(low(u), high(u), v), lift));

/**
 * 一顶封闭座舱用的全盔。除了轮廓,镜片的边、转轴、颈托锚点、进气口、底边胶条的位置和大小
 * 都是从同一张照片上量的(侧面的点按镜头比头盔高十度左右折算过)。
 */
export function createHelmet(): HelmetParts {
  const shell: BufferGeometry[] = [];
  const crest: BufferGeometry[] = [];
  const visor: BufferGeometry[] = [];
  const trim: BufferGeometry[] = [];
  const metal: BufferGeometry[] = [];

  // 高度在头顶要排密:那里一圈圈收得快,排稀了是个平顶。
  shell.push(wrap(60, (az, v) => surface(az, lerp(LOW, HIGH, Math.sin((v * Math.PI) / 2)), 0)));
  // 底边一圈厚胶条,往里翻。
  trim.push(
    wrap(6, (az, v) => surface(az, LOW + v * 0.0125, 0.0036 * Math.sqrt(Math.sin(Math.PI * clamp(v, 0.02, 0.98))))),
    wrap(2, (az, v) => {
      const p = surface(az, LOW, 0.001);
      return p.set(p.x * lerp(0.78, 1, v), p.y, p.z * lerp(0.78, 1, v));
    }),
  );

  // 镜片:罩在壳外面的单独一片。下沿在侧面往下兜,再收到转轴后面,两头是圆的。
  const END = 1.76;
  const top = curve([[-0.5, up(312)], [0, up(300)], [0.5, up(312)], [1.1, up(336)], [END, up(348)]]);
  const bottom = curve([[-0.3, up(560)], [0, up(548)], [0.3, up(560)], [0.62, up(588)], [0.85, up(590)], [1.15, up(560)], [1.45, up(505)], [END, up(462)]]);
  const rim = (grow: number, lift: number): ((u: number, v: number) => Vector3) =>
    (u, v) => {
      // 往两头排密:圆角那一小段要圆。
      const x = Math.sin(((u * 2 - 1) * Math.PI) / 2) * (END + grow / 0.13);
      const ax = Math.min(END, Math.abs(x));
      const hi = top(ax) + grow;
      const lo = bottom(ax) - grow;
      // 两头的圆角:半径就是那儿的半高。
      const radius = (top(END) - bottom(END)) / 2 + grow;
      const into = clamp((Math.abs(x) - (END + grow / 0.13 - radius / 0.13)) / (radius / 0.13), 0, 1);
      const open = Math.sqrt(Math.max(0, 1 - into * into));
      const mid = (hi + lo) / 2;
      return surface(x, mid + ((hi - lo) / 2) * open * (v * 2 - 1), lift);
    };
  const glass = (grow: number, lift: number): BufferGeometry => patch(96, 12, rim(grow, lift));
  trim.push(glass(0.003, 0.0012));
  visor.push(glass(0, 0.0056));
  // 镜片有厚度:沿着上下两条边补一圈侧壁。
  const inner = rim(0.0004, 0.001);
  const outer = rim(0, 0.0056);
  visor.push(patch(96, 1, (u, v) => outer(u, 1).lerp(inner(u, 1), v)), patch(96, 1, (u, v) => inner(u, 0).lerp(outer(u, 0), v)));
  // 镜片上三分之一的遮阳条,两头竖着切断。
  const strip = 1.16;
  shell.push(band(-strip, strip, (u) => lerp(top(Math.abs(u * 2 - 1) * strip), bottom(0), 0.36), (u) => top(Math.abs(u * 2 - 1) * strip) - 0.0016, 0.0064, 40));

  for (const s of [-1, 1]) {
    /** 贴着壳的一个圆盘,`from`、`to` 是离壳面多远。 */
    const disc = (az: number, row: number, radius: number, from: number, to: number): BufferGeometry =>
      bar(surface(s * az, up(row), from), surface(s * az, up(row), to), radius);
    // 转轴:大金属盘,盘心再高一点。前面是锁镜片的黑旋钮,镜片下沿是掀镜片的小钮。
    metal.push(disc(1.6, 404, 0.0135, 0.004, 0.0078), disc(1.6, 404, 0.0122, 0.0078, 0.0086), disc(1.6, 404, 0.0072, 0.0086, 0.0104));
    trim.push(disc(1.6, 404, 0.0083, 0.0086, 0.0089));
    trim.push(disc(1.26, 428, 0.0112, 0.005, 0.0105), disc(0.92, 566, 0.0068, 0.005, 0.0115));
    metal.push(disc(1.26, 428, 0.0066, 0.0105, 0.0112));
    // 颈托锚点:耳朵后下方,一大一小两层。
    metal.push(disc(2.02, 676, 0.0172, -0.002, 0.0035), disc(2.02, 676, 0.0098, 0.0035, 0.0088));
    metal.push(disc(1.36, 612, 0.0046, -0.001, 0.0022));
    const from = surface(s * 2.02, up(676), 0.008);
    trim.push(new TubeGeometry(new CatmullRomCurve3([from, new Vector3(s * 0.112, -0.118, -0.082), new Vector3(s * 0.09, -0.185, -0.108)]), 8, 0.0045, 6));

    // 下巴两侧各一道细进气缝,紧挨着镜片下沿。
    trim.push(ribbon([[0.2, 588], [0.34, 594], [0.48, 604]], () => 0.0032, 0.001, s));
    // 额角上的小导风包,中间一个孔。
    shell.push(patch(14, 14, (u, v) => surface(s * (0.86 + (u - 0.5) * 0.34), up(lerp(222, 176, v)), 0.0062 * Math.max(0, 1 - (u * 2 - 1) ** 2 - (v * 2 - 1) ** 2) ** 1.3 - 0.0002)));
    trim.push(disc(0.84, 200, 0.0032, 0.003, 0.0056));
    // 头顶两道导流棱,从额头往后越来越高,到后脑切断。
    const ridge = (t: number): Vector3 => new Vector3(s * lerp(0.03, 0.045, t), 0, lerp(0.03, -0.088, t));
    shell.push(
      patch(8, 20, (u, v) => {
        const c = ridge(v);
        const x = c.x + (u - 0.5) * 0.03;
        const lift = 0.0085 * Math.sin(Math.PI * u) ** 1.4 * Math.sin((Math.PI / 2) * v);
        return dome(x, c.z, lift + 0.0002);
      }),
    );
  }

  // 后脑的导流板:贴着壳长出来,越往后离得越远,下沿切齐。
  const SPAN = 1.02;
  const fade = (u: number): number => Math.sqrt(Math.max(0, 1 - Math.abs(u * 2 - 1) ** 2.4));
  const az = (u: number): number => Math.PI + (u * 2 - 1) * SPAN;
  const lip = (u: number): Vector3 => surface(az(u), up(238), 0.0005 + 0.013 * fade(u));
  shell.push(patch(30, 8, (u, v) => surface(az(u), up(lerp(238, 150, v)), 0.0005 + 0.013 * fade(u) * (1 - v) ** 1.3)));
  trim.push(patch(30, 2, (u, v) => surface(az(u), up(252), 0.0006).lerp(lip(u), v)));

  // 涂装:额头一道宽带,绕过转轴兜回来,甩到后面收尖。下面垫一条深色的当描边。
  const sweep: readonly (readonly [number, number])[] = [[-0.5, 256], [-0.02, 246], [0.5, 256], [1.05, 276], [1.55, 292], [1.95, 330], [2.1, 405], [2.0, 490], [1.86, 556], [1.96, 604], [2.25, 592], [2.6, 548], [3.0, 470]];
  const wide = (u: number): number => 0.0125 * (u < 0.66 ? 1 : Math.sqrt(Math.max(0, 1 - ((u - 0.66) / 0.34) ** 1.6)));
  for (const s of [-1, 1]) {
    trim.push(ribbon(sweep, (u) => wide(u) + 0.0016 * Math.min(1, (1 - u) * 8), 0.0007, s));
    crest.push(ribbon(sweep, wide, 0.0012, s));
  }
  return { shell, crest, visor, trim, metal };
}

/** 从正上方往下找壳面:给头顶的件定位,按方位角铺的话在头顶会挤成一团。 */
function dome(x: number, z: number, lift: number): Vector3 {
  const angle = Math.atan2(x, z);
  const far = Math.hypot(x, z);
  let low = up(300);
  let high = HIGH;
  for (let k = 0; k < 24; k++) {
    const mid = (low + high) / 2;
    const p = surface(angle, mid, 0);
    if (Math.hypot(p.x, p.z) > far) low = mid;
    else high = mid;
  }
  return surface(angle, low, lift);
}
