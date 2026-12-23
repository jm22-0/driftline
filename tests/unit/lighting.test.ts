import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Atmosphere, sunColor } from '../../src/gfx/atmosphere';
import { carGround, setCarGround } from '../../src/gfx/lightShaping';
import { nightPuff } from '../../src/gfx/nightLight';
import { Stage } from '../../src/game/stage';
import { SKY } from '../../src/game/tuning';
import { Quaternion, ShaderLib, Vector3 } from 'three';

describe('光影', () => {
  it('太阳越低越暖', () => {
    const low = sunColor(SKY.elevationMin);
    const high = sunColor(SKY.elevationMax);
    expect(low.r / low.b).toBeGreaterThan(high.r / high.b);
    expect(sunColor(-20).equals(low)).toBe(true);
  });

  it('白天阴影相机按像素格挪:挪动不到半格时一动不动', () => {
    const sky = new Atmosphere(new Rng(3));
    const texel = (2 * SKY.shadowExtent) / SKY.shadowMapSize;
    sky.followShadow(100, 2, -40);
    const { x, y, z } = sky.sunLight.target.position;
    // 吸附后的点本身就在格子上,再从它出发挪一点点应该回到原处。
    sky.followShadow(x + texel * 0.2, y, z + texel * 0.2);
    // 顺着光线前后动不影响影子落在哪,只看垂直于光线的那两个方向。
    const moved = sky.sunLight.target.position.clone().sub(new Vector3(x, y, z));
    expect(moved.projectOnPlane(sky.sunDirection).length()).toBeLessThan(1e-6);
    // 离车最多差一格对角线。
    expect(Math.hypot(x - 100, y - 2, z + 40)).toBeLessThan(texel);
  });

  it('车底的点落在车正下方的地面上', () => {
    setCarGround(2, new Vector3(5, 1, 7), new Quaternion(), 0.4);
    expect([...carGround.slice(24, 27)].map((v) => Number(v.toFixed(4)))).toEqual([5, 0.6, 7]);
  });

  it('白天和夜里两份场景共存时,开哪份就用哪份的灯光', () => {
    const day = new Stage(new Rng(110), 'race', false);
    const night = new Stage(new Rng(110), 'race', true);
    const on = nightPuff.uniforms['nightOn'] as { value: number };
    const haze = (ShaderLib.standard.uniforms['sunHaze'] as { value: Float32Array }).value;
    expect(on.value).toBe(1);
    expect(haze[3]).toBe(0);
    day.activate();
    expect(on.value).toBe(0);
    expect(haze[3]).toBe(1);
    night.activate();
    expect(on.value).toBe(1);
  });
});
