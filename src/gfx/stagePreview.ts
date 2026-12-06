import { PerspectiveCamera, Vector3, type WebGLRenderer } from 'three';
import type { Stage } from '../game/stage';

/** 预览机位:起跑线后方多远、多高(米),看向前方多远。 */
const BACK = 26;
const HEIGHT = 7;
const LOOK_AHEAD = 60;
/** 机位沿赛道往前缓慢推的速度(米/秒)。完全静止的画面看起来像卡死了。 */
const DRIFT_SPEED = 4;

/**
 * 物理引擎还没到货时的首屏:沿起跑直道缓慢推进的空赛道 + 一行「加载中」。
 *
 * 为什么有这个画面(B1,HANDOFF 第八十四节):物理引擎占首屏 JS 的 79%,现在
 * 拆成单独的块后台下载。这几秒里人类选的是「先看到赛道」而不是白屏。
 *
 * 直接 `renderer.render()`,不走后处理链:后处理绑的是 `World` 的相机,而
 * World 这时还没造出来;预览只持续几秒,色调映射由 renderer 本身做,观感够接近。
 *
 * 只在实时模式下出现。测试模式先等物理再造世界,永远走不到这里。
 *
 * 返回停止函数:停掉 rAF、拿掉提示、松开 resize 监听。
 */
export function startStagePreview(
  renderer: WebGLRenderer,
  stage: Stage,
  container: HTMLElement,
): () => void {
  const camera = new PerspectiveCamera(60, 1, 0.5, 6000);
  const label = document.createElement('div');
  label.textContent = '正在加载物理引擎…';
  label.className = 'stage-preview-label';
  label.style.cssText =
    'position:absolute;left:50%;bottom:12%;transform:translateX(-50%);' +
    'color:#fff;font:600 16px system-ui,sans-serif;letter-spacing:0.08em;' +
    'text-shadow:0 1px 4px rgba(0,0,0,0.6);pointer-events:none;';
  container.append(label);

  const resize = (): void => {
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
  };
  resize();
  window.addEventListener('resize', resize);

  const eye = new Vector3();
  const target = new Vector3();
  const startMs = performance.now();
  const place = (travelled: number): void => {
    const track = stage.track;
    const first = track?.samples[0];
    if (track === null || first === undefined) {
      eye.set(0, HEIGHT, -BACK + travelled);
      target.set(0, 0, LOOK_AHEAD + travelled);
      return;
    }
    const { samples, spacing } = track;
    const count = samples.length;
    const at = (metres: number): (typeof samples)[number] => {
      const index = ((Math.round(metres / spacing) % count) + count) % count;
      return samples[index] ?? first;
    };
    const from = at(travelled - BACK);
    const to = at(travelled + LOOK_AHEAD);
    eye.set(from.x, from.y + HEIGHT, from.z);
    target.set(to.x, to.y + 1, to.z);
  };

  let handle = 0;
  const frame = (): void => {
    place(((performance.now() - startMs) / 1000) * DRIFT_SPEED);
    camera.position.copy(eye);
    camera.lookAt(target);
    renderer.render(stage.scene, camera);
    handle = requestAnimationFrame(frame);
  };
  frame();

  return () => {
    cancelAnimationFrame(handle);
    window.removeEventListener('resize', resize);
    label.remove();
  };
}
