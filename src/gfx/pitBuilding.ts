import {
  type BufferGeometry,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  Vector2,
  Vector3,
} from 'three';
import { buildingHash } from '../core/hash';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { PIT_BUILDING } from '../game/tuning';
import { ALL_FACES, FACE, Pile, rod, type Tint } from './pile';
import { raisePaddock } from './paddock';
import { STAND_DECK } from './pitCrew';
import { type Bay, pitFrame, planBays, planStands, teamPaint } from './pitPlan';
import { boardUv, PIT_SIGNS_HEIGHT, PIT_SIGNS_WIDTH, pitSignPixels, plateUv } from './pitSigns';
import { PIT_SILL, pitStyle, type PitStyle } from './pitStyle';
import { tiledTexture } from './textures';

/*
 * 维修楼、塔台、隔离墙上的指挥台。
 *
 * 照常设赛道那种:底层一整排车库,一间 6 米,门敞着、里面亮着灯;二层往后退,前面留一条带栏杆的
 * 露台;屋檐挑出来遮住露台。楼从隔离墙头盖到隔离墙尾 —— 对手的车位也在这一段里,原来房子只有
 * 玩家车位那 50 米,对手停在空地前面换胎。
 *
 * 全部在维修道外缘以外,不做碰撞;不消耗随机数。每一间按自己那一行的位置和朝向摆,所以直道稍微
 * 弯一点也接得上。
 */

/** 一间车库的宽(米)、门多宽多高、层高。 */
const BAY = PIT_BUILDING.bay;
const DOOR_FROM = 0.36;
const DOOR_TO = BAY - DOOR_FROM;
const DOOR_TOP = 3.45;
const FLOOR_TWO = 4.4;
const DECK = 4.7;
const GLASS_FROM = 1.15;
const EAVES = 7.7;
const ROOF = 8.05;
/** 露台和屋檐往赛道方向挑出多少(米)。露台底下离地 4 米多,车从下面过。 */
const TERRACE = 1.45;
const OVERHANG = 1.95;
const DEPTH = PIT_BUILDING.depth;
/** 车库里面后墙离门多远。 */
const ROOM = 9;

/** 外墙:三米见方一格的金属板,板缝一条细黑线,底下挂一点雨水冲出来的灰。乘在顶点色上。 */
const CLADDING = 256;
function claddingPixels(): Uint8Array {
  const data = new Uint8Array(CLADDING * CLADDING * 4);
  for (let y = 0; y < CLADDING; y++) {
    for (let x = 0; x < CLADDING; x++) {
      const half = CLADDING / 2;
      const seam = x % half < 2 || y % half < 2;
      const sheet = buildingHash(Math.floor(x / half), Math.floor(y / half), 41) * 10;
      const streak = buildingHash(Math.floor(x / 5), Math.floor(y / half), 42) * 14 * (1 - (y % half) / half);
      const grain = (buildingHash(x, y, 43) - 0.5) * 6;
      const v = seam ? 150 : 244 - sheet - streak + grain;
      const o = (y * CLADDING + x) * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v * 0.99;
      data[o + 3] = 255;
    }
  }
  return data;
}

/** 两条灯带各取三点当点光源,天花板上往下照。算的是「一块白板接到多少」,地面中间约等于 1。 */
const LAMPS = [1.9, 4.1].flatMap((x) => [1.5, 4.2, 6.9].map((z) => [x, DOOR_TOP - 0.06, z] as const));
function roomLight(x: number, y: number, z: number, nx: number, ny: number, nz: number): readonly [number, number] {
  // 门外:头上是露台,灯照不出来。
  if (z < 0.02) return [0, 0.8];
  let lamp = 0.24;
  for (const [lx, ly, lz] of LAMPS) {
    const dx = lx - x;
    const dy = ly - y;
    const dz = lz - z;
    const d2 = dx * dx + dy * dy + dz * dz + 0.25;
    const d = Math.sqrt(d2);
    lamp += (3.2 * Math.max(0, dy / d) * Math.max(0, (nx * dx + ny * dy + nz * dz) / d)) / d2;
  }
  // 从门口看得见多大一块外面。
  const dx = BAY / 2 - x;
  const dy = DOOR_TOP / 2 - y;
  const d2 = dx * dx * 0.3 + dy * dy + z * z + 0.6;
  const toDoor = (nx * dx - nz * z + ny * dy) / Math.sqrt(dx * dx + dy * dy + z * z + 0.01);
  const seen = Math.min(0.8, ((DOOR_TO - DOOR_FROM) * DOOR_TOP * 0.42 * (0.55 + 0.45 * toDoor)) / (Math.PI * d2));
  return [Math.min(2.4, lamp), Math.max(0.02, seen)];
}

/**
 * 车库里和贵宾厅玻璃后面的光,烘在顶点上(`Pile` 的 glow)。真放几十盏灯太贵,而环境光不知道
 * 头上有屋顶,不压下去车库里会和外面一样亮。`lamps` 是灯开多大,夜里调亮。
 */
function litInside(material: MeshStandardMaterial, key: string): MeshStandardMaterial {
  const lamps = { value: PIT_BUILDING.lampsByDay };
  material.userData['lamps'] = lamps;
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uLamps'] = lamps;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 glow;\nvarying vec2 vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uLamps;\nvarying vec2 vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vGlow.x * uLamps;')
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= vGlow.y;\nreflectedLight.indirectSpecular *= vGlow.y;');
  };
  material.customProgramCacheKey = () => `driftline-${key}`;
  return material;
}

/** 夜里把楼里的灯开大。 */
export function lightPitBuilding(root: Object3D): void {
  root.traverse((object) => {
    const lamps: unknown = object instanceof Mesh && object.material instanceof MeshStandardMaterial ? object.material.userData['lamps'] : undefined;
    if (lamps !== undefined) (lamps as { value: number }).value = PIT_BUILDING.lampsAtNight;
  });
}

const up = new Vector3(0, 1, 0);
const STEEL: Tint = [0.32, 0.33, 0.34];
const RUBBER: Tint = [0.022, 0.022, 0.024];
const RIM: Tint = [0.3, 0.31, 0.32];
const WHITE_PANEL: Tint = [0.62, 0.63, 0.63];
const UPPER_PANEL: Tint = [0.34, 0.35, 0.36];
const DARK: Tint = [0.05, 0.053, 0.058];

interface Piles {
  readonly shell: Pile;
  readonly upper: Pile;
  readonly inside: Pile;
  readonly glass: Pile;
  readonly metal: Pile;
  /** 比阴影贴图一格还细的杆子:投下来的影子断成一截截虚线,干脆不投。 */
  readonly wires: Pile;
  readonly signs: Pile;
  readonly lamps: Pile;
  /** 围场的地面;运输车和棚子的漆面。 */
  readonly yard: Pile;
  readonly fleet: Pile;
}

/** 立着的一摞轮胎。`axis` 是轴朝哪:'y' 平放一摞,'z' 竖着挂在架子上。 */
function tyres(pile: Pile, tyre: BufferGeometry, rim: BufferGeometry, x: number, y: number, z: number, count: number, step: readonly [number, number, number], axis: 'y' | 'z'): void {
  const turn = new Quaternion();
  if (axis === 'z') turn.setFromUnitVectors(up, new Vector3(0, 0, 1));
  for (let i = 0; i < count; i++) {
    const place = new Matrix4().compose(new Vector3(x + step[0] * i, y + step[1] * i, z + step[2] * i), turn, new Vector3(1, 1, 1));
    pile.add(tyre, place, RUBBER);
    pile.add(rim, place, RIM);
  }
}

/** 带抽屉和轮子的工具车,抽屉朝维修道。 */
function trolley(p: Piles, pipe: BufferGeometry, x0: number, x1: number, paint: Tint): void {
  const pile = p.inside;
  pile.box(x0, x1, 0.14, 0.94, -0.95, -0.45, paint);
  pile.box(x0 - 0.02, x1 + 0.02, 0.94, 0.975, -0.97, -0.43, DARK);
  for (let i = 0; i < 5; i++) {
    const y = 0.2 + i * 0.15;
    pile.box(x0 + 0.03, x1 - 0.03, y + 0.125, y + 0.14, -0.956, -0.95, [0.02, 0.02, 0.02], FACE.front);
    pile.box(x0 + 0.1, x1 - 0.1, y + 0.085, y + 0.105, -0.972, -0.95, STEEL, FACE.front | FACE.top | FACE.bottom);
  }
  for (const x of [x0 + 0.08, x1 - 0.08]) for (const z of [-0.87, -0.53]) p.wires.add(pipe, rod([x - 0.02, 0.07, z], [x + 0.02, 0.07, z], 0.07), RUBBER);
  p.wires.add(pipe, rod([x1 + 0.09, 0.86, -0.9], [x1 + 0.09, 0.86, -0.5], 0.014), STEEL);
  for (const z of [-0.88, -0.52]) p.wires.add(pipe, rod([x1, 0.86, z], [x1 + 0.09, 0.86, z], 0.012), STEEL);
}

/** 一间开着门的车库里面。 */
function furnish(p: Piles, bay: Bay, tyre: BufferGeometry, rim: BufferGeometry, pipe: BufferGeometry): void {
  const paint = teamPaint(bay.team);
  const k = (salt: number): number => buildingHash(bay.row, bay.team, salt);
  const inside = p.inside;
  // 地坪漆、隔板、天花、后墙。切成小格,灯光才有明暗。
  inside.panel([DOOR_FROM, 0.004, ROOM], [DOOR_TO - DOOR_FROM, 0, 0], [0, 0, -ROOM + 0.02], [0.34, 0.35, 0.36], null, [5, 9]);
  inside.panel([DOOR_FROM, 0, ROOM], [0, 0, -ROOM + 0.3], [0, 2.4, 0], WHITE_PANEL, null, [8, 3]);
  inside.panel([DOOR_TO, 0, 0.3], [0, 0, ROOM - 0.3], [0, 2.4, 0], WHITE_PANEL, null, [8, 3]);
  inside.panel([DOOR_FROM, 2.4, ROOM], [0, 0, -ROOM + 0.3], [0, FLOOR_TWO - 2.4, 0], UPPER_PANEL, null, [8, 1]);
  inside.panel([DOOR_TO, 2.4, 0.3], [0, 0, ROOM - 0.3], [0, FLOOR_TWO - 2.4, 0], UPPER_PANEL, null, [8, 1]);
  // 隔板腰上一道车队色。
  inside.panel([DOOR_FROM + 0.01, 1.05, ROOM], [0, 0, -ROOM + 0.4], [0, 0.32, 0], paint, null, [8, 1]);
  inside.panel([DOOR_TO - 0.01, 1.05, 0.4], [0, 0, ROOM - 0.4], [0, 0.32, 0], paint, null, [8, 1]);
  inside.panel([DOOR_FROM, DOOR_TOP + 0.35, 0.3], [DOOR_TO - DOOR_FROM, 0, 0], [0, 0, ROOM], WHITE_PANEL, null, [4, 4]);
  // 后墙:白板,齐腰以下一截车队色,正中挂队名。
  inside.panel([DOOR_TO, 0, ROOM], [DOOR_FROM - DOOR_TO, 0, 0], [0, 4.2, 0], WHITE_PANEL, null, [6, 5]);
  inside.panel([DOOR_TO, 0, ROOM - 0.02], [DOOR_FROM - DOOR_TO, 0, 0], [0, 1.2, 0], paint, null, [6, 2]);
  p.signs.panel([DOOR_TO - 0.5, 1.75, ROOM - 0.03], [DOOR_FROM - DOOR_TO + 1, 0, 0], [0, 0.55, 0], [0.42, 0.42, 0.42], boardUv(bay.team));

  for (const x of [1.9, 4.1]) p.lamps.box(x - 0.09, x + 0.09, DOOR_TOP - 0.03, DOOR_TOP + 0.03, 0.9, 7.8, [1, 1, 1], FACE.bottom | FACE.left | FACE.right | FACE.front);

  // 靠墙一排工具柜,台面上两块屏;另一边轮胎架。左右按哈希换。
  const flip = k(61) < 0.5;
  const side = (x: number): number => (flip ? BAY - x : x);
  const across = (x0: number, x1: number): [number, number] => (flip ? [BAY - x1, BAY - x0] : [x0, x1]);
  for (let i = 0; i < 4; i++) {
    if (k(62 + i) < 0.18) continue;
    const z = 2.1 + i * 1.35;
    const [x0, x1] = across(DOOR_FROM + 0.04, DOOR_FROM + 0.64);
    const red: Tint = k(70 + i) < 0.5 ? paint : [0.36, 0.022, 0.018];
    inside.box(x0, x1, 0.08, 0.92, z, z + 1.2, red, ALL_FACES & ~FACE.bottom);
    inside.box(x0, x1, 0.92, 0.96, z - 0.02, z + 1.22, [0.2, 0.2, 0.21]);
    // 抽屉缝。
    const edge = flip ? x0 - 0.006 : x1 + 0.006;
    for (let d = 0; d < 4; d++) inside.box(Math.min(edge, edge - 0.004), Math.max(edge, edge + 0.004), 0.24 + d * 0.17, 0.255 + d * 0.17, z + 0.06, z + 1.14, [0.02, 0.02, 0.02]);
    if (k(80 + i) < 0.45) {
      const [s0, s1] = across(DOOR_FROM + 0.2, DOOR_FROM + 0.24);
      inside.box(s0, s1, 1.05, 1.42, z + 0.25, z + 0.95, [0.015, 0.015, 0.017]);
      const face = flip ? s0 - 0.004 : s1 + 0.004;
      p.lamps.panel(flip ? [face, 1.08, z + 0.29] : [face, 1.08, z + 0.91], flip ? [0, 0, 0.62] : [0, 0, -0.62], [0, 0.31, 0], k(90 + i) < 0.5 ? [0.06, 0.16, 0.24] : [0.1, 0.13, 0.11]);
    }
  }
  const rack = side(BAY - DOOR_FROM - 0.24);
  for (let level = 0; level < 3; level++) {
    if (k(95 + level) < 0.12) continue;
    tyres(inside, tyre, rim, rack, 0.42 + level * 0.76, 3.1, 7, [0, 0, 0.34], 'z');
  }
  for (const [z0, z1] of [[2.85, 2.9], [5.45, 5.5]] as const) {
    const [x0, x1] = across(BAY - DOOR_FROM - 0.6, BAY - DOOR_FROM - 0.02);
    inside.box(x0, x1, 0, 2.35, z0, z1, STEEL);
  }

  /*
   * 门口:换下来的轮胎、千斤顶、灭火器。都堆在门外那一米半里(维修道外缘以外),车碰到的
   * 「墙」就在它们跟前。
   */
  const stack = side(1.05);
  tyres(inside, tyre, rim, stack, 0.17, -0.62, 3 + Math.floor(k(101) * 2), [0, 0.3, 0], 'y');
  if (k(102) < 0.7) tyres(inside, tyre, rim, stack + (flip ? -0.72 : 0.72), 0.17, -0.55, 2 + Math.floor(k(103) * 3), [0, 0.3, 0], 'y');
  const [c0, c1] = across(4.35, 5.05);
  trolley(p, pipe, c0, c1, k(104) < 0.5 ? paint : [0.36, 0.022, 0.018]);
  const bottle = side(5.35);
  inside.add(pipe, rod([bottle, 0.02, -0.4], [bottle, 0.55, -0.4], 0.085), [0.4, 0.02, 0.016]);
  inside.add(pipe, rod([bottle, 0.55, -0.4], [bottle, 0.63, -0.4], 0.03), DARK);
  inside.box(bottle - 0.05, bottle + 0.05, 0.63, 0.66, -0.47, -0.36, DARK);
  p.wires.add(pipe, rod([bottle, 0.6, -0.4], [bottle + 0.1, 0.25, -0.44], 0.012), RUBBER);

  // 悬在车位上方的吊杆:气管和灯从这儿下来。
  const arm = side(1.5);
  for (const dx of [-0.07, 0.07]) p.metal.add(pipe, rod([arm + dx, 2.95, 0.1], [arm + dx, 2.72, -4.1], 0.045), STEEL);
  p.wires.add(pipe, rod([arm, 4.3, -0.1], [arm, 2.86, -2.1], 0.02), STEEL);
  p.metal.box(arm - 0.3, arm + 0.3, 2.66, 2.74, -4.2, -3.95, DARK);
  p.lamps.box(arm - 0.26, arm + 0.26, 2.645, 2.66, -4.17, -3.98, [0.55, 0.55, 0.55], FACE.bottom);
  for (const dx of [-0.2, 0.2]) p.wires.add(pipe, rod([arm + dx, 2.68, -4.05], [arm + dx * 1.2, 1.75, -3.95], 0.016), dx < 0 ? [0.4, 0.02, 0.016] : RUBBER);
}

/** 一间的外壳:立柱、门楣、二层、屋檐。 */
function raise(p: Piles, bay: Bay, index: number, count: number, style: PitStyle, pipe: BufferGeometry): void {
  const paint = teamPaint(bay.team);
  const { wall, trim, accent } = style;
  const k = (salt: number): number => buildingHash(bay.row, 7, salt);
  const shell = p.shell;
  for (const [x0, x1, inner] of [[0, DOOR_FROM, FACE.right], [DOOR_TO, BAY, FACE.left]] as const) {
    shell.box(x0, x1, -PIT_BUILDING.skirt, FLOOR_TWO, 0, 0.55, wall, FACE.front | inner);
    // 柱脚一圈被轮胎和推车蹭脏的深色。
    shell.box(x0 - 0.002, x1 + 0.002, 0, 0.42, -0.02, 0.3, trim, FACE.front | inner | FACE.top);
  }
  shell.box(DOOR_FROM, DOOR_TO, DOOR_TOP, FLOOR_TWO, 0.04, 0.4, trim, FACE.front | FACE.bottom);
  if (bay.open) {
    // 卷上去的门还露着一截。
    shell.box(DOOR_FROM, DOOR_TO, DOOR_TOP - 0.16, DOOR_TOP, 0.16, 0.24, [0.4, 0.41, 0.42], FACE.front | FACE.bottom | FACE.back);
  } else {
    for (let s = 0; s < 16; s++) {
      const y0 = (DOOR_TOP * s) / 16;
      const y1 = (DOOR_TOP * (s + 1)) / 16;
      // 一片片叶子略微外鼓:上半片朝天、下半片朝地,才有卷帘门那种横纹。
      shell.panel([DOOR_TO, y0, 0.24], [DOOR_FROM - DOOR_TO, 0, 0], [0, (y1 - y0) / 2, -0.03], [0.36, 0.37, 0.38]);
      shell.panel([DOOR_TO, (y0 + y1) / 2, 0.21], [DOOR_FROM - DOOR_TO, 0, 0], [0, (y1 - y0) / 2, 0.03], [0.36, 0.37, 0.38]);
    }
  }
  // 门楣上的车队牌和号码。
  p.signs.panel([DOOR_TO - 0.12, DOOR_TOP + 0.14, 0.025], [-0.66, 0, 0], [0, 0.66, 0], [1, 1, 1], plateUv(index));
  if (bay.open || k(110) < 0.5) p.signs.panel([DOOR_TO - 0.9, DOOR_TOP + 0.17, 0.025], [DOOR_FROM - DOOR_TO + 1.05, 0, 0], [0, 0.55, 0], [1, 1, 1], boardUv(bay.team));

  // 露台板、板底筒灯、滴水的深色边。
  const upper = p.upper;
  upper.box(0, BAY, FLOOR_TWO, DECK, -TERRACE, 0.55, wall, FACE.bottom | FACE.top);
  upper.box(0, BAY, FLOOR_TWO - 0.04, DECK + 0.05, -TERRACE - 0.05, -TERRACE, bay.open ? paint : trim, FACE.front | FACE.top | FACE.bottom | FACE.back);
  p.lamps.box(1.4, 1.62, FLOOR_TWO - 0.012, FLOOR_TWO - 0.006, -0.85, -0.63, [0.5, 0.48, 0.43], FACE.bottom);
  p.lamps.box(4.4, 4.62, FLOOR_TWO - 0.012, FLOOR_TWO - 0.006, -0.85, -0.63, [0.5, 0.48, 0.43], FACE.bottom);
  // 栏杆:扶手、三道横杆、立柱。
  for (const [y, r] of [[DECK + 1.08, 0.032], [DECK + 0.78, 0.012], [DECK + 0.52, 0.012], [DECK + 0.26, 0.012]] as const) p.wires.add(pipe, rod([0, y, -TERRACE + 0.06], [BAY, y, -TERRACE + 0.06], r), STEEL);
  for (let i = 0; i < 4; i++) p.metal.add(pipe, rod([i * 1.5, DECK, -TERRACE + 0.06], [i * 1.5, DECK + 1.08, -TERRACE + 0.06], 0.022), STEEL);

  // 贵宾厅的玻璃:一间四块,竖框外凸。
  for (let i = 0; i < 4; i++) {
    const x = i * 1.5;
    p.glass.panel([x + 1.5, DECK + 0.06, GLASS_FROM], [-1.5, 0, 0], [0, EAVES - DECK - 0.36, 0], [0.24, 0.27, 0.29], [index * 4 + i, 0, index * 4 + i + 1, 1]);
    p.metal.box(x - 0.035, x + 0.035, DECK, EAVES - 0.3, GLASS_FROM - 0.09, GLASS_FROM, [0.1, 0.105, 0.11], FACE.front | FACE.left | FACE.right);
  }
  p.metal.box(0, BAY, DECK + 2.02, DECK + 2.08, GLASS_FROM - 0.06, GLASS_FROM, [0.1, 0.105, 0.11], FACE.front | FACE.top | FACE.bottom);
  upper.box(0, BAY, DECK, DECK + 0.08, GLASS_FROM - 0.1, GLASS_FROM, trim, FACE.front | FACE.top);
  upper.box(0, BAY, EAVES - 0.3, EAVES, GLASS_FROM - 0.05, GLASS_FROM + 0.1, wall, FACE.front);

  // 屋檐:薄薄一片挑出去,前沿一道点缀色,底下是浅色吊顶。
  upper.box(0, BAY, EAVES, ROOF, -OVERHANG, DEPTH + 0.2, wall, FACE.top | FACE.bottom | FACE.back);
  upper.box(0, BAY, EAVES - 0.12, ROOF + 0.1, -OVERHANG - 0.06, -OVERHANG, wall, FACE.front | FACE.top | FACE.bottom | FACE.back);
  upper.box(0, BAY, EAVES - 0.12, EAVES + 0.02, -OVERHANG - 0.075, -OVERHANG - 0.06, accent, FACE.front | FACE.top | FACE.bottom);
  if (index % 2 === 0) p.metal.add(pipe, rod([0, DECK, -TERRACE + 0.2], [0, EAVES, -OVERHANG + 0.4], 0.06), [0.5, 0.51, 0.52]);

  // 背面。
  shell.box(0, BAY, -PIT_BUILDING.skirt, EAVES, DEPTH - 0.3, DEPTH, wall, FACE.back);
  if (index === 0) shell.box(0, 0.3, -PIT_BUILDING.skirt, EAVES, 0, DEPTH, wall, FACE.left);
  if (index === count - 1) shell.box(BAY - 0.3, BAY, -PIT_BUILDING.skirt, EAVES, 0, DEPTH, wall, FACE.right);

  // 屋顶:空调机、风管、天线。
  if (k(120) < 0.42) {
    const x = 0.8 + k(121) * 2.4;
    const z = 3.5 + k(122) * 6;
    p.metal.box(x, x + 2.1, ROOF, ROOF + 1.25, z, z + 1.3, [0.36, 0.37, 0.37], ALL_FACES & ~FACE.bottom);
    p.metal.box(x + 0.15, x + 1.95, ROOF + 0.25, ROOF + 1.05, z - 0.02, z, [0.07, 0.072, 0.075], FACE.front);
  }
  if (k(123) < 0.16) p.metal.add(pipe, rod([3, ROOF, 1.5], [3, ROOF + 4.2, 1.5], 0.04), STEEL);
  if (k(124) < 0.14) {
    p.metal.add(pipe, rod([4.6, ROOF, 2.6], [4.6, ROOF + 0.9, 2.6], 0.05), STEEL);
    p.metal.add(pipe, rod([4.6, ROOF + 1.05, 2.45], [4.6, ROOF + 1.2, 2.2], 0.62), [0.5, 0.51, 0.51]);
  }
}

/** 塔台:楼尽头立起来的一截,顶上是四面玻璃的赛事指挥室,比下面宽一圈。 */
function raiseTower(p: Piles, style: PitStyle, pipe: BufferGeometry): void {
  const { wall, trim, accent } = style;
  const w = 8.4;
  const d = 9;
  const top = 19.4;
  const shell = p.shell;
  shell.box(0, w, -PIT_BUILDING.skirt, top, 0, d, wall, FACE.front | FACE.back | FACE.left | FACE.right);
  // 正面一条通高的深色竖带,楼梯间的窗在里面。
  shell.box(w - 2.3, w - 0.7, 0, top, -0.06, 0, trim, FACE.front | FACE.left | FACE.right);
  for (let floor = 0; floor < 5; floor++) {
    const y = 4.6 + floor * 3;
    p.glass.panel([w - 0.85, y, -0.075], [-1.3, 0, 0], [0, 2.1, 0], [0.24, 0.27, 0.29], [200 + floor, 0, 201 + floor, 1]);
    p.glass.panel([w - 3.1, y + 0.5, -0.012], [-3.9, 0, 0], [0, 1.1, 0], [0.24, 0.27, 0.29], [210 + floor * 3, 0, 212 + floor * 3, 1]);
  }
  p.signs.panel([w - 2.55, 15.35, -0.03], [-5.4, 0, 0], [0, 0.68, 0], [1, 1, 1], boardUv(0));

  const x0 = -0.9;
  const x1 = w + 0.9;
  const z0 = -1.3;
  const z1 = d + 0.6;
  const upper = p.upper;
  upper.box(x0, x1, top, top + 0.4, z0, z1, trim);
  upper.box(x0, x1, top + 3.5, top + 3.95, z0 - 0.5, z1 + 0.4, wall);
  upper.box(x0 - 0.01, x1 + 0.01, top + 3.5, top + 3.62, z0 - 0.52, z0 - 0.5, accent, FACE.front);
  const high = 3.1;
  const pane = (o: Tint, a: Tint, at: number, n: number): void => p.glass.panel(o, a, [0, high, 0], [0.2, 0.23, 0.25], [at, 0, at + n, 1]);
  pane([x1, top + 0.4, z0 + 0.1], [x0 - x1, 0, 0], 230, 6);
  pane([x0, top + 0.4, z1], [x1 - x0, 0, 0], 240, 6);
  pane([x0, top + 0.4, z0 + 0.1], [0, 0, z1 - z0 - 0.1], 250, 6);
  pane([x1, top + 0.4, z1], [0, 0, z0 - z1 + 0.1], 260, 6);
  for (let i = 0; i <= 6; i++) {
    const x = x0 + ((x1 - x0) * i) / 6;
    const z = z0 + 0.1 + ((z1 - z0 - 0.1) * i) / 6;
    p.metal.box(x - 0.04, x + 0.04, top + 0.4, top + 3.5, z0 + 0.02, z0 + 0.1, [0.1, 0.105, 0.11]);
    p.metal.box(x0 - 0.06, x0, top + 0.4, top + 3.5, z - 0.04, z + 0.04, [0.1, 0.105, 0.11]);
    p.metal.box(x1, x1 + 0.06, top + 0.4, top + 3.5, z - 0.04, z + 0.04, [0.1, 0.105, 0.11]);
  }
  const roof = top + 3.95;
  // 桅杆、横担、碟形天线、航空灯。
  p.metal.add(pipe, rod([w / 2, roof, d / 2], [w / 2, roof + 8.5, d / 2], 0.09), [0.5, 0.51, 0.51]);
  for (const [y, half] of [[3.4, 1.1], [5.2, 0.8], [6.8, 0.5]] as const) p.metal.add(pipe, rod([w / 2 - half, roof + y, d / 2], [w / 2 + half, roof + y, d / 2], 0.03), STEEL);
  for (const [x, z] of [[1.2, 1.4], [w - 1.4, 2.2], [1.6, d - 1.5]] as const) {
    p.metal.add(pipe, rod([x, roof, z], [x, roof + 1.2, z], 0.05), STEEL);
    p.metal.add(pipe, rod([x, roof + 1.2, z], [x + 0.1, roof + 1.4, z - 0.22], 0.7), [0.5, 0.51, 0.51]);
  }
  p.metal.box(w - 3.6, w - 1.4, roof, roof + 1.2, d - 3.4, d - 1.8, [0.36, 0.37, 0.37], ALL_FACES & ~FACE.bottom);
  p.lamps.box(w / 2 - 0.09, w / 2 + 0.09, roof + 8.5, roof + 8.75, d / 2 - 0.09, d / 2 + 0.09, [1.6, 0.08, 0.05]);
}

/**
 * 隔离墙上的指挥台:工程师坐在这儿看表、举牌。脚立在墙的维修道一侧,台面比车顶高,挑出来的部分车从下面过。
 * 局部 z = 0 是墙的赛道一侧(条带外缘)。
 */
function raiseStand(p: Piles, team: number, pipe: BufferGeometry): void {
  const paint = teamPaint(team);
  const w = 4.6;
  const deck = STAND_DECK;
  const upper = p.upper;
  upper.box(0, w, deck - 0.1, deck, 0.3, 1.55, [0.16, 0.165, 0.17]);
  for (const x of [0.1, w - 0.1]) {
    p.metal.add(pipe, rod([x, 0, 0.4], [x, 3.6, 0.4], 0.04), STEEL);
    p.metal.add(pipe, rod([x, 0.45, 0.4], [x, deck - 0.1, 1.45], 0.03), STEEL);
    p.metal.add(pipe, rod([x, deck, 1.5], [x, deck + 1, 1.5], 0.022), STEEL);
  }
  p.metal.add(pipe, rod([0.1, deck + 1, 1.5], [w - 1, deck + 1, 1.5], 0.022), STEEL);
  p.metal.add(pipe, rod([0.1, deck + 0.5, 1.5], [w - 1, deck + 0.5, 1.5], 0.014), STEEL);
  // 朝赛道的面板(车队名),背后一排屏。
  upper.box(0, w, deck - 0.28, deck + 0.82, 0.24, 0.3, paint);
  p.signs.panel([w - 0.25, deck - 0.02, 0.225], [-w + 0.5, 0, 0], [0, 0.51, 0], [1, 1, 1], boardUv(team));
  upper.box(0.1, w - 0.1, deck + 0.7, deck + 0.76, 0.3, 0.72, DARK);
  for (let i = 0; i < 4; i++) {
    const x = 0.32 + i * 1.02;
    upper.box(x, x + 0.86, deck + 0.86, deck + 1.38, 0.34, 0.39, [0.015, 0.015, 0.017]);
    p.lamps.panel([x + 0.04, deck + 0.9, 0.394], [0.78, 0, 0], [0, 0.44, 0], i % 2 === 0 ? [0.07, 0.17, 0.26] : [0.11, 0.14, 0.12]);
  }
  // 遮阳篷:往赛道方向抬高一点。
  upper.panel([0 - 0.15, 3.5, 1.75], [w + 0.3, 0, 0], [0, 0.32, -1.85], paint);
  upper.panel([w + 0.15, 3.47, 1.75], [-w - 0.3, 0, 0], [0, 0.32, -1.85], [0.4, 0.4, 0.4]);
  upper.box(-0.15, w + 0.15, 3.74, 3.88, -0.13, -0.09, paint);
}

export function createPitBuilding(course: Course, pit: PitLane, themeName: string): Group {
  const group = new Group();
  group.name = 'pit-building';
  const style = pitStyle(themeName);
  const piles: Piles = {
    shell: new Pile(),
    upper: new Pile(),
    inside: new Pile(roomLight),
    // 夜里哪几块玻璃后面亮着灯:按块定,楼上靠赛道的贵宾厅多亮一些。
    glass: new Pile((x, y) => [buildingHash(Math.floor(x / 1.5 + 0.01), Math.floor(y / 3), 131) < 0.62 ? 0.8 : 0.12, 1]),
    metal: new Pile(),
    wires: new Pile(),
    signs: new Pile(),
    lamps: new Pile(),
    yard: new Pile(),
    fleet: new Pile(),
  };
  // 胎肩是圆的:直筒一摞起来像油桶。
  const tyre = new LatheGeometry([[0.2, -0.13], [0.3, -0.14], [0.328, -0.115], [0.335, 0], [0.328, 0.115], [0.3, 0.14], [0.2, 0.13]].map(([r, y]) => new Vector2(r, y)), 16);
  const rim = new CylinderGeometry(0.205, 0.205, 0.25, 12, 1);
  const pipe = new CylinderGeometry(1, 1, 1, 6, 1);
  const all = Object.values(piles) as Pile[];
  const bays = planBays(pit);
  const sill = new Matrix4().makeTranslation(0, PIT_SILL, 0);
  bays.forEach((bay, index) => {
    const frame = pitFrame(course, pit, bay.row).multiply(sill);
    for (const pile of all) pile.at(frame);
    raise(piles, bay, index, bays.length, style, pipe);
    if (bay.open) furnish(piles, bay, tyre, rim, pipe);
  });
  const last = bays[bays.length - 1];
  if (last !== undefined) {
    const frame = pitFrame(course, pit, last.row).multiply(new Matrix4().makeTranslation(BAY + 0.6, 0, 1.2));
    for (const pile of all) pile.at(frame);
    raiseTower(piles, style, pipe);
  }
  for (const stand of planStands(pit)) {
    const frame = pitFrame(course, pit, stand.row, pit.lateralMin - pit.lateralMax - PIT_BUILDING.setback).multiply(new Matrix4().makeTranslation(0.7, 0, 0));
    for (const pile of all) pile.at(frame);
    raiseStand(piles, stand.team, pipe);
  }
  raisePaddock(piles, course, pit, tyre, pipe);
  for (const geometry of [tyre, rim, pipe]) geometry.dispose();

  const cladding = tiledTexture(claddingPixels(), CLADDING, CLADDING);
  // 贴图坐标是米,一格三米。
  cladding.repeat.set(1 / 3, 1 / 3);
  const signs = tiledTexture(pitSignPixels(), PIT_SIGNS_WIDTH, PIT_SIGNS_HEIGHT);
  const roofed = { NIGHT_ROOFED: '' };
  const facade = new MeshStandardMaterial({ map: cladding, vertexColors: true, roughness: 0.62, metalness: 0 });
  facade.defines = { ...facade.defines, ...roofed };
  const put = (pile: Pile, name: string, material: MeshStandardMaterial | MeshBasicMaterial, shadow: boolean): void => {
    if (pile.empty) return;
    const mesh = new Mesh(pile.geometry(), material);
    mesh.name = name;
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  put(piles.shell, 'pit-garages', facade, true);
  put(piles.upper, 'pit-upper', facade, true);
  const inside = litInside(new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 }), 'pit-inside');
  inside.defines = { ...inside.defines, ...roofed };
  put(piles.inside, 'pit-inside', inside, true);
  // 镀膜玻璃:底色就是正对着看时反掉几成,往斜里看越来越亮。
  put(piles.glass, 'pit-glass', litInside(new MeshStandardMaterial({ vertexColors: true, roughness: 0.07, metalness: 0.75 }), 'pit-glass'), false);
  put(piles.metal, 'pit-metal', new MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.55 }), true);
  put(piles.wires, 'pit-wires', new MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.55 }), false);
  put(piles.signs, 'pit-signs', new MeshStandardMaterial({ map: signs, vertexColors: true, roughness: 0.5 }), false);
  put(piles.yard, 'paddock-yard', new MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 }), false);
  put(piles.fleet, 'paddock-trucks', new MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0 }), true);
  put(piles.lamps, 'pit-lamps', new MeshBasicMaterial({ vertexColors: true, color: 0xffffff }), false);
  return group;
}
