import { Color, Group, Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CarCondition, type DamageZones } from '../../src/game/condition';
import { createGroundHit, type GroundQuery } from '../../src/game/groundQuery';
import { PLAYER_STYLE } from '../../src/gfx/carStyles';
import { damageField } from '../../src/gfx/carDamage';
import { CarDebris } from '../../src/gfx/carDebris';
import { strain } from '../../src/gfx/carParts';
import { createCraft } from '../../src/gfx/craft';
import { createPalette } from '../../src/gfx/palette';
import type { Vehicle } from '../../src/game/vehicle';

const zones = (front = 0, rear = 0, left = 0, right = 0): DamageZones => ({ front, rear, left, right });
const make = (): ReturnType<typeof createCraft> => createCraft(new Rng(1), createPalette(new Rng(1)), PLAYER_STYLE);
const node = (craft: ReturnType<typeof make>, name: string): Group => craft.group.getObjectByName(`part-${name}`) as Group;

const flat: GroundQuery = {
  sample(_x, _z, out) {
    Object.assign(out, createGroundHit());
  },
};

describe('会掉的零件', () => {
  it('先松动再脱落,修好了原样装回去', () => {
    const craft = make();
    const bumper = node(craft, 'bumper');
    expect(bumper.children.length).toBeGreaterThan(0);
    craft.setDamage(zones(0.6));
    expect(bumper.visible).toBe(true);
    expect(bumper.rotation.z).not.toBe(0);
    expect(craft.fallen.map((p) => p.name)).not.toContain('bumper');
    craft.setDamage(zones(0.9));
    expect(bumper.visible).toBe(false);
    expect(craft.fallen.map((p) => p.name)).toContain('bumper');
    craft.setDamage(zones());
    expect(bumper.visible).toBe(true);
    expect(bumper.position.lengthSq()).toBe(0);
    expect(bumper.quaternion.w).toBe(1);
  });

  it('掉过的零件不会重复掉', () => {
    const craft = make();
    craft.setDamage(zones(0.9));
    craft.fallen.length = 0;
    craft.setDamage(zones(1));
    expect(craft.fallen).toEqual([]);
  });

  it('撞到裂出缺口才露出里面的防撞梁,前后各管各的', () => {
    const craft = make();
    const bay = craft.group.getObjectByName('crash-bay') as Group;
    const [front, rear] = bay.children as [Group, Group];
    craft.setDamage(zones(0.2, 0.2));
    expect(bay.visible).toBe(false);
    craft.setDamage(zones(0.2, 0.7));
    expect([bay.visible, front.visible, rear.visible]).toEqual([true, false, true]);
    craft.setDamage(zones());
    expect(bay.visible).toBe(false);
  });

  it('左侧挨撞掉左后视镜,右边那只还在', () => {
    const craft = make();
    craft.setDamage(zones(0, 0, 0.6));
    expect(craft.mirrorFirm('mirrorLeft')).toBe(false);
    expect(craft.mirrorFirm('mirrorRight')).toBe(true);
  });

  it('撞在哪个角,先掉哪个角的翼片', () => {
    const spots = zones(1);
    expect(strain('canardLeft', zones(0.3), spots)).toBeGreaterThan(1);
    expect(strain('canardRight', zones(0.3), spots)).toBeLessThan(1);
  });

  it('切下保险杠后法线都还在', () => {
    const craft = make();
    // 切口上的顶点是插值出来的,法线坏了会画出黑边。
    craft.group.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const normal = child.geometry.getAttribute('normal');
      for (let i = 0; i < (normal?.count ?? 0); i++) expect(Number.isFinite(normal.getX(i))).toBe(true);
    });
  });
});

describe('撞击点', () => {
  it('墙从左前方来,凹在左前角', () => {
    const c = new CarCondition();
    c.addImpact(20, 1, 0.6);
    expect(c.spots.front).toBeGreaterThan(0.5);
    const left = new Float64Array(4);
    const right = new Float64Array(4);
    damageField(0.6, 0, 2, zones(1), left, c.spots);
    damageField(-0.6, 0, 2, zones(1), right, c.spots);
    expect(-(left[2] as number)).toBeGreaterThan(-(right[2] as number) * 1.8);
  });

  it('后来的轻蹭挪不走旧的大坑,修好后归零', () => {
    const c = new CarCondition();
    c.addImpact(28, 1, 0.6);
    const before = c.spots.front;
    c.addImpact(4, 1, -0.6);
    expect(Math.abs(c.spots.front - before)).toBeLessThan(0.2);
    c.repair();
    expect(c.spots).toEqual({ ...zones(), roof: 0 });
  });
});

describe('地上的碎片', () => {
  const run = (field: GroundQuery = flat): CarDebris => {
    const craft = make();
    const debris = new CarDebris(field);
    const car = { position: new Vector3(0, 0.5, 0), velocity: new Vector3(0, 0, 20), orientation: craft.group.quaternion } as unknown as Vehicle;
    craft.setDamage(zones(0.9, 0.9));
    for (const part of craft.fallen) debris.drop(part, car);
    debris.burst(car, 0, 2, 20, new Color(1, 0, 0), 0.2);
    for (let i = 0; i < 900; i++) debris.update(1 / 60);
    return debris;
  };

  it('落在地上停住,不穿地、不飞走,同样的输入同样的结果', () => {
    const a = run();
    const b = run();
    const at = (d: CarDebris): number[] => d.group.children.flatMap((c) => c.position.toArray());
    expect(at(a)).toEqual(at(b));
    const before = at(a);
    a.update(1 / 60);
    expect(at(a)).toEqual(before);
    for (const child of a.group.children) {
      expect(child.position.y).toBeGreaterThanOrEqual(0);
      expect(child.position.y).toBeLessThan(1);
      expect(child.position.length()).toBeLessThan(60);
    }
  });

  it('朝墙飞的弹回来,不穿过护墙', () => {
    // 赛道沿 +Z,右侧是 −X,两边 2 米各一堵墙。
    const walled: GroundQuery = {
      sample(x, _z, out) {
        Object.assign(out, createGroundHit(), { lateral: -x, wallLeft: -2, wallRight: 2 });
      },
    };
    const debris = run(walled);
    const parts = debris.group.children.slice(1);
    expect(parts.length).toBeGreaterThan(3);
    for (const part of parts) expect(Math.abs(part.position.x)).toBeLessThan(2);
  });

  it('重开一局清干净', () => {
    const debris = run();
    debris.clear();
    expect(debris.group.children.length).toBe(1);
  });
});
