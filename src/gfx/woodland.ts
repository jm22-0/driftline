import {
  Color, DataArrayTexture, DataTexture, Group, InstancedBufferAttribute, InstancedMesh, LinearFilter, LinearMipmapLinearFilter,
  type BufferGeometry, type Material, Matrix4, Mesh, type MeshStandardMaterial, NoColorSpace, type Object3D, Quaternion, RedFormat, RepeatWrapping,
  RGBAFormat, SRGBColorSpace, type Texture, TextureLoader, UnsignedByteType, Vector3, Vector4,
} from 'three';
import { plantHash } from '../core/hash';
import type { Course } from '../game/course';
import { DETAIL, WOODLAND } from '../game/tuning';
import { castWith, coarser, farther, splitInstances, vanish } from './detail';
import { tuftGeometry } from './grass';
import type { TreeSpot } from './landscape';
import { photoGrassMaterial, type PhotoGrass } from './photoPlants';
import { GRAVEL_WIDTH } from './terrainMesh';

/*
 * 林子里的地面:落叶层、蕨和灌木、倒木和枯枝。
 *
 * 原来树直接站在一张草地贴图上,树下和空地一模一样。这里先按树冠算一张「遮盖图」,
 * 地形着色器照着它铺落叶(`terrainMesh.ts` 里的 `FOREST_FLOOR`),草躲开,林下的东西只长在树边。
 *
 * 只给真显卡用,和 `thickenGrass()` 同一个判断。素材没加载上就少哪样算哪样。
 */

/** 树冠遮盖:0 是空地,1 是林子里。 */
export class Canopy {
  readonly size = WOODLAND.canopyPixels;
  readonly data = new Uint8Array(this.size * this.size);
  constructor(
    trees: readonly TreeSpot[],
    readonly minX: number,
    readonly minZ: number,
    readonly width: number,
    readonly depth: number,
  ) {
    const { size, data } = this;
    const open = new Float32Array(size * size).fill(1);
    for (const tree of trees) {
      const r = WOODLAND.canopyReach * tree.scale;
      const cx = ((tree.x - minX) / width) * size - 0.5;
      const cz = ((tree.z - minZ) / depth) * size - 0.5;
      const rx = (r / width) * size;
      const rz = (r / depth) * size;
      for (let k = Math.max(0, Math.ceil(cz - rz)); k <= Math.min(size - 1, cz + rz); k++) {
        for (let i = Math.max(0, Math.ceil(cx - rx)); i <= Math.min(size - 1, cx + rx); i++) {
          const d = Math.hypot((i - cx) / rx, (k - cz) / rz);
          if (d < 1) open[k * size + i] = (open[k * size + i] ?? 1) * (1 - 0.85 * (1 - d * d));
        }
      }
    }
    open.forEach((v, i) => (data[i] = Math.round((1 - v) * 255)));
  }
  at(x: number, z: number): number {
    const i = Math.floor(((x - this.minX) / this.width) * this.size);
    const k = Math.floor(((z - this.minZ) / this.depth) * this.size);
    if (i < 0 || k < 0 || i >= this.size || k >= this.size) return 0;
    return (this.data[k * this.size + i] ?? 0) / 255;
  }
}

/** 图集(`tools/plants/undergrowth.py`)里每一格:放多宽(米)、照片的平均反照率(线性)。 */
const TILES: readonly { size: number; mean: readonly [number, number, number] }[] = [
  { size: 1.3, mean: [0.045, 0.067, 0.01] },
  { size: 1.1, mean: [0.04, 0.062, 0.009] },
  { size: 0.9, mean: [0.035, 0.054, 0.009] },
  { size: 0.95, mean: [0.059, 0.072, 0.018] },
  { size: 2.9, mean: [0.08, 0.074, 0.038] },
  { size: 2.4, mean: [0.084, 0.078, 0.04] },
  { size: 0.9, mean: [0.204, 0.181, 0.058] },
  { size: 1.2, mean: [0.153, 0.146, 0.068] },
];

interface Floor {
  /** 林下铺哪张照片、铺成什么颜色(线性);空地换成哪张,没有就保持原来的岩土。 */
  litter: string;
  color: readonly [number, number, number];
  meadow: string | null;
  /** 每棵树边几丛、挑哪几格(重复的更常见)、叶子靠向什么颜色。 */
  plants: number;
  tiles: readonly number[];
  leaf: readonly [number, number, number];
}

function floorFor(theme: string, stage = false): Floor {
  // 赛段开到哪儿都看得见地:空地也铺实拍的,不然远处一片一模一样的波纹。
  if (stage && theme !== '高原岩地') return { ...floorFor(theme), meadow: theme === '荒漠' ? 'dry_ground_rocks' : 'burned_ground_01' };
  if (theme === '荒漠') return { litter: 'withered_grass', color: [0.2, 0.155, 0.095], meadow: null, plants: 4, tiles: [4, 5, 7, 7, 6], leaf: [0.13, 0.125, 0.06] };
  if (theme === '火山') return { litter: 'forest_leaves_03', color: [0.075, 0.046, 0.022], meadow: null, plants: 6, tiles: [0, 1, 2, 2, 5, 7], leaf: [0.055, 0.075, 0.025] };
  return { litter: 'forest_leaves_03', color: [0.112, 0.064, 0.026], meadow: 'forrest_ground_01', plants: 9, tiles: [0, 0, 1, 1, 2, 2, 3, 3, 4, 5, 6], leaf: [0.075, 0.11, 0.03] };
}

export interface Undergrowth {
  x: number;
  z: number;
  tile: number;
  size: number;
  seed: number;
}
export interface Deadwood {
  x: number;
  z: number;
  /** 0 倒木、1 树桩、2–4 三种枯枝,和 `deadwood.glb` 里的顺序一致。 */
  kind: number;
  size: number;
  turn: number;
}

/** 林下长什么、倒着什么。纯函数,给单测。 */
export function planWoodland(
  course: Course,
  theme: string,
  trees: readonly TreeSpot[],
  zones: readonly { x: number; z: number; r: number }[],
): { plants: Undergrowth[]; wood: Deadwood[] } {
  const floor = floorFor(theme);
  const plants: Undergrowth[] = [];
  const wood: Deadwood[] = [];
  let near = zones;
  const clear = (x: number, z: number, reach: number): boolean =>
    course.surfaceEdgeDistance(x, z) > GRAVEL_WIDTH + reach && !near.some((o) => (o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + reach) ** 2);
  for (const tree of trees) {
    // 远处那圈树开车时只看得见树冠。
    if (tree.far) continue;
    const id = Math.round(tree.x * 8) * 4099 + Math.round(tree.z * 8);
    const crown = WOODLAND.canopyReach * tree.scale;
    // 最远的一丛、一根也就伸到这儿,只跟够得着的那几处占地比。
    const reach = crown * 1.15 + 6;
    near = zones.filter((o) => (o.x - tree.x) ** 2 + (o.z - tree.z) ** 2 < (o.r + reach) ** 2);
    for (let k = 0; k < floor.plants; k++) {
      const seed = id * 16 + k;
      const angle = plantHash(seed, 1, 83) * Math.PI * 2;
      const out = 0.5 + Math.sqrt(plantHash(seed, 2, 83)) * crown * 1.15;
      const x = tree.x + Math.cos(angle) * out;
      const z = tree.z + Math.sin(angle) * out;
      // 同一种挨着长:挑哪一格由十来米一片的位置定大半。
      const patch = plantHash(Math.floor(x / 11), Math.floor(z / 11), 84);
      const pick = (patch + 0.4 * plantHash(seed, 3, 83)) % 1;
      const tile = floor.tiles[Math.floor(pick * floor.tiles.length)] ?? 0;
      const size = (TILES[tile]?.size ?? 1) * (0.7 + 0.6 * plantHash(seed, 4, 83));
      if (!clear(x, z, size / 2)) continue;
      plants.push({ x, z, tile, size, seed });
    }
    for (const [first, kinds, share, big] of [[0, 1, WOODLAND.logs, 1.7], [1, 1, WOODLAND.stumps, 0.8], [2, 3, WOODLAND.branches, 1.6]] as const) {
      if (plantHash(id, first, 85) > share) continue;
      const angle = plantHash(id, first + 10, 85) * Math.PI * 2;
      const out = 1.6 + plantHash(id, first + 20, 85) * crown * 0.8;
      const x = tree.x + Math.cos(angle) * out;
      const z = tree.z + Math.sin(angle) * out;
      const size = big * (0.75 + 0.5 * plantHash(id, first + 30, 85));
      if (!clear(x, z, size * 1.7)) continue;
      wood.push({ x, z, kind: first + Math.floor(plantHash(id, first + 40, 85) * kinds), size, turn: plantHash(id, first + 50, 85) * Math.PI * 2 });
    }
  }
  return { plants, wood };
}

interface Log {
  geometry: BufferGeometry;
  material: Material;
  /** 量化过的顶点还原成米,底面中心挪到原点。 */
  base: Matrix4;
}

let logs: Promise<readonly Log[]> | null = null;
let atlas: Promise<PhotoGrass | null> | null = null;
const grounds = new Map<string, Promise<DataArrayTexture | null>>();

async function loadLogs(baseUrl: string): Promise<readonly Log[]> {
  try {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const { scene } = await loader.loadAsync(`${baseUrl}models/deadwood.glb`);
    scene.updateMatrixWorld(true);
    const found: Log[] = [];
    scene.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const geometry = child.geometry as BufferGeometry;
      geometry.computeBoundingBox();
      const middle = geometry.boundingBox?.clone().applyMatrix4(child.matrixWorld).getCenter(new Vector3()) ?? new Vector3();
      const base = new Matrix4().makeTranslation(-middle.x, 0, -middle.z).multiply(child.matrixWorld);
      found.push({ geometry, material: child.material as Material, base });
    });
    return found;
  } catch (error) {
    console.warn('倒木没加载上:', error);
    return [];
  }
}

async function loadAtlas(baseUrl: string): Promise<PhotoGrass | null> {
  const loader = new TextureLoader();
  const image = async (name: string, srgb: boolean): Promise<Texture> => {
    const t = await loader.loadAsync(`${baseUrl}models/trees/undergrowth-${name}.webp`);
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.anisotropy = 4;
    return t;
  };
  try {
    const [color, mask] = await Promise.all([image('color', true), image('mask', false)]);
    return { color, mask };
  } catch (error) {
    console.warn('林下植物没加载上:', error);
    return null;
  }
}

/**
 * 落叶和草地的照片叠成一张数组贴图:颜色、法线、颜色、法线。
 * 分开放要占四个贴图位,地形已经有环境、阴影、车灯那些,会超过显卡的 16 个。
 */
async function loadGround(baseUrl: string, names: readonly string[]): Promise<DataArrayTexture | null> {
  try {
    const images = await Promise.all(names.flatMap((n) => [`${n}_diff`, `${n}_nor_gl`]).map(async (n) => {
      const response = await fetch(`${baseUrl}textures/${n}.jpg`);
      if (!response.ok) throw new Error(`${n}: ${response.status}`);
      return createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
    }));
    const side = images[0]?.width ?? 1;
    const data = new Uint8Array(side * side * 4 * images.length);
    const context = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true });
    if (context === null) return null;
    images.forEach((image, layer) => {
      context.drawImage(image, 0, 0, side, side);
      image.close();
      data.set(context.getImageData(0, 0, side, side).data, layer * side * side * 4);
    });
    const t = new DataArrayTexture(data, side, side, images.length);
    t.format = RGBAFormat;
    t.type = UnsignedByteType;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  } catch (error) {
    console.warn('林地贴图没加载上,用原来的地面:', error);
    return null;
  }
}

/** 地形着色器要的东西,挂在材质的 `userData['forest']` 上。 */
export interface ForestFloor {
  canopy: Texture;
  /** 遮盖图左上角(x、z)和尺寸的倒数。 */
  box: Vector4;
  ground: DataArrayTexture;
  color: Color;
  meadow: number;
}

function plantUndergrowth(course: Course, theme: string, photo: PhotoGrass, plants: readonly Undergrowth[]): Group {
  const group = new Group();
  group.name = 'undergrowth';
  const { leaf } = floorFor(theme);
  const material = photoGrassMaterial(photo, WOODLAND.reach);
  const chunks = new Map<string, Undergrowth[]>();
  for (const p of plants) {
    const key = `${Math.floor(p.x / 90)},${Math.floor(p.z / 90)}`;
    const list = chunks.get(key);
    if (list === undefined) chunks.set(key, [p]);
    else list.push(p);
  }
  const matrix = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const tint = new Color();
  for (const list of chunks.values()) {
    const shape = tuftGeometry();
    const mesh = new InstancedMesh(shape, material, list.length);
    const tile = new Float32Array(list.length);
    list.forEach((p, i) => {
      tile[i] = p.tile;
      matrix.compose(
        new Vector3(p.x, course.groundHeightAt(p.x, p.z) - 0.04, p.z),
        q.setFromAxisAngle(up, plantHash(p.seed, 5, 83) * Math.PI * 2),
        new Vector3(p.size, p.size * (0.85 + 0.35 * plantHash(p.seed, 6, 83)), p.size),
      );
      mesh.setMatrixAt(i, matrix);
      const mean = TILES[p.tile]?.mean ?? leaf;
      const bright = WOODLAND.bright * (0.75 + 0.5 * plantHash(p.seed, 7, 83));
      const pull = (c: 0 | 1 | 2): number => bright * Math.pow(leaf[c] / mean[c], 0.6);
      mesh.setColorAt(i, tint.setRGB(pull(0), pull(1), pull(2)));
    });
    shape.setAttribute('grassTile', new InstancedBufferAttribute(tile, 1));
    mesh.name = 'undergrowth';
    mesh.userData['cutout'] = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    vanish(mesh, WOODLAND.reach, false);
    group.add(mesh);
  }
  return group;
}

const plot = ({ x, z }: Deadwood): number => Math.floor(x / 90) * 1000 + Math.floor(z / 90);

function layDeadwood(course: Course, models: readonly Log[], wood: readonly Deadwood[]): Group {
  const group = new Group();
  group.name = 'deadwood';
  const up = new Vector3(0, 1, 0);
  models.forEach((model, kind) => {
    // 按九十米见方的格子排好,切出来的每一块才是挨着的。
    const mine = wood.filter((w) => w.kind === kind).sort((a, b) => plot(a) - plot(b));
    if (mine.length === 0) return;
    const mesh = new InstancedMesh(model.geometry, model.material, mine.length);
    mine.forEach((w, i) => {
      const y = course.groundHeightAt(w.x, w.z);
      // 顺着坡躺:平放的话三米长的木头有一头会悬空。
      const slope = new Vector3(y - course.groundHeightAt(w.x + 1, w.z), 1, y - course.groundHeightAt(w.x, w.z + 1)).normalize();
      const turn = new Quaternion().setFromUnitVectors(up, slope).multiply(new Quaternion().setFromAxisAngle(up, w.turn));
      const place = new Matrix4().compose(new Vector3(w.x, y - 0.05 * w.size, w.z), turn, new Vector3(w.size, w.size, w.size));
      mesh.setMatrixAt(i, place.multiply(model.base));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const rough = coarser(model.geometry, DETAIL.woodCell / model.base.getMaxScaleOnAxis());
    for (const piece of splitInstances(mesh, 24, DETAIL.pieceSpread, 0)) {
      piece.name = 'deadwood';
      castWith(piece, rough, 1);
      farther(piece, DETAIL.woodFrom, rough);
      vanish(piece, DETAIL.woodReach, true);
      group.add(piece);
    }
  });
  return group;
}

/** 林地规划要的东西,`landscapeSteps()` 造树时留下。 */
export interface WoodlandSite {
  course: Course;
  theme: string;
  trees: readonly TreeSpot[];
  zones: readonly { x: number; z: number; r: number }[];
}

/** 遮盖图。草地(`thickenGrass`)和地面用同一张。 */
export function canopyOf(landscape: Object3D, terrain: Object3D | undefined): Canopy | null {
  const site = landscape.userData['woodland'] as WoodlandSite | undefined;
  if (site === undefined || !(terrain instanceof Mesh)) return null;
  const kept = landscape.userData['canopy'] as Canopy | undefined;
  if (kept !== undefined) return kept;
  const geometry = terrain.geometry as BufferGeometry;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (box === null) return null;
  const canopy = new Canopy(site.trees, box.min.x, box.min.z, box.max.x - box.min.x, box.max.z - box.min.z);
  landscape.userData['canopy'] = canopy;
  return canopy;
}

/** 把林子里的地面铺好。只给真显卡用。 */
export async function growWoodland(scene: Object3D, baseUrl: string): Promise<void> {
  const landscape = scene.getObjectByName('landscape');
  const terrain = scene.getObjectByName('terrain');
  const site = landscape?.userData['woodland'] as WoodlandSite | undefined;
  if (landscape === undefined || site === undefined || !(terrain instanceof Mesh)) return;
  const canopy = canopyOf(landscape, terrain);
  if (canopy === null) return;
  const floor = floorFor(site.theme, site.course.gravel);
  const names = [floor.litter, floor.meadow ?? floor.litter];
  const id = names.join();
  const pending = grounds.get(id) ?? loadGround(baseUrl, names);
  grounds.set(id, pending);
  logs ??= loadLogs(baseUrl);
  atlas ??= loadAtlas(baseUrl);
  const [ground, models, photo] = await Promise.all([pending, logs, atlas]);
  const plan = planWoodland(site.course, site.theme, site.trees, site.zones);
  const { plants } = plan;
  // 赛段的路外能开上去,倒木树桩却没有碰撞:车够得着的地方只留踩得断的枯枝。
  const wood = site.course.gravel ? plan.wood.filter((w) => w.kind > 1 || site.course.surfaceEdgeDistance(w.x, w.z) > WOODLAND.stageLogsFrom) : plan.wood;
  if (ground !== null) {
    const map = new DataTexture(canopy.data, canopy.size, canopy.size, RedFormat, UnsignedByteType);
    map.magFilter = map.minFilter = LinearFilter;
    map.needsUpdate = true;
    const material = terrain.material as MeshStandardMaterial;
    const forest: ForestFloor = {
      canopy: map,
      box: new Vector4(canopy.minX, canopy.minZ, 1 / canopy.width, 1 / canopy.depth),
      ground,
      color: new Color().setRGB(...floor.color),
      meadow: floor.meadow === null ? 0 : 1,
    };
    material.userData['forest'] = forest;
    material.defines = { ...material.defines, FOREST_FLOOR: '' };
    material.needsUpdate = true;
  }
  if (photo !== null) landscape.add(plantUndergrowth(site.course, site.theme, photo, plants));
  landscape.add(layDeadwood(site.course, models, wood));
}
