import {
  AdditiveBlending,
  BackSide,
  CircleGeometry,
  Color,
  DirectionalLight,
  type IUniform,
  Mesh,
  MeshBasicMaterial,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  type Texture,
  Vector3,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { clamp, lerp } from '../core/mathx';
import type { Rng } from '../core/rng';
import { NIGHT, RAIN, SKY } from '../game/tuning';
import { type FloodMap, nightBeams } from './nightLight';
import { ShadowTiles, installShadowTiles, useShadowTiles } from './shadowTiles';
import { EVENING, RAIN_SKY_SCALE, type SkyLook } from './skyPhoto';
import { setSunHaze } from './lightShaping';
import { buildNightEnvironment, createNightSky } from './nightSky';

/** 太阳在这个仰角(度)时阳光的颜色(线性)。 */
export function sunColor(elevation: number): Color {
  const t = clamp((elevation - SKY.elevationMin) / (SKY.elevationMax - SKY.elevationMin), 0, 1);
  return new Color(...SKY.sunLow).lerp(new Color(...SKY.sunHigh), t);
}

/**
 * 大气散射天空 + 由它生成的环境贴图(IBL)。
 *
 * 这是整个写实方向里性价比最高的一块。渐变色卡的天空一眼假,而 Preetham 模型
 * 把瑞利/米氏散射算出来,天空的颜色梯度、地平线的浑浊、太阳周围的辉光都对得上
 * 真实大气。更关键的是**把这片天空烘成环境贴图喂给 PBR 材质** —— 金属和光滑
 * 表面开始反射真实的天空和地面,这一步比任何贴图都更能拉开「照片」和「插画」。
 *
 * 环境贴图运行时烘:有实拍天空就从照片烘(颜色和看得见的天空一致),没有才用 shader 天空。
 */
export class Atmosphere {
  readonly sky: Mesh;
  readonly sunDirection = new Vector3();
  private look: SkyLook = EVENING;
  /**
   * 太阳仰角(度)。给 `game/weather.ts` 推路面温度用 —— 低角度的太阳单位
   * 面积得到的能量少,清晨/黄昏的路面就是凉的。暴露出来是为了让画面里
   * 「太阳很低」和读数上「路面很凉」是同一回事,而不是各说各话。
   */
  readonly sunElevation: number;
  readonly sunLight: DirectionalLight;

  /** 夜赛:赛道灯定影子的方向;白天是 null。 */
  private lamps: FloodMap | null = null;
  private readonly lightFrom = new Vector3();
  private readonly across = new Vector3();
  private readonly along = new Vector3();
  // 留着整个渲染目标:只释放它的贴图,帧缓冲还占着显存,换一次赛道漏一份。
  private environment: WebGLRenderTarget | null = null;
  private tiles: ShadowTiles | null = null;

  constructor(rng: Rng, readonly night = false, readonly rain = 0) {
    const elevation = rng.range(SKY.elevationMin, SKY.elevationMax);
    this.sunElevation = elevation;
    const azimuth = rng.range(SKY.azimuthMin, SKY.azimuthMax);

    const sky = new Sky();
    // Sky 是个巨大的盒子,要罩住整个可视范围;它自身不写深度,永远在最里层。
    sky.scale.setScalar(450_000);
    sky.name = 'atmosphere';
    // 远山紧跟着天空画。
    sky.renderOrder = -1000;

    const uniforms: Record<string, IUniform> = sky.material.uniforms;
    setUniform(uniforms, 'turbidity', SKY.turbidity);
    setUniform(uniforms, 'rayleigh', SKY.rayleigh);
    setUniform(uniforms, 'mieCoefficient', SKY.mieCoefficient);
    setUniform(uniforms, 'mieDirectionalG', SKY.mieDirectionalG);

    // 球面角转方向。仰角从天顶算起,所以用 90 - elevation。
    const phi = ((90 - elevation) * Math.PI) / 180;
    const theta = (azimuth * Math.PI) / 180;
    this.sunDirection.setFromSphericalCoords(1, phi, theta);
    const sunPosition = uniforms['sunPosition'];
    if (sunPosition !== undefined && sunPosition.value instanceof Vector3) {
      sunPosition.value.copy(this.sunDirection);
    }

    clampSkyRadiance(sky);
    // 太阳的方向照旧算:起点靠它定,白天和夜里得是同一条赛道、同一个起点。夜里它就是月亮。
    this.sky = night ? createNightSky(this.moon(), rain > 0) : sky;
    if (night) sky.geometry.dispose();

    // 平行光要和天空里那颗太阳指向一致,否则影子方向和天空对不上,一眼假。
    this.sunLight = night ? new DirectionalLight(NIGHT.moonColor, NIGHT.moonIntensity) : rain > 0 ? new DirectionalLight(0xdfe6ee, RAIN.sunIntensity) : new DirectionalLight(sunColor(elevation), SKY.sunIntensity);
    this.sunLight.name = 'sun';
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(600);

    /*
     * 阴影相机只罩住载具周围一小块。
     *
     * 赛道横跨一千多米,用一张阴影图盖全场的话每个像素要负责好几米,
     * 车影会糊成一坨。跟着车走、只覆盖 SHADOW_EXTENT 米,阴影才够锐。
     * 远处没有投影 —— 那里本来也看不出有没有。
     */
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(SKY.shadowMapSize, SKY.shadowMapSize);
    const shadowCamera = this.sunLight.shadow.camera;
    shadowCamera.left = -SKY.shadowExtent;
    shadowCamera.right = SKY.shadowExtent;
    shadowCamera.top = SKY.shadowExtent;
    shadowCamera.bottom = -SKY.shadowExtent;
    shadowCamera.near = 1;
    shadowCamera.far = 1400;
    shadowCamera.updateProjectionMatrix();
    // 低仰角太阳下,影子在接触点附近容易出现自遮挡条纹,normalBias 比 bias 更稳。
    this.sunLight.shadow.normalBias = 0.06;
    this.sunLight.shadow.bias = -0.0004;
  }

  /**
   * 换一片天,太阳跟着照片走。只换画面:`sunElevation` 照旧,路温和手感不变。
   * 要在造远山、烘环境光之前调。夜里和下雨没有太阳,不换。
   */
  setSky(look: SkyLook): void {
    if (this.night || this.rain > 0) return;
    this.look = look;
    if (look.elevation === null) return;
    const lift = (look.elevation * Math.PI) / 180;
    const flat = Math.cos(lift) / Math.hypot(this.sunDirection.x, this.sunDirection.z);
    this.sunDirection.set(this.sunDirection.x * flat, Math.sin(lift), this.sunDirection.z * flat);
    this.sunLight.color.copy(this.sunlight);
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(600);
  }

  private get sunlight(): Color {
    return this.look.sun === null ? sunColor(this.look.elevation ?? this.sunElevation) : new Color(...this.look.sun);
  }

  /** 太阳多高:0 最低,1 大白天。 */
  private get height(): number {
    return clamp(((this.look.elevation ?? this.sunElevation) - SKY.elevationMin) / (SKY.elevationMax - SKY.elevationMin), 0, 1);
  }

  /** `rich`:近、中、远分块画,夜里大灯也有影子;否则只有车周围一块。 */
  useShadows(renderer: WebGLRenderer, rich: boolean, small = false, alone = false): void {
    installShadowTiles(renderer);
    this.tiles = new ShadowTiles(this.sunLight, this.night, rich, nightBeams, small, alone);
    useShadowTiles(this.sunLight, this.tiles);
  }

  /** 夜赛开灯。 */
  useLamps(lamps: FloodMap): void {
    this.lamps = lamps;
  }

  /** 月亮挂得比太阳高,正对着的时候不会贴在地平线上。 */
  private moon(): Vector3 {
    return new Vector3(this.sunDirection.x, 0.42, this.sunDirection.z).normalize();
  }

  /** 太阳越低曝光开得越大。 */
  get exposureLift(): number {
    return this.look.elevation === null ? lerp(SKY.lowSunExposure, 1, this.height) : this.look.exposure;
  }

  /** 朝太阳那边的雾带暖色;夜里没有。着色器全局共用一份,见 `Stage.activate`。 */
  applyHaze(): void {
    setSunHaze(this.sunDirection, this.night || this.rain > 0 ? 0 : this.look.haze);
  }

  /**
   * 把天空烘成环境贴图。**必须在渲染器就绪后调用。** 只烘一次:天空是静态的,每帧重烘要几十毫秒。
   *
   * `photo` 是画面里看得见的那片天(晴天的实拍天空,或者下雨的云)。光必须从它来:原来晴天
   * 用的是没有云的 Preetham 天空,朝上的面接到的蓝光是红光的 3.2 倍,沥青成了藏青色,而照片里
   * 只有 1.4 倍。没有照片(加载失败)才退回 Preetham。
   *
   * `bounce` 是地面平均反掉几成光。地平线以下要放一块地面:没有它,下半边是「地平线的天」,
   * 朝下的面反而比朝上的亮一倍,屋檐底下、车身下沿都在发亮。
   */
  buildEnvironment(renderer: WebGLRenderer, bounce: Color, photo: Texture | null = null): Texture {
    if (this.night) {
      this.environment = buildNightEnvironment(renderer, this.moon());
      return this.environment.texture;
    }
    // 单独用一个只装天空的场景,免得把赛道和车也烘进反射里。
    const scene = new Scene();
    const wet = this.rain > 0;
    const share = lerp(SKY.ambientLow, SKY.ambientHigh, this.height);
    // three 里一个对象只能有一个父节点,`add` 会把天空从世界场景里摘走,烘完必须放回去,否则天上一片纯黑。
    const home = this.sky.parent;
    const wasVisible = this.sky.visible;
    if (photo === null) {
      this.sky.visible = true;
      scene.add(this.sky);
    } else {
      scene.background = photo;
      if (wet) {
        scene.backgroundIntensity = RAIN_SKY_SCALE * RAIN.skyIntensity;
      } else {
        this.aim(scene);
        scene.backgroundIntensity = this.look.scale * this.look.gain * share;
      }
    }
    const lit = wet
      ? new Color(...RAIN.skyOnGround)
      : new Color(...this.look.ground).multiplyScalar(share).add(this.sunlight.multiplyScalar((SKY.sunIntensity * SKY.sunlitShare * this.sunDirection.y) / Math.PI));
    // 场景里的 `environmentIntensity` 最后还要乘一遍,这里先除掉。
    const ground = new Mesh(
      new CircleGeometry(90, 24).rotateX(-Math.PI / 2).translate(0, -0.5, 0),
      new MeshBasicMaterial({ color: lit.multiply(bounce).multiplyScalar(1 / (wet ? RAIN.environmentIntensity : SKY.environmentIntensity)), toneMapped: false }),
    );
    scene.add(ground);
    const around = new Mesh(
      new SphereGeometry(80, 16, 8),
      new MeshBasicMaterial({ color: new Color(...SKY.aroundFill).multiplyScalar((share * this.look.ground[1]) / SKY.skyOnGround[1]), side: BackSide, blending: AdditiveBlending, depthWrite: false, toneMapped: false }),
    );
    around.visible = !wet && photo !== null;
    scene.add(around);

    const generator = new PMREMGenerator(renderer);
    this.environment = generator.fromScene(scene);
    generator.dispose();
    ground.geometry.dispose();
    ground.material.dispose();
    around.geometry.dispose();
    around.material.dispose();
    if (photo === null) {
      if (home !== null) home.add(this.sky);
      else scene.remove(this.sky);
      this.sky.visible = wasVisible;
    }
    return this.environment.texture;
  }

  /** 照片的太阳方位转到和 `sunDirection` 一致,影子才对得上云里那团亮光。 */
  private aim(scene: Scene): void {
    // three 的等距柱面采样:u = atan2(z, x) / 2π + 0.5;`backgroundRotation` 转的是采样方向,所以是照片减太阳。
    const sun = Math.atan2(this.sunDirection.z, this.sunDirection.x);
    scene.backgroundRotation.set(0, (this.look.sunU - 0.5) * 2 * Math.PI - sun, 0);
  }

  /** 换成实拍天空背景。Preetham 天空只是隐藏。 */
  useSkyPhoto(scene: Scene, texture: Texture): void {
    scene.background = texture;
    this.aim(scene);
    scene.backgroundIntensity = this.look.scale * this.look.gain;
    this.sky.visible = false;
  }

  /** 换成阴天的云。 */
  useClouds(scene: Scene, clouds: Texture): void {
    scene.background = clouds;
    scene.backgroundIntensity = RAIN_SKY_SCALE * RAIN.skyIntensity;
    this.sky.visible = false;
  }

  /** 让阴影相机跟着载具走。每帧调用,不分配对象。 */
  followShadow(x: number, y: number, z: number): void {
    const from = this.lightFrom.copy(this.sunDirection);
    this.lamps?.shadowFrom(x, y, z, from);
    this.tiles?.place(x, y, z, from);
    if (this.lamps === null) {
      // 按阴影图的一格一格挪:不对齐的话车一动,所有影子的边都在爬。夜里方向自己在转,对齐也没用。
      const texel = (2 * SKY.shadowExtent) / this.sunLight.shadow.mapSize.x;
      this.across.set(from.z, 0, -from.x).normalize();
      this.along.crossVectors(from, this.across);
      const a = x * this.across.x + z * this.across.z;
      const b = x * this.along.x + y * this.along.y + z * this.along.z;
      const da = Math.round(a / texel) * texel - a;
      const db = Math.round(b / texel) * texel - b;
      x += this.across.x * da + this.along.x * db;
      y += this.along.y * db;
      z += this.across.z * da + this.along.z * db;
    }
    this.sunLight.target.position.set(x, y, z);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.position.set(
      x + from.x * 600,
      y + from.y * 600,
      z + from.z * 600,
    );
    this.sunLight.updateMatrixWorld();
  }

  dispose(): void {
    this.environment?.dispose();
    this.lamps?.dispose();
    this.tiles?.dispose();
    this.sky.geometry.dispose();
  }
}

/**
 * 给天空的输出加一道上限。
 *
 * **不加的话,太阳仰角一超过约 15 度,整个场景的光照就会消失。** 表现是天空正常、
 * 地面和赛道变成纯黑剪影 —— 看着像「地形没被照亮」,其实是 NaN。
 *
 * 链条是这样的:Preetham 模型在太阳附近的辐射值能到上千(shader 里 `EE = 1000`),
 * 太阳越高峰值越大;这片天空要被 `PMREMGenerator` 烘成环境贴图,而 PMREM 的
 * render target 是 `HalfFloatType`,上限 65504;一旦溢出成 Inf,后续的卷积就产出
 * NaN,整张环境贴图报废。**所有** PBR 材质采样到它之后输出 NaN,于是全黑。
 *
 * NaN 的传染性让这个问题格外难认:把 `environmentIntensity` 调成 0 也救不回来,
 * 因为 `0 * NaN` 还是 NaN —— 这一点和 bloom 那条钳制同源,见
 * `gfx/postprocess.ts` 的 `clampBloomInput()`。
 *
 * 钳制只削掉太阳盘那一小块的峰值,天空的颜色梯度、地平线的浑浊、太阳周围的辉光
 * 都不受影响 —— 那些区域的值离上限还远。
 */
function clampSkyRadiance(sky: Sky): void {
  const material = sky.material;
  const anchor = 'gl_FragColor = vec4( texColor, 1.0 );';
  if (!material.fragmentShader.includes(anchor)) {
    throw new Error('Sky 着色器变了,天空的辐射钳制补丁没打上');
  }
  material.fragmentShader = material.fragmentShader.replace(
    anchor,
    `gl_FragColor = vec4( min( texColor, vec3( ${SKY.radianceCeiling.toFixed(1)} ) ), 1.0 );`,
  );
  material.needsUpdate = true;
}

/** `noUncheckedIndexedAccess` 下 uniform 查表返回可空,统一在这里判一次。 */
function setUniform(uniforms: Record<string, IUniform>, name: string, value: number): void {
  const uniform = uniforms[name];
  if (uniform === undefined) {
    throw new Error(`Sky 着色器没有 uniform "${name}",three 版本可能变了`);
  }
  uniform.value = value;
}
