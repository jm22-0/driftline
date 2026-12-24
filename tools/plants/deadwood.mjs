// 倒木、树桩、枯枝:扫描模型减面、贴图缩小,合成一个文件。依赖同 `tools/blender/pack.mjs`,再加 sharp。
//   node tools/plants/deadwood.mjs /tmp/plants public/models/deadwood.glb
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, mergeDocuments, meshopt, prune, simplify, textureCompress, unpartition, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [root, out] = process.argv.slice(2);
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
let all = null;
for (const [name, ratio] of [['dead_tree_trunk', 0.022], ['tree_stump_01', 0.045], ['dry_branches_medium_01', 0.12]]) {
  const one = await io.read(`${root}/${name}/${name}.gltf`);
  for (const material of one.getRoot().listMaterials()) material.setMetallicRoughnessTexture(null).setOcclusionTexture(null).setMetallicFactor(0).setRoughnessFactor(0.92);
  await one.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.05 }), prune());
  if (all === null) all = one;
  else mergeDocuments(all, one);
}
const scene = all.getRoot().listScenes()[0];
for (const other of all.getRoot().listScenes().slice(1)) {
  for (const node of other.listChildren()) scene.addChild(node);
  other.dispose();
}
await all.transform(
  dedup(),
  unpartition(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [512, 512], quality: 80 }),
  meshopt({ encoder: MeshoptEncoder, level: 'high', quantizePosition: 14, quantizeTexcoord: 13, quantizeNormal: 9 }),
);
for (const mesh of all.getRoot().listMeshes()) console.log(mesh.getName(), mesh.listPrimitives().map((p) => p.getIndices().getCount() / 3));
await io.write(out, all);
