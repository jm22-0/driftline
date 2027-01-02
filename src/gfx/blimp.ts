import {
  BoxGeometry,
  DataTexture,
  Group,
  LatheGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshStandardMaterial,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
} from 'three';
import type { Course } from '../game/course';
import { SignCanvas, textWidth } from './signText';

/*
 * 天上那艘转播飞艇。转播画面里几乎每场都有;对画面的作用是让天空里有一样在动的东西,
 * 又远又慢,不抢路。
 */
// 长和粗照真的转播飞艇(75 米长、14 米粗);真的飞三百米高,那样车里看不见,飞低一半。
const LENGTH = 75;
const RADIUS = 7.1;
const ALTITUDE = 150;
/** 绕着起跑线前方的一点兜圈:圈心在前方多远、圈半径(米)、一圈多少秒。 */
const CENTRE_AHEAD = 330;
const ORBIT = 110;
const PERIOD = 210;
const TEX_W = 1024;
const TEX_H = 256;

function hullPixels(): Uint8Array {
  const data = new Uint8Array(TEX_W * TEX_H * 4);
  const canvas = new SignCanvas(data, TEX_W, 0, 0, TEX_W, TEX_H);
  canvas.fill([222, 224, 226], () => 1);
  // u 绕艇身一圈,v 沿艇身。字横着刷在两侧,所以画布的 x 对应艇身长度(见下面换 uv)。
  canvas.fill([172, 30, 26], (_x, y) => (Math.abs(((y / TEX_H) * 2) % 1 - 0.5) > 0.42 ? 1 : 0));
  const size = 58;
  for (const half of [0, 1]) {
    canvas.text(
      'DRIFTLINE',
      (TEX_W - textWidth('DRIFTLINE', size)) / 2,
      TEX_H * (0.25 + half * 0.5) - size / 2,
      size,
      0.18,
      [24, 40, 88],
    );
  }
  // 贴图绕艇身一圈,转到另一侧字就是倒的:那一半整个转半圈。
  const half = new Uint32Array(data.buffer, (TEX_W * TEX_H * 4) / 2);
  half.reverse();
  return data;
}

export class Blimp {
  readonly group = new Group();
  private readonly x: number;
  private readonly y: number;
  private readonly z: number;

  constructor(course: Course) {
    this.group.name = 'blimp';
    const start = course.layout.samples[0];
    this.x = (start?.x ?? 0) + (start?.tangentX ?? 0) * CENTRE_AHEAD;
    this.z = (start?.z ?? 0) + (start?.tangentZ ?? 0) * CENTRE_AHEAD;
    this.y = (start?.y ?? 0) + ALTITUDE;

    const profile: Vector2[] = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      // 前圆后尖的水滴形:最粗处在艇身前三分之一。
      profile.push(new Vector2(RADIUS * 1.32 * Math.sqrt(t) * Math.pow(1 - t, 0.62) + 0.001, (0.5 - t) * LENGTH));
    }
    const hull = new LatheGeometry(profile.reverse(), 28);
    const uv = hull.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, 1 - uv.getY(i), uv.getX(i));
    }
    const map = new DataTexture(hullPixels(), TEX_W, TEX_H, RGBAFormat, UnsignedByteType);
    map.colorSpace = SRGBColorSpace;
    map.generateMipmaps = true;
    map.minFilter = LinearMipmapLinearFilter;
    map.magFilter = LinearFilter;
    map.needsUpdate = true;
    const body = new Mesh(hull, new MeshStandardMaterial({ map, roughness: 0.55, metalness: 0 }));
    // 旋转体的轴是 +Y;放倒,艇首朝 +Z。
    body.rotation.x = Math.PI / 2;
    this.group.add(body);

    const dark = new MeshStandardMaterial({ color: 0x24262b, roughness: 0.6, metalness: 0.2 });
    const cabin = new Mesh(new BoxGeometry(1.8, 1.7, 7), dark);
    cabin.position.set(0, -RADIUS * 0.98, 5);
    this.group.add(cabin);
    const red = new MeshStandardMaterial({ color: 0xa61e1a, roughness: 0.6, metalness: 0 });
    for (let i = 0; i < 4; i++) {
      const fin = new Mesh(new BoxGeometry(0.3, 5.4, 6), red);
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      fin.rotation.z = a;
      fin.position.set(-Math.sin(a) * 3.6, Math.cos(a) * 3.6, -LENGTH * 0.38);
      this.group.add(fin);
    }
  }

  update(time: number): void {
    const a = (time / PERIOD) * Math.PI * 2;
    this.group.position.set(
      this.x + Math.cos(a) * ORBIT,
      this.y + Math.sin(time * 0.13) * 1.5,
      this.z + Math.sin(a) * ORBIT,
    );
    // 艇首沿圈的切线。
    this.group.rotation.y = Math.atan2(-Math.sin(a), Math.cos(a));
  }
}
