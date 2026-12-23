import { existsSync, readFileSync } from 'node:fs';
import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CockpitCamera } from '../../src/game/cockpitCamera';
import { CAR, COCKPIT } from '../../src/game/tuning';
import type { Vehicle } from '../../src/game/vehicle';
import { BodyShape, GROUND_Y } from '../../src/gfx/carBody';
import { PLAYER_STYLE } from '../../src/gfx/carStyles';
import { wheelAngle } from '../../src/gfx/cockpit';

const car = (speed: number, yawRate = 0): Vehicle => ({ groundSpeed: speed, yawRate }) as unknown as Vehicle;
const forward = (camera: PerspectiveCamera): Vector3 => new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);

describe('方向盘', () => {
  it('跟着前轮转,方向一致,两边对称', () => {
    expect(wheelAngle(0)).toBe(0);
    expect(wheelAngle(0.1)).toBeGreaterThan(0.6);
    expect(wheelAngle(-0.1)).toBeCloseTo(-wheelAngle(0.1), 12);
  });

  it('打死时不超过手臂够得着的角度,而且一路单调', () => {
    let last = -1;
    for (let a = 0; a <= CAR.steerMax; a += 0.01) {
      const w = wheelAngle(a);
      expect(w).toBeGreaterThan(last);
      expect(w).toBeLessThan(COCKPIT.wheelMax);
      last = w;
    }
  });
});

describe('第一人称相机', () => {
  it('在驾驶员眼睛的位置,朝车头看', () => {
    const cam = new CockpitCamera(16 / 9, true);
    cam.snapTo(car(0));
    const turned = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.1);
    cam.present(new Vector3(10, 2, -5), turned, 1);
    const eye = new Vector3(COCKPIT.eyeX, COCKPIT.eyeHeight, COCKPIT.eyeZ).applyQuaternion(turned).add(new Vector3(10, 2, -5));
    expect(cam.camera.position.distanceTo(eye)).toBeLessThan(1e-9);
    const nose = new Vector3(0, 0, 1).applyQuaternion(turned);
    expect(forward(cam.camera).dot(nose)).toBeGreaterThan(0.99);
    expect(forward(cam.camera).y).toBeLessThan(0);
  });

  it('环视转到头就停', () => {
    const cam = new CockpitCamera(16 / 9, true);
    cam.snapTo(car(0));
    for (let i = 0; i < 600; i++) cam.setLookAngles(9, 0, 1 / 60);
    cam.present(new Vector3(), new Quaternion(), 1);
    const f = forward(cam.camera);
    expect(Math.atan2(f.x, f.z)).toBeCloseTo(COCKPIT.lookYawLimit, 2);
  });

  it('头的晃动有上限;减少动态效果时完全不晃', () => {
    for (const calm of [false, true]) {
      const cam = new CockpitCamera(16 / 9, calm);
      cam.snapTo(car(0));
      for (let i = 0; i < 240; i++) cam.update(car(60, 1.5), 1 / 60);
      cam.present(new Vector3(), new Quaternion(), 1);
      const off = Math.abs(cam.camera.position.x - COCKPIT.eyeX);
      if (calm) expect(off).toBe(0);
      else {
        expect(off).toBeGreaterThan(0.01);
        expect(off).toBeLessThanOrEqual(COCKPIT.headLimit + 1e-9);
      }
    }
  });
});

describe('座舱模型', () => {
  const script = readFileSync('tools/blender/cockpit.py', 'utf8');

  it('建模脚本里的车身尺寸和车壳一致', () => {
    const shape = new BodyShape(PLAYER_STYLE);
    const table = script.slice(script.indexOf('CABIN = ['), script.indexOf(']', script.indexOf('CABIN = [')));
    const rows = [...table.matchAll(/\((-?[\d.]+), (-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\)/g)].map((m) => m.slice(1).map(Number));
    expect(rows.length).toBeGreaterThan(8);
    for (const [z, sill, roof] of rows as [number, number, number, number][]) {
      expect(Math.abs(shape.shoulder(z) - sill), `肩线 z=${z}`).toBeLessThan(0.02);
      expect(Math.abs(shape.roof(z) - roof), `车顶 z=${z}`).toBeLessThan(0.02);
    }
    expect(GROUND_Y).toBeLessThan(0);
  });

  it('运行时要的部件都在模型文件里', () => {
    const file = readFileSync('public/models/cockpit.glb');
    const json = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString('utf8')) as { nodes: { name?: string }[]; materials: { name?: string }[] };
    const names = json.nodes.map((n) => n.name);
    for (const part of ['still', 'wheel', 'arm', 'body', 'seat', 'seat_driver']) expect(names).toContain(part);
    const materials = json.materials.map((m) => m.name);
    for (const kind of ['leather', 'suede', 'suit', 'glove', 'carbon', 'paint']) expect(materials).toContain(kind);
    expect(existsSync('public/models/cockpit-ao.webp')).toBe(true);
  });
});
