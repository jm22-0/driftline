// 把游戏里玩家那台车的车壳导成一份网格,给 `aero.py` 当底稿:套件要贴着车壳长,
// 车壳的形状只有 `src/gfx/carBody.ts` 说了算,不在建模脚本里另抄一份。
//   node tools/blender/shape.mjs 输出.json
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const body = await server.ssrLoadModule('/src/gfx/carBody.ts');
const { PLAYER_STYLE } = await server.ssrLoadModule('/src/gfx/carStyles.ts');
const shape = new body.BodyShape(PLAYER_STYLE);
const g = body.createBodyGeometry(shape);
const p = g.getAttribute('position');
const index = g.getIndex();
const round = (v) => Math.round(v * 1e5) / 1e5;
const verts = Array.from({ length: p.count }, (_, i) => [p.getX(i), p.getY(i), p.getZ(i)].map(round));
const order = index === null ? Array.from({ length: p.count }, (_, i) => i) : Array.from(index.array);
const faces = Array.from({ length: order.length / 3 }, (_, i) => order.slice(i * 3, i * 3 + 3));
writeFileSync(process.argv[2], JSON.stringify({ ground: body.GROUND_Y, verts, faces }));
await server.close();
