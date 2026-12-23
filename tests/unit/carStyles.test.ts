import { type BufferAttribute, Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CAR, RACE_FORMAT } from '../../src/game/tuning';
import { BodyShape, createBodyGeometry, createCabinGeometry, GROUND_Y, WHEEL_Y } from '../../src/gfx/carBody';
import { ALL_STYLES, type CarStyle, PLAYER_STYLE, rivalStyle } from '../../src/gfx/carStyles';
import { createCraft } from '../../src/gfx/craft';
import { createPalette } from '../../src/gfx/palette';

const palette = createPalette(new Rng(1));
const build = (style: CarStyle): ReturnType<typeof createCraft> => createCraft(new Rng(1), palette, style);

function eachVertex(craft: ReturnType<typeof createCraft>, visit: (v: Vector3, mesh: Mesh) => void): void {
  const v = new Vector3();
  for (const child of craft.group.children) {
    if (!(child instanceof Mesh)) continue;
    child.updateMatrix();
    const position = child.geometry.getAttribute('position') as BufferAttribute;
    for (let i = 0; i < position.count; i++) visit(v.fromBufferAttribute(position, i).applyMatrix4(child.matrix), child);
  }
}

describe('车型', () => {
  it('同场不会全是一种车,也没有对手和玩家同款', () => {
    const field = Array.from({ length: RACE_FORMAT.rivalCount }, (_, i) => rivalStyle(i));
    expect(new Set(field).size).toBeGreaterThanOrEqual(6);
    expect(field).not.toContain(PLAYER_STYLE);
    // 挨着发车的两台不能一样。
    for (let i = 1; i < field.length; i++) expect(field[i]).not.toBe(field[i - 1]);
  });

  it('先造哪一种不影响后面造出来的形状 —— 切细的网格按车型分开存', () => {
    const top = (style: CarStyle): number => {
      let y = -Infinity;
      eachVertex(build(style), (v, mesh) => {
        if (Array.isArray(mesh.material)) y = Math.max(y, v.y);
      });
      return y;
    };
    for (const style of [PLAYER_STYLE, ...Object.values(ALL_STYLES)]) {
      const roof = Math.max(...style.roof.map((p) => p[1])) + GROUND_Y;
      expect(Math.abs(top(style) - roof)).toBeLessThan(0.02);
    }
  });

  it.each(Object.entries(ALL_STYLES))('%s:零件都在车身范围里,座椅不会戳出车顶', (_, style) => {
    const shape = new BodyShape(style);
    eachVertex(build(style), (v, mesh) => {
      expect(Math.abs(v.x)).toBeLessThan(1);
      expect(Math.abs(v.z)).toBeLessThan(CAR.bodyLength / 2 + 0.12);
      const inside = mesh.userData['damage'] === 'fixed' && Math.abs(v.x) < 0.6 && v.y > 0.3;
      if (inside) expect(v.y).toBeLessThan(shape.roof(v.z));
    });
  });

  it.each(Object.entries(ALL_STYLES))('%s:画出来的车高和参照的真车一致', (_, style) => {
    const position = createCabinGeometry(new BodyShape(style)).getAttribute('position');
    let top = -Infinity;
    for (let i = 0; i < position.count; i++) top = Math.max(top, position.getY(i));
    expect(Math.abs(top - GROUND_Y - style.reference.height)).toBeLessThan(0.01);
  });

  /** 按轮廓切网格最容易出的错:切口两侧对不上,车壳上裂一道缝。 */
  it.each(Object.entries(ALL_STYLES))('%s:车壳没有裂缝,只有轮拱是开口', (_, style) => {
    const geometry = createBodyGeometry(new BodyShape(style));
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex();
    if (index === null) throw new Error('没有索引');
    const key = (i: number): string =>
      [position.getX(i), position.getY(i), position.getZ(i)].map((v) => Math.round(v * 1e5)).join();
    const edges = new Map<string, number>();
    const where = new Map<string, number>();
    for (let t = 0; t < index.count; t += 3) {
      const ids = [0, 1, 2].map((k) => index.getX(t + k));
      const keys = ids.map(key);
      for (let k = 0; k < 3; k++) {
        const a = keys[k] as string;
        const b = keys[(k + 1) % 3] as string;
        if (a === b) continue;
        const flip = a < b;
        const name = flip ? `${a}|${b}` : `${b}|${a}`;
        edges.set(name, (edges.get(name) ?? 0) + (flip ? 1 : -1));
        where.set(name, ids[k] as number);
      }
    }
    let open = 0;
    for (const [name, balance] of edges) {
      if (balance === 0) continue;
      const i = where.get(name) as number;
      const toWheel = Math.hypot(position.getY(i) - WHEEL_Y, Math.abs(position.getZ(i)) - CAR.wheelBase / 2);
      const arch = toWheel < 0.37 && Math.abs(position.getX(i)) > 0.55;
      if (!arch) open++;
    }
    expect(open).toBe(0);
  });
});
