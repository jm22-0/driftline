import {
  BufferAttribute,
  BufferGeometry,
  type Group,
  type Material,
  Mesh,
  MeshPhysicalMaterial,
  type Object3D,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { splitWing } from './carParts';
import { carbonWeave, detailUv } from './cockpit';

/*
 * 玩家车的空力套件:前唇、前角小翼、机盖导流盖、门槛刀片、后侧板、尾翼。
 * 模型是自己用 Blender 脚本建的(`tools/blender/aero.py`),贴着 `carBody.ts` 的车壳长。
 *
 * 在造世界之前加载好:零件要和车壳一起交给损伤装置,撞了才会跟着变形。拿不到模型
 * 就退回 `craft.ts` 里那套简单的前唇和侧裙。
 */

/** 一平方米铺多少格碳纤维纹。 */
const WEAVE_PER_METRE = 28;

/** 材质名 → 尾翼那几块、其余各件。 */
const loaded = new Map<string, { readonly wing: BufferGeometry | null; readonly body: BufferGeometry | null }>();

/** 量化过的顶点 → 车体坐标下的浮点顶点:损伤装置直接改顶点,不认节点变换和整数格式。 */
function plain(mesh: Mesh, root: Object3D): BufferGeometry {
  root.updateMatrixWorld(true);
  const source = mesh.geometry as BufferGeometry;
  const out = new BufferGeometry();
  const v = new Vector3();
  for (const name of ['position', 'normal'] as const) {
    const from = source.getAttribute(name);
    const data = new Float32Array(from.count * 3);
    for (let i = 0; i < from.count; i++) {
      v.fromBufferAttribute(from, i);
      if (name === 'position') v.applyMatrix4(mesh.matrixWorld);
      else v.transformDirection(mesh.matrixWorld);
      v.toArray(data, i * 3);
    }
    out.setAttribute(name, new BufferAttribute(data, 3));
  }
  out.setIndex(source.getIndex());
  detailUv(out);
  return out;
}

/** 拉模型。失败只告警:车少一套外挂件,照样能开。 */
export async function loadAero(baseUrl: string): Promise<void> {
  if (typeof document === 'undefined') return;
  try {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const { scene } = await loader.loadAsync(`${baseUrl}models/aero.glb`);
    scene.traverse((child) => {
      if (child instanceof Mesh) loaded.set((child.material as Material).name, splitWing(plain(child, scene)));
    });
  } catch (error) {
    console.warn('空力套件加载失败,用简单的前唇和侧裙:', error);
  }
}

/** 装上套件;模型没拿到返回 false。换过尾翼或前包围的车只装剩下的那一半。 */
export function addAero(
  parent: Group,
  shared: { readonly paint: Material; readonly trim: Material },
  want: 'all' | 'body' | 'wing' = 'all',
): boolean {
  if (loaded.size === 0) return false;
  const weave = carbonWeave();
  for (const t of [weave.map, weave.normal]) t.repeat.setScalar(WEAVE_PER_METRE);
  const make = (name: string): Material => {
    if (name === 'paint') return shared.paint;
    if (name === 'trim') return shared.trim;
    if (name === 'carbon') {
      const m = new MeshPhysicalMaterial({
        map: weave.map,
        normalMap: weave.normal,
        normalScale: new Vector2(0.35, 0.35),
        roughness: 0.42,
        clearcoat: 1,
        clearcoatRoughness: 0.08,
      });
      m.color.setScalar(0.09);
      return m;
    }
    if (name === 'lens') return new MeshPhysicalMaterial({ color: 0xd8d4c8, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.03 });
    const gloss = new MeshPhysicalMaterial({ roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06 });
    gloss.color.setScalar(0.012);
    return gloss;
  };
  for (const [name, halves] of loaded) {
    const pieces = [want === 'body' ? null : halves.wing, want === 'wing' ? null : halves.body].filter((g) => g !== null);
    if (pieces.length === 0) continue;
    const geometry = pieces.length === 1 ? (pieces[0] as BufferGeometry).clone() : mergeGeometries(pieces);
    if (geometry === null) continue;
    const mesh = new Mesh(geometry, make(name));
    mesh.name = `aero-${name}`;
    mesh.castShadow = name === 'carbon';
    mesh.receiveShadow = true;
    parent.add(mesh);
  }
  return true;
}
