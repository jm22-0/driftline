import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  Group,
  type Material,
  Mesh,
  MeshPhysicalMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { EDGE_BASE, GROUND_Y, Part } from './carShell';
import { ALL_STYLES, baseOf, type CarStyle, RALLY } from './carStyles';

/*
 * 灯具的立体件。
 *
 * 车壳上的灯区是往里推进去的一片底板(`recess`),这里在底板和原来的车身表面之间
 * 摆灯珠、导光条、装饰框,再把底板原样推回去当透明灯罩 —— 灯罩因此和车身严丝合缝。
 * 所有顶点都用 (x, y) 查底板求 z,离地斜面上的件也不会从灯罩里戳出来;撞坏时
 * 它们和车壳查同一个位移场,一起走。
 *
 * 只做 +X 一侧,另一侧镜像。
 */

type XH = readonly [number, number];

/** 胶质件的颜色表下标。四种颜色挤在一张贴图里,一次画完。 */
const LENS = 0;
const AMBER = 1;
const RED = 2;
const CLEAR = 3;

interface Shapes {
  /** 正视图:[|x|, 离地高度]。高度 `t` 是灯腔深度的比例,0 = 底板,1 = 灯罩。 */
  dome(x: number, h: number, r: number): void;
  /** 投射透镜:镀铬围圈里扣一颗半球玻璃。 */
  projector(x: number, h: number, r: number): void;
  /** 反射碗:黑框、镀铬碗、中间灯泡帽,玻璃面上有竖纹。 */
  bowl(x: number, h: number, r: number): void;
  chromeRing(x: number, h: number, r: number, width: number): void;
  /** 一整只亮的反光碗,灯口到灯芯。 */
  reflector(x: number, h: number, r: number): void;
  chrome(path: readonly XH[], half: number, t: number): void;
  /** 黑色的分隔筋。 */
  frame(path: readonly XH[], half: number, t: number): void;
  drl(path: readonly XH[], half: number): void;
  drlRing(x: number, h: number, r: number, half: number): void;
  drlDot(x: number, h: number, r: number): void;
  gloss(color: number, path: readonly XH[], half: number, t: number): void;
  tail(path: readonly XH[], half: number, t?: number): void;
  /** 保险杠上的日行灯条:深色底座上一根导光条。 */
  bar(path: readonly XH[]): void;
  /** 中线上的圆标:一圈亮边,中间三道竖杠。 */
  emblem(h: number): void;
  /** 贴在车身外表面的小件(反光片、保险杠转向灯)。 */
  badge(color: number, path: readonly XH[], half: number): void;
}

const FRONT_LAMPS: Readonly<Record<string, (s: Shapes) => void>> = {
  MID(s) {
    s.emblem(0.535);
    s.projector(0.675, 0.655, 0.038);
    s.chromeRing(0.675, 0.655, 0.073, 0.004);
    s.drlRing(0.675, 0.655, 0.064, 0.003);
    // 圆灯一圈亮环,是这台车夜里最好认的地方。
    s.projector(0.475, 0.595, 0.024);
    s.drlRing(0.475, 0.595, 0.042, 0.0026);
    s.gloss(AMBER, [[0.722, 0.692], [0.738, 0.678]], 0.005, 0.45);
  },
  MID_TRACK(s) {
    s.emblem(0.55);
    s.projector(0.685, 0.69, 0.052);
    for (const [dx, dh] of [[-0.078, 0.03], [0.072, 0.045], [-0.062, -0.048], [0.066, -0.035]] as const) {
      s.drlDot(0.685 + dx, 0.69 + dh, 0.014);
    }
    s.gloss(AMBER, [[0.76, 0.76], [0.79, 0.79]], 0.007, 0.45);
    s.bar([[0.49, 0.447], [0.79, 0.483]]);
  },
  GT(s) {
    s.emblem(0.6);
    s.projector(0.57, 0.652, 0.026);
    s.projector(0.66, 0.668, 0.028);
    s.projector(0.75, 0.695, 0.028);
    s.drl([[0.49, 0.645], [0.62, 0.62], [0.77, 0.645], [0.812, 0.728]], 0.008);
    s.chrome([[0.5, 0.67], [0.63, 0.7], [0.77, 0.74]], 0.006, 0.55);
    s.gloss(AMBER, [[0.79, 0.73], [0.803, 0.745]], 0.006, 0.45);
  },
  CLASSIC(s) {
    s.emblem(0.605);
    s.reflector(0.65, 0.65, 0.104);
    s.projector(0.65, 0.65, 0.046);
    for (const [dx, dh] of [[-0.056, 0.04], [0.052, 0.04], [-0.052, -0.04], [0.056, -0.04]] as const) {
      s.drl([[0.65 + dx - 0.012, 0.65 + dh], [0.65 + dx + 0.012, 0.65 + dh]], 0.008);
    }
    s.bar([[0.52, 0.365], [0.75, 0.385]]);
  },
  WEDGE(s) {
    s.emblem(0.5);
    // Y 形:两条下沿臂在外侧汇合,一条主干挑向翼子板。
    s.drl([[0.55, 0.523], [0.66, 0.525], [0.735, 0.562]], 0.007);
    s.drl([[0.69, 0.498], [0.735, 0.562]], 0.007);
    s.drl([[0.735, 0.562], [0.79, 0.598], [0.83, 0.652]], 0.008);
    s.projector(0.63, 0.51, 0.019);
    s.projector(0.77, 0.555, 0.02);
    s.chrome([[0.53, 0.51], [0.7, 0.496], [0.81, 0.55]], 0.004, 0.4);
    s.gloss(AMBER, [[0.805, 0.61], [0.825, 0.632]], 0.006, 0.4);
  },
  HATCH(s) {
    s.emblem(0.685);
    for (const [x, h] of [[0.59, 0.705], [0.71, 0.727]] as const) {
      s.projector(x, h, 0.029);
      s.drl([[x - 0.047, h + 0.022], [x - 0.04, h - 0.022], [x - 0.022, h - 0.033], [x + 0.025, h - 0.027], [x + 0.043, h - 0.012], [x + 0.048, h + 0.028]], 0.0032);
    }
    s.gloss(AMBER, [[0.79, 0.722], [0.792, 0.775]], 0.007, 0.45);
  },
  RALLY(s) {
    s.projector(0.6, 0.735, 0.034);
    s.projector(0.715, 0.77, 0.03);
    s.drl([[0.5, 0.7], [0.62, 0.688], [0.74, 0.712], [0.79, 0.75]], 0.004);
    s.gloss(AMBER, [[0.79, 0.775], [0.795, 0.83]], 0.007, 0.45);
  },
  SALOON(s) {
    s.bowl(0.64, 0.68, 0.064);
    s.bowl(0.465, 0.68, 0.058);
    s.badge(AMBER, [[0.6, 0.45], [0.73, 0.45]], 0.022);
  },
};

const REAR_LAMPS: Readonly<Record<string, (s: Shapes) => void>> = {
  MID(s) {
    // A110 的尾灯是左右各一个 X。
    s.tail([[0.575, 0.768], [0.775, 0.82]], 0.008);
    s.tail([[0.575, 0.822], [0.775, 0.766]], 0.008);
    s.frame([[0.55, 0.764], [0.55, 0.826]], 0.005, 0.45);
    s.tail([[0, 0.795], [0.52, 0.795]], 0.0032, 0.55);
    s.badge(RED, [[0.6, 0.41], [0.72, 0.415]], 0.011);
  },
  MID_TRACK(s) {
    s.tail([[0, 0.735], [0.4, 0.733], [0.66, 0.728]], 0.0065, 0.75);
    s.tail([[0.66, 0.728], [0.8, 0.708], [0.805, 0.776], [0.67, 0.766]], 0.0065, 0.75);
    s.tail([[0.68, 0.747], [0.775, 0.744]], 0.008, 0.45);
    s.badge(RED, [[0.61, 0.37], [0.74, 0.375]], 0.011);
  },
  GT(s) {
    s.tail([[0.46, 0.81], [0.62, 0.778], [0.805, 0.778], [0.815, 0.832], [0.62, 0.842], [0.54, 0.828]], 0.0065, 0.75);
    s.tail([[0.6, 0.81], [0.775, 0.81]], 0.007, 0.45);
    s.badge(RED, [[0.5, 0.47], [0.63, 0.475]], 0.01);
  },
  CLASSIC(s) {
    s.tail([[0, 0.738], [0.4, 0.736], [0.62, 0.733], [0.815, 0.718]], 0.0075, 0.75);
    for (let x = 0.07; x < 0.56; x += 0.07) s.chrome([[x, 0.718], [x, 0.727]], 0.006, 0.6);
    s.tail([[0.66, 0.748], [0.79, 0.742]], 0.006, 0.45);
    s.badge(RED, [[0.62, 0.47], [0.75, 0.48]], 0.011);
  },
  WEDGE(s) {
    s.tail([[0.47, 0.742], [0.63, 0.742], [0.795, 0.702]], 0.0075, 0.75);
    s.tail([[0.63, 0.742], [0.795, 0.766]], 0.0075, 0.75);
    s.tail([[0.47, 0.766], [0.57, 0.766]], 0.005, 0.4);
    s.badge(RED, [[0.66, 0.41], [0.76, 0.42]], 0.01);
  },
  HATCH(s) {
    s.tail([[0.795, 0.89], [0.53, 0.885], [0.5, 0.79], [0.79, 0.778]], 0.009, 0.75);
    s.tail([[0.57, 0.84], [0.78, 0.835]], 0.011, 0.55);
    s.gloss(CLEAR, [[0.58, 0.808], [0.76, 0.804]], 0.007, 0.35);
    s.badge(RED, [[0.54, 0.43], [0.68, 0.432]], 0.011);
  },
  RALLY(s) {
    s.tail([[0.72, 0.98], [0.79, 0.9], [0.8, 0.8], [0.72, 0.785]], 0.01, 0.75);
    s.tail([[0.66, 0.87], [0.76, 0.865]], 0.011, 0.55);
    s.gloss(CLEAR, [[0.64, 0.82], [0.75, 0.815]], 0.008, 0.35);
    s.badge(RED, [[0.34, 0.45], [0.5, 0.45]], 0.011);
  },
  SALOON(s) {
    // E30 的尾灯是一格一格带横棱的方灯:上排橙色转向,下排红,靠里一格倒车灯。
    s.gloss(AMBER, [[0.55, 0.772], [0.785, 0.772]], 0.015, 0.3);
    for (let h = 0.657; h < 0.745; h += 0.018) s.tail([[0.55, h], [0.785, h]], 0.006, 0.3);
    for (let h = 0.657; h < 0.71; h += 0.018) s.tail([[0.385, h], [0.515, h]], 0.006, 0.3);
    s.gloss(CLEAR, [[0.385, 0.757], [0.515, 0.757]], 0.026, 0.3);
    s.frame([[0.5325, 0.65], [0.5325, 0.79]], 0.006, 0.5);
    s.frame([[0.37, 0.722], [0.53, 0.722]], 0.004, 0.45);
    s.badge(RED, [[0.56, 0.42], [0.72, 0.42]], 0.011);
  },
};

const STEP = 0.018;

/** 查高度用的格子边长(米)。 */
const CELL = 0.02;
/** 三角形往四周多占这么多(米)的格子:贴着边的点,`z()` 允许它算在外面那个三角形里。 */
const SPILL = 2e-5;

/** 一片可以按正视图坐标查高度的表面。 */
class Surface {
  /** 每个三角形 18 个数:三个角的位置和法线。 */
  private readonly tris: Float32Array;
  /** 每个角是车壳上的哪个顶点。 */
  private readonly corners: Int32Array;
  /** 每个三角形的包围盒:x 小大、y 小大。 */
  private readonly boxes: Float32Array;
  private readonly count: number = 0;

  /** 头一次来查才分格子:只用来找边界的那些面用不着。 */
  private grid: { readonly x0: number; readonly y0: number; readonly cols: number; readonly rows: number; readonly cells: readonly number[][] } | null = null;

  // 上一次 `seek()` 找到的:第几个三角形、离它多远、在它里面的位置。
  private found = -1;
  private miss = Infinity;
  private v = 0;
  private w = 0;
  private u = 0;
  private height = 0;

  constructor(
    body: BufferGeometry,
    private readonly dir: 1 | -1,
    part: Part | null,
  ) {
    const position = body.getAttribute('position').array;
    const normal = body.getAttribute('normal').array;
    const index = body.getIndex()?.array;
    const groups = index === undefined ? [] : body.groups.filter((group) => part === null || group.materialIndex === part);
    const most = groups.reduce((sum, group) => sum + group.count, 0) / 3;
    const tris = new Float32Array(most * 18);
    const corners = new Int32Array(most * 3);
    const boxes = new Float32Array(most * 4);
    let count = 0;
    for (const group of groups) {
      for (let t = group.start; t < group.start + group.count; t += 3) {
        let keep = true;
        for (let k = 0; k < 3; k++) {
          const i = (index?.[t + k] as number) * 3;
          if ((position[i + 2] as number) * dir < 1.2 || (position[i] as number) < -0.06) keep = false;
          if (part === null && (normal[i + 2] as number) * dir < 0.15) keep = false;
        }
        if (!keep) continue;
        const o = count * 18;
        for (let k = 0; k < 3; k++) {
          const i = index?.[t + k] as number;
          corners[count * 3 + k] = i;
          for (let c = 0; c < 3; c++) {
            tris[o + k * 6 + c] = position[i * 3 + c] as number;
            tris[o + k * 6 + 3 + c] = normal[i * 3 + c] as number;
          }
        }
        for (let c = 0; c < 2; c++) {
          boxes[count * 4 + c * 2] = Math.min(tris[o + c] as number, tris[o + 6 + c] as number, tris[o + 12 + c] as number);
          boxes[count * 4 + c * 2 + 1] = Math.max(tris[o + c] as number, tris[o + 6 + c] as number, tris[o + 12 + c] as number);
        }
        count++;
      }
    }
    this.tris = tris;
    this.corners = corners;
    this.boxes = boxes;
    this.count = count;
  }

  /** 这片表面 +X 一半的边界,有向:沿着走时灯区在左手边(从车头看)或右手边(从车尾看)。 */
  outline(): [XH, XH][] {
    // 位置在小数点后五位上相同的顶点算同一个。转成文字很慢,每个顶点只转一次。
    const names = new Map<string, number>();
    const nameOf = new Map<number, number>();
    const id = (t: number, k: number): number => {
      const vertex = this.corners[t * 3 + k] as number;
      let name = nameOf.get(vertex);
      if (name === undefined) {
        const text = `${(this.tris[t * 18 + k * 6] as number).toFixed(5)},${(this.tris[t * 18 + k * 6 + 1] as number).toFixed(5)}`;
        name = names.get(text);
        if (name === undefined) {
          name = names.size;
          names.set(text, name);
        }
        nameOf.set(vertex, name);
      }
      return name;
    };
    interface Edge {
      readonly from: number;
      readonly to: number;
      readonly a: XH;
      readonly b: XH;
    }
    const edges = new Map<number, Edge>();
    for (let t = 0; t < this.count; t++) {
      for (let k = 0; k < 3; k++) {
        const j = (k + 1) % 3;
        const from = id(t, k);
        const to = id(t, j);
        const back = to * EDGE_BASE + from;
        if (edges.has(back)) edges.delete(back);
        else {
          edges.set(from * EDGE_BASE + to, {
            from,
            to,
            a: [this.tris[t * 18 + k * 6] as number, this.tris[t * 18 + k * 6 + 1] as number],
            b: [this.tris[t * 18 + j * 6] as number, this.tris[t * 18 + j * 6 + 1] as number],
          });
        }
      }
    }
    // 跨中线的灯区只取 +X 一半,镜像过去接上。
    const next = new Map<number, Edge>();
    for (const e of edges.values()) {
      if (e.a[0] > -1e-4 && e.b[0] > -1e-4 && e.a[0] + e.b[0] > 1e-3) next.set(e.from, e);
    }
    // 切出来的边界一两毫米就一个点,照着铺侧壁面数翻几倍:串起来按步长重新取点。
    const ends = new Set([...next.values()].map((e) => e.to));
    const starts = [...next.keys()].sort((a, b) => Number(ends.has(a)) - Number(ends.has(b)));
    const out: [XH, XH][] = [];
    for (const start of starts) {
      let e = next.get(start);
      let from = e?.a;
      while (e !== undefined && from !== undefined) {
        next.delete(e.from);
        const to = e.b;
        const following = next.get(e.to);
        if (following === undefined || Math.hypot(to[0] - from[0], to[1] - from[1]) >= STEP) {
          out.push([from, to]);
          from = to;
        }
        e = following;
      }
    }
    return out;
  }

  /** (x, y) 处的 z;`normal` 给了就写上那一点的法线。落在表面外就取最近的边。 */
  z(x: number, y: number, normal?: Vector3): number {
    this.seek(x, y, this.near(x, y), Infinity);
    /*
     * 落在表面外:最近的可能在别的格子里,全部过一遍。格子里找到的距离只用来筛掉更远的,
     * 不当成现任 —— 一样远的要按编号先到先得,结果才和只扫一遍的相同。
     */
    if (this.miss > 0) this.seek(x, y, null, this.miss);
    if (this.found < 0) return 0;
    if (normal !== undefined) {
      const { tris, u, v, w } = this;
      const o = this.found * 18;
      normal
        .set(
          u * (tris[o + 3] as number) + v * (tris[o + 9] as number) + w * (tris[o + 15] as number),
          u * (tris[o + 4] as number) + v * (tris[o + 10] as number) + w * (tris[o + 16] as number),
          u * (tris[o + 5] as number) + v * (tris[o + 11] as number) + w * (tris[o + 17] as number),
        )
        .normalize();
    }
    return this.height;
  }

  /** (x, y) 那一格里的三角形,编号从小到大。 */
  private near(x: number, y: number): readonly number[] {
    this.grid ??= this.divide();
    const { x0, y0, cols, rows, cells } = this.grid;
    const col = Math.floor((x - x0) / CELL);
    const row = Math.floor((y - y0) / CELL);
    return col >= 0 && col < cols && row >= 0 && row < rows ? (cells[col * rows + row] as number[]) : [];
  }

  private divide(): NonNullable<Surface['grid']> {
    const { boxes, count } = this;
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      x0 = Math.min(x0, (boxes[i * 4] as number) - SPILL);
      x1 = Math.max(x1, (boxes[i * 4 + 1] as number) + SPILL);
      y0 = Math.min(y0, (boxes[i * 4 + 2] as number) - SPILL);
      y1 = Math.max(y1, (boxes[i * 4 + 3] as number) + SPILL);
    }
    const cols = count === 0 ? 0 : Math.floor((x1 - x0) / CELL) + 1;
    const rows = count === 0 ? 0 : Math.floor((y1 - y0) / CELL) + 1;
    const cells = Array.from({ length: cols * rows }, (): number[] => []);
    for (let i = 0; i < count; i++) {
      const right = Math.floor(((boxes[i * 4 + 1] as number) + SPILL - x0) / CELL);
      const top = Math.floor(((boxes[i * 4 + 3] as number) + SPILL - y0) / CELL);
      for (let col = Math.floor(((boxes[i * 4] as number) - SPILL - x0) / CELL); col <= right; col++) {
        for (let row = Math.floor(((boxes[i * 4 + 2] as number) - SPILL - y0) / CELL); row <= top; row++) (cells[col * rows + row] as number[]).push(i);
      }
    }
    return { x0, y0, cols, rows, cells };
  }

  /** 在 `list`(null = 全部)里找离 (x, y) 最近的三角形,一样近的取朝外的那层。离得超过 `cap` 的不看。 */
  private seek(x: number, y: number, list: readonly number[] | null, cap: number): void {
    const { boxes, tris } = this;
    let best = Infinity;
    let front = -Infinity;
    this.found = -1;
    for (let k = 0, n = list === null ? this.count : list.length; k < n; k++) {
      // 离包围盒都比现在最好的还远,就不用细算了。大多数三角形在这里就出局。
      const i = list === null ? k : (list[k] as number);
      const o = i * 4;
      const dx = Math.max((boxes[o] as number) - x, x - (boxes[o + 1] as number), 0);
      const dy = Math.max((boxes[o + 2] as number) - y, y - (boxes[o + 3] as number), 0);
      const reach = Math.min(best, cap) + 1e-5;
      if (dx > reach || dy > reach) continue;
      const t = i * 18;
      const ax = tris[t] as number;
      const ay = tris[t + 1] as number;
      const bx = (tris[t + 6] as number) - ax;
      const by = (tris[t + 7] as number) - ay;
      const cx = (tris[t + 12] as number) - ax;
      const cy = (tris[t + 13] as number) - ay;
      const area = bx * cy - by * cx;
      if (Math.abs(area) < 1e-9) continue;
      let v = ((x - ax) * cy - (y - ay) * cx) / area;
      let w = (bx * (y - ay) - by * (x - ax)) / area;
      let u = 1 - v - w;
      let miss = 0;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) {
        u = Math.max(0, u);
        v = Math.max(0, v);
        w = Math.max(0, w);
        const sum = u + v + w;
        v /= sum;
        w /= sum;
        u = 1 - v - w;
        miss = Math.hypot(ax + bx * v + cx * w - x, ay + by * v + cy * w - y);
      }
      if (miss > best) continue;
      const at = u * (tris[t + 2] as number) + v * (tris[t + 8] as number) + w * (tris[t + 14] as number);
      if (miss === best && at * this.dir <= front) continue;
      best = miss;
      front = at * this.dir;
      this.found = i;
      this.height = at;
      this.u = u;
      this.v = v;
      this.w = w;
    }
    this.miss = best;
  }
}

/** 正在攒的一个网格。 */
class Bag {
  readonly position: number[] = [];
  readonly uv: number[] = [];
  readonly index: number[] = [];

  vertex(x: number, y: number, z: number, u = 0): number {
    this.position.push(x, y, z);
    this.uv.push(u, 0.5);
    return this.position.length / 3 - 1;
  }

  /** 镜像到另一侧;绕序跟着翻。 */
  mirrored(): Bag {
    const out = new Bag();
    out.position.push(...this.position.map((v, i) => (i % 3 === 0 ? -v : v)));
    out.uv.push(...this.uv);
    for (let i = 0; i < this.index.length; i += 3) {
      out.index.push(this.index[i] as number, this.index[i + 2] as number, this.index[i + 1] as number);
    }
    return out;
  }

  append(other: Bag): this {
    const base = this.position.length / 3;
    this.position.push(...other.position);
    this.uv.push(...other.uv);
    this.index.push(...other.index.map((i) => i + base));
    return this;
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setIndex(this.index);
    g.computeVertexNormals();
    return g;
  }
}

const SEGMENTS = 18;

function shapes(floor: Surface, skin: Surface, dir: 1 | -1, depth: number, bags: Record<BagName, Bag>): Shapes {
  const centre = new Vector3();
  const normal = new Vector3();
  const across = new Vector3();
  const up = new Vector3();
  const at = (x: number, y: number, t: number): number => floor.z(x, y) + dir * depth * t;

  /** 绕灯心的回转面,在表面切平面里是正圆。`profile` 从外到内:[半径比例, t]。 */
  const revolve = (bag: Bag, x: number, h: number, r: number, profile: readonly XH[], u = 0): void => {
    const y = h + GROUND_Y;
    floor.z(x, y, normal);
    across.set(1, 0, 0).addScaledVector(normal, -normal.x).normalize();
    up.crossVectors(normal, across);
    const base = bag.position.length / 3;
    for (const [k, t] of profile) {
      for (let i = 0; i < SEGMENTS; i++) {
        const a = (i / SEGMENTS) * Math.PI * 2;
        centre.set(x, y, 0).addScaledVector(across, Math.cos(a) * r * k).addScaledVector(up, Math.sin(a) * r * k);
        bag.vertex(centre.x, centre.y, at(centre.x, centre.y, t), u);
      }
    }
    for (let j = 0; j + 1 < profile.length; j++) {
      for (let i = 0; i < SEGMENTS; i++) {
        const a = base + j * SEGMENTS + i;
        const b = base + j * SEGMENTS + ((i + 1) % SEGMENTS);
        bag.index.push(a, b, a + SEGMENTS, b, b + SEGMENTS, a + SEGMENTS);
      }
    }
  };

  /** 沿折线走的一根倒角方条。中线上的端头不封口,左右两半才接得上。 */
  const strip = (bag: Bag, surface: Surface, path: readonly XH[], half: number, t0: number, t1: number, lift: number, u = 0): void => {
    const points: [number, number][] = [];
    for (let s = 0; s + 1 < path.length; s++) {
      const [ax, ah] = path[s] as XH;
      const [bx, bh] = path[s + 1] as XH;
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bh - ah) / STEP));
      for (let i = 0; i < n; i++) points.push([ax + ((bx - ax) * i) / n, ah + ((bh - ah) * i) / n + GROUND_Y]);
    }
    const last = path[path.length - 1] as XH;
    points.push([last[0], last[1] + GROUND_Y]);
    const bevel = (t1 - t0) * 0.25;
    const section: readonly XH[] = [[-1, t0], [-1, t1 - bevel], [-0.55, t1], [0.55, t1], [1, t1 - bevel], [1, t0]];
    const base = bag.position.length / 3;
    points.forEach(([x, y], i) => {
      const a = points[Math.max(0, i - 1)] as [number, number];
      const b = points[Math.min(points.length - 1, i + 1)] as [number, number];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const sx = -(b[1] - a[1]) / l;
      const sy = (b[0] - a[0]) / l;
      for (const [s, t] of section) {
        // 中线上的那一圈钉死在 x = 0。
        const px = x < 1e-6 ? 0 : x + sx * s * half;
        const py = y + sy * s * half;
        bag.vertex(px, py, surface.z(px, py) + dir * (depth * t + lift), u);
      }
    });
    const size = section.length;
    // 车尾朝 −Z,绕序反过来。
    const quad = (a: number, b: number, c: number, d: number): void => {
      if (dir > 0) bag.index.push(a, b, c, b, d, c);
      else bag.index.push(a, c, b, b, c, d);
    };
    for (let i = 0; i + 1 < points.length; i++) {
      for (let k = 0; k + 1 < size; k++) {
        const a = base + i * size + k;
        quad(a, a + size, a + 1, a + size + 1);
      }
    }
    for (const [i, end] of [[0, false], [points.length - 1, true]] as const) {
      if ((points[i] as [number, number])[0] < 1e-6) continue;
      const o = base + i * size;
      for (let k = 1; k + 1 < size; k++) {
        if ((dir > 0) !== end) bag.index.push(o, o + k, o + k + 1);
        else bag.index.push(o, o + k + 1, o + k);
      }
    }
  };

  const circle = (x: number, h: number, r: number): XH[] => {
    floor.z(x, h + GROUND_Y, normal);
    across.set(1, 0, 0).addScaledVector(normal, -normal.x).normalize();
    up.crossVectors(normal, across);
    return Array.from({ length: 29 }, (_, i) => {
      const a = (i / 28) * Math.PI * 2;
      return [x + (across.x * Math.cos(a) + up.x * Math.sin(a)) * r, h + (across.y * Math.cos(a) + up.y * Math.sin(a)) * r] as const;
    });
  };

  const api: Shapes = {
    dome(x, h, r) {
      revolve(bags.gloss, x, h, r, [[1, 0.2], [0.94, 0.45], [0.74, 0.66], [0.42, 0.8], [0.001, 0.85]], (LENS + 0.5) / 4);
    },
    projector(x, h, r) {
      revolve(bags.chrome, x, h, r, [[1.36, 0], [1.36, 0.48], [1.2, 0.62], [1.02, 0.45], [0.98, 0.12]]);
      api.dome(x, h, r);
    },
    bowl(x, h, r) {
      revolve(bags.trim, x, h, r, [[1.2, 0], [1.2, 0.85], [1.08, 0.95], [0.98, 0.82]]);
      revolve(bags.chrome, x, h, r, [[1, 0.82], [0.8, 0.45], [0.55, 0.2], [0.25, 0.08]]);
      revolve(bags.gloss, x, h, r, [[0.26, 0.08], [0.22, 0.35], [0.001, 0.45]], (LENS + 0.5) / 4);
      // 玻璃面的竖纹。
      for (let k = -3; k <= 3; k++) {
        const px = x + k * r * 0.25;
        const reach = r * Math.sqrt(1 - (k * 0.25) ** 2) * 0.9;
        strip(bags.chrome, floor, [[px, h - reach], [px, h + reach]], 0.0014, 0.82, 0.92, 0);
      }
    },
    reflector(x, h, r) {
      revolve(bags.chrome, x, h, r, [[1, 0.9], [0.95, 0.9], [0.9, 0.62], [0.78, 0.3], [0.6, 0.12], [0.4, 0.06]]);
    },
    chromeRing(x, h, r, width) {
      strip(bags.chrome, floor, circle(x, h, r), width, 0, 0.6, 0);
    },
    chrome(path, half, t) {
      strip(bags.chrome, floor, path, half, 0, t, 0);
    },
    frame(path, half, t) {
      strip(bags.trim, floor, path, half, 0, t, 0);
    },
    drl(path, half) {
      // 导光条真车上只有一厘米上下;再粗就是一块白色的补丁。
      strip(bags.drl, floor, path, half * 0.58, 0.3, 0.72, 0);
    },
    drlRing(x, h, r, half) {
      strip(bags.drl, floor, circle(x, h, r), half, 0.1, 0.75, 0);
    },
    drlDot(x, h, r) {
      revolve(bags.chrome, x, h, r, [[1.5, 0], [1.5, 0.45], [1.05, 0.55]]);
      revolve(bags.drl, x, h, r, [[1.05, 0.5], [0.7, 0.72], [0.001, 0.8]]);
    },
    gloss(color, path, half, t) {
      strip(bags.gloss, floor, path, half, 0, t, 0, (color + 0.5) / 4);
    },
    tail(path, half, t = 0.7) {
      // 灯带不受光照,从腔底垒上来的侧面和正面一个颜色,斜着看就是一整块红。所以悬在半空。
      strip(bags.tail, floor, path, half * 0.62, Math.max(0, t - 0.14), t, 0);
      strip(bags.chrome, floor, path, half * 1.5, 0, Math.min(0.12, t * 0.5), 0);
    },
    bar(path) {
      strip(bags.trim, skin, path, 0.016, 0, 0.07, 0.002);
      strip(bags.drl, skin, path, 0.0065, 0, 0.09, 0.009);
    },
    emblem(h) {
      const r = 0.033;
      const ring = Array.from({ length: 13 }, (_, i): XH => [Math.max(0, Math.sin((i / 12) * Math.PI) * r), h + Math.cos((i / 12) * Math.PI) * r]);
      strip(bags.trim, skin, [[0, h], [r * 0.86, h]], r * 0.62, 0, 0.02, 0.0015);
      strip(bags.chrome, skin, ring, 0.0035, 0, 0.05, 0.0015);
      strip(bags.chrome, skin, [[0, h - r * 0.62], [0, h + r * 0.62]], 0.0028, 0, 0.04, 0.0025);
      strip(bags.chrome, skin, [[r * 0.4, h - r * 0.34], [r * 0.4, h + r * 0.34]], 0.0028, 0, 0.04, 0.0025);
    },
    badge(color, path, half) {
      strip(bags.gloss, skin, path, half, 0, 0.06, 0.002, (color + 0.5) / 4);
    },
  };
  return api;
}

/*
 * 灯腔的侧壁:从车身表面的一圈黑色细缝斜着收进去,中间一道镀铬台阶。车壳推出来
 * 的侧壁是直上直下的,正面看不见,灯腔就像一块贴纸。每行是 [往里收多少米, 深度比例]。
 */
const WALL: readonly { readonly bag: 'trim' | 'chrome'; readonly profile: readonly XH[] }[] = [
  { bag: 'trim', profile: [[-0.005, 1.03], [0.006, 0.95], [0.015, 0.52]] },
  { bag: 'chrome', profile: [[0.015, 0.52], [0.019, 0.56], [0.023, 0.48]] },
  { bag: 'trim', profile: [[0.023, 0.48], [0.028, 0.02]] },
];

function bezel(floor: Surface, dir: 1 | -1, depth: number, bags: Record<BagName, Bag>, scale: number): void {
  const edges = floor.outline();
  /** 轮廓点 → 朝灯腔里面的方向(相邻两条边的平均)。 */
  const inward = new Map<string, [number, number]>();
  const key = (p: XH): string => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
  for (const [a, b] of edges) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    for (const p of [a, b]) {
      const n = inward.get(key(p)) ?? [0, 0];
      n[0] += (-(b[1] - a[1]) / l) * dir;
      n[1] += ((b[0] - a[0]) / l) * dir;
      inward.set(key(p), n);
    }
  }
  for (const { bag: name, profile } of WALL) {
    const bag = bags[name];
    const column = new Map<string, number>();
    const rows = (p: XH): number => {
      let base = column.get(key(p));
      if (base === undefined) {
        base = bag.position.length / 3;
        column.set(key(p), base);
        const n = inward.get(key(p)) as [number, number];
        const l = Math.hypot(n[0], n[1]) || 1;
        for (const [s, t] of profile) {
          const x = p[0] < 1e-4 ? 0 : p[0] + (n[0] / l) * s * scale;
          const y = p[1] + (n[1] / l) * s * scale;
          bag.vertex(x, y, floor.z(x, y) + dir * depth * t);
        }
      }
      return base;
    };
    for (const [a, b] of edges) {
      const i = rows(a);
      const j = rows(b);
      for (let k = 0; k + 1 < profile.length; k++) bag.index.push(i + k, j + k, i + k + 1, j + k, j + k + 1, i + k + 1);
    }
  }
}

/** 把车壳上某个灯区原样推回车身表面,当透明灯罩。 */
function cover(body: BufferGeometry, part: Part, depth: number): BufferGeometry | null {
  const group = body.groups.find((g) => g.materialIndex === part);
  const index = body.getIndex();
  if (group === undefined || index === null) return null;
  const position = body.getAttribute('position');
  const normal = body.getAttribute('normal');
  const uv = body.getAttribute('uv');
  const used = new Map<number, number>();
  const p: number[] = [];
  const n: number[] = [];
  const t: number[] = [];
  const out: number[] = [];
  for (let k = group.start; k < group.start + group.count; k++) {
    const i = index.getX(k);
    let m = used.get(i);
    if (m === undefined) {
      m = used.size;
      used.set(i, m);
      p.push(position.getX(i), position.getY(i), position.getZ(i) + Math.sign(position.getZ(i)) * depth);
      n.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      t.push(uv.getX(i), uv.getY(i));
    }
    out.push(m);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(n), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(t), 2));
  g.setIndex(out);
  return g;
}

type BagName = 'chrome' | 'gloss' | 'trim' | 'drl' | 'tail';
const BAG_NAMES: readonly BagName[] = ['chrome', 'gloss', 'trim', 'drl', 'tail'];

export interface LampGeometry {
  readonly chrome: BufferGeometry;
  readonly gloss: BufferGeometry;
  readonly trim: BufferGeometry;
  readonly drl: BufferGeometry;
  /** 车左(+X)和车右的尾灯分开,撞坏时能只灭一边。 */
  readonly tailLeft: BufferGeometry;
  readonly tailRight: BufferGeometry;
  readonly headCover: BufferGeometry | null;
  readonly tailCover: BufferGeometry | null;
}

/** 灯腔深度:和车型表里灯区的 `recess` 是同一个数。 */
function recessOf(style: CarStyle, part: Part): number {
  const list = part === Part.Lamp ? style.face : style.back;
  return list.find((g) => g.part === part)?.recess ?? 0;
}

function build(style: CarStyle, body: BufferGeometry): LampGeometry {
  const name = style === RALLY ? 'RALLY' : Object.keys(ALL_STYLES).find((k) => ALL_STYLES[k] === baseOf(style)) ?? 'MID';
  const half = (): Record<BagName, Bag> => ({ chrome: new Bag(), gloss: new Bag(), trim: new Bag(), drl: new Bag(), tail: new Bag() });
  const ends = [
    { dir: 1, part: Part.Lamp, draw: FRONT_LAMPS[name] },
    { dir: -1, part: Part.TailHousing, draw: REAR_LAMPS[name] },
  ] as const;
  const bags = half();
  for (const { dir, part, draw } of ends) {
    const floor = new Surface(body, dir, part);
    draw?.(shapes(floor, new Surface(body, dir, null), dir, recessOf(style, part), bags));
    // 尾灯盒窄,侧壁收得少一点,别把灯带吃掉。
    bezel(floor, dir, recessOf(style, part), bags, part === Part.Lamp ? 1 : 0.45);
  }
  const mirrored = half();
  for (const k of BAG_NAMES) mirrored[k] = bags[k].mirrored();
  const both = (k: BagName): BufferGeometry => new Bag().append(bags[k]).append(mirrored[k]).geometry();
  return {
    chrome: both('chrome'),
    gloss: both('gloss'),
    trim: both('trim'),
    drl: both('drl'),
    tailLeft: bags.tail.geometry(),
    tailRight: mirrored.tail.geometry(),
    headCover: cover(body, Part.Lamp, recessOf(style, Part.Lamp)),
    tailCover: cover(body, Part.TailHousing, recessOf(style, Part.TailHousing)),
  };
}

const masters = new WeakMap<CarStyle, LampGeometry>();

export interface LampMaterials {
  readonly chrome: Material;
  readonly trim: Material;
  readonly drl: Material;
  readonly tailLeft: Material;
  readonly tailRight: Material;
  readonly tailCover: Material;
}

/**
 * 装上一辆车的灯具。`body` 是这款车还没变形过的车壳。返回前灯罩 —— 撞碎时换材质。
 */
export function addLamps(parent: Group, style: CarStyle, body: BufferGeometry, materials: LampMaterials): Mesh | null {
  let master = masters.get(style);
  if (master === undefined) {
    master = build(style, body);
    masters.set(style, master);
  }
  const add = (geometry: BufferGeometry, material: Material): Mesh => {
    const mesh = new Mesh(geometry.clone(), material);
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  add(master.chrome, materials.chrome);
  add(master.gloss, glossMaterial());
  add(master.trim, materials.trim);
  add(master.drl, materials.drl);
  add(master.tailLeft, materials.tailLeft);
  add(master.tailRight, materials.tailRight);
  if (master.tailCover !== null) add(master.tailCover, materials.tailCover);
  return master.headCover === null ? null : add(master.headCover, headCoverMaterial());
}

/** 灯珠玻璃、转向灯、反光片。 */
function glossMaterial(): MeshPhysicalMaterial {
  const data = new Uint8Array([
    ...[52, 48, 43, 255],
    ...[215, 112, 14, 255],
    ...[150, 14, 10, 255],
    ...[196, 196, 190, 255],
  ]);
  const map = new DataTexture(data, 4, 1);
  map.colorSpace = SRGBColorSpace;
  map.needsUpdate = true;
  return new MeshPhysicalMaterial({ map, roughness: 0.12, metalness: 0.25, clearcoat: 1, clearcoatRoughness: 0.02 });
}

/*
 * 前灯罩只叠加清漆的反射:普通的透明混合会连高光一起按不透明度打折,玻璃就没了。
 */
function headCoverMaterial(): MeshPhysicalMaterial {
  return new MeshPhysicalMaterial({
    color: new Color(0, 0, 0),
    roughness: 0.04,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
  });
}

/** 尾灯罩。由 `craft.ts` 拿着:踩刹车时整块罩子跟着透红。 */
export function tailCoverMaterial(): MeshPhysicalMaterial {
  return new MeshPhysicalMaterial({
    color: new Color(0.16, 0.004, 0.002),
    roughness: 0.05,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
}
