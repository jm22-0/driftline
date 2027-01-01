import { type BufferAttribute, Color, Mesh, MeshPhysicalMaterial, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CAR, RACE_FORMAT } from '../../src/game/tuning';
import { BodyShape, createBodyGeometry, createCabinGeometry, GROUND_Y, WHEEL_Y } from '../../src/gfx/carBody';
import { addGlassCracks } from '../../src/gfx/carScuffs';
import { Part } from '../../src/gfx/carShell';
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

  it.each(Object.entries(ALL_STYLES))('%s:先造干地的再造雨天的,网格没有坏数', (_, style) => {
    const wet = { strength: 1, sky: new Color(1, 1, 1), road: new Color(1, 1, 1) };
    // 坏掉的网格随后会被缓存里那份盖住,从成品上看不出来,只有 three 量包围盒时会报。
    const complaints = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const rain of [null, wet, null]) createCraft(new Rng(1), palette, style, rain);
    const count = complaints.mock.calls.length;
    complaints.mockRestore();
    expect(count).toBe(0);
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
    // 几十万个顶点逐个 `expect` 比造车本身还慢:记下最出格的那个,最后比一次(有 NaN 一样会红)。
    let width = 0;
    let length = 0;
    let poke = -Infinity;
    eachVertex(build(style), (v, mesh) => {
      width = Math.max(width, Math.abs(v.x));
      length = Math.max(length, Math.abs(v.z));
      const inside = mesh.userData['damage'] === 'fixed' && Math.abs(v.x) < 0.6 && v.y > 0.3;
      if (inside) poke = Math.max(poke, v.y - shape.roof(v.z));
    });
    expect(width).toBeLessThan(1);
    expect(length).toBeLessThan(CAR.bodyLength / 2 + 0.12);
    expect(poke).toBeLessThan(0);
  });

  it('车头的面不折叠:折过的地方会漏出亮点,格栅里长出一道斜着的侧壁', () => {
    const geometry = createBodyGeometry(new BodyShape(PLAYER_STYLE));
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex();
    if (index === null) throw new Error('车壳应该有索引');
    const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
    let checked = 0;
    for (let t = 0; t < index.count; t += 3) {
      a.fromBufferAttribute(position, index.getX(t));
      b.fromBufferAttribute(position, index.getX(t + 1));
      c.fromBufferAttribute(position, index.getX(t + 2));
      // 前脸中间,格栅的格子里面:这里只该有一层朝前的面。
      const inside = [a, b, c].every((v) => v.z > 1.9 && Math.abs(v.x) < 0.42 && v.y - GROUND_Y > 0.23 && v.y - GROUND_Y < 0.34);
      if (!inside) continue;
      b.sub(a);
      c.sub(a);
      b.cross(c);
      if (b.length() < 1e-9) continue;
      expect(b.normalize().z).toBeGreaterThan(0.5);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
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

describe('车头车尾的端面', () => {
  // 机盖比翼子板低的车,端面往一个点收会折出几百个翻面的三角:车头一道虚线,车灯像折过。
  it.each(Object.entries(ALL_STYLES))('%s:漆面上没有翻过去的三角', (_, style) => {
    const g = createBodyGeometry(new BodyShape(style));
    const p = g.getAttribute('position');
    const index = g.getIndex();
    const paint = g.groups.find((group) => group.materialIndex === Part.Paint);
    if (index === null || paint === undefined) throw new Error('车壳没有漆面');
    const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
    const folded: string[] = [];
    for (let t = paint.start; t < paint.start + paint.count; t += 3) {
      a.fromBufferAttribute(p, index.getX(t));
      b.fromBufferAttribute(p, index.getX(t + 1)).sub(a);
      c.fromBufferAttribute(p, index.getX(t + 2)).sub(a);
      // 只看离端面近、又不在底沿的:那里的漆面一定朝外。
      if (Math.abs(a.z) < 1.9 || a.y < -0.1) continue;
      const n = b.cross(c);
      const area = n.length();
      // `area` 是两倍面积:小于 20 平方毫米的碎片看不见,不算。
      // 鸭尾的顶面可以朝天,稍稍背过去一点也正常;朝下又朝里的才是折了。
      if (area > 4e-5 && (n.z * Math.sign(a.z)) / area < -0.1 && n.y / area < 0.5) folded.push(a.toArray().map((v) => v.toFixed(2)).join());
    }
    expect(folded).toEqual([]);
  });
});

describe('车窗', () => {
  it('没撞过的车,四面玻璃都没有裂', () => {
    expect(addGlassCracks(new MeshPhysicalMaterial()).cracks.toArray()).toEqual([0, 0, 0, 0]);
  });
});
