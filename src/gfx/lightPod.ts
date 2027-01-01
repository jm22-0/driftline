import { BoxGeometry, type BufferGeometry, Color, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NIGHT } from '../game/tuning';
import { BodyShape, bodyHalfSection } from './carBody';
import type { CarStyle } from './carStyles';

/*
 * 夜间赛段装在引擎盖前沿的灯架:一排四盏圆灯。压得低、靠最前:再往后往上,坐在车里就把路挡了。真实的灯架 2.7 万流明上下,是原车大灯的近十倍;
 * 照到路上的光在 `nightLight.ts`(`beamPower` 的 `pod`)。
 */

const AT = 1.87;
const RADIUS = 0.078;
const LAMPS = [-0.31, -0.105, 0.105, 0.31];

export function createLightPod(style: CarStyle): Group {
  const shape = new BodyShape(style);
  const lid = (z: number): number => bodyHalfSection(shape, z).reduce((most, p) => Math.max(most, p.y), -Infinity);
  const base = lid(AT - 0.1);
  const mid = base + 0.045;
  const group = new Group();
  group.name = 'light-pod';
  const shell: BufferGeometry[] = [new BoxGeometry(0.84, 0.022, 0.13).translate(0, mid - RADIUS - 0.012, AT - 0.05), new BoxGeometry(0.7, 0.05, 0.04).translate(0, mid, AT - 0.13)];
  const glass: BufferGeometry[] = [];
  const bowl: BufferGeometry[] = [];
  for (const x of LAMPS) {
    shell.push(
      new CylinderGeometry(RADIUS, RADIUS * 0.62, 0.11, 28, 1, true).rotateX(Math.PI / 2).translate(x, mid, AT - 0.055),
      new CylinderGeometry(RADIUS * 0.62, RADIUS * 0.62, 0.006, 20).rotateX(Math.PI / 2).translate(x, mid, AT - 0.11),
      new CylinderGeometry(RADIUS + 0.007, RADIUS + 0.007, 0.022, 28, 1, true).rotateX(Math.PI / 2).translate(x, mid, AT - 0.006),
    );
    glass.push(new CylinderGeometry(RADIUS * 0.94, RADIUS * 0.94, 0.004, 28).rotateX(Math.PI / 2).translate(x, mid, AT - 0.008));
    bowl.push(new CylinderGeometry(RADIUS * 0.4, RADIUS * 0.4, 0.004, 16).rotateX(Math.PI / 2).translate(x, mid, AT - 0.002));
  }
  // 两只脚踩在引擎盖上。
  for (const x of [-0.36, 0.36]) shell.push(new BoxGeometry(0.03, mid - base, 0.05).translate(x, base + (mid - base) / 2 - 0.02, AT - 0.08));
  const black = new MeshStandardMaterial({ color: new Color(0.02, 0.021, 0.023), roughness: 0.42, metalness: 0.2, side: 2 });
  const add = (parts: BufferGeometry[], material: MeshStandardMaterial | MeshBasicMaterial, shadow: boolean): void => {
    const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()));
    if (merged === null) return;
    const mesh = new Mesh(merged, material);
    mesh.castShadow = shadow;
    group.add(mesh);
  };
  add(shell, black, true);
  const tint = new Color(...NIGHT.podColor);
  add(glass, new MeshBasicMaterial({ color: tint.clone().multiplyScalar(NIGHT.podGlow * 0.3) }), false);
  add(bowl, new MeshBasicMaterial({ color: tint.clone().multiplyScalar(NIGHT.podGlow) }), false);
  return group;
}
