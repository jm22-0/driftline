import {
  BufferAttribute,
  type BufferGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  type Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type BodyShape, cabinFloorY } from './carBody';
import { prism, solid, span, sweep, type Vec2 } from './carRear';
import { type CarStyle, RALLY } from './carStyles';
import { paceBook, rallyCage } from './rallyCabin';

type Rgb = CarStyle['upholstery'];

/*
 * 座舱内饰:只有透过玻璃看得到的那一层,所以只做轮廓认得出的东西 ——
 * 带侧翼的桶椅、三辐方向盘、仪表罩、中控、门内板、防滚架或后隔板。
 */

interface Cabin {
  /** 绒面(大面积哑光)和皮面(带一点高光),两档深色拉开层次。 */
  readonly cloth: BufferGeometry[];
  readonly leather: BufferGeometry[];
  /** 撞色:座椅中缝、门板饰条。 */
  readonly accent: BufferGeometry[];
  /** 防滚架、旋钮这类亮件。 */
  readonly metal: BufferGeometry[];
  readonly suit: BufferGeometry[];
  readonly helmet: BufferGeometry[];
  /** 头盔上的色带,颜色跟卡钳走。 */
  readonly crest: BufferGeometry[];
  readonly visor: BufferGeometry[];
}

/** 每一类的线性颜色。一台车的内饰合成一个网格,颜色写在顶点上,只多一次绘制。 */
const TONES: Readonly<Record<Exclude<keyof Cabin, 'accent' | 'crest'>, Rgb>> = {
  cloth: [0.03, 0.03, 0.034],
  leather: [0.06, 0.056, 0.053],
  metal: [0.34, 0.35, 0.37],
  suit: [0.035, 0.045, 0.085],
  helmet: [0.72, 0.72, 0.7],
  visor: [0.008, 0.009, 0.012],
};

/** 卡钳是灰的车,头盔用红的。 */
const crestColour = (style: CarStyle): Rgb => {
  const c = style.wheel.caliper;
  return Math.max(...c) - Math.min(...c) > 0.1 ? c : [0.5, 0.02, 0.02];
};

/** 桶椅靠背和坐垫的横截面:两侧护翼凸出来。[横向, 朝乘员方向]。 */
function bucket(width: number, wing: number): Vec2[] {
  const w = width / 2;
  return [
    [-w, wing],
    [-w + 0.045, wing + 0.008],
    [-w + 0.095, 0.004],
    [-w * 0.3, 0],
    [w * 0.3, 0],
    [w - 0.095, 0.004],
    [w - 0.045, wing + 0.008],
    [w, wing],
    [w + 0.012, -0.015],
    [w - 0.05, -0.065],
    [-w + 0.05, -0.065],
    [-w - 0.012, -0.015],
  ];
}

/** 头枕的横截面。 */
const PAD: readonly Vec2[] = [
  [-0.5, -0.4],
  [-0.3, 0.6],
  [0.3, 0.6],
  [0.5, -0.4],
  [0.35, -1],
  [-0.35, -1],
];

function seat(out: Cabin, x: number, floor: number, k: number): void {
  // [离坐垫高度, 宽, 护翼前伸]:腰部收、肩部张开、颈部收窄。
  const rows: readonly (readonly [number, number, number])[] = [
    [0, 0.4, 0.05],
    [0.1, 0.45, 0.095],
    [0.28, 0.4, 0.07],
    [0.44, 0.49, 0.1],
    [0.54, 0.47, 0.07],
    [0.62, 0.3, 0.015],
    [0.68, 0.24, 0.008],
  ];
  const at = (u: number, v: number, h: number): Vector3 => new Vector3(x + u, floor + 0.1 + h * k, -0.5 - h * k * 0.3 + v);
  out.leather.push(solid(rows.map(([h, w, b]) => bucket(w, b).map(([u, v]) => at(u, v, h)))));
  // 中缝一条撞色,比椅面高出一点点。
  const inlay = (w: number): Vec2[] => [[-w, 0.004], [-w * 0.9, 0.014], [w * 0.9, 0.014], [w, 0.004], [w, -0.01], [-w, -0.01]];
  out.accent.push(solid(([[0.12, 0.1], [0.28, 0.1], [0.44, 0.12], [0.54, 0.11]] as const).map(([h, w]) => inlay(w).map(([u, v]) => at(u, v, h)))));
  const head: readonly (readonly [number, number, number])[] = [
    [0.69, 0.17, 0.03],
    [0.73, 0.25, 0.05],
    [0.82, 0.24, 0.045],
    [0.855, 0.16, 0.02],
  ];
  out.leather.push(solid(head.map(([h, w, d]) => PAD.map(([u, v]) => at(u * w, v * d, h)))));
  // 坐垫:沿 z 放样,横截面同样两侧起翼。
  const cushion: readonly Vec2[] = [
    [-0.52, 0.06],
    [-0.36, 0.08],
    [-0.14, 0.055],
    [-0.04, 0.02],
  ];
  out.leather.push(solid(cushion.map(([z, b]) => bucket(0.45, b).map(([u, v]) => new Vector3(x + u, floor + 0.11 + v, z)))));
}

function steeringWheel(out: Cabin, x: number, y: number, z: number): void {
  const place = (g: BufferGeometry): void => {
    // 上沿离驾驶员远、下沿近,转向柱往前下方伸进仪表台。
    g.rotateX(0.38);
    g.translate(x, y, z);
    out.leather.push(g);
  };
  place(new TorusGeometry(0.165, 0.019, 8, 32));
  for (const angle of [0, Math.PI, -Math.PI / 2]) {
    const spoke = sweep([0.03, 0.155], (u) => {
      const h = u < 0.1 ? 0.032 : 0.017;
      return [
        [-0.008, -h],
        [-0.008, h],
        [0.012, h],
        [0.012, -h],
      ];
    });
    spoke.rotateZ(angle);
    place(spoke);
  }
  const hub = new CylinderGeometry(0.052, 0.062, 0.035, 16);
  hub.rotateX(Math.PI / 2);
  place(hub);
  const column = new CylinderGeometry(0.028, 0.034, 0.26, 10);
  column.rotateX(Math.PI / 2);
  column.translate(0, 0, 0.14);
  place(column);
}

/** 车手:头盔、躯干和握着方向盘的两条手臂。空着座位跑的车一眼就是假的。 */
/**
 * 全盔外形。`az` 从正前方往 +X 转,`el` 从水平往上;`lift` 是离壳面多高。
 * 下巴往前探、底口是平的、后脑有一道扰流边 —— 圆球加一条黑带看着就是玩具。
 */
function helmetAt(az: number, el: number, lift: number): Vector3 {
  const d = new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
  const front = Math.max(0, d.z);
  const back = Math.max(0, -d.z);
  const low = Math.max(0, -d.y);
  const p = new Vector3(d.x * 0.121, d.y * 0.132, d.z * (d.z > 0 ? 0.136 : 0.146));
  // 下巴:往前推,同时两腮收窄。
  p.z += 0.05 * front ** 1.5 * Math.min(1, low * 1.9);
  p.x *= 1 - 0.16 * low * (0.4 + front);
  // 后脑扰流边:一道窄的凸起。
  p.z -= 0.016 * back * Math.exp(-(((d.y - 0.18) / 0.1) ** 2));
  // 后颈往里收。
  p.z += 0.03 * back * low;
  p.y = Math.max(p.y, -0.104 - 0.016 * front);
  return p.add(d.multiplyScalar(lift));
}

/** 由参数面铺一张网格。`flip` 把正反面翻过来。 */
function shellPatch(nu: number, nv: number, at: (u: number, v: number) => Vector3, flip = false): BufferGeometry {
  const g = new PlaneGeometry(1, 1, nu, nv);
  const p = g.getAttribute('position');
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const q = at(i / nu, j / nv);
      p.setXYZ(j * (nu + 1) + i, q.x, q.y, q.z);
    }
  }
  const index = g.getIndex();
  // PlaneGeometry 的 v 是往下排的,这里往上,所以默认就要翻一次。
  if (index !== null && !flip) for (let t = 0; t < index.count; t += 3) index.setXYZ(t, index.getX(t), index.getX(t + 2), index.getX(t + 1));
  g.computeVertexNormals();
  return g;
}

/** `hands` 是两只手的位置:离中线多远、高、前后。默认握着方向盘。 */
function driver(out: Cabin, x: number, floor: number, k: number, wheelY: number, hands: readonly [number, number, number] = [0.16, wheelY + 0.03, 0.25]): void {
  // 躯干顺着椅背的倾角坐:[离坐垫高度, 半宽, 半厚]。
  const lean = (h: number): number => -0.36 - h * k * 0.3;
  const y = (h: number): number => floor + 0.1 + h * k;
  const torso = ([[0.05, 0.16, 0.12], [0.22, 0.17, 0.12], [0.4, 0.21, 0.12], [0.5, 0.2, 0.095], [0.55, 0.09, 0.06], [0.62, 0.06, 0.055]] as const).map(([h, a, b]) =>
    Array.from({ length: 14 }, (_, i) => {
      const t = (i / 14) * Math.PI * 2;
      return new Vector3(x + Math.cos(t) * a, y(h), lean(h) + Math.sin(t) * b);
    }),
  );
  out.suit.push(solid(torso));
  for (const s of [-1, 1]) {
    const arm = new CatmullRomCurve3([
      new Vector3(x + s * 0.2, y(0.46), lean(0.46)),
      new Vector3(x + s * 0.27, y(0.28), lean(0.28) + 0.2),
      new Vector3(x + s * hands[0], hands[1] - 0.01, hands[2] - 0.015),
    ]);
    out.suit.push(new TubeGeometry(arm, 12, 0.042, 8));
    const glove = new SphereGeometry(0.045, 10, 8);
    glove.translate(x + s * hands[0], hands[1], hands[2]);
    out.visor.push(glove);
  }
  const headY = y(0.735);
  const headZ = lean(0.7) + 0.075;
  const put = (g: BufferGeometry): BufferGeometry => g.translate(x, headY, headZ);
  out.helmet.push(put(shellPatch(40, 26, (u, v) => helmetAt(u * Math.PI * 2, -Math.PI / 2 + v * Math.PI, 0), true)));
  // 视窗:先一圈黑胶条,再压上鼓出来的深色镜片。方位角从正前方算起。
  const port = (half: number, low: number, high: number, lift: number): BufferGeometry =>
    shellPatch(28, 8, (u, v) => {
      const az = (u * 2 - 1) * half;
      // 两端收窄成圆角。
      const k = Math.sqrt(Math.max(0, 1 - Math.abs(u * 2 - 1) ** 5));
      const mid = (low + high) / 2;
      return helmetAt(az, mid + (v - 0.5) * (high - low) * k, lift);
    });
  out.suit.push(put(port(1.46, -0.2, 0.46, 0.0012)));
  out.visor.push(put(port(1.4, -0.16, 0.42, 0.0035)));
  // 下巴的进气口。
  for (const s of [-1, 1]) out.visor.push(put(shellPatch(6, 3, (u, v) => helmetAt(s * (0.14 + u * 0.3), -0.62 + v * (0.1 + 0.04 * u), 0.0012), s < 0)));
  // 涂装:头顶一道宽的、两侧各一道细的,再加耳朵后面往尾部收窄的色带。
  const over = (center: number, width: number): BufferGeometry =>
    shellPatch(4, 30, (u, v) => {
      const a = 0.52 + v * 2.5;
      const across = center + (u - 0.5) * width * (0.7 + 0.6 * v);
      return helmetAt(Math.atan2(Math.sin(across), Math.cos(a) * Math.cos(across)), Math.asin(Math.sin(a) * Math.cos(across)), 0.0008);
    }, true);
  out.crest.push(put(over(0, 0.34)), put(over(0.32, 0.07)), put(over(-0.32, 0.07)));
  for (const s of [-1, 1]) {
    out.crest.push(put(shellPatch(18, 4, (u, v) => helmetAt(s * (1.52 + u * 1.5), -0.34 + 0.2 * u + (v - 0.5) * 0.34 * (1 - 0.75 * u), 0.0008), s < 0)));
  }
}

const empty = (): Cabin => ({ cloth: [], leather: [], accent: [], metal: [], suit: [], helmet: [], crest: [], visor: [] });

/** 座椅按头顶余量缩多少,矮车里头枕不顶车顶。 */
const seatScale = (shape: BodyShape, floor: number): number => Math.min(1.04, (shape.roof(-0.72 + shape.style.seat) - 0.08 - (floor + 0.1)) / 0.86);

/** 整体前后挪到这台车的座舱位置,并压在车顶线以下 —— 矮车的风挡很低,不能戳出去。 */
function settle(shape: BodyShape, out: Cabin): void {
  for (const g of Object.values(out).flat()) {
    g.translate(0, 0, shape.style.seat);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) p.setY(i, Math.min(p.getY(i), shape.roof(p.getZ(i)) - 0.035));
  }
}

/** 领航员:两只手捧着膝上的路书。 */
function navigator(out: Cabin, floor: number, k: number): void {
  driver(out, -0.3, floor, k, 0, [0.15, floor + 0.44, 0.17]);
}

/** 第一人称里要单独摆的副驾,坐标已经挪到位。 */
export function createNavigator(shape: BodyShape): { geometry: BufferGeometry; tone: Rgb }[] {
  const out = empty();
  const floor = cabinFloorY(shape, -0.3 + shape.style.seat);
  navigator(out, floor, seatScale(shape, floor));
  settle(shape, out);
  return (Object.keys(out) as (keyof Cabin)[]).flatMap((key) =>
    out[key].map((geometry) => ({ geometry, tone: key === 'accent' ? shape.style.upholstery : key === 'crest' ? crestColour(shape.style) : TONES[key] })),
  );
}

function build(shape: BodyShape): Cabin {
  const out = empty();
  const { style } = shape;
  const offset = style.seat;
  // 零件先按不带偏移的位置摆,最后整体挪;高度要按挪过去之后的位置查。
  const floorAt = (z: number): number => cabinFloorY(shape, z + offset);
  const sill = (z: number): number => Math.min(shape.crown(z + offset), shape.shoulder(z + offset));

  const floor = floorAt(-0.3);
  out.cloth.push(
    prism(
      [
        [-0.82, floor - 0.04],
        [0.68, floor - 0.04],
        [0.68, floor],
        [-0.82, floor],
      ],
      -0.6,
      0.6,
    ),
  );
  // 防火墙 / 后隔板:中置车座椅后面就是它。
  out.cloth.push(
    prism(
      [
        [-0.83, floor],
        [-0.79, floor],
        [-0.81, sill(-0.8) - 0.02],
        [-0.85, sill(-0.8) - 0.02],
      ],
      -0.6,
      0.6,
    ),
  );
  const k = seatScale(shape, floor);
  for (const x of [-0.3, 0.3]) seat(out, x, floor, k);

  // 仪表台:横向一根有厚度的梁,驾驶位上方鼓出仪表罩(左舵,+X 是车左)。
  const top = Math.min(floorAt(0.5) + 0.69, sill(0.5) - 0.01);
  out.cloth.push(
    sweep(span(-0.66, 0.66, 40), (x) => {
      const u = Math.min(1, Math.abs(x - 0.3) / 0.19);
      const hood = 0.075 * (1 - u ** 4);
      const fall = 0.04 * (x / 0.66) ** 2;
      return [
        [0.74, top - 0.03 - fall],
        [0.56, top + hood * 0.7 - fall],
        [0.4 - hood * 0.3, top + hood - 0.02 - fall],
        [0.41 - hood * 0.3, top + hood - 0.045 - fall],
        [0.47, top - 0.06 - fall],
        [0.43, top - 0.11 - fall],
        [0.5, top - 0.24],
        [0.74, top - 0.24],
      ];
    }),
  );
  // 中控屏。
  out.leather.push(
    prism(
      [
        [0.4, top - 0.05],
        [0.425, top + 0.045],
        [0.45, top + 0.045],
        [0.43, top - 0.05],
      ],
      -0.11,
      0.09,
    ),
  );
  // 中央通道和换挡杆。
  out.cloth.push(
    prism(
      [
        [-0.78, floor],
        [-0.78, floor + 0.24],
        [-0.2, floor + 0.29],
        [0.2, floor + 0.3],
        [0.46, top - 0.14],
        [0.56, floor],
      ],
      -0.09,
      0.09,
      0.015,
    ),
  );
  const lever = new CylinderGeometry(0.011, 0.016, 0.14, 8);
  lever.translate(0, floor + 0.36, 0.08);
  const knob = new CylinderGeometry(0.026, 0.032, 0.05, 12);
  knob.translate(0, floor + 0.45, 0.08);
  out.leather.push(lever);
  out.metal.push(knob);
  steeringWheel(out, 0.3, Math.min(floor + 0.6, top - 0.04), 0.27);

  // 门内板和扶手。
  const door = Math.min(shape.cabinWidth(-0.3 + offset), shape.cabinWidth(0.3 + offset)) - 0.045;
  for (const s of [-1, 1]) {
    out.cloth.push(
      prism(
        [
          [-0.7, floor],
          [0.62, floor],
          [0.62, sill(0.62) - 0.015],
          [0, sill(0) - 0.01],
          [-0.7, sill(-0.7) - 0.01],
        ],
        s * door - 0.02,
        s * door + 0.02,
      ),
    );
    out.leather.push(
      prism(
        [
          [-0.45, floor + 0.33],
          [0.25, floor + 0.33],
          [0.32, floor + 0.39],
          [-0.4, floor + 0.4],
        ],
        s * (door - 0.045) - 0.03,
        s * (door - 0.045) + 0.03,
        0.012,
      ),
    );
  }

  if (style.wing === 'gt' || style.wing === 'deck') {
    // 赛道套件:座椅后面一道主环、一根斜撑和两根后撑。
    const h = Math.min(floor + 0.98, shape.roof(-0.72 + offset) - 0.075);
    const tube = (points: readonly (readonly [number, number, number])[]): void => {
      const path = new CatmullRomCurve3(
        points.map((p) => new Vector3(...p)),
        false,
        'catmullrom',
        0.15,
      );
      out.metal.push(new TubeGeometry(path, points.length * 8, 0.022, 8));
    };
    tube([
      [-0.58, floor, -0.74],
      [-0.55, h - 0.3, -0.74],
      [-0.44, h - 0.03, -0.74],
      [-0.3, h, -0.74],
      [0.3, h, -0.74],
      [0.44, h - 0.03, -0.74],
      [0.55, h - 0.3, -0.74],
      [0.58, floor, -0.74],
    ]);
    tube([
      [-0.5, floor + 0.3, -0.75],
      [0.4, h - 0.03, -0.75],
    ]);
    for (const x of [-0.36, 0.36]) {
      tube([
        [x, h - 0.02, -0.75],
        [x * 1.1, sill(-1.15) - 0.02, -1.15],
      ]);
    }
  } else {
    // 置物板:从后隔板铺到后窗根,挡住车壳内部。
    const back = Math.max(shape.cabinRear + 0.3 - offset, -1.5);
    out.cloth.push(
      sweep(span(-0.5, 0.5, 8), () => [
        [-0.82, sill(-0.82) - 0.03],
        [back, sill(back) - 0.03],
        [back, sill(back) - 0.06],
        [-0.82, sill(-0.82) - 0.06],
      ]),
    );
  }

  driver(out, 0.3, floor, k, Math.min(floor + 0.6, top - 0.04));
  if (style === RALLY) navigator(out, floor, k);

  settle(shape, out);
  // 这两样直接按车体坐标摆,不用再挪。
  if (style === RALLY) {
    out.metal.push(...rallyCage(shape));
    out.helmet.push(...paceBook(new Vector3(-0.3, floor + 0.43, offset + 0.2)));
  }
  return out;
}

const masters = new WeakMap<CarStyle, BufferGeometry>();

function paint(g: BufferGeometry, [r, gr, b]: Rgb): BufferGeometry {
  const n = g.getAttribute('position').count;
  const color = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) color.set([r, gr, b], i * 3);
  g.setAttribute('color', new BufferAttribute(color, 3));
  return g;
}

/** 车里坐不坐人。 */
export function seatDriver(interior: Mesh, seated: boolean): void {
  const g = interior.geometry as BufferGeometry;
  const from = g.userData['seated'];
  g.setDrawRange(0, seated || typeof from !== 'number' ? Infinity : from);
}

/** 装内饰,钣金变形时不跟着动。 */
export function addInterior(parent: Group, shape: BodyShape): Mesh {
  let master = masters.get(shape.style);
  if (master === undefined) {
    const cabin = build(shape);
    const parts: BufferGeometry[] = [];
    let seated = 0;
    for (const key of Object.keys(cabin) as (keyof Cabin)[]) {
      const tone = key === 'accent' ? shape.style.upholstery : key === 'crest' ? crestColour(shape.style) : TONES[key];
      for (const g of cabin[key]) {
        parts.push(paint(g, tone));
        // 车手的四样排在最后,领奖时把这一截收掉,车里就没人了。
        if (key !== 'suit' && key !== 'helmet' && key !== 'crest' && key !== 'visor') seated += (g.index ?? g.getAttribute('position')).count;
      }
    }
    const merged = mergeGeometries(parts);
    if (merged === null) throw new Error('内饰合并失败');
    for (const part of parts) part.dispose();
    master = merged;
    master.userData['seated'] = seated;
    masters.set(shape.style, master);
  }
  const mesh = new Mesh(master.clone(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0 }));
  mesh.userData['damage'] = 'fixed';
  parent.add(mesh);
  return mesh;
}
