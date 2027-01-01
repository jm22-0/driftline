import { type BufferGeometry, Color, Group, InstancedMesh, type Material, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { plantHash } from '../core/hash';
import type { Course } from '../game/course';
import { DETAIL, STAGE_LOOK } from '../game/tuning';
import { castWith, coarser, farther, splitInstances, vanish } from './detail';
import type { Banks } from './stageBank';

/*
 * 赛段两边的石头和崖壁,用扫描模型(`public/models/rocks.glb`,CC0)。
 * 摆哪儿在这里算,没加载上就由 `rallyStage.ts` 用程序化的碎石顶着。
 */

export interface RockSpot {
  x: number;
  y: number;
  z: number;
  /** 包围球半径(米);崖壁是放大倍数。 */
  size: number;
  /** `MODELS` 里第几个。 */
  kind: number;
  yaw: number;
  seed: number;
}

/** 和 `rocks.glb` 里网格的名字对应。崖壁正面朝 +z。 */
const MODELS = [
  'namaqualand_boulder_02-0', 'namaqualand_boulder_04-0', 'namaqualand_boulders_01-0', 'namaqualand_boulders_01-1',
  'rock_moss_set_01-0', 'rock_moss_set_01-1', 'rock_moss_set_01-2', 'rock_moss_set_01-3', 'rock_moss_set_01-5',
  'namaqualand_cliff_01-0', 'namaqualand_cliff_02-0', 'rock_face_01-0',
] as const;
const CLIFF = 9;
const DRY = [0, 1, 2, 3, 2, 3];
const MOSSY = [4, 5, 6, 7, 8];

/** 崖壁:峡谷里成段地立在坎后面,别处只偶尔露一块。 */
export function planCliffs(course: Course, theme: string, banks: Banks, keep: readonly { x: number; z: number; r: number }[]): RockSpot[] {
  const { samples, spacing } = course.layout;
  const out: RockSpot[] = [];
  const canyon = theme === '荒漠';
  const step = Math.round(STAGE_LOOK.cliffEvery / spacing);
  for (const side of [-1, 1] as const) {
    for (let row = Math.round(40 / spacing); row < samples.length - 12; row += step) {
      const seed = row * 4 + side + 1;
      const rock = banks.rocky(row, side);
      if (rock < (canyon ? 0.55 : 0.85)) continue;
      const s = samples[row];
      if (s === undefined) continue;
      const kind = theme === '高原岩地' ? 11 : plantHash(seed, 1, 431) < 0.6 ? 10 : 9;
      const size = (kind === 10 ? 0.85 : kind === 9 ? 1.5 : 1.7) * (0.85 + 0.5 * plantHash(seed, 2, 431)) * (canyon ? 1.15 : 0.8);
      const reach = (kind === 10 ? 10 : 4.5) * size;
      const back = course.outerHalfWidth + 3.4 + 2.2 * size + 2.5 * plantHash(seed, 3, 431);
      const d = side * back;
      const x = s.x - s.tangentZ * d;
      const z = s.z + s.tangentX * d;
      // 两端和背后都不能伸到别的路上;弯的外侧崖壁两头会往路上靠。
      const ends = [-0.85, 0, 0.85].every((t) => course.surfaceEdgeDistance(x + s.tangentX * reach * t, z + s.tangentZ * reach * t) > 2.6 + 1.2 * size);
      if (!ends || course.surfaceEdgeDistance(x - s.tangentZ * side * 7 * size, z + s.tangentX * side * 7 * size) < 6) continue;
      if (keep.some((k) => Math.hypot(k.x - x, k.z - z) < k.r + reach + 2)) continue;
      const yaw = Math.atan2(s.tangentZ * side, -s.tangentX * side) + (plantHash(seed, 4, 431) - 0.5) * 0.35;
      const sunk = course.groundHeightAt(x, z) - 0.9 * size;
      out.push({ x, y: sunk, z, size, kind, yaw, seed });
      // 扫描件只有朝外的一面壳:背后再靠一块,两头堵上巨石,从哪边看都是实心的。
      const deep = (kind === 10 ? 5.6 : 4.4) * size;
      const bx = x - Math.sin(yaw) * deep;
      const bz = z - Math.cos(yaw) * deep;
      out.push({ x: bx, y: sunk, z: bz, size: size * 0.97, kind, yaw: yaw + Math.PI, seed: seed + 7 });
      for (const end of [-1, 1]) {
        const far = (kind === 10 ? 8.6 : 3.6) * size;
        const cx = x - Math.sin(yaw) * deep * 0.5 + Math.cos(yaw) * far * end;
        const cz = z - Math.cos(yaw) * deep * 0.5 - Math.sin(yaw) * far * end;
        const bulk = (kind === 10 ? 4.3 : 3) * size;
        if (course.surfaceEdgeDistance(cx, cz) < bulk * 0.72 + ROCK_FREE - 0.5) continue;
        out.push({ x: cx, y: sunk + bulk * 0.45, z: cz, size: bulk, kind: theme === '高原岩地' ? 5 : plantHash(seed, 5 + end, 431) < 0.5 ? 0 : 1, yaw: yaw + 2 * plantHash(seed, 8 + end, 431), seed: seed + 11 + end });
      }
    }
  }
  return out;
}

/** 大大小小的石头:坡脚滚着小的,坎上坎后半埋着大的,一堆一堆地出现。 */
/** 比这大的石头(半径,米)撞得上,小的压得过去。 */
export const ROCK_BLOCKS = 0.5;
/** 路肩外这么多米以内只有压得过去的小石头:半埋在草里的看不清,车一偏就被钉住。 */
export const ROCK_FREE = 3;

export function planRocks(course: Course, theme: string, banks: Banks): RockSpot[] {
  const { samples, spacing } = course.layout;
  const kinds = theme === '高原岩地' ? MOSSY : DRY;
  const many = theme === '荒漠' ? 1 : theme === '火山' ? 1.1 : 0.6;
  const spots: RockSpot[] = [];
  samples.forEach((s, row) => {
    for (const side of [-1, 1] as const) {
      const cluster = plantHash(Math.floor(row / 6), side, 433);
      const rock = banks.rocky(row, side);
      for (let k = 0; k < 5; k++) {
        const seed = row * 16 + (side + 1) * 5 + k;
        if (plantHash(seed, 1, 432) > (0.1 + 0.5 * cluster * cluster + 0.25 * rock) * many) continue;
        const inside = k < 2;
        const roll = plantHash(seed, 2, 432);
        const out = inside ? -0.75 + 0.8 * roll : 0.4 + 7 * roll * roll;
        const large = inside ? 0.05 + 0.13 * plantHash(seed, 3, 432) ** 2 : 0.14 + 1.05 * plantHash(seed, 3, 432) ** 3 * (0.55 + 0.6 * cluster);
        const size = out - large * 0.72 < ROCK_FREE ? Math.min(large, 0.34) : large;
        const d = side * (course.outerHalfWidth + out);
        const along = plantHash(seed, 4, 432) * spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        // 大的不能探到路上,也不能落在拐回来的那段路上。
        if (course.surfaceEdgeDistance(x, z) < (inside ? -1 : size > ROCK_BLOCKS ? size * 0.72 + ROCK_FREE - 0.5 : size * 0.8)) continue;
        const y = course.groundHeightAt(x, z) - size * 0.22;
        spots.push({ x, y, z, size, kind: kinds[Math.floor(plantHash(seed, 5, 432) * kinds.length)] ?? 0, yaw: plantHash(seed, 6, 432) * Math.PI * 2, seed });
      }
    }
  });
  return spots;
}

interface Model {
  geometry: BufferGeometry;
  material: Material;
  base: Matrix4;
}
let models: Promise<ReadonlyMap<string, Model>> | null = null;

async function load(baseUrl: string): Promise<ReadonlyMap<string, Model>> {
  const found = new Map<string, Model>();
  try {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const { scene } = await loader.loadAsync(`${baseUrl}models/rocks.glb`);
    scene.updateMatrixWorld(true);
    scene.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const geometry = child.geometry as BufferGeometry;
      geometry.computeBoundingBox();
      const box = geometry.boundingBox?.clone().applyMatrix4(child.matrixWorld);
      if (box === undefined) return;
      const c = box.getCenter(new Vector3());
      const { name } = child;
      const cliff = MODELS.indexOf(name as (typeof MODELS)[number]) >= CLIFF;
      const k = cliff ? 1 : 2 / box.getSize(new Vector3()).length();
      const base = new Matrix4().makeScale(k, k, k).multiply(new Matrix4().makeTranslation(-c.x, cliff ? -box.min.y : -c.y, cliff ? 0 : -c.z)).multiply(child.matrixWorld);
      found.set(name, { geometry, material: child.material as Material, base });
    });
  } catch (error) {
    console.warn('赛段的石头没加载上,用程序化的:', error);
  }
  return found;
}

export interface RockSite {
  readonly rocks: readonly RockSpot[];
  readonly cliffs: readonly RockSpot[];
  /** 乘在照片上的颜色:红土峡谷、灰黑的火山。 */
  readonly tint: readonly [number, number, number];
}

const plot = (r: RockSpot): number => Math.floor(r.x / 70) * 1000 + Math.floor(r.z / 70);

export async function layRocks(track: Group, baseUrl: string): Promise<void> {
  const site = track.userData['rocks'] as RockSite | undefined;
  if (site === undefined) return;
  models ??= load(baseUrl);
  const ready = await models;
  if (ready.size === 0) return;
  const group = new Group();
  group.name = 'stage-rocks';
  const up = new Vector3(0, 1, 0);
  const q = new Quaternion();
  const lean = new Quaternion();
  const m = new Matrix4();
  const tint = new Color();
  const all = [...site.rocks, ...site.cliffs];
  MODELS.forEach((name, kind) => {
    const model = ready.get(name);
    if (model === undefined) return;
    const cliff = kind >= CLIFF;
    // 那几块巨石的照片比崖壁红得多,挨着放要往回拉。
    const warm = kind < 4 ? 0.76 : 1;
    const scale = model.base.getMaxScaleOnAxis();
    const rough = coarser(model.geometry, (cliff ? 0.5 : 0.22) / scale);
    // 大小分开:小石子几十米外就不用画了。
    for (const big of cliff ? [true] : [true, false]) {
      const mine = all.filter((r) => r.kind === kind && (cliff || r.size > 0.3 === big)).sort((a, b) => plot(a) - plot(b));
      if (mine.length === 0) continue;
      const mesh = new InstancedMesh(model.geometry, model.material, mine.length);
      mine.forEach((r, i) => {
        q.setFromAxisAngle(up, r.yaw);
        if (!cliff) q.multiply(lean.setFromAxisAngle(new Vector3(plantHash(r.seed, 7, 432) - 0.5, 0, plantHash(r.seed, 8, 432) - 0.5).normalize(), 0.5 * plantHash(r.seed, 9, 432)));
        const wide = r.size * (0.85 + 0.3 * plantHash(r.seed, 10, 432));
        // 崖壁左右翻一翻,同一块不会一眼认出来;翻面会把三角形翻成背面,只好只拉伸。
        m.compose(new Vector3(r.x, r.y, r.z), q, new Vector3(wide, r.size * (cliff ? 0.8 + 0.6 * plantHash(r.seed, 11, 432) : 1), r.size));
        mesh.setMatrixAt(i, m.multiply(model.base));
        const v = 0.8 + 0.4 * plantHash(r.seed, 12, 432);
        mesh.setColorAt(i, tint.setRGB(site.tint[0] * v * (cliff ? 1 : warm), site.tint[1] * v, site.tint[2] * v * (cliff ? 1 : 2 - warm)));
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (const piece of splitInstances(mesh, cliff ? 6 : 60, DETAIL.pieceSpread, 0)) {
        piece.name = cliff ? 'stage-cliff' : 'stage-rock';
        castWith(piece, rough, cliff ? 2 : 1);
        farther(piece, cliff ? 160 : big ? 40 : 14, rough);
        if (!cliff) vanish(piece, big ? STAGE_LOOK.boulderReach : STAGE_LOOK.pebbleReach, true);
        group.add(piece);
      }
    }
  });
  const stand = track.getObjectByName('rally-rocks');
  if (stand !== undefined) stand.visible = false;
  track.add(group);
}
