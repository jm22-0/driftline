/**
 * 拍照模式的运行壳:自己的 rAF 循环、按键、拖拽和存图。取景数学在 `photoMode.ts`。
 *
 * ## 为什么自己开一个循环
 *
 * 暂停时主循环已经停了,但取景要实时看到效果,所以这里每帧只重画、不步进世界。
 * 世界冻结在暂停那一刻,拍的就是停住的那一帧。
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { element } from './hudDom';
import { PhotoCamera, createPhotoInput, readPhotoKeys, savePhoto, type Blocked, type GroundHeight, type PhotoInput } from './photoMode';

/** 拖拽时鼠标每像素转多少弧度。 */
const DRAG_RADIANS = 0.005;

const HINT = 'Drag to orbit · WASD pan · Wheel zoom · Q/E roll · Z/X field of view · Enter save · Esc menu';

export class PhotoView {
  readonly camera = new PerspectiveCamera(50, 1, 0.1, 2000);
  private readonly cam: PhotoCamera;
  private readonly input: PhotoInput = createPhotoInput();
  private readonly keys = new Set<string>();
  private readonly hint: HTMLDivElement;
  private readonly lookDirection = new Vector3();
  private frame = 0;
  private last = 0;
  private dragX = 0;
  private dragY = 0;
  private dragging = false;
  private on = false;

  constructor(
    private readonly parent: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    ground: GroundHeight,
    blocked: Blocked,
    private readonly draw: (camera: PerspectiveCamera) => void,
    private readonly onExit: () => void,
  ) {
    this.cam = new PhotoCamera(ground, blocked);
    this.hint = element('div', 'photo-hint');
    const hintText = element('span', '', HINT);
    const save = element('button', 'photo-save', 'Save photo');
    save.type = 'button';
    save.addEventListener('click', () => this.save());
    this.hint.hidden = true;
    this.hint.append(hintText, save);
    parent.append(this.hint);
  }

  get active(): boolean {
    return this.on;
  }

  /** 从世界当前的视角接过来:机位绕车,方向和正在看的一致。 */
  enter(car: Vector3, view: PerspectiveCamera): void {
    view.getWorldDirection(this.lookDirection);
    this.cam.attach(car, Math.atan2(-this.lookDirection.x, -this.lookDirection.z));
    this.on = true;
    this.hint.hidden = false;
    this.parent.classList.add('is-photo');
    this.last = performance.now();
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    this.parent.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    this.parent.addEventListener('wheel', this.onWheel, { passive: false });
    this.frame = requestAnimationFrame(this.tick);
  }

  exit(): void {
    if (!this.on) return;
    this.on = false;
    cancelAnimationFrame(this.frame);
    this.keys.clear();
    this.dragging = false;
    this.hint.hidden = true;
    this.parent.classList.remove('is-photo');
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.parent.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.parent.removeEventListener('wheel', this.onWheel);
    this.onExit();
  }

  private readonly tick = (now: number): void => {
    if (!this.on) return;
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    readPhotoKeys(this.keys, this.input);
    this.cam.step(this.input, dt);
    this.sync();
    this.draw(this.camera);
    this.frame = requestAnimationFrame(this.tick);
  };

  /** 把取景数学的结果搬到 three 相机上:机位、朝向、侧倾、视场角。 */
  private sync(): void {
    const c = this.camera;
    c.position.copy(this.cam.position);
    c.lookAt(this.cam.target);
    c.rotateZ(this.cam.roll);
    c.fov = this.cam.fov;
    c.aspect = this.canvas.width / Math.max(1, this.canvas.height);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }

  /** 按键只记录按下状态,真正的移动在 `tick` 里按 dt 算。Enter 和 Esc 是动作,直接处理。 */
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.on) return;
    if (event.code === 'Escape') {
      event.preventDefault();
      this.exit();
      return;
    }
    if (event.code === 'Enter') {
      if (!event.repeat) this.save();
      return;
    }
    this.keys.add(event.code);
    event.preventDefault();
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.on || event.target !== this.canvas) return;
    this.dragging = true;
    this.dragX = event.clientX;
    this.dragY = event.clientY;
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    this.cam.orbitBy((event.clientX - this.dragX) * DRAG_RADIANS, (event.clientY - this.dragY) * DRAG_RADIANS);
    this.dragX = event.clientX;
    this.dragY = event.clientY;
  };

  private readonly onPointerUp = (): void => {
    this.dragging = false;
  };

  private readonly onWheel = (event: WheelEvent): void => {
    if (!this.on) return;
    event.preventDefault();
    this.cam.zoomBy(Math.sign(event.deltaY));
  };

  /** 先按当前机位重画一帧,再读画布:否则拿到的是清空后的空白。 */
  private save(): void {
    this.sync();
    this.draw(this.camera);
    savePhoto(this.canvas);
  }
}
