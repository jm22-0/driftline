import {
  ACESFilmicToneMapping,
  Color,
  Fog,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SpotLight,
  WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { damp, lerp } from '../core/mathx';
import { Rng } from '../core/rng';
import { specOf } from '../game/carBuild';
import { rideLength, STOCK_SPEC } from '../game/carSpec';
import { type CarChoice, carKey, type Paint, PAINTS } from '../game/garage';
import { CAR } from '../game/tuning';
import { styleOf } from '../gfx/carStyles';
import { type Craft, createCraft } from '../gfx/craft';
import { createPalette, repaint } from '../gfx/palette';

/** 转台自己转的速度(弧度/秒)。 */
const TURN = 0.16;
/** 开场时车头朝左前方,最好看的四分之三侧面。 */
const FIRST_ANGLE = -0.72;

/**
 * 车库里的那台车:单独一块小画布、一间只有灯带的黑棚。用的就是比赛里那套建车代码,
 * 所以这里看到什么、赛道上就是什么。
 */
export class Showroom {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(26, 1, 0.1, 60);
  private readonly stand = new Group();
  private readonly floor: Mesh<PlaneGeometry, MeshStandardMaterial>;
  private readonly studio: WebGLRenderTarget;
  private craft: Craft | null = null;
  private shown = '';
  private angle = FIRST_ANGLE;
  private spin = TURN;
  /** 要转到的朝向;NaN = 自己慢慢转。 */
  private aim = Number.NaN;
  private height = 0.24;
  private dragging = false;
  private handle = 0;
  private last = 0;
  private lit = false;
  /** 画面和上一次画的不一样了。 */
  private stale = true;
  /** 上一帧画完了没有。 */
  private pending: WebGLSync | null = null;
  private ratio = 1;
  private scale = 1;
  private slow = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly still: boolean,
  ) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x05070b);

    const maker = new PMREMGenerator(this.renderer);
    const booth = lightBooth();
    this.studio = maker.fromScene(booth, 0.01);
    maker.dispose();
    booth.traverse((o) => {
      if (o instanceof Mesh) {
        (o.geometry as PlaneGeometry).dispose();
        (o.material as MeshBasicMaterial).dispose();
      }
    });
    this.scene.environment = this.studio.texture;
    // 地面往远处融进黑里,看不出它到哪儿为止。
    this.scene.fog = new Fog(0x05070b, 9.5, 21);

    const key = new SpotLight(0xfff4e6, 260, 0, 0.62, 0.9);
    key.position.set(3.4, 6.2, 3.6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    this.scene.add(key, key.target);

    // 抛光混凝土:真的倒影画在它下面(见 `draw`),这层半透明地盖上去。
    this.floor = new Mesh(
      new PlaneGeometry(60, 60).rotateX(-Math.PI / 2),
      new MeshStandardMaterial({ color: 0x0b0d11, roughness: 0.55, metalness: 0, envMapIntensity: 0.55, transparent: true, opacity: 0.86 }),
    );
    this.floor.receiveShadow = true;
    this.scene.add(this.floor, this.stand);
    if (still) this.spin = 0;
  }

  /** 换车、换漆、换号都是重造一台。 */
  show(choice: CarChoice): void {
    const key = carKey(choice);
    if (key === this.shown) return;
    this.shown = key;
    this.craft?.group.removeFromParent();
    this.craft?.dispose();
    const { hsl, solid } = PAINTS[choice.paint] as Paint;
    const palette = repaint(createPalette(new Rng(1)), hsl, solid);
    const craft = createCraft(new Rng(1), palette, styleOf(choice), null, choice);
    craft.setThrust(0.25);
    // 原厂按完全伸展摆;换了绞牙避震就低下来那么多。
    const ride = CAR.suspensionRest + rideLength(specOf(choice.build)) - rideLength(STOCK_SPEC);
    for (let i = 0; i < 4; i++) craft.setWheel(i, ride, i < 2 ? 0.32 : 0, 0);
    craft.group.position.y = ride;
    this.stand.add(craft.group);
    this.craft = craft;
    this.stale = true;
  }

  /** `x`、`y` 是车往右、往上让多少(半屏),给面板腾地方。 */
  resize(width: number, height: number, ratio: number, x: number, y: number): void {
    this.ratio = ratio;
    this.renderer.setPixelRatio(ratio * this.scale);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    // 窄屏按宽度取景,车头车尾都得在画面里。
    this.camera.fov = Math.min(64, 26 * Math.max(1, 1.55 / (this.camera.aspect * (1 - Math.abs(x) * 0.6))));
    this.camera.setViewOffset(width, height, (-x * width) / 2, (y * height) / 2, width, height);
    this.camera.updateProjectionMatrix();
    // 改尺寸会清空画布。
    this.stale = true;
  }

  start(): void {
    if (this.handle !== 0) return;
    this.last = 0;
    this.handle = requestAnimationFrame(this.frame);
  }

  stop(): void {
    cancelAnimationFrame(this.handle);
    this.handle = 0;
  }

  /** 换了哪头的零件,就把哪头转过来。 */
  face(rear: boolean): void {
    const want = rear ? FIRST_ANGLE + Math.PI * 0.86 : FIRST_ANGLE;
    // 挑最近的那一圈。
    this.aim = want + Math.round((this.angle - want) / (Math.PI * 2)) * Math.PI * 2;
  }

  grab(on: boolean): void {
    this.aim = Number.NaN;
    this.dragging = on;
  }

  drag(x: number, y: number): void {
    this.angle += x * 0.008;
    this.spin = x * 0.4;
    this.height = Math.min(0.75, Math.max(0.04, this.height + y * 0.003));
    this.stale = true;
  }

  /** 收起来,画布留着下次用。这里不能碰要等显卡回话的调用,见 `dispose`。 */
  rest(): void {
    this.stop();
    this.canvas.remove();
    this.canvas.classList.remove('is-in');
    this.craft?.group.removeFromParent();
    this.craft?.dispose();
    this.craft = null;
    this.shown = '';
  }

  dispose(): void {
    this.rest();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
    this.studio.dispose();
    this.renderer.dispose();
    // 手机上同时开着的画布有上限,不能等垃圾回收。但这一下主线程要停下来等显卡把排着的活全干完,
    // 所以得等地球停了再调。
    this.renderer.forceContextLoss();
  }

  private readonly frame = (now: number): void => {
    this.handle = requestAnimationFrame(this.frame);
    // 上一帧显卡还没画完就不再往里塞。堆起来的话,离开车库之后地球得排在这一长串后面。
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (this.pending !== null) {
      if (gl.getSyncParameter(this.pending, gl.SYNC_STATUS) !== gl.SIGNALED) return;
      gl.deleteSync(this.pending);
      this.pending = null;
    }
    const gap = this.last === 0 ? 0 : now - this.last;
    const dt = Math.min(0.05, gap / 1000);
    this.pace(gap);
    this.last = now;
    if (!Number.isNaN(this.aim)) {
      this.angle = damp(this.angle, this.aim, 4, dt);
      this.spin = 0;
      this.stale = true;
      if (Math.abs(this.angle - this.aim) < 0.004) this.aim = Number.NaN;
    } else if (!this.dragging) {
      this.spin = damp(this.spin, this.still ? 0 : TURN, 2.5, dt);
      this.angle += this.spin * dt;
    }
    // 转台停着(系统要求少动)就不重画。
    if (!this.stale && Math.abs(this.spin) < 1e-4) return;
    this.stale = false;
    this.draw();
    this.pending = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  };

  /** 画不动就降分辨率。换车时那一下停顿是造车和编译着色器,单独一次不算数。 */
  private pace(gap: number): void {
    this.slow = gap > 40 ? this.slow + (gap > 250 ? 5 : 1) : Math.max(0, this.slow - 1);
    if (this.slow < 10 || this.scale <= 0.5) return;
    this.slow = 0;
    this.scale = Math.max(0.5, this.scale * 0.75);
    this.renderer.setPixelRatio(this.ratio * this.scale);
    this.stale = true;
  }

  private draw(): void {
    const reach = lerp(9.4, 8.6, this.height);
    this.camera.position.set(0, 0.55 + Math.sin(this.height) * reach, Math.cos(this.height) * reach);
    this.camera.lookAt(0, 0.52, 0);
    this.stand.rotation.y = this.angle;

    // 倒影:整台车上下翻过来先画一遍,地面半透明地盖住,再画正着的。
    // 影子贴图要先画过一次才能采样。
    if (!this.lit) this.renderer.render(this.scene, this.camera);
    this.lit = true;
    this.renderer.clear();
    this.renderer.shadowMap.autoUpdate = false;
    this.floor.visible = false;
    this.stand.scale.y = -1;
    this.renderer.render(this.scene, this.camera);
    this.stand.scale.y = 1;
    this.floor.visible = true;
    this.renderer.clearDepth();
    this.renderer.shadowMap.autoUpdate = true;
    this.renderer.render(this.scene, this.camera);
  }
}

/** 摄影棚:黑屋子,头顶两条长灯带,两侧各一块柔光。车漆上那几道长高光就是它们的倒影。 */
function lightBooth(): Scene {
  const scene = new Scene();
  scene.background = new Color(0.012, 0.014, 0.019);
  const panel = (w: number, h: number, at: readonly [number, number, number], glow: number, tint = 0xffffff): void => {
    const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(tint).multiplyScalar(glow) }));
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  panel(1.1, 11, [-1.9, 5, 0], 9);
  panel(1.1, 11, [1.9, 5, 0], 9);
  panel(7, 1.8, [0, 2.2, 8], 2.4, 0xfff0e0);
  panel(7, 1.8, [0, 2.4, -8], 3, 0xdfe9ff);
  panel(9, 1.2, [-8, 1.5, 0], 3.2, 0xdfe9ff);
  panel(9, 1.2, [8, 1.5, 0], 3.2);
  return scene;
}
