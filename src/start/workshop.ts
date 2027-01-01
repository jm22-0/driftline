import {
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  TorusGeometry,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash } from '../core/hash';
import { smoothstep } from '../core/mathx';

/*
 * 改装车间。尺寸按真实的来:工具柜高 0.95 米、进深 0.5;工具墙板从台面往上一米二;
 * 卷帘门宽 4.2 高 3.6;净高 5 米多;赛道胎外径约 0.65 米。
 * 车停在正中间(原点),车头朝 +Z,镜头绕着它转,所以四面墙都要能看。
 */

/** 房间半宽(米)和净高。 */
const HALF = 9;
const TALL = 5.2;

type Look = 'matt' | 'satin' | 'metal' | 'lit';
type Turn = readonly [number, number, number];

const TINT = {
  wall: 0xb4b7b9,
  skirting: 0x24272c,
  cabinet: 0x8e1414,
  steel: 0xa7abb0,
  dark: 0x17191d,
  board: 0x34383f,
  rubber: 0x131416,
  truss: 0x2a2d33,
  timber: 0x8a7154,
  yellow: 0xd09a12,
  bin: 0x2b3f58,
  lamp: 0xffffff,
  daylight: 0xdbe8ff,
} as const;

/** 一间屋子几百个小件,按材质并成几个网格。 */
class Kit {
  private readonly bags = new Map<Look, BufferGeometry[]>();
  private readonly tint = new Color();

  add(look: Look, geometry: BufferGeometry, color: number, at: readonly [number, number, number], turn: Turn = [0, 0, 0], glow = 1): void {
    const place = new Matrix4().makeRotationFromEuler(new Mesh().rotation.set(...turn)).setPosition(...at);
    const piece = geometry.index === null ? geometry : geometry.toNonIndexed();
    piece.applyMatrix4(place);
    piece.deleteAttribute('uv');
    const count = piece.getAttribute('position').count;
    this.tint.set(color).multiplyScalar(glow);
    const colors = new Float32Array(count * 3);
    const points = piece.getAttribute('position');
    for (let i = 0; i < count; i++) {
      this.tint.toArray(colors, i * 3);
      if (look === 'lit') continue;
      // 靠墙根的地方光少。没有它,家具像浮在地上。
      const shade = 0.38 + 0.62 * smoothstep(-0.1, 1.5, points.getY(i));
      for (let c = 0; c < 3; c++) colors[i * 3 + c] = (colors[i * 3 + c] as number) * shade;
    }
    piece.setAttribute('color', new Float32BufferAttribute(colors, 3));
    const bag = this.bags.get(look);
    if (bag === undefined) this.bags.set(look, [piece]);
    else bag.push(piece);
  }

  box(look: Look, color: number, w: number, h: number, d: number, x: number, y: number, z: number, turn?: Turn, glow?: number): void {
    this.add(look, new BoxGeometry(w, h, d), color, [x, y, z], turn, glow);
  }

  rod(look: Look, color: number, radius: number, length: number, x: number, y: number, z: number, turn?: Turn): void {
    this.add(look, new CylinderGeometry(radius, radius, length, 14), color, [x, y, z], turn);
  }

  build(into: Group, lamps: MeshBasicMaterial): void {
    const materials = {
      matt: new MeshStandardMaterial({ vertexColors: true, roughness: 0.88 }),
      satin: new MeshStandardMaterial({ vertexColors: true, roughness: 0.36 }),
      metal: new MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 1 }),
      lit: lamps,
    };
    for (const [look, bag] of this.bags) {
      const mesh = new Mesh(mergeGeometries(bag), materials[look]);
      mesh.name = `workshop-${look}`;
      into.add(mesh);
      for (const piece of bag) piece.dispose();
    }
  }
}

/** 沿一面墙摆东西:`u` 沿墙,`out` 离墙多远。四面墙共用一套摆法。 */
function wall(side: 0 | 1 | 2 | 3): { at: (u: number, out: number) => readonly [number, number]; yaw: number } {
  const yaw = [0, Math.PI / 2, Math.PI, -Math.PI / 2][side] as number;
  const [s, c] = [Math.sin(yaw), Math.cos(yaw)];
  return { yaw, at: (u, out) => [c * u + s * (out - HALF), -s * u + c * (out - HALF)] };
}

export interface Workshop {
  readonly group: Group;
  readonly floor: Mesh<PlaneGeometry, MeshStandardMaterial>;
  /** 灯开几成。看车底灯的时候关暗。 */
  dim(level: number): void;
  dispose(): void;
}

export function buildWorkshop(): Workshop {
  const kit = new Kit();
  const lamps = new MeshBasicMaterial({ vertexColors: true });
  walls(kit);
  tools(kit);
  door(kit);
  tyres(kit);
  office(kit);
  ceiling(kit);
  const group = new Group();
  kit.build(group, lamps);
  const sign = nameSign();
  group.add(sign);
  const floor = new Mesh(
    new PlaneGeometry(HALF * 2, HALF * 2).rotateX(-Math.PI / 2),
    new MeshStandardMaterial({ map: floorTexture(), roughness: 0.34, transparent: true, opacity: 0.9, envMapIntensity: 0.55 }),
  );
  floor.receiveShadow = true;
  return {
    group,
    floor,
    dim(level: number): void {
      lamps.color.setScalar(level);
    },
    dispose(): void {
      floor.material.map?.dispose();
      (sign.material as MeshBasicMaterial).map?.dispose();
      for (const mesh of [floor, ...group.children]) {
        if (!(mesh instanceof Mesh)) continue;
        (mesh.geometry as BufferGeometry).dispose();
        (mesh.material as MeshStandardMaterial).dispose();
      }
    },
  };
}

function walls(kit: Kit): void {
  for (const side of [0, 1, 2, 3] as const) {
    const { at, yaw } = wall(side);
    const slab = (look: Look, color: number, u: number, w: number, y: number, h: number, d: number): void => {
      const [x, z] = at(u, d / 2);
      kit.box(look, color, w, h, d, x, y, z, [0, yaw, 0]);
    };
    slab('matt', TINT.wall, 0, HALF * 2, TALL / 2, TALL, 0.02);
    slab('satin', TINT.skirting, 0, HALF * 2, 0.55, 1.1, 0.04);
    slab('metal', TINT.steel, 0, HALF * 2, 1.12, 0.03, 0.05);
    // 夹芯板的拼缝,每块一米二宽。
    for (let u = -HALF + 0.6; u < HALF; u += 1.2) slab('matt', 0x9da1a5, u, 0.012, 3.1, 3.9, 0.026);
  }
}

/** 正面墙(车尾那边):一排工具柜,上面是工具墙。 */
function tools(kit: Kit): void {
  const { at, yaw } = wall(0);
  const put = (look: Look, color: number, w: number, h: number, d: number, u: number, y: number, out: number, glow?: number): void => {
    const [x, z] = at(u, out);
    kit.box(look, color, w, h, d, x, y, z, [0, yaw, 0], glow);
  };
  for (let i = 0; i < 9; i++) {
    const u = -4.32 + i * 1.08;
    put('satin', TINT.cabinet, 1.06, 0.82, 0.5, u, 0.51, 0.3);
    put('satin', TINT.dark, 1.0, 0.1, 0.44, u, 0.05, 0.28);
    const rows = i % 3 === 1 ? [0.36, 0.36] : [0.11, 0.11, 0.16, 0.16, 0.22];
    let y = 0.9;
    for (const h of rows) {
      y -= h;
      put('satin', 0xa31a1a, 1.0, h - 0.014, 0.012, u, y + h / 2, 0.555);
      put('metal', TINT.steel, 0.86, 0.016, 0.022, u, y + h - 0.026, 0.566);
    }
  }
  put('metal', 0x8b8f94, 9.74, 0.035, 0.56, 0, 0.94, 0.3);
  put('satin', TINT.board, 9.74, 1.25, 0.03, 0, 1.75, 0.03);
  put('lit', TINT.lamp, 9.5, 0.03, 0.05, 0, 2.4, 0.14, 3);
  put('satin', TINT.dark, 9.74, 0.06, 0.14, 0, 2.44, 0.1);
  // 扳手从长到短一排,下面是螺丝刀、锤子和几个零件盒。
  for (let i = 0; i < 46; i++) {
    const u = -4.6 + i * 0.13;
    const length = 0.14 + ((i * 7) % 12) * 0.018;
    put('metal', 0xb9bcc0, 0.018, length, 0.008, u, 2.22 - length / 2, 0.06);
    put('metal', 0xb9bcc0, 0.04, 0.032, 0.01, u, 2.22, 0.06);
    put('metal', 0xb9bcc0, 0.032, 0.026, 0.01, u, 2.22 - length, 0.06);
  }
  for (let i = 0; i < 26; i++) {
    const u = -4.55 + i * 0.16;
    put('satin', [TINT.yellow, 0xa31a1a, TINT.dark][i % 3] as number, 0.028, 0.11, 0.028, u, 1.72, 0.07);
    put('metal', 0xb9bcc0, 0.008, 0.16, 0.008, u, 1.59, 0.07);
  }
  for (let i = 0; i < 14; i++) put('satin', i % 4 === 3 ? TINT.yellow : TINT.bin, 0.2, 0.13, 0.18, 1.75 + (i % 7) * 0.23, 1.3 + Math.floor(i / 7) * 0.17, 0.13);
  for (let i = 0; i < 7; i++) {
    const [x, z] = at(1.8 + i * 0.3, 0.28);
    kit.rod('satin', [0x2f5f2c, 0xa31a1a, 0xb9bcc0, TINT.dark][i % 4] as number, 0.034, 0.24, x, 1.08, z);
  }
  // 台钳。
  const [vx, vz] = at(-3.6, 0.34);
  kit.box('satin', 0x2c4f7c, 0.16, 0.16, 0.34, vx, 1.04, vz);
  kit.rod('metal', TINT.steel, 0.014, 0.26, vx, 1.02, vz + 0.24, [0, 0, Math.PI / 2]);
}

/** 右边:卷帘门,外面是白天。旁边挂灭火器和软管卷盘。 */
function door(kit: Kit): void {
  const { at, yaw } = wall(3);
  const put = (look: Look, color: number, w: number, h: number, d: number, u: number, y: number, out: number, glow?: number): void => {
    const [x, z] = at(u, out);
    kit.box(look, color, w, h, d, x, y, z, [0, yaw, 0], glow);
  };
  for (let i = 0; i < 24; i++) {
    const window = i >= 10 && i <= 13;
    put('satin', i % 2 === 0 ? 0xb4b8bd : 0xa9adb2, 4.2, 0.148, 0.035, 0, 0.075 + i * 0.15, 0.06 + (i % 2) * 0.006);
    if (window) for (let k = 0; k < 6; k++) put('lit', TINT.daylight, 0.56, 0.135, 0.01, -1.68 + k * 0.67, 0.075 + i * 0.15, 0.086, 1.5);
  }
  put('satin', TINT.dark, 0.14, 3.7, 0.14, -2.18, 1.85, 0.08);
  put('satin', TINT.dark, 0.14, 3.7, 0.14, 2.18, 1.85, 0.08);
  put('satin', TINT.dark, 4.6, 0.46, 0.46, 0, 3.84, 0.24);
  put('satin', TINT.yellow, 4.2, 0.07, 0.05, 0, 0.035, 0.075);
  const [ex, ez] = at(3.1, 0.16);
  kit.rod('satin', 0xb01414, 0.08, 0.5, ex, 1.15, ez);
  kit.rod('satin', TINT.dark, 0.03, 0.1, ex, 1.45, ez);
  put('satin', 0xb01414, 0.26, 0.26, 0.012, 3.1, 2.0, 0.03);
  const [hx, hz] = at(-3.3, 0.22);
  kit.add('satin', new TorusGeometry(0.24, 0.07, 10, 28), TINT.yellow, [hx, 2.3, hz], [0, yaw, 0]);
  kit.rod('satin', TINT.dark, 0.2, 0.18, hx, 2.3, hz, [Math.PI / 2, 0, yaw]);
  // 空压机。
  const [cx, cz] = at(-4.6, 0.45);
  kit.rod('satin', 0x1d4f9a, 0.26, 1.1, cx, 0.5, cz, [Math.PI / 2, 0, 0]);
  kit.box('satin', TINT.dark, 0.3, 0.34, 0.5, cx, 0.92, cz);
}

/** 左边:两层轮胎架,旁边是托盘上的整套轮子和一台千斤顶。 */
function tyres(kit: Kit): void {
  const { at, yaw } = wall(1);
  const tyre = (u: number, y: number, out: number, flat: boolean): void => {
    const [x, z] = at(u, out);
    const turn: Turn = flat ? [Math.PI / 2, 0, 0] : [0, yaw + Math.PI / 2, 0];
    kit.add('matt', new TorusGeometry(0.235, 0.095, 12, 30).scale(1, 1, 1.25), TINT.rubber, [x, y, z], turn);
    kit.add('metal', new CylinderGeometry(0.2, 0.2, 0.17, 22, 1, true), 0x5d6168, [x, y, z], flat ? [0, 0, 0] : [Math.PI / 2, 0, yaw + Math.PI / 2]);
    kit.add('metal', new CylinderGeometry(0.06, 0.06, 0.15, 14), 0x8b8f94, [x, y, z], flat ? [0, 0, 0] : [Math.PI / 2, 0, yaw + Math.PI / 2]);
  };
  const bar = (color: number, w: number, h: number, d: number, u: number, y: number, out: number, look: Look = 'satin'): void => {
    const [x, z] = at(u, out);
    kit.box(look, color, w, h, d, x, y, z, [0, yaw, 0]);
  };
  for (const u of [-4.3, -2.1, 0.1]) for (const out of [0.1, 0.62]) bar(TINT.dark, 0.05, 2.5, 0.05, u, 1.25, out);
  for (const y of [0.3, 1.1, 1.9]) {
    for (const out of [0.18, 0.54]) bar(TINT.dark, 4.4, 0.045, 0.045, -2.1, y, out);
    for (let i = 0; i < 14; i++) if (y > 1.5 && (i === 4 || i === 9)) continue;
      else tyre(-4.05 + i * 0.3, y + 0.33, 0.36, false);
  }
  for (let stack = 0; stack < 2; stack++) for (let i = 0; i < 4; i++) tyre(1.1 + stack * 0.75, 0.13 + i * 0.245, 0.5, true);
  // 货架:箱子和料盒。
  for (const u of [2.5, 5.1]) for (const out of [0.1, 0.55]) bar(TINT.truss, 0.045, 2.3, 0.045, u, 1.15, out);
  for (const [k, y] of [0.14, 0.82, 1.5, 2.18].entries()) {
    bar(0x6c7076, 2.66, 0.035, 0.5, 3.8, y, 0.33, 'metal');
    if (k === 3) continue;
    for (let i = 0; i < 5; i++) {
      const h = 0.24 + hash(k * 5 + i, 3) * 0.26;
      bar([TINT.timber, TINT.bin, 0x3c4046, 0x7c6448, 0x5b2420][Math.floor(hash(k * 5 + i, 7) * 5)] as number, 0.34 + hash(k * 5 + i, 4) * 0.12, h, 0.36, 2.8 + i * 0.5, y + 0.02 + h / 2, 0.34, 'matt');
      bar(0xa89a80, 0.05, h + 0.004, 0.364, 2.8 + i * 0.5, y + 0.02 + h / 2, 0.34, 'satin');
      bar(0xbfc0bc, 0.1, 0.07, 0.366, 2.9 + i * 0.5, y + 0.1, 0.34, 'matt');
    }
  }
  // 卧式千斤顶。
  const [jx, jz] = at(-5.6, 1.1);
  kit.box('satin', 0xa31a1a, 0.34, 0.12, 0.74, jx, 0.12, jz);
  kit.rod('satin', 0xa31a1a, 0.022, 1.1, jx, 0.62, jz + 0.55, [0.5, 0, 0]);
}

/** 车头那边:隔间的窗、门和一张工作台。 */
function office(kit: Kit): void {
  const { at, yaw } = wall(2);
  const put = (look: Look, color: number, w: number, h: number, d: number, u: number, y: number, out: number, glow?: number): void => {
    const [x, z] = at(u, out);
    kit.box(look, color, w, h, d, x, y, z, [0, yaw, 0], glow);
  };
  put('satin', TINT.dark, 3.7, 1.42, 0.06, 3.6, 1.95, 0.05);
  for (let i = 0; i < 3; i++) put('lit', 0xffe7c4, 1.12, 1.26, 0.012, 2.42 + i * 1.18, 1.95, 0.085, 0.42);
  // 百叶帘。
  for (let i = 0; i < 20; i++) put('satin', 0x9ea2a6, 3.5, 0.02, 0.012, 3.6, 1.36 + i * 0.062, 0.096);
  put('satin', 0x3a3f47, 0.98, 2.1, 0.05, 6.6, 1.05, 0.05);
  put('metal', TINT.steel, 0.14, 0.02, 0.05, 6.22, 1.05, 0.1);
  put('metal', 0x8b8f94, 3.2, 0.05, 0.7, -3.4, 0.92, 0.42);
  for (const u of [-4.9, -1.9]) for (const out of [0.14, 0.7]) put('satin', TINT.dark, 0.06, 0.9, 0.06, u, 0.45, out);
  put('satin', TINT.dark, 3.1, 0.04, 0.6, -3.4, 0.24, 0.42);
  put('satin', TINT.dark, 0.62, 0.38, 0.03, -2.5, 1.3, 0.24);
  put('lit', 0x6fa8e8, 0.58, 0.33, 0.006, -2.5, 1.3, 0.259, 0.5);
  for (let i = 0; i < 4; i++) put('matt', [TINT.timber, 0x45494f][i % 2] as number, 0.42, 0.28, 0.4, -4.5 + i * 0.5, 0.4, 0.42);
  put('satin', 0x2c2f35, 0.5, 0.3, 0.34, -4.3, 1.1, 0.36);
}

/** 顶上:桁架、三排灯管、一根风管。 */
function ceiling(kit: Kit): void {
  kit.box('matt', 0x3b3e43, HALF * 2, 0.02, HALF * 2, 0, TALL, 0);
  for (let z = -7.5; z <= 7.5; z += 3) {
    for (const y of [TALL - 0.12, TALL - 0.55]) kit.box('satin', TINT.truss, HALF * 2, 0.07, 0.07, 0, y, z);
    for (let x = -8.4; x < 8.5; x += 0.84) kit.box('satin', TINT.truss, 0.04, 0.58, 0.04, x, TALL - 0.33, z, [0, 0, Math.round(x / 0.84) % 2 === 0 ? 0.72 : -0.72]);
  }
  for (const x of [-4.6, -1.6, 1.6, 4.6]) {
    for (const z of [-5.2, -1.75, 1.75, 5.2]) {
      kit.box('satin', TINT.dark, 0.17, 0.07, 3, x, TALL - 0.68, z);
      kit.box('lit', TINT.lamp, 0.12, 0.012, 2.9, x, TALL - 0.722, z, undefined, 4);
    }
  }
  kit.rod('metal', 0x8b8f94, 0.24, HALF * 2, 7.1, TALL - 0.5, 0, [Math.PI / 2, 0, 0]);
}

/** 工具墙上方的店名灯箱。 */
function nameSign(): Mesh {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 160;
  const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
  pen.fillStyle = '#fff';
  pen.font = 'italic 700 148px "Saira Semi Condensed", sans-serif';
  pen.textAlign = 'center';
  pen.textBaseline = 'middle';
  pen.fillText('DRIFTLINE', 512, 88);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const mesh = new Mesh(new PlaneGeometry(4.4, 0.69), new MeshBasicMaterial({ map, transparent: true, color: new Color(1.5, 1.5, 1.5) }));
  mesh.position.set(0, 3.35, -HALF + 0.06);
  return mesh;
}

/** 环氧地坪:浅灰,细小的颗粒,停车位的黄线,几道轮胎印和油渍。一格画布 = 18 米。 */
function floorTexture(): CanvasTexture {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
  const m = size / (HALF * 2);
  const at = (metres: number): number => (metres + HALF) * m;
  pen.fillStyle = '#6b7076';
  pen.fillRect(0, 0, size, size);
  let n = 0;
  for (let i = 0; i < 26000; i++) {
    const shade = hash(i, 1);
    pen.fillStyle = shade > 0.5 ? `rgb(215 220 226 / ${(0.05 + shade * 0.12).toFixed(3)})` : `rgb(20 24 30 / ${(0.05 + shade * 0.24).toFixed(3)})`;
    const r = 0.8 + hash(i, 2) * 1.6;
    pen.fillRect(hash(i, 3) * size, hash(i, 4) * size, r, r);
  }
  const blot = (x: number, z: number, r: number, alpha: number): void => {
    const fade = pen.createRadialGradient(at(x), at(z), 0, at(x), at(z), r * m);
    fade.addColorStop(0, `rgb(18 19 22 / ${alpha})`);
    fade.addColorStop(1, 'rgb(18 19 22 / 0)');
    pen.fillStyle = fade;
    pen.fillRect(at(x - r), at(z - r), r * 2 * m, r * 2 * m);
  };
  for (let i = 0; i < 26; i++) blot((hash(i, 5) - 0.5) * 16, (hash(i, 6) - 0.5) * 16, 0.3 + hash(i, 7) * 1.3, 0.05 + hash(i, 8) * 0.09);
  // 墙根和家具底下一圈暗。
  for (const [x0, z0, x1, z1] of [[-HALF, 0, -HALF + 1.5, 0], [HALF, 0, HALF - 1, 0], [0, -HALF, 0, -HALF + 1.5], [0, HALF, 0, HALF - 1.3]] as const) {
    const fade = pen.createLinearGradient(at(x0), at(z0), at(x1), at(z1));
    fade.addColorStop(0, 'rgb(8 9 11 / 0.85)');
    fade.addColorStop(0.45, 'rgb(8 9 11 / 0.5)');
    fade.addColorStop(1, 'rgb(8 9 11 / 0)');
    pen.fillStyle = fade;
    pen.fillRect(0, 0, size, size);
  }
  // 开进来的轮胎印:从卷帘门拐到车位。
  pen.lineCap = 'butt';
  for (const side of [-0.78, 0.78]) {
    for (let pass = 0; pass < 3; pass++) {
      n++;
      pen.strokeStyle = `rgb(16 17 19 / ${(0.07 + hash(n, 9) * 0.06).toFixed(3)})`;
      pen.lineWidth = 0.2 * m;
      const off = side + (hash(n, 10) - 0.5) * 0.16;
      pen.beginPath();
      pen.moveTo(at(off), at(-2.4));
      pen.bezierCurveTo(at(off), at(3.4), at(3 + off * 0.3), at(off * 0.9 + 0.2), at(HALF), at(off));
      pen.stroke();
    }
  }
  pen.strokeStyle = 'rgb(214 160 24 / 0.85)';
  pen.lineWidth = 0.1 * m;
  pen.strokeRect(at(-1.75), at(-3), 3.5 * m, 6 * m);
  // 升降台嵌在地里,只露出两块花纹钢板。
  for (const x of [-0.78, 0.78]) {
    pen.fillStyle = 'rgb(52 55 60 / 0.9)';
    pen.fillRect(at(x - 0.32), at(-1.1), 0.64 * m, 2.2 * m);
    pen.strokeStyle = 'rgb(14 15 17 / 0.9)';
    pen.lineWidth = 0.02 * m;
    pen.strokeRect(at(x - 0.32), at(-1.1), 0.64 * m, 2.2 * m);
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

/** 一个机位:镜头在车的哪一侧(弧度,0 = 正前方,正数往车的左边转)、多高、多远,看着车上哪一点。 */
export interface View {
  readonly angle: number;
  readonly height: number;
  readonly reach: number;
  readonly look: readonly [x: number, y: number, z: number];
}

export const HOME: View = { angle: 0.72, height: 1.35, reach: 7.6, look: [0, 0.52, 0] };

/** 换哪个件就走近看哪儿。 */
export const VIEWS = {
  wing: { angle: 2.55, height: 1.55, reach: 4.4, look: [0, 0.75, -1.5] },
  front: { angle: 0.5, height: 0.75, reach: 4.2, look: [0, 0.35, 1.6] },
  wheel: { angle: 1.2, height: 0.5, reach: 2.9, look: [0.8, 0.34, 1.25] },
  engine: { angle: 0.4, height: 1.9, reach: 4.6, look: [0, 0.55, 1.1] },
  exhaust: { angle: 2.8, height: 0.55, reach: 3.4, look: [0, 0.35, -2] },
  cabin: { angle: 1.15, height: 1.5, reach: 5.6, look: [0, 0.8, 0.1] },
  lamps: { angle: 0.55, height: 0.65, reach: 3.3, look: [0.35, 0.45, 1.8] },
  side: { angle: 1.02, height: 0.7, reach: 6.4, look: [0, 0.4, 0] },
  tail: { angle: 2.2, height: 0.9, reach: 5, look: [0.3, 0.4, -1.1] },
} as const satisfies Record<string, View>;

export type ViewName = keyof typeof VIEWS;
