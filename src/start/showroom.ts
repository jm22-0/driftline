import {
  ACESFilmicToneMapping,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Scene,
  SpotLight,
  Vector3,
  WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { damp } from '../core/mathx';
import { Rng } from '../core/rng';
import { specOf } from '../game/carBuild';
import { rideLength, STOCK_SPEC } from '../game/carSpec';
import { type CarChoice, carKey, type Paint, PAINTS } from '../game/garage';
import { CAR, EXTRAS } from '../game/tuning';
import { setBeamColour } from '../gfx/nightLight';
import { clearCarGround, setCarGlow, setCarGround } from '../gfx/lightShaping';
import { buildWorkshop, HOME, type View, type ViewName, VIEWS, type Workshop } from './workshop';
import { styleOf } from '../gfx/carStyles';
import { type Craft, createCraft } from '../gfx/craft';
import { createPalette, repaint } from '../gfx/palette';

/** 镜头自己绕着车走的速度(弧度/秒)。 */
const TURN = 0.07;
/** 看车底灯时屋里的灯留几成。 */
const DUSK = 0.07;
/** 主灯多亮。 */
const KEY = 150;
/** 环境光几成:再亮,红漆就被顶灯洗成粉的。 */
const ROOM = 0.62;
const level = new Quaternion();

/**
 * 车库里的那台车:单独一块小画布、一间改装车间,镜头绕着车走。用的就是比赛里那套建车代码,
 * 所以这里看到什么、赛道上就是什么。
 */
export class Showroom {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(30, 1, 0.1, 60);
  private readonly stand = new Group();
  private readonly room: Workshop;
  private readonly key: SpotLight;
  private readonly studio: WebGLRenderTarget;
  private craft: Craft | null = null;
  private shown = '';
  private angle = HOME.angle;
  private height = HOME.height;
  private reach = HOME.reach;
  private readonly look = new Vector3(...HOME.look);
  private spin = TURN;
  /** 正往哪个机位走;null = 自己慢慢转。 */
  private aim: View | null = null;
  /** 屋里的灯现在几成、要到几成。 */
  private light = 1;
  private wantLight = 1;
  private glow = 0;
  private clock = 0;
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
    this.renderer.toneMappingExposure = 1;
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
    const key = new SpotLight(0xfff8f0, KEY, 0, 0.95, 0.9);
    key.position.set(1.6, 4.5, 1.8);
    this.key = key;
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    this.scene.add(key, key.target);

    // 环氧地坪:真的倒影画在它下面(见 `draw`),这层半透明地盖上去。
    this.room = buildWorkshop();
    this.stand.add(this.room.group);
    this.scene.add(this.room.floor, this.stand);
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
    craft.setBraking(false);
    // 原厂按完全伸展摆;换了绞牙避震就低下来那么多。
    const ride = CAR.suspensionRest + rideLength(specOf(choice.build)) - rideLength(STOCK_SPEC);
    for (let i = 0; i < 4; i++) craft.setWheel(i, ride, i < 2 ? 0.32 : 0, 0);
    craft.group.position.y = ride;
    craft.setNight(choice.build.lamps > 0);
    setBeamColour(choice.build.lamps);
    setCarGround(0, craft.group.position, level, ride);
    this.glow = choice.build.glow;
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
    this.camera.fov = Math.min(64, 30 * Math.max(1, 1.55 / (this.camera.aspect * (1 - Math.abs(x) * 0.6))));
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

  /** 走近看某个件;null 是退回来看整台车。`dark`:关灯看车底灯。 */
  view(name: ViewName | null, dark = false): void {
    this.wantLight = dark ? DUSK : 1;
    const view = name === null ? HOME : VIEWS[name];
    // 左右两边一样的件,挑近的那一边;再挑最近的那一圈。
    const turns = (angle: number): number => angle + Math.round((this.angle - angle) / (Math.PI * 2)) * Math.PI * 2;
    const [left, right] = [turns(view.angle), turns(-view.angle)];
    const mirrored = Math.abs(right - this.angle) < Math.abs(left - this.angle);
    this.aim = { ...view, angle: mirrored ? right : left, look: [mirrored ? -view.look[0] : view.look[0], view.look[1], view.look[2]] };
  }

  grab(on: boolean): void {
    this.aim = null;
    this.dragging = on;
  }

  drag(x: number, y: number): void {
    this.angle -= x * 0.006;
    this.spin = -x * 0.3;
    this.height = Math.min(3.4, Math.max(0.25, this.height + y * 0.012));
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
    clearCarGround();
  }

  dispose(): void {
    this.rest();
    this.room.dispose();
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
    if (this.aim !== null) {
      const { aim } = this;
      this.angle = damp(this.angle, aim.angle, 3.4, dt);
      this.height = damp(this.height, aim.height, 3.4, dt);
      this.reach = damp(this.reach, aim.reach, 3.4, dt);
      this.look.set(damp(this.look.x, aim.look[0], 3.4, dt), damp(this.look.y, aim.look[1], 3.4, dt), damp(this.look.z, aim.look[2], 3.4, dt));
      this.spin = 0;
      this.stale = true;
      // 走近了就停在那儿看;退回整台车之后才接着转。
      if (aim.reach === HOME.reach && Math.abs(this.angle - aim.angle) + Math.abs(this.reach - aim.reach) < 0.02) this.aim = null;
    } else if (!this.dragging) {
      this.spin = damp(this.spin, this.still ? 0 : TURN, 2.5, dt);
      this.angle += this.spin * dt;
    }
    if (Math.abs(this.light - this.wantLight) > 0.002) {
      this.light = damp(this.light, this.wantLight, 5, dt);
      this.stale = true;
    }
    // 变色的那一档一直在变。
    if (this.glow > 0) {
      this.clock += dt;
      this.stale = this.stale || EXTRAS.glow[this.glow] === undefined;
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
    const { look, reach } = this;
    const flat = Math.sqrt(Math.max(0.5, reach * reach - (this.height - look.y) ** 2));
    this.camera.position.set(look.x + Math.sin(this.angle) * flat, this.height, look.z + Math.cos(this.angle) * flat);
    this.camera.lookAt(look);
    this.key.intensity = KEY * this.light;
    this.scene.environmentIntensity = ROOM * this.light;
    this.room.dim(this.light);
    setCarGlow(this.glow, this.clock);

    // 倒影:整台车上下翻过来先画一遍,地面半透明地盖住,再画正着的。
    // 影子贴图要先画过一次才能采样。
    if (!this.lit) this.renderer.render(this.scene, this.camera);
    this.lit = true;
    this.renderer.clear();
    this.renderer.shadowMap.autoUpdate = false;
    this.room.floor.visible = false;
    this.stand.scale.y = -1;
    this.renderer.render(this.scene, this.camera);
    this.stand.scale.y = 1;
    this.room.floor.visible = true;
    this.renderer.clearDepth();
    this.renderer.shadowMap.autoUpdate = true;
    this.renderer.render(this.scene, this.camera);
  }
}

/** 车漆里映的东西:浅色的墙、顶上四排灯管、卷帘门的天光。位置和 `workshop.ts` 里的一致。 */
function lightBooth(): Scene {
  const scene = new Scene();
  scene.background = new Color(0.1, 0.1, 0.105);
  const panel = (w: number, h: number, at: readonly [number, number, number], glow: number, tint = 0xffffff, face: readonly [number, number, number] = [0, at[1], 0]): void => {
    const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(tint).multiplyScalar(glow) }));
    mesh.position.set(...at);
    mesh.lookAt(...face);
    scene.add(mesh);
  };
  // 墙:下面一圈深色,上面浅色。
  for (const [x, z] of [[9, 0], [-9, 0], [0, 9], [0, -9]] as const) {
    panel(18, 3.9, [x, 2.6, z], 0.34);
    panel(18, 1.1, [x, 0, z], 0.03);
  }
  for (const x of [-4.6, -1.6, 1.6, 4.6]) {
    for (const z of [-5.2, -1.75, 1.75, 5.2]) panel(0.3, 3, [x, 3.9, z], 15, 0xffffff, [x, 0, z + 1e-3]);
  }
  panel(4, 0.6, [8.9, 1.3, 0], 2.2, 0xdbe8ff);
  panel(9.5, 0.3, [0, 1.85, -8.8], 2.4);
  return scene;
}
