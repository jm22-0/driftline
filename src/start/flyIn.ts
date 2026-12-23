import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { smoothstep } from '../core/mathx';

/** 从多高的地方开始落(离车多远,米)。 */
const FROM = 640;
/** 一开始的仰角(弧度)。再陡就只看得见地面,远山和天都不在画面里。 */
const STEEP = 0.72;
/** 落下来的同时绕车转多少(弧度)。 */
const SWEEP = 2.1;
const SECONDS = 5.6;
const LENS = 46;

/**
 * 从云里出来,一路落到车后面的机位上。
 *
 * 比赛这时还没开始走(主循环没启动),倒计时等镜头到位。按任意键或点一下就跳过去。
 * 返回的 Promise 在镜头正好停在 `goal` 上时兑现。
 */
export function flyIn(goal: PerspectiveCamera, car: Vector3, draw: (camera: PerspectiveCamera) => void, still: boolean): { readonly done: Promise<void>; readonly camera: PerspectiveCamera } {
  const camera = goal.clone();
  goal.updateMatrixWorld();
  const focus = car.clone();
  const offset = goal.position.clone().sub(focus);
  const distance = offset.length();
  const elevation = Math.asin(offset.y / distance);
  const azimuth = Math.atan2(offset.x, offset.z);
  const look = new Matrix4();
  const aim = new Quaternion();
  const up = new Vector3(0, 1, 0);

  const place = (t: number): void => {
    // 接着刚才往下冲的劲:一上来最快,越近越慢。
    const s = 1 - Math.pow(1 - t, 3);
    const settle = smoothstep(0, 1, t);
    const r = distance * Math.pow(FROM / distance, 1 - s);
    const e = elevation + (STEEP - elevation) * Math.pow(1 - settle, 1.3);
    const a = azimuth + SWEEP * Math.pow(1 - settle, 1.4);
    camera.position.set(focus.x + Math.sin(a) * Math.cos(e) * r, focus.y + Math.sin(e) * r, focus.z + Math.cos(a) * Math.cos(e) * r);
    look.lookAt(camera.position, focus, up);
    aim.setFromRotationMatrix(look);
    camera.quaternion.copy(aim).slerp(goal.quaternion, smoothstep(0.55, 1, t));
    camera.fov = LENS + (goal.fov - LENS) * settle;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  };

  place(still ? 1 : 0);
  const done = new Promise<void>((resolve) => {
    if (still) {
      draw(camera);
      resolve();
      return;
    }
    let time = 0;
    let last = 0;
    let skipped = false;
    const skip = (): void => {
      skipped = true;
    };
    window.addEventListener('keydown', skip);
    window.addEventListener('pointerdown', skip);
    const frame = (now: number): void => {
      // 着色器和贴图头几帧才上传,会卡;按墙钟走镜头就跳过去了。
      time += last === 0 ? 0 : Math.min((now - last) / 1000, 1 / 24) * (skipped ? 5 : 1);
      last = now;
      const t = Math.min(1, time / SECONDS);
      place(t);
      draw(camera);
      if (t < 1) {
        requestAnimationFrame(frame);
        return;
      }
      window.removeEventListener('keydown', skip);
      window.removeEventListener('pointerdown', skip);
      resolve();
    };
    requestAnimationFrame(frame);
  });
  return { done, camera };
}

/** 把画布现在这一帧留在上面再淡掉。换机位(追尾 → 座舱)时用,免得硬切。 */
export function dissolve(canvas: HTMLCanvasElement, parent: HTMLElement): void {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.className = 'view-dissolve';
  copy.getContext('2d')?.drawImage(canvas, 0, 0);
  parent.append(copy);
  copy.addEventListener('animationend', () => copy.remove());
}
