// 拉力赛段的地面:实拍贴图缩成 webp(颜色、法线、高度各一张)。需要 sharp。
//   node tools/stage/ground.mjs <放 *_diff.jpg / *_nor_gl.jpg / *_disp.jpg 的目录> public/textures/stage
import sharp from 'sharp';

const [from, to] = process.argv.slice(2);
for (const name of ['sandy_gravel_02', 'rocky_trail', 'brown_mud_dry', 'rock_face_03', 'muddy_tracks', 'brown_mud_03']) {
  const one = (kind) => sharp(`${from}/${name}_${kind}.jpg`).resize(1024, 1024);
  await one('diff').webp({ quality: 78 }).toFile(`${to}/${name}-color.webp`);
  await one('nor_gl').webp({ quality: 82, smartSubsample: true }).toFile(`${to}/${name}-normal.webp`);
  // 高度拉满 0..255:各张照片自己的量程差很多。
  await one('disp').greyscale().normalise({ lower: 1, upper: 99 }).webp({ quality: 80 }).toFile(`${to}/${name}-height.webp`);
}
