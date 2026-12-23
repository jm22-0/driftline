import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshStandardMaterial,
  RGBAFormat,
  UnsignedByteType,
} from 'three';
import type { Course } from '../game/course';
import { createGroundHit } from '../game/groundQuery';
import { SignCanvas, textWidth } from './signText';

/** 字的顶边离起跑线多远、整块多长多宽(米)。沿行驶方向拉长:贴着地看会被压扁。 */
const ARC_START = 78;
const LENGTH = 15;
const WIDTH = 12.5;
const TEX_W = 512;
const TEX_H = 128;
const LETTER = 84;
const COLUMNS = 8;
const LIFT = 0.012;

/** 起跑直道上刷的赛道名。漆面,吃光照,有磨损。 */
export function createTrackLettering(course: Course, text: string): Mesh {
  const { samples, spacing } = course.layout;
  const count = samples.length;
  const rows = Math.round(LENGTH / spacing);
  const first = Math.round(ARC_START / spacing);
  const position = new Float32Array((rows + 1) * (COLUMNS + 1) * 3);
  const uv = new Float32Array((rows + 1) * (COLUMNS + 1) * 2);
  const index: number[] = [];
  const hit = createGroundHit();
  let v = 0;
  for (let r = 0; r <= rows; r++) {
    const s = samples[(first + r) % count];
    if (s === undefined) {
      continue;
    }
    for (let c = 0; c <= COLUMNS; c++) {
      // 从驾驶员眼里看从左到右:左 = (tz, -tx)。
      const across = (0.5 - c / COLUMNS) * WIDTH;
      const x = s.x + s.tangentZ * across;
      const z = s.z - s.tangentX * across;
      course.sample(x, z, hit);
      position.set([x, hit.height + LIFT, z], v * 3);
      uv.set([c / COLUMNS, r / rows], v * 2);
      if (r < rows && c < COLUMNS) {
        const up = v + COLUMNS + 1;
        index.push(v, v + 1, up, v + 1, up + 1, up);
      }
      v++;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();

  // 底色先铺成漆的颜色,字以外 alpha = 0:缩小时边缘才不会混进黑色。
  const data = new Uint8Array(TEX_W * TEX_H * 4);
  const canvas = new SignCanvas(data, TEX_W, 0, 0, TEX_W, TEX_H);
  canvas.text(text, (TEX_W - textWidth(text, LETTER)) / 2, (TEX_H - LETTER) / 2, LETTER, 0.17, [255, 255, 255]);
  for (let i = 0; i < data.length; i += 4) {
    data[i + 3] = data[i] ?? 0;
    data.fill(255, i, i + 3);
  }
  const map = new DataTexture(data, TEX_W, TEX_H, RGBAFormat, UnsignedByteType);
  map.generateMipmaps = true;
  map.minFilter = LinearMipmapLinearFilter;
  map.magFilter = LinearFilter;
  map.anisotropy = 8;
  map.needsUpdate = true;
  const mesh = new Mesh(
    geometry,
    new MeshStandardMaterial({
      map,
      color: 0xb4b4ae,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      roughness: 0.8,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    }),
  );
  mesh.name = 'track-lettering';
  mesh.receiveShadow = true;
  return mesh;
}
