// 赛段村子的墙面、屋顶:实拍贴图缩成 webp(颜色、法线各一张),并打印平均反照率(填进 src/gfx/village.ts)。需要 sharp。
//   node tools/stage/village.mjs <放 *-d.jpg / *-n.jpg 的目录> public/textures/village
import sharp from 'sharp';

const [from, to] = process.argv.slice(2);
const linear = (v) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
for (const name of ['white_stucco_02', 'clay_plaster', 'roof_3', 'old_planks_02', 'corrugated_iron_03', 'castle_wall_slates', 'rock_wall_10']) {
  await sharp(`${from}/${name}-d.jpg`).resize(1024, 1024).webp({ quality: 78 }).toFile(`${to}/${name}-color.webp`);
  await sharp(`${from}/${name}-n.jpg`).resize(1024, 1024).webp({ quality: 82, smartSubsample: true }).toFile(`${to}/${name}-normal.webp`);
  const raw = await sharp(`${from}/${name}-d.jpg`).resize(256, 256).removeAlpha().raw().toBuffer();
  const sum = [0, 0, 0];
  for (let i = 0; i < raw.length; i++) sum[i % 3] += linear(raw[i]);
  console.log(name, sum.map((v) => (v / (raw.length / 3)).toFixed(3)).join(', '));
}
