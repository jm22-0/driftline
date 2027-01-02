import { Group, Mesh, MeshBasicMaterial, Object3D, PerspectiveCamera, PlaneGeometry, Scene, Vector3, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { TRACK_TV } from '../../src/game/tuning';
import { TrackTv } from '../../src/gfx/trackTv';

function stage(): { scene: Scene; eye: PerspectiveCamera; renderer: WebGLRenderer; shots: () => number; tv: { tvOn: { value: number } } } {
  const scene = new Scene();
  const venue = new Group();
  venue.userData['screens'] = [new Vector3(0, 5, 50)];
  const material = new MeshBasicMaterial();
  const tv = { tvShot: { value: null }, tvOn: { value: 0 } };
  material.userData['tv'] = tv;
  venue.add(new Mesh(new PlaneGeometry(), material));
  scene.add(venue);
  let count = 0;
  const renderer = {
    shadowMap: { autoUpdate: true },
    getRenderTarget: () => null,
    setRenderTarget: () => undefined,
    clear: () => undefined,
    // 正在拍的时候屏幕不能采样自己这张图。
    render: () => {
      count++;
      expect(tv.tvShot.value).toBeNull();
    },
  } as unknown as WebGLRenderer;
  const eye = new PerspectiveCamera();
  eye.lookAt(0, 0, 50);
  eye.updateMatrixWorld();
  return { scene, eye, renderer, shots: () => count, tv };
}

describe('赛道大屏', () => {
  it('屏幕在镜头前面才拍,而且隔几帧一张', () => {
    const { scene, eye, renderer, shots, tv } = stage();
    const screen = new TrackTv(scene);
    for (let i = 0; i < TRACK_TV.every * 4; i++) screen.update(renderer, scene, eye, new Object3D(), null, false);
    expect(shots()).toBe(4);
    expect(tv.tvOn.value).toBe(1);
    expect(renderer.shadowMap.autoUpdate).toBe(true);

    eye.lookAt(0, 0, -50);
    eye.updateMatrixWorld();
    for (let i = 0; i < 20; i++) screen.update(renderer, scene, eye, new Object3D(), null, false);
    expect(shots()).toBe(4);
  });
});
