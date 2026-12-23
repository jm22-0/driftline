// 压缩 `cockpit.py` 导出的模型(量化 + meshopt)。依赖不进项目的 package.json,用时临时装:
//   npm i --no-save @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer
//   node tools/blender/pack.mjs 输入.glb public/models/cockpit.glb
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, weld } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const document = await io.read(process.argv[2]);
await document.transform(
  dedup(),
  weld(),
  // uv 要留着:遮蔽贴图是运行时才接上的,文件里看不出有人用它。
  prune({ keepAttributes: true }),
  meshopt({ encoder: MeshoptEncoder, level: 'high', quantizePosition: 14, quantizeTexcoord: 13, quantizeNormal: 9, cleanup: false }),
);
await io.write(process.argv[3], document);
