// 近处那几种树的树干和粗枝:`branches.py` 存出来的三角形减面,合成一个文件。依赖同 `deadwood.mjs`。
//   node tools/plants/wood.mjs <branches.py 存 .bin 的目录> public/models/trees/wood.glb
import { readFileSync } from 'node:fs';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, simplifyPrimitive, unpartition, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const [root, out] = process.argv.slice(2);
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene();
for (const [name, want] of [['fir', 1800], ['spruce', 1500], ['jacaranda', 1600], ['ash', 1600], ['olive', 1600]]) {
  const raw = readFileSync(`${root}/${name}.bin`);
  const v = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const count = v.length / 8;
  const pick = (from, size) => Float32Array.from({ length: count * size }, (_, i) => v[Math.floor(i / size) * 8 + from + (i % size)]);
  const at = (array, type) => doc.createAccessor().setArray(array).setType(type).setBuffer(buffer);
  const part = doc.createPrimitive().setAttribute('POSITION', at(pick(0, 3), 'VEC3')).setAttribute('NORMAL', at(pick(3, 3), 'VEC3')).setAttribute('TEXCOORD_0', at(pick(6, 2), 'VEC2')).setMaterial(doc.createMaterial(name));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(part)));
  part.setExtras({ ratio: (want * 3) / count });
}
await doc.transform(weld());
for (const mesh of doc.getRoot().listMeshes()) {
  const part = mesh.listPrimitives()[0];
  const name = mesh.getName();
  simplifyPrimitive(part, { simplifier: MeshoptSimplifier, ratio: part.getExtras().ratio, error: name === 'jacaranda' ? 0.2 : 0.03 });
  part.setExtras({});
  console.log(mesh.getName(), part.getIndices().getCount() / 3);
}
await doc.transform(unpartition(), meshopt({ encoder: MeshoptEncoder, level: 'high', quantizePosition: 14, quantizeTexcoord: 12, quantizeNormal: 8 }));
await io.write(out, doc);
