import {
  BoxGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MARSHAL_LIGHTS } from '../game/tuning';
import { SignCanvas, textWidth } from './signText';

export type PostLight = 'none' | 'green' | 'yellow' | 'blue';

/** 灯板中心离地多高、多大(米):立在岗亭顶上,车手从远处隔着护墙看得见。 */
const PANEL_Y = 3.95;
const PANEL_W = 1.25;
const PANEL_H = 0.95;
/** 岗亭外墙上的编号牌。 */
const BOARD_W = 0.95;
const BOARD_H = 0.62;

const COLOURS: Readonly<Record<PostLight, Color>> = {
  none: new Color(0.012, 0.012, 0.014),
  green: new Color(0.02, 1, 0.12),
  yellow: new Color(1, 0.62, 0.0),
  blue: new Color(0.03, 0.18, 1),
};

/** LED 点阵:一格一颗,离远了糊成一整块颜色。 */
function ledTexture(): DataTexture {
  const [cols, rows, cell] = [16, 12, 8];
  const data = new Uint8Array(cols * cell * rows * cell * 4);
  for (let y = 0; y < rows * cell; y++) {
    for (let x = 0; x < cols * cell; x++) {
      const d = Math.hypot((x % cell) - 3.5, (y % cell) - 3.5);
      const v = Math.round(255 * Math.min(1, Math.max(0.1, 3.6 - d)));
      data.set([v, v, v, 255], (y * cols * cell + x) * 4);
    }
  }
  return smooth(new DataTexture(data, cols * cell, rows * cell));
}

/** 编号牌一张图,竖着排。 */
function numberTexture(count: number): DataTexture {
  const [w, h] = [128, 84];
  const data = new Uint8Array(w * h * count * 4);
  for (let i = 0; i < count; i++) {
    const canvas = new SignCanvas(data, w, 0, i * h, w, h);
    canvas.fill([222, 220, 212], () => 1);
    canvas.fill([16, 17, 20], (x, y) => 5 - Math.min(x, y, w - x, h - y) + 0.5);
    const text = String(i + 1);
    canvas.text(text, (w - textWidth(text, 52, 0)) / 2 + 2, (h - 52) / 2, 52, 0.2, [16, 17, 20], 0);
  }
  const texture = smooth(new DataTexture(data, w, h * count));
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function smooth(texture: DataTexture): DataTexture {
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** 岗亭上的编号牌和灯板。`posts` 是已经摆好的岗亭,`arcs` 是各自的弧长。 */
export function createMarshalLights(posts: InstancedMesh, arcs: readonly number[]): Group {
  const group = new Group();
  group.name = 'marshal-lights';
  const count = posts.count;
  const place = (mesh: InstancedMesh): InstancedMesh => {
    const matrix = new Matrix4();
    for (let i = 0; i < count; i++) {
      posts.getMatrixAt(i, matrix);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.computeBoundingSphere();
    group.add(mesh);
    return mesh;
  };

  const frame = place(
    new InstancedMesh(
      mergeGeometries([
        new BoxGeometry(PANEL_W + 0.12, PANEL_H + 0.12, 0.12).translate(0, PANEL_Y, 0),
        new BoxGeometry(0.07, 0.4, 0.07).translate(-0.4, PANEL_Y - PANEL_H / 2 - 0.2, 0),
        new BoxGeometry(0.07, 0.4, 0.07).translate(0.4, PANEL_Y - PANEL_H / 2 - 0.2, 0),
      ]),
      new MeshStandardMaterial({ color: 0x14161a, roughness: 0.6, metalness: 0.3 }),
      count,
    ),
  );
  frame.castShadow = true;

  // 两面都有:岗亭有的在赛道左边、有的在右边,朝向是镜像的。
  const faces = (w: number, h: number, y: number, z: number): PlaneGeometry =>
    mergeGeometries([new PlaneGeometry(w, h).translate(0, y, z), new PlaneGeometry(w, h).rotateY(Math.PI).translate(0, y, -z)]) as PlaneGeometry;

  const board = faces(BOARD_W, BOARD_H, 1.72, 0.815);
  board.setAttribute('aCell', new InstancedBufferAttribute(Float32Array.from({ length: count }, (_, i) => i / count), 1));
  const paint = new MeshStandardMaterial({ map: numberTexture(count), roughness: 0.7 });
  paint.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCell;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvMapUv.y = vMapUv.y / ${count.toFixed(1)} + aCell;`);
  };
  paint.customProgramCacheKey = () => `marshal-numbers-${count}`;
  place(new InstancedMesh(board, paint, count)).name = 'marshal-numbers';

  const lamps = place(new InstancedMesh(faces(PANEL_W, PANEL_H, PANEL_Y, 0.066), new MeshBasicMaterial({ map: ledTexture(), side: DoubleSide }), count));
  lamps.name = 'marshal-lamps';
  for (let i = 0; i < count; i++) lamps.setColorAt(i, COLOURS.none);
  lamps.userData['arcs'] = arcs;
  return group;
}

/** 按赛事控制的意思点灯。每个固定步调;颜色没变就不碰显存。 */
export class MarshalLights {
  readonly arcs: readonly number[];
  private readonly shown: string[];

  private constructor(private readonly lamps: InstancedMesh) {
    this.arcs = lamps.userData['arcs'] as readonly number[];
    this.shown = this.arcs.map(() => 'none');
  }

  static find(root: Group | null): MarshalLights | null {
    const lamps = root?.getObjectByName('marshal-lamps');
    return lamps instanceof InstancedMesh ? new MarshalLights(lamps) : null;
  }

  update(seconds: number, lightAt: (arc: number) => PostLight): void {
    // 黄灯是闪的,和真的一样;绿灯、蓝灯常亮。
    const lit = (seconds * MARSHAL_LIGHTS.blinkHz) % 1 < 0.55;
    for (let i = 0; i < this.arcs.length; i++) {
      const wanted = lightAt(this.arcs[i] as number);
      const now = wanted === 'yellow' && !lit ? 'none' : wanted;
      if (now === this.shown[i]) continue;
      this.shown[i] = now;
      this.lamps.setColorAt(i, now === 'none' ? COLOURS.none : glow.copy(COLOURS[now]).multiplyScalar(MARSHAL_LIGHTS.glow));
      (this.lamps.instanceColor as InstancedBufferAttribute).needsUpdate = true;
    }
  }
}

const glow = new Color();
