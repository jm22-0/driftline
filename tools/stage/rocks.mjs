// 赛段两边的石头和岩壁:扫描模型减面、贴图缩小,合成一个文件。依赖同 `tools/plants/deadwood.mjs`。
//   node tools/stage/rocks.mjs <放各个 gltf 文件夹的目录> public/models/rocks.glb
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, mergeDocuments, meshopt, prune, simplify, textureCompress, unpartition, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [root, out] = process.argv.slice(2);
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
/** 文件夹、减到多少个三角形(每个网格)、贴图边长。 */
const WANTED = [
  ['namaqualand_boulder_02', 1400, 512],
  ['namaqualand_boulder_04', 1600, 512],
  ['namaqualand_boulders_01', 500, 512],
  ['rock_moss_set_01', 700, 1024],
  ['namaqualand_cliff_01', 4200, 1024],
  ['namaqualand_cliff_02', 7000, 1024],
  ['rock_face_01', 3600, 1024],
];
let all = null;
for (const [name, faces, side] of WANTED) {
  const one = await io.read(`${root}/${name}/${name}.gltf`);
  for (const material of one.getRoot().listMaterials()) material.setMetallicRoughnessTexture(null).setOcclusionTexture(null).setMetallicFactor(0).setRoughnessFactor(0.93);
  const meshes = one.getRoot().listMeshes();
  const count = meshes.reduce((n, m) => n + m.listPrimitives().reduce((k, p) => k + p.getIndices().getCount() / 3, 0), 0);
  meshes.forEach((m, i) => m.setName(`${name}-${i}`));
  await one.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: (faces * meshes.length) / count, error: 0.05 }), prune(), textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [side, side], quality: 80 }));
  if (all === null) all = one;
  else mergeDocuments(all, one);
}
const scene = all.getRoot().listScenes()[0];
for (const other of all.getRoot().listScenes().slice(1)) {
  for (const node of other.listChildren()) scene.addChild(node);
  other.dispose();
}
await all.transform(dedup(), unpartition(), meshopt({ encoder: MeshoptEncoder, level: 'high', quantizePosition: 14, quantizeTexcoord: 13, quantizeNormal: 9 }));
// three 里拿到的是节点名,不是网格名。
for (const node of all.getRoot().listNodes()) if (node.getMesh() !== null) node.setName(node.getMesh().getName());
for (const mesh of all.getRoot().listMeshes()) console.log(mesh.getName(), mesh.listPrimitives().map((p) => p.getIndices().getCount() / 3));
await io.write(out, all);
