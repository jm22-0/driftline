/**
 * 拍照模式的运行壳:自己的 rAF 循环、按键、拖拽和存图。取景数学在 `photoMode.ts`。
 *
 * ## 为什么自己开一个循环
 *
 * 暂停时主循环已经停了,但取景要实时看到效果,所以这里每帧只重画、不步进世界。
 * 世界冻结在暂停那一刻,拍的就是停住的那一帧。
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { clamp } from '../core/mathx';
import { barButton, element } from './hudDom';
import { PhotoCamera, createPhotoInput, readPhotoKeys, savePhoto, type Blocked, type GroundHeight, type PhotoInput } from './photoMode';
import { REPLAY_TUNING } from './tuning';

const KEYS_HINT = 'Drag to orbit · WASD pan · R/F up and down · Wheel zoom · Q/E roll · Z/X field of view';
const TOUCH_HINT = 'Drag to orbit · Pinch to zoom';

export interface PhotoHooks {
  draw(): void;
  enter(camera: PerspectiveCamera): void;
  exit(): void;
}

export class PhotoView {
  readonly camera = new PerspectiveCamera(50, 1, 0.1, 20000);
  private readonly cam: PhotoCamera;
  private readonly input: PhotoInput = createPhotoInput();
  private readonly keys = new Set<string>();
  private readonly hint: HTMLDivElement;
  private readonly lookDirection = new Vector3();
  /** 按着画面的手指(鼠标也算一根)。 */
  private readonly fingers = new Map<number, { x: number; y: number }>();
  /** 两指离多远,不到两指是 0。 */
  private spread = 0;
  private frame = 0;
  private last = 0;
  private on = false;

  constructor(
    private readonly parent: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    ground: GroundHeight,
    blocked: Blocked,
    private readonly hooks: PhotoHooks,
  ) {
    this.cam = new PhotoCamera(ground, blocked);
    this.hint = element('div', 'photo-hint');
    this.hint.hidden = true;
    this.hint.append(
      element('span', 'for-keys', KEYS_HINT),
      element('span', 'for-touch', TOUCH_HINT),
      barButton('Save photo', 'Enter', () => this.save()),
      barButton('Menu', 'Esc', () => this.exit()),
    );
    parent.append(this.hint);
  }

  get active(): boolean {
    return this.on;
  }

  /** 从世界当前的视角接过来:机位绕着 `subject`,方向和正在看的一致。 */
  enter(subject: Vector3, view: PerspectiveCamera): void {
    if (this.on) return;
    view.getWorldDirection(this.lookDirection);
    this.cam.attach(subject, Math.atan2(-this.lookDirection.x, -this.lookDirection.z));
    this.on = true;
    this.hint.hidden = false;
    this.parent.classList.add('is-photo');
    this.last = performance.now();
    this.hooks.enter(this.camera);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.letGo);
    this.parent.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.parent.addEventListener('wheel', this.onWheel, { passive: false });
    this.frame = requestAnimationFrame(this.tick);
  }

  exit(): void {
    if (!this.on) return;
    this.on = false;
    cancelAnimationFrame(this.frame);
    this.letGo();
    this.hint.hidden = true;
    this.parent.classList.remove('is-photo');
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.letGo);
    this.parent.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.parent.removeEventListener('wheel', this.onWheel);
    this.hooks.exit();
  }

  private readonly tick = (now: number): void => {
    if (!this.on) return;
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    readPhotoKeys(this.keys, this.input);
    this.cam.step(this.input, dt);
    this.show();
    this.frame = requestAnimationFrame(this.tick);
  };

  /** 把取景数学的结果搬到 three 相机上(机位、朝向、侧倾、视场角),再画一帧。 */
  private show(): void {
    const c = this.camera;
    c.position.copy(this.cam.position);
    c.lookAt(this.cam.target);
    c.rotateZ(this.cam.roll);
    c.fov = this.cam.fov;
    c.aspect = this.canvas.width / Math.max(1, this.canvas.height);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    this.hooks.draw();
  }

  /** 按键只记录按下状态,真正的移动在 `tick` 里按 dt 算。Enter 和 Esc 是动作,直接处理。 */
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    // 带 Cmd、Ctrl 的是浏览器自己的快捷键。
    if (!this.on || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    if (event.code === 'Escape') this.exit();
    else if (event.code !== 'Enter') this.keys.add(event.code);
    else if (!event.repeat) this.save();
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    // 按着 Cmd 的时候松开别的键,macOS 不会报,镜头就一直往一边飘。
    if (event.key === 'Meta') this.keys.clear();
    else this.keys.delete(event.code);
  };

  /** 切到别的窗口就收不到松手了。 */
  private readonly letGo = (): void => {
    this.keys.clear();
    this.fingers.clear();
    this.spread = 0;
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.target !== this.canvas) return;
    this.fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.spread = this.measure();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const finger = this.fingers.get(event.pointerId);
    if (finger === undefined) return;
    const right = event.clientX - finger.x;
    const down = event.clientY - finger.y;
    finger.x = event.clientX;
    finger.y = event.clientY;
    if (this.fingers.size === 1) {
      // 往右拖,车跟着手往右转,镜头其实是往左绕。
      this.cam.orbitBy(-right * REPLAY_TUNING.photoDrag, down * REPLAY_TUNING.photoDrag);
      return;
    }
    const spread = this.measure();
    if (spread > 0 && this.spread > 0) this.cam.scaleBy(this.spread / spread);
    this.spread = spread;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.fingers.delete(event.pointerId);
    this.spread = this.measure();
  };

  private measure(): number {
    const [a, b] = [...this.fingers.values()];
    return a === undefined || b === undefined ? 0 : Math.hypot(a.x - b.x, a.y - b.y);
  }

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.cam.zoomBy(clamp(event.deltaY / REPLAY_TUNING.photoWheelStep, -1, 1));
  };

  /** 先按当前机位重画一帧,再读画布:否则拿到的是清空后的空白。 */
  private save(): void {
    this.show();
    savePhoto(this.canvas);
  }
}
