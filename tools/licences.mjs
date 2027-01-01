// 把随游戏发出去的第三方代码和字体的许可全文合成一份。升级依赖之后重跑:node tools/licences.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8').trim();
const version = (name) => JSON.parse(read(`node_modules/${name}/package.json`)).version;
const parts = [
  [`three.js ${version('three')}`, 'node_modules/three/LICENSE'],
  [`Rapier ${version('@dimforge/rapier3d-compat')}`, 'node_modules/@dimforge/rapier3d-compat/LICENSE'],
  ['Saira Semi Condensed', 'public/fonts/OFL.txt'],
];
const rule = '='.repeat(40);
writeFileSync(new URL('public/licences.txt', root), parts.map(([name, path]) => `${rule}\n${name}\n${rule}\n\n${read(path)}\n`).join('\n'));
