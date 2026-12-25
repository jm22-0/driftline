import type { WeatherShift } from './weather';
import { FogExp2, type Group, Scene } from 'three';
import type { Rng } from '../core/rng';
import { Atmosphere } from '../gfx/atmosphere';
import { createGround } from '../gfx/ground';
import { type Palette, createPalette } from '../gfx/palette';
import { createTerrainMesh } from '../gfx/terrainMesh';
import { createTrackMesh } from '../gfx/trackMesh';
import { Course } from './course';
import type { GroundQuery } from './groundQuery';
import { Heightfield } from './heightfield';
import { type PitLane, createPitLane } from './pitLane';
import { type TrackLayout, alignStartAwayFromSun, generateTrack } from './trackLayout';
import { NIGHT, RAIN, SKY, TRACK } from './tuning';
import { clearCarGround } from '../gfx/lightShaping';
import { FloodMap, nightMark, useNight } from '../gfx/nightLight';
import { setRain, soak } from '../gfx/rainSurface';
import { lightBuildings } from '../gfx/nightBuildings';
import { createLampGlow, createMasts, trackLamps } from '../gfx/trackside';

export type CourseKind = 'race' | 'flat';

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
 * 这里的 `rng.fork()` 就是原来 `World` 构造函数前半段的那几次,顺序原样搬过来;
 * 车辆和物理一个随机数都不消耗(第六十三节核过),所以「先造 Stage、过一会儿再
 * 拿同一个 rng 造 World」和原来一口气造完,同 seed 得到的世界逐位相同。
 * **往这里加 `rng.fork()` 等于换掉所有赛道。**
 */
export class Stage {
  readonly scene = new Scene();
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
  private flood: FloodMap | null = null;

  /** 雨有多大,0 = 不下(见 `forecastRain()`)。**同样不影响随机数。** */
  readonly rain: number;

  /** 半路变天;`rain` 是下得最大的时候。 */
  readonly shift: WeatherShift | null;

  constructor(rng: Rng, kind: CourseKind = 'race', night = false, rain = 0, shift: WeatherShift | null = null) {
    this.shift = kind === 'race' ? shift : null;
    this.rain = kind === 'race' ? rain : 0;
    this.kind = kind;
    this.night = night && kind === 'race';
    // 材质第一次画的时候抄走当时的夜间设定,所以造之前先摆成白天。
    useNight(null);
    clearCarGround();
    const palette = createPalette(rng.fork());
    this.palette = palette;

    this.atmosphere = new Atmosphere(rng.fork(), this.night, this.rain);
    this.scene.fog = this.night ? new FogExp2(NIGHT.fogColor, NIGHT.fogDensity * (this.rain > 0 ? 1.5 : 1)) : this.rain > 0 ? new FogExp2(RAIN.fogColor, RAIN.fogDensity) : new FogExp2(SKY.fogColor, SKY.fogDensity);
    this.scene.add(this.atmosphere.sky);
    this.scene.add(this.atmosphere.sunLight);

    if (kind === 'race') {
      // 起点要避开逆光,而太阳方位角是 Atmosphere 定的,所以只能等它先造好。
      // 换起点不消耗随机数,rng 的取用顺序不变 —— 同 seed 的赛道形状还是那条。
      const layout = alignStartAwayFromSun(
        generateTrack(rng.fork()),
        this.atmosphere.sunDirection.x,
        this.atmosphere.sunDirection.z,
      );
      /*
       * 维修道只依赖赛道长度、采样间距和条带外缘半宽,**不消耗随机数** ——
       * 所以可以排在这里,而 `rng.fork()` 的取用顺序一个字没动:同一个 seed
       * 还是同一条赛道(HANDOFF 第五十七节踩过一次的那条线)。
       */
      const pitLane = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
      const course = new Course(layout, rng.fork(), pitLane);
      this.track = layout;
      this.field = course;
      this.course = course;
      this.pitLane = pitLane;
      this.scene.add(createTerrainMesh(course, rng.fork(), palette));
      this.trackMesh = createTrackMesh(course, rng.fork(), palette, pitLane);
      this.scene.add(this.trackMesh);
      if (this.night) {
        const lamps = trackLamps(course, pitLane);
        const map = new FloodMap(lamps, (x, z) => course.groundHeightAt(x, z));
        this.flood = map;
        this.atmosphere.useLamps(map);
        this.scene.add(nightMark());
        this.scene.add(createLampGlow(lamps));
        this.scene.add(createMasts(lamps));
        lightBuildings(this.trackMesh);
      }
    } else {
      const field = new Heightfield(rng.fork());
      this.track = null;
      this.field = field;
      this.course = null;
      this.pitLane = null;
      this.trackMesh = null;
      this.scene.add(createGround(field, rng.fork(), palette));
    }
    if (this.rain > 0) soak(this.scene);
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
