import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, type Object3D, Sphere, Vector3 } from 'three';
import { DETAIL } from '../game/tuning';

/*
 * 远近两种精度。
 *
 * 低精度那份和原来的共用同一份顶点,只换一份索引:撞瘪的地方改的是顶点,所以两份一起瘪;显存也只多一份索引。
 * 画之前换上、画完换回,别处(车损、掉零件、光追替身)拿到的永远是完整的网格。
 */

/** 把挤在同一个格子(`cell` 米)里、朝向差不多的顶点并成一个。 */
export function coarser(source: BufferGeometry, cell: number): BufferGeometry {
  const position = source.getAttribute('position');
  const normal = source.getAttribute('normal');
  const index = source.getIndex();
  const count = position.count;
  // 开放寻址的散列表:一台车三十万个顶点,用 Map 要慢好几倍。
  let size = 1024;
  while (size < count * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1);
  const keys = new Int32Array(count * 4);
  const stand = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const x = Math.round(position.getX(i) / cell);
    const y = Math.round(position.getY(i) / cell);
    const z = Math.round(position.getZ(i) / cell);
    const facing = normal === undefined ? 0 : (Math.round(normal.getX(i) * 1.2) + 1) * 9 + (Math.round(normal.getY(i) * 1.2) + 1) * 3 + Math.round(normal.getZ(i) * 1.2) + 1;
    keys[i * 4] = x;
    keys[i * 4 + 1] = y;
    keys[i * 4 + 2] = z;
    keys[i * 4 + 3] = facing;
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(facing, 2654435761)) >>> 0;
    h = (h ^ (h >>> 15)) & (size - 1);
    for (;;) {
      const other = slots[h] as number;
      if (other < 0) {
        slots[h] = i;
        stand[i] = i;
        break;
      }
      if (keys[other * 4] === x && keys[other * 4 + 1] === y && keys[other * 4 + 2] === z && keys[other * 4 + 3] === facing) {
        stand[i] = other;
        break;
      }
      h = (h + 1) & (size - 1);
    }
  }
  const corners = index === null ? count : index.count;
  const groups = source.groups.length > 0 ? source.groups : [{ start: 0, count: corners, materialIndex: 0 }];
  const kept = new Uint32Array(corners);
  let n = 0;
  const out = new BufferGeometry();
  for (const group of groups) {
    const start = n;
    const end = Math.min(corners, group.start + group.count);
    for (let i = group.start; i + 2 < end; i += 3) {
      const a = stand[index === null ? i : index.getX(i)] as number;
      const b = stand[index === null ? i + 1 : index.getX(i + 1)] as number;
      const c = stand[index === null ? i + 2 : index.getX(i + 2)] as number;
      if (a === b || b === c || c === a) continue;
      kept[n++] = a;
      kept[n++] = b;
      kept[n++] = c;
    }
    if (source.groups.length > 0) out.addGroup(start, n - start, group.materialIndex);
  }
  for (const [name, attribute] of Object.entries(source.attributes)) out.setAttribute(name, attribute);
  out.setIndex(new BufferAttribute(count > 65535 ? kept.slice(0, n) : Uint16Array.from(kept.subarray(0, n)), 1));
  if (source.boundingSphere === null) source.computeBoundingSphere();
  // 同一个对象:撞瘪之后原来那份重算包围球,这份跟着变。
  out.boundingSphere = source.boundingSphere;
  source.addEventListener('dispose', () => out.dispose());
  return out;
}

/** 影子最远画到哪一块(见 `ShadowTiles`):只在车边上、到中间那块、到最远那块。 */
export type ShadowReach = 0 | 1 | 2;

interface Look {
  /** 画影子用哪份网格。 */
  shadow: BufferGeometry | null;
  reach: ShadowReach;
  /** 玩家自己的车。 */
  own: boolean;
}

const looks = new WeakMap<Object3D, Look>();

export function castWith(mesh: Object3D, shadow: BufferGeometry | null, reach: ShadowReach, own = false): void {
  looks.set(mesh, { shadow, reach, own });
}

export const lookOf = (mesh: Object3D): Look | undefined => looks.get(mesh);

interface Entry {
  readonly mesh: Mesh;
  readonly full: BufferGeometry;
  readonly steps: readonly { readonly beyond: number; readonly geometry: BufferGeometry }[];
  /** 跟着谁算距离:车用车身位置,不动的东西用包围球。 */
  readonly anchor: Object3D | Sphere;
}

/** 这一块离镜头 `beyond` 米以外换成 `geometry`。 */
export function farther(mesh: InstancedMesh, beyond: number, geometry: BufferGeometry): void {
  mesh.userData['farther'] = { beyond, geometry };
}

/**
 * 这一块离镜头 `beyond` 米以外干脆不画。草在着色器里早就缩没了,不收掉的话照样一块块送去画;
 * 那种要按真实距离收(`zoomable` = false),长焦看过去它也是空的。
 */
export function vanish(mesh: InstancedMesh, beyond: number, zoomable: boolean): void {
  mesh.userData['vanish'] = { beyond, zoomable };
}

interface Vanishing {
  readonly mesh: InstancedMesh;
  readonly sphere: Sphere;
  readonly beyond: number;
  readonly zoomable: boolean;
  hidden: boolean;
}

/** 按离镜头多远挑网格。 */
export class DetailSwitch {
  private readonly entries: Entry[] = [];
  private readonly vanishing: Vanishing[] = [];
  /** 粗网格第一次画之前才做:不画画面的(单元测试)不用付这笔。 */
  private waiting: (() => void)[] = [];
  /** 画不动的机器把所有距离乘上这个数,早点换粗的。 */
  bias = 1;

  /** 一台车。`own` 是玩家自己的,主画面里始终用完整的,只有影子用粗的。 */
  addCar(group: Object3D, own: boolean): void {
    this.waiting.push(() => this.takeCar(group, own));
  }

  private takeCar(group: Object3D, own: boolean): void {
    group.updateMatrixWorld();
    group.traverse((child) => {
      if (!(child instanceof Mesh) || child instanceof InstancedMesh) return;
      const full = child.geometry as BufferGeometry;
      const corners = full.getIndex()?.count ?? full.getAttribute('position')?.count ?? 0;
      if (full.boundingSphere === null) full.computeBoundingSphere();
      const radius = full.boundingSphere?.radius ?? 0;
      const reach = radius > DETAIL.shadowPart ? 2 : 0;
      if (corners / 3 < DETAIL.worthwhile) {
        castWith(child, null, reach, own);
        return;
      }
      const middle = coarser(full, DETAIL.middleCell);
      const far = coarser(full, DETAIL.farCell);
      castWith(child, own ? middle : far, reach, own);
      if (!own) {
        this.entries.push({ mesh: child, full, anchor: group, steps: [{ beyond: DETAIL.farFrom, geometry: far }, { beyond: DETAIL.middleFrom, geometry: middle }] });
      }
    });
  }

  /** 不会动的东西,一整块一起换。造它的人用 `farther()` 留了话。 */
  addStill(scene: Object3D): void {
    scene.traverse((child) => {
      const step = child.userData['farther'] as { beyond: number; geometry: BufferGeometry } | undefined;
      if (step !== undefined && child instanceof InstancedMesh) this.addPiece(child, step.beyond, step.geometry);
      const gone = child.userData['vanish'] as { beyond: number; zoomable: boolean } | undefined;
      if (gone !== undefined && child instanceof InstancedMesh) this.vanishing.push({ mesh: child, sphere: placed(child), ...gone, hidden: false });
    });
  }

  private addPiece(mesh: InstancedMesh, beyond: number, geometry: BufferGeometry): void {
    this.entries.push({ mesh, full: mesh.geometry, anchor: placed(mesh), steps: [{ beyond, geometry }] });
  }

  /** 画之前调;画完一定要 `end()`。`nearer` 是长焦把远处拉近了几成,1 = 没拉。 */
  begin(eye: Vector3, nearer = 1): void {
    for (const make of this.waiting) make();
    this.waiting = [];
    for (const { mesh, anchor, steps } of this.entries) {
      const far = nearer * (anchor instanceof Sphere ? Math.max(0, anchor.distanceToPoint(eye)) : anchor.position.distanceTo(eye));
      for (const step of steps) {
        if (far < step.beyond * this.bias) continue;
        mesh.geometry = step.geometry;
        break;
      }
    }
    for (const one of this.vanishing) {
      if (!one.mesh.visible) continue;
      one.hidden = one.sphere.distanceToPoint(eye) * (one.zoomable ? nearer : 1) > one.beyond;
      if (one.hidden) one.mesh.visible = false;
    }
  }

  end(): void {
    for (const { mesh, full } of this.entries) mesh.geometry = full;
    for (const one of this.vanishing) {
      if (one.hidden) one.mesh.visible = true;
      one.hidden = false;
    }
  }
}

function placed(mesh: InstancedMesh): Sphere {
  if (mesh.boundingSphere === null) mesh.computeBoundingSphere();
  mesh.updateWorldMatrix(true, false);
  return (mesh.boundingSphere ?? new Sphere()).clone().applyMatrix4(mesh.matrixWorld);
}

/**
 * 把一大片实例切成小块:看不见的那些显卡就不用算了,远处的还能换粗网格。
 *
 * `whole` 留作总账(`LooseTires` 照旧往它的数组里写),自己不画;每一块和它共用同一段内存。
 */
export function splitInstances(whole: InstancedMesh, most: number, spread: number, slack: number): InstancedMesh[] {
  const pieces: InstancedMesh[] = [];
  const m = new Matrix4();
  const at = new Vector3();
  const first = new Vector3();
  let start = 0;
  const close = (end: number): void => {
    if (end <= start) return;
    const piece = new InstancedMesh(whole.geometry, whole.material, end - start);
    piece.castShadow = whole.castShadow;
    piece.receiveShadow = whole.receiveShadow;
    const matrices = whole.instanceMatrix;
    piece.instanceMatrix.array = matrices.array.subarray(start * 16, end * 16);
    piece.instanceMatrix.setUsage(matrices.usage);
    if (whole.instanceColor !== null) piece.instanceColor = new InstancedBufferAttribute(whole.instanceColor.array.subarray(start * 3, end * 3), 3);
    piece.computeBoundingSphere();
    // 弹飞的那几个会跑出去一截。
    if (piece.boundingSphere !== null) piece.boundingSphere.radius += slack;
    // 总账改了,这一块就要重新上传。
    Object.defineProperty(piece.instanceMatrix, 'version', { get: () => matrices.version, set: () => undefined });
    pieces.push(piece);
    start = end;
  };
  for (let i = 0; i < whole.count; i++) {
    whole.getMatrixAt(i, m);
    at.setFromMatrixPosition(m);
    if (i === start) first.copy(at);
    // 四个一摞的轮胎不从中间切开;但下一个要是远在别处,等不得:混进来的那一块大得哪儿都看得见。
    else if (i - start >= most || (at.distanceTo(first) > spread && (i % 4 === 0 || at.distanceTo(first) > 2 * spread))) {
      close(i);
      first.copy(at);
    }
  }
  close(whole.count);
  return pieces;
}
