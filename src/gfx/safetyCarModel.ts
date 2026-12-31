import { BoxGeometry, Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Raycaster, SRGBColorSpace, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Rng } from '../core/rng';
import { SAFETY_CAR } from '../game/tuning';
import { ALL_STYLES } from './carStyles';
import { type Craft, type CraftRain, createCraft } from './craft';
import { type Palette, repaint } from './palette';
import { SignCanvas, textWidth } from './signText';

export interface SafetyCarModel {
  readonly craft: Craft;
  /** 顶灯。`on` 是带队中;两边轮流闪。 */
  setLights(on: boolean, seconds: number): void;
}

/** 顶灯架后面那块字牌:后面的车看得见的就是它。 */
function boardTexture(): DataTexture {
  const [w, h] = [512, 96];
  const data = new Uint8Array(w * h * 4);
  const canvas = new SignCanvas(data, w, 0, 0, w, h);
  canvas.fill([12, 13, 15], () => 1);
  const text = 'SAFETY CAR';
  canvas.text(text, (w - textWidth(text, 60, 0)) / 2, (h - 60) / 2, 60, 0.18, [255, 176, 20], 0);
  const texture = new DataTexture(data, w, h);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** 银灰的三厢车,车顶一排琥珀色警灯。造型和对手的车同一套代码。 */
export function createSafetyCar(base: Palette, rain: CraftRain | null): SafetyCarModel {
  const style = ALL_STYLES.SALOON;
  const craft = createCraft(new Rng(1), repaint(base, [0.58, 0.04, 0.62], true), style, rain, null);
  const [z] = style.roof.reduce((top, point) => (point[1] > top[1] ? point : top));

  craft.group.updateMatrixWorld(true);
  const roof = new Raycaster(new Vector3(0, 5, z), new Vector3(0, -1, 0)).intersectObject(craft.group, true)[0]?.point.y ?? 1;

  const frame = new Mesh(new BoxGeometry(1.06, 0.05, 0.24).translate(0, roof + 0.035, z), new MeshStandardMaterial({ color: 0x101114, roughness: 0.5, metalness: 0.4 }));
  const board = new Mesh(mergeGeometries([new PlaneGeometry(0.72, 0.135).rotateY(Math.PI).translate(0, roof + 0.125, z - 0.1), new PlaneGeometry(0.72, 0.135).translate(0, roof + 0.125, z + 0.1)]), new MeshBasicMaterial({ map: boardTexture() }));
  const lamps = [-1, 1].map((side) => {
    const lamp = new Mesh(new BoxGeometry(0.15, 0.1, 0.2).translate(side * 0.45, roof + 0.11, z), new MeshBasicMaterial({ color: OFF }));
    lamp.name = 'safety-lamp';
    return lamp;
  });
  frame.castShadow = board.castShadow = true;
  craft.group.add(frame, board, ...lamps);

  return {
    craft,
    setLights(on, seconds) {
      const beat = Math.floor(seconds * SAFETY_CAR.flashHz * 2) % 2;
      lamps.forEach((lamp, i) => lamp.material.color.copy(on && beat === i ? LIT : OFF));
    },
  };
}

const OFF = new Color(0.16, 0.07, 0.004);
const LIT = new Color(1, 0.4, 0.01).multiplyScalar(SAFETY_CAR.glow);
