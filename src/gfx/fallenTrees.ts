import { InstancedMesh, Matrix4, type Object3D, Quaternion, Vector3 } from 'three';
import { clamp } from '../core/mathx';
import { TREE_SNAP } from '../game/tuning';
import type { Felled, ObstacleMap } from '../game/wildGround';

/*
 * 被车撞断的树倒下去。只管画面:断没断、往哪边倒在 `Vehicle.snapTree()` 和 `ObstacleMap`,
 * 姿态全由「倒了多少秒」算出来,倒带、重开时照着钟摆回去就对得上。
 */

/** 同一棵树在几层网格里各占一格:远看的、近看的枝叶和树干。 */
interface Copy {
  readonly mesh: InstancedMesh;
  readonly slot: number;
  readonly stood: Matrix4;
}

const turn = new Quaternion();
const axis = new Vector3();
const pivot = new Vector3();
const spin = new Matrix4();
const shift = new Matrix4();
const matrix = new Matrix4();

/** 倒了 `u` 成时离竖直多少弧度(1 = 砸到地上):先慢后快,落地再轻轻弹一下。 */
export function fallAngle(u: number): number {
  if (u <= 0) return 0;
  if (u < 1) return TREE_SNAP.lie * u ** 1.6;
  return TREE_SNAP.lie * (1 - 0.06 * Math.max(0, Math.sin((u - 1) * 7)) * Math.exp(-(u - 1) * 3.2));
}

export class FallenTrees {
  private readonly fallen = new Map<number, { readonly tree: Felled; readonly copies: readonly Copy[]; still: boolean }>();
  private meshes: readonly InstancedMesh[] | null = null;

  constructor(private readonly scene: Object3D, private readonly obstacles: ObstacleMap) {}

  /** `seconds` 是画面上的钟。 */
  present(seconds: number): void {
    const { felled } = this.obstacles;
    if (felled.size === 0 && this.fallen.size === 0) return;
    for (const [index, one] of this.fallen) {
      if (felled.get(index) === one.tree) continue;
      for (const { mesh, slot, stood } of one.copies) this.put(mesh, slot, stood);
      this.fallen.delete(index);
    }
    for (const [index, tree] of felled) {
      let one = this.fallen.get(index);
      if (one === undefined) {
        one = { tree, copies: this.find(index), still: false };
        this.fallen.set(index, one);
      }
      const first = one.copies[0];
      if (first === undefined) continue;
      // 矮树倒得快:和摆一样,时间随高度的平方根走。
      const u = (seconds - tree.at) / (TREE_SNAP.fallTime * Math.sqrt(first.stood.getMaxScaleOnAxis()));
      const settled = u > 3;
      if (one.still && settled) continue;
      one.still = settled;
      axis.set(tree.dz, 0, -tree.dx);
      spin.makeRotationFromQuaternion(turn.setFromAxisAngle(axis, clamp(fallAngle(u), 0, Math.PI / 2)));
      const out = TREE_SNAP.thrown * (1 - (1 - clamp(u, 0, 1)) ** 2);
      for (const { mesh, slot, stood } of one.copies) {
        // 树根埋在地下 0.4 米,从露出地面的那一截折。
        pivot.setFromMatrixPosition(stood).y += 0.55;
        shift.makeTranslation(-pivot.x, -pivot.y, -pivot.z);
        // 断下来的一截落到地上,不悬在折断的高度。
        pivot.x += tree.dx * out;
        pivot.z += tree.dz * out;
        pivot.y -= 0.35 * clamp(u, 0, 1);
        matrix.makeTranslation(pivot).multiply(spin).multiply(shift).multiply(stood);
        this.put(mesh, slot, matrix);
      }
    }
  }

  private put(mesh: InstancedMesh, slot: number, at: Matrix4): void {
    mesh.setMatrixAt(slot, at);
    mesh.instanceMatrix.needsUpdate = true;
  }

  private find(index: number): Copy[] {
    const spot = this.obstacles.items[index];
    const copies: Copy[] = [];
    if (spot === undefined) return copies;
    this.meshes ??= this.collect();
    for (const mesh of this.meshes) {
      const at = mesh.instanceMatrix.array;
      for (let i = 0; i < mesh.count; i++) {
        if (Math.abs((at[i * 16 + 12] as number) - spot.x) > 0.02 || Math.abs((at[i * 16 + 14] as number) - spot.z) > 0.02) continue;
        const stood = new Matrix4();
        mesh.getMatrixAt(i, stood);
        copies.push({ mesh, slot: i, stood });
      }
    }
    return copies;
  }

  private collect(): InstancedMesh[] {
    const found: InstancedMesh[] = [];
    this.scene.traverse((child) => {
      if (child instanceof InstancedMesh && /^(trees-|near-leaves|near-wood)/.test(child.name)) found.push(child);
    });
    return found;
  }
}
