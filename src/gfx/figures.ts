import { BufferAttribute, BufferGeometry, type Color, Mesh, type Object3D, Vector3 } from 'three';

/*
 * 人物模型:领奖的车手和看台前排的观众。自己用距离场脚本生成的(`tools/figures/make_figures.py`),
 * 拿不到就没有:颁奖台只剩车和台子,观众退回 `crowd.ts` 里的简单人形。
 */

export type FigureName = 'first' | 'second' | 'third' | 'fan_stand' | 'fan_cheer' | 'fan_clap' | 'fan_phone' | 'fan_folded' | 'fan_sit' | 'fan_sit_clap' | 'fan_sit_cheer';

/** 顶点属于哪块料子,和脚本里的编号一致。 */
export const ZONE = { skin: 0, shirt: 1, trousers: 2, hair: 3, shoe: 4, trim: 5, shell: 6, glass: 7, metal: 8 } as const;

const loaded = new Map<string, BufferGeometry>();

/** 量化过的顶点还原成米。 */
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
  const zone = source.getAttribute('_zone');
  out.setAttribute('zone', new BufferAttribute(Float32Array.from({ length: zone.count }, (_, i) => zone.getX(i)), 1));
  out.setIndex(source.getIndex());
  return out;
}

/** 拉模型。失败只告警。 */
export async function loadFigures(baseUrl: string): Promise<void> {
  if (typeof document === 'undefined' || loaded.size > 0) return;
  try {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const { scene } = await loader.loadAsync(`${baseUrl}models/figures.glb`);
    scene.traverse((child) => {
      if (child instanceof Mesh) loaded.set(child.name, plain(child, scene));
    });
  } catch (error) {
    console.warn('人物模型没加载上:', error);
  }
}

export function figure(name: FigureName): BufferGeometry | null {
  return loaded.get(name) ?? null;
}

/** 按料子上色的一份拷贝。`paint` 的下标是 `ZONE`。 */
export function paintFigure(name: FigureName, paint: readonly Color[]): BufferGeometry | null {
  const source = figure(name);
  if (source === null) return null;
  const out = source.clone();
  const zone = out.getAttribute('zone');
  const colour = new Float32Array(zone.count * 3);
  for (let i = 0; i < zone.count; i++) paint[zone.getX(i)]?.toArray(colour, i * 3);
  out.setAttribute('color', new BufferAttribute(colour, 3));
  return out;
}
