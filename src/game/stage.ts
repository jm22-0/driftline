import type { WeatherShift } from './weather';
import { FogExp2, type Group, Scene } from 'three';
import type { Rng } from '../core/rng';
import { finish, type Steps } from '../core/steps';
import { Atmosphere } from '../gfx/atmosphere';
import { createGround } from '../gfx/ground';
import { type Palette, createPalette } from '../gfx/palette';
import { createTerrainMesh } from '../gfx/terrainMesh';
import { planEmbankments } from '../gfx/embankments';
import { steelAt } from '../gfx/barriers';
import { rallyMeshSteps } from '../gfx/rallyStage';
import { trackMeshSteps } from '../gfx/trackMesh';
import { Course } from './course';
import type { GroundQuery } from './groundQuery';
import { Heightfield } from './heightfield';
import { type PitLane, createPitLane } from './pitLane';
import { type TrackLayout, alignStartAwayFromSun, generateTrack } from './trackLayout';
import { NIGHT, RAIN, RALLY_ROAD, SKY, TRACK } from './tuning';
import { clearCarGround } from '../gfx/lightShaping';
import { FloodMap, type Lamp, nightMark, useNight } from '../gfx/nightLight';
import { setRain, soak } from '../gfx/rainSurface';
import { lightBuildings } from '../gfx/nightBuildings';
import { lightVillage } from '../gfx/village';
import { createLampGlow, createMasts, trackLamps } from '../gfx/trackside';

/** `rally` = 砂石赛段:一台车对着钟跑一趟,没有维修道和对手。 */
export type CourseKind = 'race' | 'flat' | 'rally';

/** `partSteps()` 造好的东西,字段含义见 `Stage`。 */
interface StageParts {
  scene: Scene;
  palette: Palette;
  atmosphere: Atmosphere;
  field: GroundQuery;
  track: TrackLayout | null;
  pitLane: PitLane | null;
  trackMesh: Group | null;
  course: Course | null;
  night: boolean;
  rain: number;
  flood: FloodMap | null;
}

/**
 * 场景里**不需要物理引擎**的那一半:配色、大气、赛道、地形、路面网格。
 *
 * ## 为什么从 `World` 里拆出来(B1,HANDOFF 第八十四节)
 *
 * 物理引擎的 wasm 占首屏 JS 的 79%(第五十一节)。`World` 原来在构造函数里
 * 一口气造场景和车,车要 Rapier,所以浏览器不下完那 1 MB 连赛道都画不出来。
 * 拆开之后 `main.ts` 先造 `Stage` 画出赛道,物理在后台到货再造 `World`。
 *
 * ## 随机数顺序一个都没变
 *
 * `partSteps()` 里的 `rng.fork()` 就是原来 `World` 构造函数前半段的那几次,顺序原样搬过来;
 * 车辆和物理一个随机数都不消耗(第六十三节核过),所以「先造 Stage、过一会儿再
 * 拿同一个 rng 造 World」和原来一口气造完,同 seed 得到的世界逐位相同。
 * **往那里加 `rng.fork()` 等于换掉所有赛道。**
 */
export class Stage {
  readonly scene: Scene;
  readonly palette: Palette;
  readonly atmosphere: Atmosphere;
  readonly field: GroundQuery;
  /** 赛道布局。`flat` 场地下是 null。 */
  readonly track: TrackLayout | null;
  /** 维修道。`flat` 那块没有赛道的平地上是 null。 */
  readonly pitLane: PitLane | null;
  /** 路面网格(起跑灯、湿度要从它上面找)。`flat` 场地下是 null。 */
  readonly trackMesh: Group | null;
  /** 赛道几何。`flat` 场地下是 null。 */
  readonly course: Course | null;
  readonly kind: CourseKind;

  /** 夜赛。**不影响随机数**:同一个 seed 白天和夜里是同一条赛道。 */
  readonly night: boolean;
  private readonly flood: FloodMap | null;

  /** 雨有多大,0 = 不下(见 `forecastRain()`)。**同样不影响随机数。** */
  readonly rain: number;

  /** 半路变天;`rain` 是下得最大的时候。 */
  readonly shift: WeatherShift | null;

  constructor(
    rng: Rng,
    kind: CourseKind = 'race',
    night = false,
    rain = 0,
    shift: WeatherShift | null = null,
    parts: StageParts = finish(partSteps(rng, kind, night, rain)),
  ) {
    this.shift = kind === 'race' ? shift : null;
    this.rain = parts.rain;
    this.kind = kind;
    this.night = parts.night;
    this.scene = parts.scene;
    this.palette = parts.palette;
    this.atmosphere = parts.atmosphere;
    this.field = parts.field;
    this.track = parts.track;
    this.pitLane = parts.pitLane;
    this.trackMesh = parts.trackMesh;
    this.course = parts.course;
    this.flood = parts.flood;
    this.activate();
  }

  /**
   * 把着色器共用的那几样(灯光图、朝太阳的暖雾、车底的影子)换成这个场景的。
   * 启动界面会同时留着白天和夜里两份,最后造的不一定是开的那一份。
   */
  activate(): void {
    useNight(this.flood);
    clearCarGround();
    this.atmosphere.applyHaze();
    setRain(this.shift?.kind === 'start' ? 0 : this.rain, 0);
  }
}

/** 和 `new Stage()` 造的逐位相同,一步一停:换赛道时界面还在动,一口气造完要冻住两三秒。 */
export function* stageSteps(rng: Rng, kind: CourseKind, night: boolean, rain: number, shift: WeatherShift | null): Steps<Stage> {
  return new Stage(rng, kind, night, rain, shift, yield* partSteps(rng, kind, night, rain));
}

function* partSteps(rng: Rng, kind: CourseKind, dark: boolean, wet: number): Steps<StageParts> {
  const rain = kind === 'flat' ? 0 : wet;
  const night = dark && kind !== 'flat';
  // 材质第一次画的时候抄走当时的夜间设定,所以造之前先摆成白天。
  useNight(null);
  clearCarGround();
  const scene = new Scene();
  const palette = createPalette(rng.fork());
  const atmosphere = new Atmosphere(rng.fork(), night, rain);
  scene.fog = night ? new FogExp2(NIGHT.fogColor, NIGHT.fogDensity * (rain > 0 ? 1.5 : 1)) : rain > 0 ? new FogExp2(RAIN.fogColor, RAIN.fogDensity) : new FogExp2(SKY.fogColor, SKY.fogDensity);
  scene.add(atmosphere.sky);
  scene.add(atmosphere.sunLight);
  const common = { scene, palette, atmosphere, night, rain };

  if (kind === 'flat') {
    const field = new Heightfield(rng.fork());
    scene.add(createGround(field, rng.fork(), palette));
    return { ...common, field, track: null, course: null, pitLane: null, trackMesh: null, flood: null };
  }
  yield;
  // 起点要避开逆光,而太阳方位角是 Atmosphere 定的,所以只能等它先造好。
  // 换起点不消耗随机数,rng 的取用顺序不变 —— 同 seed 的赛道形状还是那条。
  const track = alignStartAwayFromSun(generateTrack(rng.fork(), kind === 'rally' ? RALLY_ROAD : undefined), atmosphere.sunDirection.x, atmosphere.sunDirection.z);
  yield;
  /*
   * 维修道只依赖赛道长度、采样间距和条带外缘半宽,**不消耗随机数** ——
   * 所以可以排在这里,而 `rng.fork()` 的取用顺序一个字没动:同一个 seed
   * 还是同一条赛道(HANDOFF 第五十七节踩过一次的那条线)。
   */
  const rally = kind === 'rally';
  // 峡谷的红土:荒漠的底色整个往红里偏。不取随机数。
  if (rally && palette.themeName === '荒漠') {
    const [r, g, b] = palette.terrainSurface.base;
    palette.terrainSurface = { ...palette.terrainSurface, base: [r * 1.02, g * 0.74, b * 0.68] };
  }
  const pitLane = rally ? null : createPitLane(track, track.halfWidth + TRACK.shoulderWidth);
  const course = new Course(track, rng.fork(), pitLane);
  course.barren = rain > 0 && palette.themeName === '火山';
  if (!rally) course.layRails((row, side) => steelAt(course, pitLane, palette.themeName, row, side));
  if (!rally) course.layRelief(planEmbankments(course, pitLane));
  yield;
  const terrain = createTerrainMesh(course, rng.fork(), palette);
  if (rally) terrain.traverse((part) => (part.userData['soil'] = true));
  scene.add(terrain);
  yield;
  const trackMesh = yield* (rally ? rallyMeshSteps(course, rng.fork(), palette) : trackMeshSteps(course, rng.fork(), palette, pitLane));
  scene.add(trackMesh);
  yield;
  let flood: FloodMap | null = null;
  if (night) {
    // 赛段上没有赛道灯:亮着的只有村里的路灯,别处全靠车灯。
    const lamps = rally ? (trackMesh.userData['lamps'] as Lamp[]) : trackLamps(course, pitLane);
    flood = new FloodMap(lamps, (x, z) => course.groundHeightAt(x, z));
    atmosphere.useLamps(flood);
    yield;
    scene.add(nightMark());
    scene.add(createLampGlow(lamps));
    if (rally) lightVillage(trackMesh);
    else scene.add(createMasts(lamps));
    lightBuildings(trackMesh);
    yield;
  }
  if (rain > 0) soak(scene);
  return { ...common, field: course, track, course, pitLane, trackMesh, flood };
}
