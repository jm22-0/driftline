import {
  FogExp2,
  InstancedMesh,
  Color,
  Matrix4,
  Mesh,
  type PerspectiveCamera,
  Quaternion,
  Scene,
  Vector3,
  type Vector4,
  type WebGLRenderer,
} from 'three';
import { type InputFrame, InputRecorder, createInputFrame } from '../core/input';
import { rollAt } from './wheelView';
import { Rng } from '../core/rng';
import { type CarMud, createMud } from '../gfx/carMud';
import { gravelTones } from '../gfx/rallyStage';
import { wearStage } from '../gfx/stageGround';
import { RALLY, cabinShift, type CarStyle, rivalStyle, styleOf } from '../gfx/carStyles';
import type { Denting } from '../gfx/carDamage';
import { type Craft, createCraft } from '../gfx/craft';
import { CarDebris } from '../gfx/carDebris';
import { BentRails } from '../gfx/bentRails';
import { LooseTires } from '../gfx/looseTires';
import { FallenTrees } from '../gfx/fallenTrees';
import type { ObstacleMap } from './wildGround';
import { CarEffects, dirtTint, brakeGlow } from '../gfx/carEffects';
import { CarSmoke } from '../gfx/carSmoke';
import { FIXED_DT } from '../core/loop';
import type { BufferGeometry, Group, Object3D } from 'three';
import { repaint } from '../gfx/palette';
import { teamOf } from '../gfx/teams';
import { TrackTv } from '../gfx/trackTv';
import { Atmosphere } from '../gfx/atmosphere';
import { setCarGlow, setCarGround } from '../gfx/lightShaping';
import { createLightPod } from '../gfx/lightPod';
import { findBeamBlocks, markInside, setBeam, setBeamColour } from '../gfx/nightLight';
import { createNavigator, seatDriver } from '../gfx/carInterior';
import { BodyShape } from '../gfx/carBody';
import { createRallyCabin } from '../gfx/rallyCabin';
import { applyRoadWet, applyTrackDamp } from '../gfx/trackMesh';
import { gridPose } from './startGrid';
import { MarshalLights, type PostLight } from '../gfx/marshalLights';
import { type Flag, RaceControl } from './raceControl';
import { FormationLap } from './formationLap';
import { SafetyCar } from './safetyCar';
import { createSafetyCar, type SafetyCarModel } from '../gfx/safetyCarModel';
import type { RigidBody } from '@dimforge/rapier3d-compat';
import { findStartLamps, setStartLamps, startLampsLit } from '../gfx/startFacilities';
import { lampShare } from '../gfx/trackside';
import type { MeshStandardMaterial } from 'three';
import { lerp } from '../core/mathx';
import { raceFuelLitres } from './fuel';
import type { Duel } from '../audio/raceMoments';
import { DuelWatch } from './duelWatch';
import { PitCrew, applyService, serviceFor } from './pitStrategy';
import { type TyreKind, suitedTyre } from './tyres';
import {
  type PitLane,
  type PitService,
  PitStop,
  insidePitBox,
  pitBoxCentre,
} from './pitLane';
import { type Weather, type WeatherShift, createWeather, dampAt, dampened, rainShare } from './weather';
import { type RoadWetness, roadGripScale, roadWetness, wetRoadField } from './wetRoad';
import { RacingPilot } from './racingPilot';
import { TrackRecovery } from './trackRecovery';
import { RaceSession } from './raceSession';
import { Standings } from './standings';
import { ChaseCamera } from './chaseCamera';
import type { Course } from './course';
import { carNumber, FIRST_LINEUP } from './drivers';
import { specOf, STOCK_BUILD } from './carBuild';
import { careerSpec, classed, paceKey, type Task } from './campaign';
import { RALLY_SPEC } from './carSpec';
import { type CarChoice, DEFAULT_CAR, type Paint, PAINTS } from './garage';
import { Ghost } from './ghost';
import type { PitStatus } from './hud';
import type { DamageZones } from './condition';
import { type GroundQuery, createGroundHit } from './groundQuery';
import { Physics } from './physics';
import { Race } from './race';
import { Blimp } from '../gfx/blimp';
import { StateTape } from '../core/stateTape';
import { Rain } from '../gfx/rain';
import { ReplayEffects } from '../gfx/replayEffects';
import { RaceReplay } from './raceReplay';
import type { PoseFrame } from './replay';
import { Rewind } from './rewind';
import { School } from './school';
import { toss } from './temperament';
import { DEFAULT_SETUP, rivalPace, type Setup } from './setup';
import { type ShowKind, filmFinish, filmGrid, filming } from './raceShow';
import { RayMirror } from '../gfx/rayMirror';
import { CarReflections } from '../gfx/carReflections';
import { Cockpit, type CockpitModel, wheelAngle } from '../gfx/cockpit';
import { DetailSwitch } from '../gfx/detail';
import { createCockpitReadings } from '../gfx/cockpitScreens';
import { DrivingLine } from '../gfx/drivingLine';
import { CockpitCamera } from './cockpitCamera';
import { SCENE_MOTION } from '../gfx/sceneMotion';
import { LapTrace } from './lapTrace';
import { type Sky, skyKey, skyOf } from './rallyStages';
import { encodeBytes, saveRecord } from './records';
import { StageRuts, stageLine } from './stageRuts';
import type { TrackLayout } from './trackLayout';
import { type CourseKind, Stage } from './stage';
import { MUD, PART_BREAK, RALLY_WET, CAR, TIMED, EXTRAS, FORMATION, FUEL, GRID_SHOW, PIT, PIT_AI, FINISH_SHOW, RACECRAFT, RACE_CALL, RACE_FORMAT, RACING_AI, RAIN, RAYS, REWIND, ROLLOVER, SETUP, WEATHER_SHIFT, WET_ROAD, WIPERS, VEHICLE, STAGE_LOOK } from './tuning';
import { applyDraft } from './draft';
import { LapTimes } from './lapTimes';
import { nextSession, type RaceEvent, firstSession, rollingArc, rollingPose, type SessionKind, timedLaps } from './raceEvent';
import { Vehicle } from './vehicle';

const ZONES = ['front', 'rear', 'left', 'right'] as const;
const shownPosition = new Vector3();
const STILL = new Vector3();
const shownOrientation = new Quaternion();
const groundHit = createGroundHit();
const rivalShownPosition = new Vector3();
const rivalShownOrientation = new Quaternion();
const mapCentre = new Vector3();

/** 传给对手 AI 的「场上其他车」。复用同一个数组,每帧不分配。 */
const safetyPosition = new Vector3();
const safetyTurn = new Quaternion();
const safetyFront = new Vector3();
const safetyRear = new Vector3();
const safetyAhead = new Vector3();
const safetyUp = new Vector3();
const safetySide = new Vector3();
const nose = new Vector3();
const safetyBasis = new Matrix4();
/** 静止时悬挂的长度,和 `Vehicle.reset()` 同一个算法。 */
const SAFETY_RIDE = CAR.suspensionRest - Math.min(CAR.suspensionTravel, (CAR.mass * VEHICLE.gravity) / 4 / CAR.suspensionStiffness);
const rivalOpponents: Vehicle[] = [];
/** 场上所有车(玩家 + 对手),尾流计算用。同样复用,不每帧新建。 */
const allCars: Vehicle[] = [];

/** 名次表 / 结算面板里各车的 id。0 号恒为玩家,其后是对手。 */
function racerIds(rivalCount: number): string[] {
  const ids = ['player'];
  for (let i = 0; i < rivalCount; i++) {
    ids.push(`rival${i}`);
  }
  return ids;
}

/** 固定机位:回归截图用,和玩家实际在用的跟随机位分开。 */
const FIXED_PRESETS: Readonly<Record<string, { back: number; side: number; up: number }>> = {
  side: { back: 0, side: 13, up: 4 },
  front: { back: -13, side: 0, up: 3.4 },
  top: { back: 0.01, side: 0, up: 22 },
};

/** 第一人称。和追尾视角一样是玩家真正在用的机位。 */
const COCKPIT_PRESET = 'cockpit';

/** 俯瞰整条赛道的调试机位。M2 的构图和自交问题,只有从这个高度才看得出来。 */
const MAP_PRESET = 'map';

export const CAMERA_PRESET_NAMES = ['chase', COCKPIT_PRESET, ...Object.keys(FIXED_PRESETS), MAP_PRESET];

/** 场地种类。`flat` 是 M1 那块带跳台的平地,留着单独调手感用。 */
export type { CourseKind } from './stage';

/** 演出那一层要看的。 */
export interface RaceShowScene {
  readonly showing: ShowKind | null;
  readonly showSeconds: number;
  readonly filming: number;
  /** 那一格是哪辆车:0 是玩家,i + 1 是第 i 号对手。 */
  readonly filmed: number;
}

/** 一场比赛的全部状态:赛道场景、玩家和对手、赛制、机位。画和录音的人只读它。 */
export class World {
  readonly scene: Scene;
  private savedFog: Scene['fog'] = null;
  readonly field: GroundQuery;
  readonly vehicle: Vehicle;
  readonly chase: ChaseCamera;
  /** 赛道布局。`flat` 场地下是 null。 */
  readonly track: TrackLayout | null;
  /** 大气与太阳。环境贴图要等渲染器就绪后才能烘。 */
  readonly atmosphere: Atmosphere;
  readonly night: boolean;
  /** 检查点与圈计时。`flat` 场地下是 null —— 那块地没有赛道可计圈。 */
  readonly race: Race | null;
  /** 物理世界。**造 World 之前必须 await `initPhysics()`**,否则这里会抛。 */
  readonly physics: Physics;
  /** 幽灵回放。`flat` 场地(没有 `Race`)下是 null。 */
  readonly ghost: Ghost | null;
  /** 几号对手由谁开,见 `drivers.ts`。 */
  readonly lineup: readonly number[];
  /**
   * 竞速对手(M7 第一次真的有第二辆车参与物理,和玩家共享同一个
   * `Physics` 世界——不是幽灵那种独立世界里的半透明重放)。
   *
   * 开的是 `RacingPilot`。**曾经是 `Autopilot`,换掉了**:那东西自己的类
   * 注释写着「不是游戏内容,是验收工具」,实测当对手用单圈比目标时间慢
   * 56~74%、满油门占比只有 5%,人类反馈「AI 车太垃圾了」。`Autopilot` 本身
   * 一个字没动,截图回归的既有基线还靠它。
   *
   * `flat` 场地(没有赛道可循迹)下是 null。
   */
  readonly rivals: Vehicle[] = [];
  /**
   * 名次表(M7)。`flat` 场地没有赛道也就没有弧长,自然也没有名次,是 null。
   * 下标顺序固定:0 = 玩家,其后是对手,见 `racerIds()`。
   */
  readonly standings: Standings | null;
  /**
   * 赛制(M7):倒计时发车、跑 N 圈、结算。`flat` 场地没有赛道也就没有比赛。
   */
  readonly session: RaceSession | null;
  /** 这一场的赛制,和现在跑到的那一节。 */
  private event: RaceEvent = 'race';
  format: SessionKind = 'race';
  /** 练习和排位的最快圈。只有自己一台车时是 null。 */
  readonly times: LapTimes | null;
  /** 发车格从前往后各是哪辆车(0 = 玩家)。没有排位就是玩家最后。 */
  private grid: readonly number[];

  /** 这一局的赛道状态(气温/路温/湿度)。由 seed 决定,一局之内不变。 */
  readonly weather: { airTempC: number; trackTempC: number; damp: number };
  private readonly trackMesh: Group | null;

  /** 维修道。`flat` 那块没有赛道的平地上是 null。 */
  readonly pitLane: PitLane | null;
  /** 玩家的进站状态机。 */
  readonly pit = new PitStop();
  /** 对手的进站;没有赛道时是 null。 */
  crew: PitCrew | null = null;
  /** 玩家点名要的下一套胎;null = 按进站时的天气。 */
  private tyreChoice: TyreKind | null = null;
  private readonly duels = new DuelWatch();
  private readonly pitShown: { -readonly [K in keyof PitStatus]: PitStatus[K] } = { phase: 'idle', remaining: 0, inside: false, inLane: false, limited: false };

  private readonly craft: Craft;
  private readonly reflections: CarReflections;
  private readonly cockpitCamera = new CockpitCamera();
  private cockpit: Cockpit | null = null;
  private mud: CarMud | null = null;
  private readonly cockpitReadings = createCockpitReadings();
  private readonly rivalPilots: RacingPilot[] = [];
  /**
   * 对手车的出界回收。**没有它对手被撞出赛道就再也回不来了**——出界重置本来
   * 长在 `Race` 里,而 `Race` 只伺候玩家(见 `trackRecovery.ts` 的类注释)。
   */
  private readonly rivalRecoveries: TrackRecovery[] = [];
  private readonly rivalCrafts: Craft[] = [];
  /** 车损冒烟:0 = 玩家,之后依次是对手。 */
  private readonly smokes: CarSmoke[] = [];
  /** 胎烟、火花、回火、胎印这些实时特效。车造好、天气定了之后才有。 */
  private effects: CarEffects | null = null;
  private debris: CarDebris | null = null;
  private tires: LooseTires | null = null;
  private lightPod: Group | null = null;
  /** 赛段路外撞得上的东西和倒下的树。 */
  private woods: ObstacleMap | null = null;
  private fallenTrees: FallenTrees | null = null;
  private bentRails: BentRails | null = null;
  /** 钣金变了、光追里还没跟上的车。 */
  private readonly dented = new Set<number>();
  /** 上一步每辆车各区的损伤,涨了就是刚挨了一下。和 `cars` 同序。 */
  private readonly lastDamage: DamageZones[] = [];
  private readonly cars: Vehicle[] = [];
  private readonly crafts: Craft[] = [];
  /** 远处的车和景物换粗一点的网格。画之前 `begin()`,画完 `end()`。 */
  readonly detail = new DetailSwitch();
  private readonly controls: InputFrame[] = [];
  /** 每辆车的漆色,玩家在第 0 个。HUD 用它让排名表、小地图和画面上的车对得上。 */
  readonly liveries: Color[] = [];
  /** 赛道边大屏幕的画面;第一次渲染时才建。 */
  private tv: TrackTv | null = null;
  private readonly setup: Setup;
  /** 成绩按哪一套车分开记。 */
  readonly paceKey: string;
  readonly sky: Sky;
  private readonly kind: CourseKind;
  /** 玩家在车库里选的车。 */
  readonly car: CarChoice;
  private readonly style: CarStyle;
  private readonly rivalInputs: InputFrame[] = [];
  private readonly rivalPrevPositions: Vector3[] = [];
  private readonly rivalPrevOrientations: Quaternion[] = [];
  private readonly prevPosition = new Vector3();
  private readonly prevOrientation = new Quaternion();
  private preset = 'chase';
  private readonly fixedCamera: PerspectiveCamera;
  private readonly input: InputFrame = createInputFrame();
  /**
   * 玩家本圈的输入录制。**只在跨过起跑线时清空**(`spawnAtStart` /
   * 圈完成),出界重置不清 —— 幽灵要重放出那次出界和被拽回来的过程。
   */
  private readonly recorder = new InputRecorder();
  private readonly trace = new LapTrace();

  /** 测试模式:跳过发车倒计时,理由见 `raceSession.ts` 的类注释。 */
  private readonly skipCountdown: boolean;
  /** 一帧最多重算几个钣金顶点。 */
  private readonly dentSlice: number;
  /** 安全车。单测和截图默认不带(`safety` 选项)。 */
  readonly safety: SafetyCar | null = null;
  private readonly safetyModel: SafetyCarModel | null = null;
  private safetyBody: RigidBody | null = null;
  private safetyPrev = 0;
  private formation: FormationLap | null = null;
  private readonly escorts: { cap: number; offset: number }[] = [];
  /** 起跑灯。平地场没有龙门架,是空数组。 */
  private readonly startLamps: MeshStandardMaterial[];
  /** 计时段和旗语。平地场景没有。 */
  readonly control: RaceControl | null;
  private readonly postLights: MarshalLights | null;
  private readonly lightAt = (arc: number): PostLight => this.control?.lightAt(arc, this.session?.elapsed ?? 0) ?? 'none';

  /**
   * `stage` 传了就用它(`main.ts` 先造 Stage 画首屏,物理到货再造 World);
   * 不传就当场造一个 —— 单测和截图走这条,和拆分前一口气造完逐位相同。
   * 传进来的 Stage 必须是**用同一个 rng** 造的,否则后面车壳、幽灵、天气的
   * 随机数会接错位置。见 `stage.ts` 的类注释。
   */
  private readonly course: Course | null;
  private drivingLine: DrivingLine | null = null;
  private lineShown = false;
  /** 物理步累计的秒数,给观众和旗子的动作用。 */
  private sceneTime = 0;
  /** 玩家挡风玻璃上的水珠被风推了多远(米)。 */
  private airflow = 0;
  /** 不下雨是 null。 */
  private readonly rain: Rain | null = null;
  /** 雨有多大,0 = 不下。 */
  readonly rainfall: number;
  private readonly shift: WeatherShift | null;
  private readonly baseWeather: Weather;
  /** 上一次照着重画路面的湿度。 */
  private shownDamp = -1;
  /** 赛线、积水的湿度,每次重画时原地改写。 */
  private readonly roadWet: RoadWetness = { lineDamp: 0, offDamp: 0, fill: 0 };
  /** 没有积水时水雾的倍数;积水打滑时在它上面再加。 */
  private sprayBase = 1;
  /** 看录像用的那份水雾和尘土。几万个顶点的缓冲,点开录像才建。 */
  private replayEffects: ReplayEffects | null = null;
  private readonly brewReplay: () => CarEffects;
  private readonly blimp: Blimp | null;

  /** 倒带。null:这一局不录(测试默认如此,磁带要几十兆内存)。 */
  private readonly rewind: Rewind | null;
  private show: ShowKind | null = null;
  private showTime = 0;
  private readonly showCamera: PerspectiveCamera;
  /** 赛后看的录像。不要就是 null。 */
  readonly replay: RaceReplay | null;
  private replayCamera: PerspectiveCamera | null = null;
  /** 录像放到哪一秒了;没在放是 null。天气要照着它走,不然从头到尾都是冲线那一刻的天。 */
  private replayTime: number | null = null;
  private photoCamera: PerspectiveCamera | null = null;
  /** 看录像时收起来的、和特意亮出来的,各自原来是什么样。 */
  private readonly replayed: [Object3D, boolean][] = [];
  /** 领奖台在哪儿、正面朝哪儿。 */
  private readonly stageAnchor = { position: new Vector3(), yaw: 0 };
  /** 倒带要一起退回去、但不归哪个对象管的几个数。 */
  private ghostCursor = 0;
  private recordedLength = 0;

  /** 反射光追。null:这一局没编进着色器(测试默认如此)。 */
  private rays: RayMirror | null = null;

  constructor(
    rng: Rng,
    kind: CourseKind = 'race',
    options: { car?: CarChoice; lineup?: readonly number[]; skipCountdown?: boolean; rays?: boolean; rewind?: boolean; replay?: boolean; safety?: boolean; dentSlice?: number; setup?: Setup; /** 生涯里的一场:车分级,对手快慢照赛事表。 */ task?: Task | null; /** 场上只有自己。 */ alone?: boolean } = {},
    stage: Stage = new Stage(rng, kind),
  ) {
    if (stage.kind !== kind) {
      throw new Error(`Stage 是 ${stage.kind} 场地,World 要的是 ${kind}`);
    }
    this.lineup = options.lineup ?? FIRST_LINEUP;
    this.kind = kind;
    this.setup = options.setup ?? DEFAULT_SETUP;
    this.skipCountdown = options.skipCountdown === true;
    this.dentSlice = options.dentSlice ?? Infinity;
    this.scene = stage.scene;
    this.car = options.car ?? DEFAULT_CAR;
    this.style = kind === 'rally' ? RALLY : styleOf(this.car);
    const { hsl, solid } = PAINTS[this.car.paint] as Paint;
    const palette = repaint(stage.palette, hsl, solid);
    const trackMesh = stage.trackMesh;
    this.trackMesh = trackMesh;
    this.atmosphere = stage.atmosphere;
    this.night = stage.night;
    this.rainfall = stage.rain;
    this.shift = stage.shift;
    this.track = stage.track;
    this.field = stage.field;
    this.course = stage.course;
    this.blimp = stage.course === null || kind === 'rally' ? null : new Blimp(stage.course);
    if (this.blimp !== null) {
      this.scene.add(this.blimp.group);
    }
    this.pitLane = stage.pitLane;

    const pace = paceKey(this.car.car, this.car.build, options.task != null);
    this.sky = skyOf(stage.night, stage.rain > 0);
    this.paceKey = kind === 'rally' ? skyKey(pace, this.sky) : pace;
    this.race = this.track === null ? null : new Race(this.track, this.paceKey);
    this.physics = new Physics();
    const rally = kind === 'rally';
    const { task = null } = options;
    const spec = rally ? RALLY_SPEC : task === null ? specOf(this.car.build) : careerSpec(this.car.car, this.car.build);
    const rivalSpec = task === null ? (this.car.build.rivals === 0 ? spec : undefined) : classed(specOf(STOCK_BUILD), task.event.tier);
    this.vehicle = new Vehicle(this.field, this.physics, undefined, spec);
    // 和玩家共享 this.physics:所有车安全地
    // 共用同一个 Rapier 世界(见 vehicle.ts 的 applyForces()/readState() 拆分、
    // 以及 ghost.ts 类注释里「为什么 Ghost 必须用独立世界」的对照说明)。
    const track = this.track;
    this.vehicle.abs = this.setup.abs;
    this.vehicle.traction = this.setup.traction;
    this.vehicle.condition.damageScale = SETUP.damage[this.setup.damage];
    const { aggression, spread } = rivalPace(this.setup);
    const rivalCount = track === null || rally || options.alone === true ? 0 : RACE_FORMAT.rivalCount;
    // 阵容每场重抽,拿它当这一场的运气:重开同一场,谁状态好、在哪个弯犯错都一样。
    const luck = this.lineup.reduce((sum, d) => sum * 31 + d, 0) % 9973;
    for (let i = 0; i < rivalCount; i++) {
      this.rivals.push(new Vehicle(this.field, this.physics, undefined, rivalSpec));
      // 每辆对手的难度递减一档:全场同速会变成一列火车,谁也超不了谁。
      this.rivalPilots.push(
        new RacingPilot(
          track as TrackLayout,
          RACING_AI.defaultAggression + aggression + (task?.event.pace ?? 0) -
            Math.max(0, i + (toss(luck, i) - 0.5) * RACING_AI.formSwing) * RACING_AI.aggressionSpread * spread,
          this.lineup[i] ?? i,
          luck,
        ),
      );
      // 只给 AI 开卡住检测:玩家停车是合法操作,见 TrackRecovery 的构造注释。
      this.rivalRecoveries.push(new TrackRecovery(track as TrackLayout, { detectStall: true }));
      this.rivalInputs.push(createInputFrame());
      this.rivalPrevPositions.push(new Vector3());
      this.rivalPrevOrientations.push(new Quaternion());
    }
    this.session = track === null ? null : new RaceSession(rally ? 1 : this.setup.laps);
    this.standings =
      track === null ? null : new Standings(racerIds(rivalCount), track.totalLength);
    this.times = rivalCount === 0 || track === null ? null : new LapTimes(rivalCount + 1);
    this.grid = [...this.rivals.map((_, i) => i + 1), 0];
    this.control = track === null ? null : new RaceControl(rivalCount + 1, track.totalLength);
    if (options.safety === true && track !== null && this.pitLane !== null) this.safety = new SafetyCar(rivalCount + 1, track, this.pitLane);
    this.lineUp(this.grid);
    for (let i = 0; i < rivalCount; i++) this.escorts.push({ cap: Infinity, offset: Number.NaN });
    this.chase = new ChaseCamera(this.field);
    this.fixedCamera = this.chase.camera.clone();
    this.showCamera = this.chase.camera.clone();
    this.spawnAtStart();

    const soaked = stage.rain > 0 ? { strength: stage.rain, sky: this.sprayTint(1.3), road: this.sprayTint(0.16) } : null;
    if (rally) {
      const { road, loose } = gravelTones(palette.themeName);
      this.mud = createMud(road, loose, this.rainfall > 0);
    }
    this.craft = createCraft(rng.fork(), palette, this.style, soaked, this.car, this.mud);
    this.liveries.push(palette.craftHull);
    if (rally && this.night) {
      this.lightPod = createLightPod(this.style);
      this.craft.group.add(this.lightPod);
    }
    this.scene.add(this.craft.group);
    for (let i = 0; i < this.rivals.length; i++) {
      const team = teamOf(i, palette.craftHull);
      const colors = { ...palette, craftHull: new Color(team.base), craftSolid: team.solid };
      const craft = createCraft(rng.fork(), colors, rivalStyle(i, this.style), soaked, {
        number: carNumber(this.lineup[i] ?? i, this.car.number),
        design: 'Plain',
        team,
      });
      this.liveries.push(colors.craftHull);
      this.rivalCrafts.push(craft);
      this.scene.add(craft.group);
    }
    if (this.safety !== null) {
      this.safetyModel = createSafetyCar(palette, soaked);
      this.scene.add(this.safetyModel.craft.group);
    }
    if (options.rays === true) this.rays = this.createRays(trackMesh);
    this.reflections = new CarReflections([this.craft, ...this.rivalCrafts].map((c) => c.group), this.rays);
    for (let i = 0; i <= this.rivals.length; i++) {
      const smoke = new CarSmoke();
      this.smokes.push(smoke);
      this.scene.add(smoke.points);
    }

    // 没造的对手车也照样取数:少取几次,后面抽到的就是另一种天气,和天空对不上。
    if (options.alone === true) for (let i = this.rivals.length; i < RACE_FORMAT.rivalCount; i++) rng.fork();
    this.ghost = this.track === null ? null : new Ghost(this.field, this.track, rng.fork(), palette, spec);
    if (this.ghost !== null) {
      this.scene.add(this.ghost.craft.group);
    }

    // 背光面不再靠半球光去补,改由 IBL 提供 —— 环境反射来自真实的大气散射,
    // 明暗过渡和天空是一致的,而不是人为塞一个补光。
    /*
     * **赛道状态的随机数必须排在最后取。**
     *
     * 它跟着太阳仰角走(低角度的太阳晒不热路面),所以逻辑上属于
     * `Atmosphere` 之后;但只要 `rng.fork()` 插在赛道生成之前,同一个 seed
     * 就会生成出**另一条赛道** —— 精选赛道的目标时间、玩家存的最佳圈全部
     * 作废。所以取数排在这里,车辆和路面材质回过头来补。
     */
    this.baseWeather = createWeather(rng.fork(), this.atmosphere.sunElevation);
    // 赛段要么全干要么在下雨,不抽「只是潮湿」。
    if (rally) this.baseWeather = { ...this.baseWeather, damp: this.rainfall > 0 ? RALLY_WET.damp : 0 };
    this.weather = { ...this.baseWeather };
    this.cars.push(this.vehicle, ...this.rivals);
    this.dressForWeather();
    if (this.pitLane !== null && track !== null) this.crew = new PitCrew(track, this.pitLane, this.rivals.length);
    this.crafts.push(this.craft, ...this.rivalCrafts);
    for (const craft of this.crafts) {
      craft.setNight(this.night || this.rainfall > 0);
      if (!this.night) continue;
      markInside(craft.interior);
      markInside(craft.liner);
    }
    this.crafts.forEach((craft, i) => this.detail.addCar(craft.group, i === 0));
    this.safetyModel?.craft.setNight(this.night || this.rainfall > 0);
    if (this.safetyModel !== null) this.detail.addCar(this.safetyModel.craft.group, false);
    this.detail.addStill(this.scene);
    this.controls.push(this.input, ...this.rivalInputs);
    const [r, g, b] = palette.terrainSurface.base;
    const brew = (): CarEffects => new CarEffects(
      [this.style, ...this.rivals.map((_, i) => rivalStyle(i, this.style))],
      // 扬在空中的是最细最干的那层土,比地面亮。
      this.course?.gravel === true ? dirtTint(palette.themeName) : [r * 0.8 + 0.16, g * 0.8 + 0.14, b * 0.8 + 0.11],
      this.weather.damp,
      this.atmosphere.sunDirection,
      this.rainfall > 0 ? RAIN.spray : 1,
      this.rainfall,
      this.course?.gravel === true ? gravelTones(palette.themeName) : null,
    );
    this.effects = brew();
    this.scene.add(this.effects.group);
    this.effects.ownSmoke = this.car.build.smoke;
    setBeamColour(this.car.build.lamps);
    const history = options.rewind === true ? Math.round(REWIND.seconds / FIXED_DT) + REWIND.particleEvery + 1 : 0;
    this.debris = new CarDebris(this.field, history);
    this.scene.add(this.debris.group);
    const tires = this.scene.getObjectByName('tire-walls');
    if (tires instanceof InstancedMesh && this.course !== null) this.tires = new LooseTires(tires, this.course, history > 0);
    this.woods = this.course?.obstacles ?? null;
    if (this.woods !== null) this.fallenTrees = new FallenTrees(this.scene, this.woods);
    const rails = this.scene.getObjectByName('steel-barrier');
    if (rails !== undefined && this.course !== null) this.bentRails = new BentRails(rails, this.course);
    this.rewind = history > 0 ? this.createRewind(history) : null;
    this.replay = options.replay === true && this.track !== null ? new RaceReplay(this.cars, this.controls) : null;
    this.brewReplay = brew;
    if (this.rainfall > 0) {
      this.rain = new Rain(this.rainfall, this.field, this.sprayTint(1));
      this.scene.add(this.rain.group);
    }
    this.startLamps = findStartLamps(trackMesh);
    this.postLights = MarshalLights.find(trackMesh);
    if (trackMesh !== null) {
      applyTrackDamp(trackMesh, this.weather.damp);
      this.paintRoadWet(trackMesh);
      this.rays?.setWet(this.rainfall > 0 ? RAIN.filmWet : this.weather.damp);
      if (this.shift !== null) this.showDamp(this.shift);
    }

    this.present(1);
  }

  /** 雨、水花、玻璃上的水珠都是阴天那片灰白:跟着雾走。 */
  private sprayTint(share: number): Color {
    return new Color(RAIN.fogColor).multiplyScalar(share);
  }

  /** 画面上的钟(秒),倒带时跟着往回走。 */
  get seconds(): number {
    return this.sceneTime;
  }

  /** 现在雨有多大,0 不下。 */
  get raining(): number {
    return this.shift === null ? this.rainfall : this.rainfall * rainShare(this.shift, this.raceSeconds);
  }

  /** 发车之后多少秒。冲线之后钟停了,雨也就保持那样。 */
  private get raceSeconds(): number {
    // 变天是正赛里的事;练习和排位照开场时的天气跑。
    if (this.timed) return 0;
    return Math.min(this.replayTime ?? Infinity, this.session?.elapsed ?? 0);
  }

  private changeWeather(): void {
    if (this.shift === null) return;
    dampened(this.baseWeather, dampAt(this.shift, this.raceSeconds), this.weather);
    roadWetness(this.roadWet, this.weather.damp, this.shift, this.raceSeconds);
  }

  /**
   * 挑胎按哪里的湿度算。雨停以后赛线先干,车都在赛线上跑:按线外的湿度算,会劝人在一条
   * 干了的线上多跑一分钟雨胎。
   */
  private get tyreDamp(): number {
    return this.shift?.kind === 'stop' ? this.roadWet.lineDamp : this.weather.damp;
  }

  /** 路面、水膜、水雾、雾气照着现在的湿度换。 */
  private showDamp(shift: WeatherShift): void {
    const { damp } = this.weather;
    this.shownDamp = damp;
    if (this.trackMesh !== null) {
      applyTrackDamp(this.trackMesh, Math.max(damp, 1e-4));
      this.paintRoadWet(this.trackMesh);
    }
    const share = damp / shift.peak;
    this.rays?.setWet(RAIN.filmWet * share);
    this.sprayBase = 1 + (RAIN.spray - 1) * share;
    this.effects?.setWet(damp, this.sprayBase);
    const { fog } = this.scene;
    if (fog instanceof FogExp2 && !this.night) fog.density = RAIN.fogDensity * (WEATHER_SHIFT.clearer + (1 - WEATHER_SHIFT.clearer) * share);
  }

  private presentRain(seconds: number): void {
    if (this.rain === null) return;
    this.cockpit?.wetMirrors(this.raining, seconds);
    const moving = this.replayCamera === null && this.photoCamera === null && (this.preset === 'chase' || this.preset === COCKPIT_PRESET);
    const { shift } = this;
    if (shift === null) {
      this.rain.update(seconds, this.camera, moving ? this.vehicle.velocity : STILL);
      this.rain.group.visible = this.preset !== MAP_PRESET;
      for (const craft of this.crafts) craft.windscreen?.update(seconds, this.airflow);
      return;
    }
    const now = this.raceSeconds;
    // 倒带时湿度也得跟着回去。
    this.changeWeather();
    const share = rainShare(shift, now);
    this.rain.update(seconds, this.camera, moving ? this.vehicle.velocity : STILL, share, (this.rainfall * this.weather.damp) / shift.peak);
    this.rain.group.visible = this.preset !== MAP_PRESET && share > 0;
    // 按这一趟开头的雨决定动不动,雨刮才不会停在半道上。
    const wiping = rainShare(shift, now - (seconds % WIPERS.period)) > WEATHER_SHIFT.wiperFrom;
    for (const craft of this.crafts) craft.windscreen?.update(seconds, this.airflow, share, wiping);
    if (Math.abs(this.weather.damp - this.shownDamp) > 0.004) this.showDamp(shift);
  }

  /**
   * 路面乘数:干的比赛直接跳过(乘数恒为 1)。湿路上每个仿真步按车的位置算一次,
   * 写进车里;玩家车的水雾也跟着积水加浓。
   */
  private gripRoad(): void {
    if (this.weather.damp <= 0 || this.track === null) return;
    const layout = this.track;
    roadWetness(this.roadWet, this.weather.damp, this.shift, this.raceSeconds);
    const field = wetRoadField(layout);
    let playerGrip = 1;
    for (const car of this.cars) {
      const g = roadGripScale(field, layout, car.arc, car.lateral, car.groundSpeed, this.roadWet);
      car.setRoadGrip(g);
      if (car === this.vehicle) playerGrip = g;
    }
    // 积水打滑时 `1 - 乘数` 正好是 `aquaLoss` × 打滑比例,除回去就是 0..1。
    const splash = Math.max(0, 1 - playerGrip) / WET_ROAD.aquaLoss;
    this.effects?.setWet(this.weather.damp, this.sprayBase * (1 + WET_ROAD.puddleSpray * splash));
  }

  /** 把当前湿度和积水画到路面上(着色器里读的是这一组数)。 */
  private paintRoadWet(mesh: Group): void {
    if (this.track === null) return;
    roadWetness(this.roadWet, this.weather.damp, this.shift, this.raceSeconds);
    applyRoadWet(mesh, this.roadWet, wetRoadField(this.track));
  }

  /** 记下所有对手车上一帧的位姿,给渲染插值用。 */
  private saveRivalPrevious(): void {
    for (let i = 0; i < this.rivals.length; i++) {
      const rival = this.rivals[i];
      if (rival === undefined) {
        continue;
      }
      this.rivalPrevPositions[i]?.copy(rival.position);
      this.rivalPrevOrientations[i]?.copy(rival.orientation);
    }
  }

  /** 定发车顺序。 */
  private lineUp(grid: readonly number[]): void {
    this.grid = grid;
    this.formation = this.track === null || this.kind === 'rally' ? null : new FormationLap(this.track, grid.map((_, i) => grid.indexOf(i)));
  }

  /** 计时的一节:练习、排位、计时赛。 */
  get timed(): boolean {
    return this.format !== 'race';
  }

  /** 选定这一场的赛制,从头一节开始。 */
  startEvent(event: RaceEvent): void {
    if (this.track === null || this.kind === 'rally') return;
    this.event = event;
    this.lineUp([...this.rivals.map((_, i) => i + 1), 0]);
    this.format = firstSession(event);
    this.spawnAtStart();
  }

  /** 后面还有哪一节,没有是 null。 */
  get upcoming(): SessionKind | null {
    return this.event === 'weekend' ? nextSession(this.format) : null;
  }

  /** 进下一节。排位的成绩定发车格;`formation`:正赛从暖胎圈开始。 */
  nextSession(formation = false): void {
    const next = this.upcoming;
    if (next === null) return;
    if (this.format === 'qualifying' && this.times !== null) this.lineUp([...this.times.order]);
    this.format = next;
    this.spawnAtStart(next === 'race' && formation);
  }

  /** 杆位上的对手是几号,玩家自己是 −1。 */
  get poleRival(): number {
    return (this.grid[0] ?? 0) - 1;
  }

  /** 新手教学,别的时候是 null。 */
  school: School | null = null;
  private readonly lessonFacts = { arc: 0, lateral: 0, speed: 0, grip: 1, onTrack: true, inPit: false, servicing: false };

  private teach(dt: number): void {
    if (this.school === null) return;
    const { vehicle, lessonFacts: facts } = this;
    facts.arc = vehicle.arc;
    facts.lateral = vehicle.lateral;
    facts.speed = vehicle.groundSpeed;
    facts.grip = vehicle.gripScale;
    facts.onTrack = vehicle.onTrack;
    facts.inPit = vehicle.inPit;
    facts.servicing = this.pit.phase === 'servicing';
    this.school.update(facts, dt);
  }

  /** 计时的一节过线:记成绩,跑满圈数就收。 */
  private lapDone(race: Race): void {
    if (race.lastLapClean) this.times?.set(0, race.lastLapTime);
    if (this.format === 'trial' || this.format === 'school') {
      // 每一圈都是同样的车:新胎、轻油。撞坏的不修,要重来。
      this.vehicle.condition.tireWear = 0;
      this.vehicle.fuel.reset(this.startFuel);
    }
    const { times, session } = this;
    if (session === null || race.laps < session.totalLaps) return;
    const order = times?.order ?? [0];
    session.close(order.map((i) => (i === 0 ? 'player' : `rival${i - 1}`)), order.map((i) => times?.best[i] ?? 0));
  }

  /** 起步油量按赛程加余量算,不是灌满一箱(见 `fuel.ts`)。平地没有赛道可量。 */
  private get startFuel(): number {
    if (this.track === null) return FUEL.startLitres;
    const laps = this.format === 'race' ? (this.kind === 'rally' ? 1 : this.setup.laps) : TIMED.fuelLaps[this.format];
    return raceFuelLitres(laps, this.track.totalLength);
  }

  /** 把载具放到起跑线,车头朝赛道前进方向。平地场景就是原点朝 +Z。 */
  spawnAtStart(formation = false, warmed = false): void {
    const { timed, track } = this;
    if (track !== null && this.course !== null && this.kind === 'rally') {
      const wear = wearStage(track.totalLength, this.vehicle.arc > track.totalLength * STAGE_LOOK.wearPassShare);
      this.vehicle.ruts ??= new StageRuts(stageLine(this.course), track.spacing);
      this.vehicle.ruts.setWear(wear);
    }
    const rollFrom = timed && track !== null ? rollingArc(track.totalLength, 0, this.rivals.length + 1) : null;
    this.endShow();
    for (const smoke of this.smokes) smoke.clear();
    this.debris?.clear();
    this.tires?.clear();
    // 钟不清零,清成负的才能让每一棵都站起来。
    this.woods?.standUp(-1);
    this.bentRails?.clear();
    this.lastDamage.length = 0;
    this.effects?.clear();
    this.rewind?.clear();
    this.replay?.clear();
    if (this.format !== 'school') this.school = null;
    else if (track !== null) (this.school ??= new School(track)).reset();
    this.race?.reset(rollFrom);
    this.control?.reset(timed);
    this.safety?.reset();
    this.safetyPrev = 0;
    this.formation?.begin();
    this.recorder.clear();
    this.trace.clear();
    this.ghost?.restartLap(warmed);
    // 过线才一起出发,在那之前别停在线上挡着。构造途中第一次摆车时幽灵还没造出来。
    if (this.ghost) this.ghost.hidden = timed;
    // 倒计时里对手不跑车手逻辑,不清的话上一场的油门会一直喷尾焰、响引擎。
    for (const input of this.rivalInputs) Object.assign(input, createInputFrame());
    if (this.track === null || this.track.samples[0] === undefined) {
      // 平地场景:没有赛道也就没有发车格,原点起步。
      this.vehicle.reset();
      this.settle();
      return;
    }

    {
      /*
       * 发车格。对手从杆位往后排,最快的在最前;玩家排最后。玩家在杆位的话
       * 一脚油门就没人了,整场只看得见空赛道。两两一排交错开,不是一字纵队。
       */
      const track = this.track;
      const placeAt = (vehicle: Vehicle, car: number): void => {
        const pose = timed ? rollingPose(track, rollingArc(track.totalLength, car, this.rivals.length + 1)) : gridPose(track, this.grid.indexOf(car));
        vehicle.reset(pose.x, pose.z, pose.yaw);
      };

      placeAt(this.vehicle, 0);
      for (let i = 0; i < this.rivals.length; i++) {
        const rival = this.rivals[i];
        if (rival !== undefined) {
          placeAt(rival, i + 1);
          this.rivalPilots[i]?.launch(rival);
        }
      }
    }

    // 一局重开才换新车:出界回收调的是 vehicle.reset(),那个不清车况
    // ——把车扶回赛道是回收,不是修车(见 condition.ts 的类注释)。
    this.vehicle.condition.reset();
    // 暖胎圈演完的车是暖胎发车;没有暖胎圈就微凉起步(见 `tyreHeat.ts`)。
    this.vehicle.tyres.startRace(warmed || timed);
    const { startFuel } = this;
    this.vehicle.fuel.reset(startFuel);
    this.pit.reset();
    this.crew?.reset();
    this.tyreChoice = null;
    this.duels.reset();
    for (const rival of this.rivals) {
      rival.condition.reset();
      rival.tyres.startRace(warmed || timed);
      rival.fuel.reset(startFuel);
    }
    for (const recovery of this.rivalRecoveries) {
      recovery.reset();
    }
    this.standings?.reset([this.vehicle.arc, ...this.rivals.map((r) => r.arc)]);
    if (this.standings !== null) this.times?.reset(this.standings.rows, this.track.totalLength);
    this.session?.begin({ skipCountdown: this.skipCountdown, formation: formation && !timed, open: timed, laps: timed ? timedLaps(this.format) : this.kind === 'rally' ? 1 : this.setup.laps });
    // 排在 `begin()` 后面:湿度按发车后的秒数算,钟还没归零的话读到的是上一场的雨。
    this.dressForWeather();
    this.settle();
    this.placeSafetyBody();
  }

  /** 车是瞬移过去的:插值的上一帧和两个镜头都跟着过去,不然第一帧还画在原地。 */
  private settle(): void {
    this.prevPosition.copy(this.vehicle.position);
    this.prevOrientation.copy(this.vehicle.orientation);
    this.saveRivalPrevious();
    this.chase.snapTo(this.vehicle);
    this.cockpitCamera.snapTo(this.vehicle);
  }

  /** 按发车时的天气换胎。构造途中第一次摆车时天气还没造出来,由构造函数补调。 */
  private dressForWeather(): void {
    if (this.cars.length === 0) return;
    this.changeWeather();
    for (const car of this.cars) {
      car.setWeather(this.weather, this.tyreDamp);
      car.setRoadGrip(1);
      car.fitTyre(suitedTyre(this.tyreDamp));
    }
  }

  /** 正在跑暖胎圈。 */
  get forming(): boolean {
    return this.session?.phase === 'formation';
  }

  /** 暖胎圈结束(跑完了或者跳过):所有车摆回发车格,车况还原,开始倒计时。 */
  endFormation(): void {
    if (!this.forming) return;
    this.spawnAtStart(false, true);
  }

  /**
   * 把玩家直接摆到维修道上:`box` = 车位里,`entry` = 入口前的赛车线上。
   *
   * **这是一条验收路径,不是玩法。** 维修道在起跑线前 210 米到线后 150 米
   * 之间,而截图机位全部跟着车走、车又起步在起跑线上 —— 想看它长什么样,
   * 得先在无头里开一整圈过去。上一版维修区的观感始终没验过,原因就是这个
   * (HANDOFF 第五十八节「还没做的」)。
   *
   * 两个位置分工不同:`box` 拍近景(车位、隔离墙、维修道外墙),`entry` 是
   * 给人试玩用的 —— 从那里往前开一遍就把入口、限速、停车、出口全走完了。
   *
   * 不清车况、不重开一局:它是"把车挪过去",不是 `spawnAtStart()`。
   */
  spawnAtPit(where: 'box' | 'entry'): void {
    const lane = this.pitLane;
    const track = this.track;
    if (lane === null || track === null) {
      return;
    }
    const { samples, spacing } = track;
    const centre = pitBoxCentre(lane);
    // 入口前留 60 米,够把车速降到限速以下再切进引道。
    const entryRow = ((lane.entryRow - Math.round(60 / spacing)) % samples.length +
      samples.length) % samples.length;
    this.rewind?.clear();
    this.replay?.clear();
    const row = where === 'box' ? Math.floor(centre.arc / spacing) % samples.length : entryRow;
    const lateral = where === 'box' ? centre.lateral : 0;
    const sample = samples[row];
    if (sample === undefined) {
      return;
    }
    /*
     * **`Course.sample()` 的 `lateral` 正方向是 `(-tangentZ, tangentX)`,
     * 和上面发车格用的 `(tangentZ, -tangentX)` 正好相反**(HANDOFF 第五十八节
     * 量过这一条)。发车格左右对称,用错也看不出来;维修道只在正的一侧,
     * 用错就是把车摆到赛道另一边的山坡上。
     */
    this.vehicle.reset(
      sample.x - sample.tangentZ * lateral,
      sample.z + sample.tangentX * lateral,
      Math.atan2(sample.tangentX, sample.tangentZ),
    );
    this.settle();
    this.present(1);
  }

  /**
   * 赛前扫格 / 赛后拍前三名的车。演的时候比赛整个停住:只有时间在走,旗子、观众照样动。
   */
  playShow(kind: ShowKind, onStage?: readonly string[]): void {
    if (this.track === null) return;
    this.endShow();
    this.show = kind;
    this.showTime = 0;
    if (kind === 'finish') this.parkTopThree(this.track, onStage ?? this.session?.results.map(({ id }) => id) ?? []);
    this.cockpit?.show(false);
    this.chase.snapTo(this.vehicle);
    this.present(1);
  }

  /** 收场。扫格演完落回玩家的机位;赛后那一段只有重开一局才收。 */
  endShow(): void {
    if (this.show === null) return;
    this.show = null;
    for (const craft of this.crafts) {
      craft.group.visible = true;
      seatDriver(craft.interior, true);
    }
    if (this.ghost !== null) this.ghost.hidden = false;
    this.chase.snapTo(this.vehicle);
    this.cockpit?.show(this.preset === COCKPIT_PRESET);
    if (this.preset === COCKPIT_PRESET) this.cockpitCamera.snapTo(this.vehicle);
  }

  get showing(): ShowKind | null {
    return this.show;
  }

  /** 扫格的镜头正对着第几格,−1 = 没对着谁。 */
  get filming(): number {
    if (this.show !== 'grid') return -1;
    const pole = this.poleCar.position;
    return filming(this.showTime, this.grid.map((i) => {
      const { position } = this.cars[i] as Vehicle;
      return Math.hypot(position.x - pole.x, position.z - pole.z);
    }), this.grid.indexOf(0));
  }

  get filmed(): number {
    return this.grid[this.filming] ?? -1;
  }

  private get poleCar(): Vehicle {
    return this.cars[this.grid[0] ?? 0] ?? this.vehicle;
  }

  get showSeconds(): number {
    return this.showTime;
  }

  /** 前三名的车并排停在起跑线前,其余的收起来。比赛已经结束,直接挪真车:撞瘪的照样瘪着。 */
  private parkTopThree(track: TrackLayout, order: readonly string[]): void {
    const { samples, spacing } = track;
    const s = samples[Math.round(FINISH_SHOW.ahead / spacing) % samples.length];
    if (s === undefined) return;
    const { position } = this.stageAnchor;
    this.field.sample(s.x, s.z, groundHit);
    position.set(s.x, groundHit.height, s.z);
    this.stageAnchor.yaw = Math.atan2(-s.tangentX, -s.tangentZ);
    const sin = Math.sin(this.stageAnchor.yaw);
    const cos = Math.cos(this.stageAnchor.yaw);
    // 没进前三的车停回发车格,在镜头背后:光藏起来的话,车底的阴影和灯光还留在原地。
    this.cars.forEach((car, i) => {
      const pose = gridPose(track, i);
      car.reset(pose.x, pose.z, pose.yaw);
      (this.crafts[i] as Craft).group.visible = false;
    });
    if (this.ghost !== null) this.ghost.hidden = true;
    FINISH_SHOW.cars.forEach(([ahead, right, turn], place) => {
      const id = order[place] ?? (place === 0 ? 'player' : `rival${place - 1}`);
      const index = id === 'player' ? 0 : Number(id.slice(5)) + 1;
      const car = this.cars[index];
      const craft = this.crafts[index];
      if (car === undefined || craft === undefined) return;
      craft.group.visible = true;
      seatDriver(craft.interior, false);
      car.reset(position.x + sin * ahead - cos * right, position.z + cos * ahead + sin * right, this.stageAnchor.yaw + turn);
    });
    this.prevPosition.copy(this.vehicle.position);
    this.prevOrientation.copy(this.vehicle.orientation);
    this.saveRivalPrevious();
    for (const smoke of this.smokes) smoke.clear();
    this.effects?.clear();
  }

  private presentShow(alpha: number): void {
    const t = this.showTime + (alpha - 1) * FIXED_DT;
    if (this.show === 'finish') {
      filmFinish(t, this.stageAnchor, this.showCamera);
      return;
    }
    const pole = this.poleCar;
    const last = (this.cars[this.grid[this.grid.length - 1] ?? 0] ?? this.vehicle).position;
    const length = Math.hypot(pole.position.x - last.x, pole.position.z - last.z);
    this.chase.present(1);
    filmGrid(t, { pole, length, player: this.vehicle, goal: this.chase.camera }, this.showCamera);
  }

  get camera(): PerspectiveCamera {
    if (this.photoCamera !== null) return this.photoCamera;
    if (this.replayCamera !== null) return this.replayCamera;
    if (this.show !== null) return this.showCamera;
    if (this.preset === 'chase') return this.chase.camera;
    return this.preset === COCKPIT_PRESET ? this.cockpitCamera.camera : this.fixedCamera;
  }

  /**
   * 车头方向和太阳方位角的夹角余弦:**1 = 正对太阳(逆光),-1 = 太阳在背后**。
   *
   * 逆光的强弱只有截图能看,而截图要先知道往哪开才拍得到 —— 这个值让
   * 「跑到逆光路段」变成可搜索的量,不用靠猜帧数。跟随机位大致朝着车头,
   * 所以它同时也是相机的逆光程度。
   */
  get sunAhead(): number {
    const sun = this.atmosphere.sunDirection;
    const horizontal = Math.hypot(sun.x, sun.z);
    if (horizontal < 1e-6) {
      return 0;
    }
    const yaw = this.vehicle.yaw;
    return (Math.sin(yaw) * sun.x + Math.cos(yaw) * sun.z) / horizontal;
  }

  update(input: InputFrame, dt: number): void {
    if (this.rewind?.active === true) {
      this.rewind.step();
      return;
    }
    this.sceneTime += dt;
    if (this.woods !== null) this.woods.clock = this.sceneTime;
    if (this.show !== null) {
      this.showTime += dt;
      if (this.show === 'grid' && this.showTime >= GRID_SHOW.cuts[2]) this.endShow();
      return;
    }
    this.airflow += Math.max(0, this.vehicle.groundSpeed - RAIN.creepFrom) * RAIN.creep * dt;
    this.prevPosition.copy(this.vehicle.position);
    this.prevOrientation.copy(this.vehicle.orientation);
    this.saveRivalPrevious();

    /*
     * 发车倒计时期间,玩家的圈计时、输入录制、幽灵回放**都不走**(HANDOFF
     * 第七十二节)。和 `RaceSession.elapsed` 同一条口径:第一圈从发车那一步
     * 开始算。原来三样都在倒计时里照走 —— 第一圈白白多出 3 秒,各圈加起来
     * 对不上总用时;幽灵比玩家早 3 秒出发,玩家还被锁着就看它开走了。
     *
     * 取的是**这一步开始时**的阶段:倒计时在这一步归零的话,输入这一步仍然是
     * 锁着的(`inputLocked` 也是在这之前读的),`elapsed` 这一步也不加,三者
     * 从下一步一起开始。
     */
    const countingDown = this.session?.phase === 'countdown';
    // 暖胎圈车照开,但和倒计时一样什么都不记。
    const warming = this.forming;
    const wasOut = this.race?.outLap === true;
    const untimed = countingDown || warming || wasOut;
    setStartLamps(
      this.startLamps,
      countingDown ? startLampsLit(this.session?.countdown ?? 0, RACE_FORMAT.countdownSeconds) : 0,
    );

    /*
     * 发车倒计时中、以及冲线之后,输入被锁住。抢跑不判罚——压根动不了,
     * 这比事后罚时直观。锁住的是**写进物理的那份**,不是外面传进来的
     * `input`,免得把调用方的帧改脏。
     */
    /*
     * 进站作业期间同样锁输入,而且**多踩一脚刹车**:车已经停下了(进站的
     * 前提就是速度低于 `PIT.entrySpeed`),但赛道有侧倾和坡度,不踩住会慢慢
     * 溜出维修区。用现成的刹车力矩按住,比另开一条"冻结刚体"的路子干净。
     */
    const servicing = this.updatePit(dt);
    const locked = this.session?.inputLocked === true || servicing;
    this.input.throttle = locked ? 0 : input.throttle;
    /*
     * 往前走的时候 S 是刹车,停下来才是倒车 —— 和真车、和别的赛车游戏一样。原来 S
     * 一直是倒挡力矩,高速时只相当于轻轻拖一下,而真正的刹车藏在空格上。
     *
     * 在录制之前换算,幽灵重放的就是换算后的那份。对手直接写 `airBrake`,不走这里。
     */
    const braking = input.reverse > 0 && this.forwardSpeed() > VEHICLE.reverseBelow;
    this.input.reverse = locked || braking ? 0 : input.reverse;
    this.input.steer = locked ? 0 : input.steer;
    this.input.airBrake = servicing
      ? 1
      : locked
        ? 0
        : Math.max(input.airBrake, braking ? input.reverse : 0);

    if (this.race !== null && !untimed) {
      // 就地把 this.input 量化成回放精度 —— 物理这一帧吃到的和录下来的必须是
      // 同一串数字,否则幽灵会慢慢和玩家原本跑的线漂开(见 InputRecorder 类注释)。
      this.recorder.record(this.input);
      this.trace.record(this.vehicle);
    }

    /*
     * 倒计时期间物理整个不推进,所有车钉在发车位上。只锁输入不够:起跑线有纵坡和
     * 横坡,松着刹车 3 秒能溜出 0.2~1.3 米;踩满刹车也不行,轮胎模型在零速附近没有
     * 静摩擦,还会顺着横坡往下蹭。钉住还有一个好处:发车时的状态就是 `reset()`
     * 的状态,和幽灵的起点一致。
     */
    if (!countingDown) {
      this.giveOrders(warming);
      // 玩家在车位里作业,别人照开:以前这里一起锁上,全场对手在直道上收手撞墙。
      this.stepVehicles(dt, this.session?.inputLocked === true);
    }

    // 名次:所有车的弧长都读回来之后算一次。用弧长而不是检查点,理由见
    // standings.ts 的类注释。
    if (this.standings !== null) {
      this.standings.setArc(0, this.vehicle.arc);
      for (let i = 0; i < this.rivals.length; i++) {
        this.standings.setArc(i + 1, this.rivals[i]?.arc ?? 0);
      }
      this.standings.update();
    }

    // 对手出界也要被拉回来。送回它**当前**的弧长而不是某个检查点:AI 不刷
    // 成绩,原地扶起来就行,送回检查点反而是平白惩罚。
    // 发车倒计时期间所有车都静止,那是合法的,别让卡住检测把它们全传送一遍。
    if (this.session?.inputLocked !== true) {
      for (let i = 0; i < this.rivals.length; i++) {
        const rival = this.rivals[i];
        // 在格子里停好、排队等前车,都不是卡住。
        if ((this.rivalPilots[i]?.escort?.cap ?? Infinity) < RACING_AI.minTargetSpeed) continue;
        if (this.crew?.busy(i) === true) continue;
        this.rivalRecoveries[i]?.update(rival as Vehicle, dt, rival?.arc ?? 0, rivalOpponents);
      }
    }

    // 赛制在名次算完之后推进:完赛判定读的是 Standings.laps(每辆车都有,
    // 而 Race 只伺候玩家),见 raceSession.ts 的类注释。
    this.session?.update(dt, this.standings);
    if (this.shift !== null) {
      this.changeWeather();
      for (const car of this.cars) car.setWeather(this.weather, this.tyreDamp);
    }
    this.gripRoad();
    this.runSafetyCar(dt);
    const guide = this.rivalPilots[0];
    if (this.track !== null && guide !== undefined) {
      this.duels.update(dt, this.vehicle, this.rivals, this.track.totalLength, guide.insideAhead(this.vehicle, RACECRAFT.insideCorner), this.input.airBrake > 0.3);
    }
    if (this.control !== null && this.standings !== null && this.session !== null) {
      this.control.update(dt, this.cars, this.standings, this.session, this.vehicle.inPit);
    }
    this.postLights?.update(this.sceneTime, this.lightAt);

    if (this.timed && this.times !== null && this.standings !== null && this.session !== null && this.track !== null) {
      this.times.update(this.standings.rows, this.track.totalLength, this.session.elapsed);
    }

    this.teach(dt);

    const lapsBefore = this.race?.laps ?? 0;
    if (warming) this.race?.rescue(this.vehicle, dt);
    else if (!countingDown) this.race?.update(this.vehicle, dt);

    if (wasOut && this.race?.outLap === false && this.ghost !== null) {
      this.ghost.hidden = false;
      this.ghost.restartLap();
    }
    if (this.race !== null && this.race.laps > lapsBefore) {
      if (this.timed) this.lapDone(this.race);
      if (this.race.isNewBestLap) {
        const seed = this.race.getSeed();
        if (seed !== null) {
          /*
           * Race.update() 内部(trackCheckpoints)已经为新纪录写过一次不带
           * 幽灵数据的记录。Race 不认识 LapTrace——层次上不该让它认识——
           * 所以这里带着轨迹再写一次覆盖它。多写一次的代价可以接受,
           * 新纪录本来就不常发生。
           */
          const lap = this.trace.toArray();
          saveRecord(seed, {
            bestLapTime: this.race.bestLapTime,
            bestSectorTimes: [...this.race.bestSectorTimes],
            ghostTrace: encodeBytes(lap),
          }, this.race.pace);
          this.ghost?.loadTrace(lap);
        }
      }
      this.recorder.clear();
      this.trace.clear();
      this.ghost?.restartLap();
    }

    if (!untimed) {
      this.ghost?.update(dt);
    }
    this.chase.update(this.vehicle, dt);
    this.cockpitCamera.update(this.vehicle, dt);
    this.updateSmoke(dt);
    this.updateDebris(dt);
    if (!countingDown) this.effects?.update(dt, this.cars, this.controls);
    if (warming && this.standings !== null && this.formation?.update(dt, this.cars, this.standings) === true) {
      this.endFormation();
      return;
    }
    const standing = countingDown || warming;
    if (this.rewind !== null && !standing) {
      this.ghostCursor = this.ghost?.cursor ?? 0;
      this.recordedLength = this.recorder.length;
      this.rewind.record();
    }
    if (!standing && this.session !== null) this.replay?.record(this.session.elapsed, this.session.phase === 'finished', dt);
  }

  /** 安全车或暖胎圈期间,告诉每个对手最多开多快。 */
  private giveOrders(warming: boolean): void {
    const caps = warming ? this.formation?.caps : this.safety?.active === true ? this.safety.caps : null;
    for (let i = 0; i < this.rivalPilots.length; i++) {
      const pilot = this.rivalPilots[i] as RacingPilot;
      if (caps === null || caps === undefined) {
        pilot.escort = null;
        continue;
      }
      const escort = this.escorts[i] as { cap: number; offset: number };
      escort.cap = caps[i + 1] ?? Infinity;
      escort.offset = warming ? (this.formation?.offsets[i + 1] ?? Number.NaN) : Number.NaN;
      pilot.escort = escort;
    }
  }

  private runSafetyCar(dt: number): void {
    const { safety, session, standings, control } = this;
    if (control !== null) control.notice = this.notice();
    if (this.timed || safety === null || session === null || standings === null || session.phase === 'formation' || session.phase === 'countdown') return;
    this.safetyPrev = safety.gone;
    safety.update(dt, this.cars, standings, session);
    for (const car of this.cars) car.fuel.saving = safety.active;
    if (control !== null) {
      control.neutral = safety.active;
      control.notice = this.notice();
    }
    // 第一次出动、或者玩家进了维修道才造碰撞体:用不上它的比赛,物理世界和没有这台车时一样。
    if (safety.gone === 0 && this.safetyBody === null && !this.vehicle.inPit) return;
    const jump = this.safetyBody === null || Math.abs(safety.gone - this.safetyPrev) > 2;
    this.safetyBody ??= this.physics.createEscort();
    this.moveSafetyBody(this.safetyBody, safety.gone, jump);
  }

  /** 重开、倒带之后安全车的里程是跳回去的:碰撞体瞬移,不然下一步从原地扫过整条路。 */
  private placeSafetyBody(): void {
    if (this.safety !== null && this.safetyBody !== null) this.moveSafetyBody(this.safetyBody, this.safety.gone, true);
  }

  private moveSafetyBody(body: RigidBody, gone: number, jump: boolean): void {
    const yaw = this.poseSafetyCar(gone);
    this.physics.moveEscort(body, safetyPosition.x, safetyPosition.y, safetyPosition.z, yaw, jump);
  }

  private notice(): Flag {
    if (this.forming) return (this.formation?.toGrid ?? Infinity) < FORMATION.hintFrom ? 'grid' : 'formation';
    const { safety } = this;
    if (safety === null) return 'none';
    if (safety.punished > 0) return 'penalty';
    if (safety.giveBack > 0) return 'giveBack';
    if (safety.takeBack) return 'takeBack';
    if (safety.green > 0) return 'green';
    if (safety.phase === 'thisLap') return 'inThisLap';
    if (safety.phase === 'restart') return 'restart';
    return safety.active ? 'safety' : 'none';
  }

  /** 安全车开到第 `gone` 米时在哪儿:写进 `safetyPosition`、`safetyTurn`,返回朝向。 */
  private poseSafetyCar(gone: number): number {
    const { safety, track } = this;
    if (safety === null || track === null) return 0;
    const at = (back: number, out: Vector3): void => {
      const { samples, spacing, totalLength } = track;
      const arc = (((safety.arcAt(gone + back) % totalLength) + totalLength) % totalLength) / spacing;
      const i = Math.floor(arc);
      const a = samples[i % samples.length];
      const b = samples[(i + 1) % samples.length];
      if (a === undefined || b === undefined) return;
      const t = arc - i;
      const lateral = safety.lateralAt(gone + back);
      const x = a.x + (b.x - a.x) * t - (a.tangentZ + (b.tangentZ - a.tangentZ) * t) * lateral;
      const z = a.z + (b.z - a.z) * t + (a.tangentX + (b.tangentX - a.tangentX) * t) * lateral;
      this.field.sample(x, z, groundHit);
      out.set(x, groundHit.height, z);
    };
    at(CAR.wheelBase / 2, safetyFront);
    at(-CAR.wheelBase / 2, safetyRear);
    safetyAhead.subVectors(safetyFront, safetyRear).normalize();
    safetyPosition.addVectors(safetyFront, safetyRear).multiplyScalar(0.5);
    this.field.sample(safetyPosition.x, safetyPosition.z, groundHit);
    safetyUp.set(groundHit.normalX, groundHit.normalY, groundHit.normalZ);
    safetySide.crossVectors(safetyUp, safetyAhead).normalize();
    safetyUp.crossVectors(safetyAhead, safetySide);
    safetyTurn.setFromRotationMatrix(safetyBasis.makeBasis(safetySide, safetyUp, safetyAhead));
    safetyPosition.addScaledVector(safetyUp, SAFETY_RIDE);
    return Math.atan2(safetyAhead.x, safetyAhead.z);
  }

  private presentSafetyCar(alpha: number): void {
    const { safety, safetyModel } = this;
    if (safety === null || safetyModel === null) return;
    const now = safety.gone;
    // 停回车位时里程归零,别从终点倒着插值回去。
    const gone = Math.abs(now - this.safetyPrev) > 2 ? now : this.safetyPrev + (now - this.safetyPrev) * alpha;
    const yaw = this.poseSafetyCar(gone + 4);
    const steer = Math.atan(Math.sin(yaw - this.poseSafetyCar(gone)) * (CAR.wheelBase / 4));
    const { craft } = safetyModel;
    craft.group.position.copy(safetyPosition);
    craft.group.quaternion.copy(safetyTurn);
    for (let i = 0; i < 4; i++) craft.setWheel(i, SAFETY_RIDE, i < 2 ? steer : 0, gone / CAR.wheelRadius);
    craft.setBraking(false);
    safetyModel.setLights(safety.flashing, this.sceneTime);
    setCarGround(this.crafts.length, craft.group.position, craft.group.quaternion, SAFETY_RIDE);
  }

  /** 按下倒带键。返回有没有开始倒(刚发车、已经完赛、正在倒的时候都不会)。 */
  pressRewind(): boolean {
    if (this.rewind === null || this.session?.phase === 'finished' || this.session?.phase === 'countdown' || this.forming) return false;
    this.duels.reset();
    return this.rewind.press();
  }

  releaseRewind(): void {
    this.rewind?.release();
  }

  get rewinding(): boolean {
    return this.rewind?.active === true;
  }

  /** 已经倒回去多少秒、现在一步倒几格。 */
  get rewindSeconds(): number {
    return this.rewind?.seconds ?? 0;
  }

  /** 给解说听的:赛线多湿、跑没跑出干线、玩家身边在演哪一出。 */
  get wetness(): number {
    return this.tyreDamp;
  }

  get dryLine(): boolean {
    const { lineDamp, offDamp } = this.roadWet;
    return this.shift?.kind === 'stop' && lineDamp < RACE_CALL.dryLineBelow && offDamp - lineDamp > RACE_CALL.dryLineApart;
  }

  get duel(): Duel | null {
    return this.duels.duel;
  }

  /** 领头那一行在这一圈里跑到了哪儿,0..1。 */
  get lapFraction(): number {
    const row = this.standings?.rows[0];
    return row === undefined || this.track === null ? 0 : row.distance / this.track.totalLength - row.laps;
  }

  /** 夜里、且玩家所在的这一段没有立灯。解说听它。 */
  get unlit(): boolean {
    if (!this.night || this.course === null) return false;
    return lampShare(this.course, Math.floor(this.lapFraction * this.course.layout.samples.length)) === 0;
  }

  get rewindSpeed(): number {
    return this.rewind?.speed ?? 0;
  }

  private createRewind(history: number): Rewind {
    const vehicle = ['physics', 'body', 'hull', 'field', 'chassisSpec'];
    const camera = ['camera', 'field', 'lookYaw', 'lookPitch'];
    const fine = new StateTape(history);
    fine.pick(this, [
      'tyreChoice', 'sceneTime', 'airflow', 'safetyPrev', 'ghostCursor', 'recordedLength', 'input', 'rivalInputs',
      'prevPosition', 'prevOrientation', 'rivalPrevPositions', 'rivalPrevOrientations',
    ]);
    for (const car of this.cars) fine.add(car, vehicle);
    for (const pilot of this.rivalPilots) fine.add(pilot, ['layout', 'line', 'temper', 'escort']);
    for (const recovery of this.rivalRecoveries) fine.add(recovery, ['layout']);
    // 最佳圈是跑出来、存了盘的,倒带不收回。
    if (this.race !== null) fine.add(this.race, ['layout', 'bestLapTime', 'bestSectorTimes', 'seed', 'rewound']);
    if (this.session !== null) fine.add(this.session);
    if (this.standings !== null) fine.add(this.standings);
    if (this.control !== null) fine.add(this.control);
    if (this.safety !== null) fine.add(this.safety, ['pace', 'out', 'back']);
    if (this.crew !== null) fine.add(this.crew, ['layout', 'lane']);
    fine.add(this.pit).add(this.chase, camera).add(this.cockpitCamera, camera);
    this.ghost?.recordOn(fine);

    const coarse = new StateTape(Math.ceil(history / REWIND.particleEvery) + 1);
    const { effects, debris, smokes } = this;
    if (effects !== null) {
      fine.add(effects, ['group', 'smoke', 'flames', 'sparks', 'stones', 'drops', 'clods', 'marks', 'haze', 'styles', 'dust', 'slurry']);
      fine.add(effects.marks, ['mesh', 'position', 'ink', 'at', 'inkAt', 'drawn', 'shape', 'faces']);
      for (const field of [effects.smoke, effects.flames, effects.sparks]) coarse.add(field, ['points', 'attributes']);
      if (effects.stones !== null) coarse.add(effects.stones, ['points', 'attributes', 'stone']);
      if (effects.drops !== null) coarse.add(effects.drops, ['points', 'attributes', 'stone']);
      if (effects.clods !== null) coarse.add(effects.clods, ['mesh']);
    }
    for (const smoke of smokes) coarse.add(smoke, ['points']);
    if (debris !== null) coarse.add(debris, ['group', 'chunks', 'pieces', 'out', 'chips', 'inner', 'field']);

    return new Rewind({
      fine,
      coarse,
      recorded: (step) => {
        debris?.record(step);
        this.tires?.record(step);
        this.bentRails?.record(step);
      },
      loaded: (step) => {
        this.standings?.restack();
        effects?.refresh();
        for (const smoke of smokes) smoke.refresh();
        debris?.load(step);
        debris?.refresh();
        this.tires?.load(step);
        this.woods?.standUp(this.sceneTime);
        this.bentRails?.load(step);
      },
      resumed: (step) => {
        debris?.cut(step);
        for (const car of this.cars) car.resume();
        this.placeSafetyBody();
        // 钟倒回去了,路也得跟着:下一步里对手决定进不进站先读湿度,之后才轮到重算天气。
        this.changeWeather();
        this.recorder.truncate(this.recordedLength);
        this.trace.truncate(this.recordedLength);
        this.ghost?.resumeAt(this.ghostCursor);
        if (this.race !== null) this.race.rewound = true;
        // 不对齐的话,下一步会把「损伤变回来」当成刚挨了一下。
        this.cars.forEach((car, i) => (this.lastDamage[i] = { ...car.condition.zones }));
      },
    });
  }

  /** 这一帧画面上哪几处有热浪。`present()` 之后调。 */
  heatHaze(): readonly Vector4[] {
    this.effects?.locateHaze(this.camera, this.crafts, this.cars);
    return this.effects?.haze ?? [];
  }

  /** 玩家沿车头方向的车速(m/s),倒着走是负的。 */
  private forwardSpeed(): number {
    const v = this.vehicle.velocity;
    return v.x * Math.sin(this.vehicle.yaw) + v.z * Math.cos(this.vehicle.yaw);
  }

  /** 这条赛段跑完了几成。冲线之后弧长从头算,别让泥一下子没了。 */
  private stageDone(): number {
    if (this.track === null) return 0;
    if ((this.race?.laps ?? 0) > 0) return 1;
    const done = this.vehicle.arc / this.track.totalLength;
    // 发车位在起点线后面一点,弧长还在上一圈的末尾。
    return done > 0.98 ? 0 : done;
  }

  /** 撞坏的样子带进第一人称:后视镜掉没掉,车顶压下来多少。 */
  private batterCockpit(): void {
    const { zones, spots } = this.vehicle.condition;
    this.cockpit?.showSideMirrors(this.craft.mirrorFirm('mirrorLeft'), this.craft.mirrorFirm('mirrorRight'));
    this.cockpit?.crushRoof(zones.roof, spots.roof < 0 ? -1 : 1);
    this.cockpitCamera.crouch(zones.roof);
  }

  /** 精细座舱是异步加载的,到了再装。返回新加的子树,后处理要把它标成会动的。 */
  installCockpit(model: CockpitModel): Object3D {
    const rally = this.style === RALLY;
    const shape = rally ? new BodyShape(RALLY) : null;
    const cabin = shape === null ? null : createRallyCabin(shape, createNavigator(shape));
    this.cockpit = new Cockpit(model, [this.craft.interior], this.craft.liner, this.liveries[0] as Color, this.track?.samples ?? [], this.craft.mirrorGlass, cabinShift(this.style), cabin, rally);
    this.cockpitCamera.sitAt(cabinShift(this.style));
    this.craft.group.add(this.cockpit.group);
    if (this.night) markInside(this.cockpit.group);
    this.cockpit.show(this.preset === COCKPIT_PRESET);
    this.batterCockpit();
    return this.cockpit.group;
  }

  /** 场景里的东西由 `main.ts` 遍历着收;倒影的渲染目标不挂在场景上。 */
  dispose(): void {
    this.bentRails?.clear();
    this.reflections.dispose();
    this.tv?.dispose();
    // 不看录像时它不挂在场景上,遍历收不到。
    this.replayEffects?.effects.group.traverse((node) => {
      const { geometry, material } = node as Partial<Mesh>;
      geometry?.dispose();
      for (const one of [material ?? []].flat()) one.dispose();
    });
  }

  /** 第一人称时重画后视镜;别的机位什么也不做。 */
  renderMirrors(renderer: WebGLRenderer): void {
    this.cockpit?.renderMirrors(renderer, this.scene, this.craft.group);
  }

  /** 鼠标环视,两个玩家机位共用一份角度。 */
  setLookAngles(yaw: number, pitch: number, dt: number): void {
    this.chase.setLookAngles(yaw, pitch, dt);
    this.cockpitCamera.setLookAngles(yaw, pitch, dt);
  }

  /** 重拍车身倒影。`whole` 给测试用:一次拍齐,画面才和帧数无关。 */
  renderReflections(renderer: WebGLRenderer, whole: boolean): void {
    this.reflections.update(renderer, this.scene, this.craft.group.position, whole);
    this.tv ??= new TrackTv(this.scene);
    const first = this.standings?.order.find((row) => row.id !== 'player');
    const star = first === undefined ? this.craft : (this.rivalCrafts[(this.standings?.rows.indexOf(first) ?? 1) - 1] ?? this.craft);
    this.tv.update(renderer, this.scene, this.camera, star.group, this.rays, whole);
  }

  get rayTracing(): boolean | null {
    return this.rays === null ? null : this.rays.on;
  }

  setRayTracing(on: boolean): void {
    if (this.rays !== null) this.rays.on = on;
  }

  private createRays(trackMesh: Group | null): RayMirror {
    const roads: Mesh[] = [];
    let walls: BufferGeometry | null = null;
    trackMesh?.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      if (child.userData['roadSurface'] === true) roads.push(child);
      if (child.name === 'guardrail') walls = child.userData['rayWalls'] as BufferGeometry;
    });
    const cars = [this.craft, ...this.rivalCrafts].map((craft, i) => ({
      style: i === 0 ? this.style : rivalStyle(i - 1, this.style),
      color: this.liveries[i] as Color,
      group: craft.group,
      parts: craft.parts,
    }));
    return new RayMirror(cars, walls, roads);
  }

  private presentRays(): void {
    if (this.rays === null || !this.rays.on) return;
    // 一帧弯一辆。关着的时候攒着,打开再补。
    for (const i of this.dented) {
      const { zones, spots } = (this.cars[i] as Vehicle).condition;
      this.rays.bend(i, zones, spots);
      this.dented.delete(i);
      break;
    }
    this.rays.clearLoose();
    for (const [part, root] of (this.replayCamera === null ? this.debris?.near(this.craft.group.position) : null) ?? []) {
      if (!this.rays.addLoose(part, root.position, root.quaternion)) break;
    }
    for (let i = 0; i < this.crafts.length; i++) {
      const craft = this.crafts[i];
      if (craft === undefined) continue;
      const { position, quaternion } = craft.group;
      this.rays.place(i, position, quaternion, craft.tailGlow * (this.night ? RAYS.nightLamps : 1), this.night ? craft.headlight * RAYS.nightLamps : 1);
    }
  }

  private presentCockpit(): void {
    if (this.cockpit === null) return;
    this.cockpit.steer(wheelAngle(this.vehicle.steerAngle));
    const r = this.cockpitReadings;
    const { gearbox, position } = this.vehicle;
    const row = this.standings?.rowOf('player') ?? null;
    r.speed = this.vehicle.groundSpeed;
    r.toGo = (1 - this.stageDone()) * (this.track?.totalLength ?? 0);
    r.rpm = gearbox.rpm;
    r.gear = this.input.reverse > 0 && this.forwardSpeed() < VEHICLE.reverseBelow ? -1 : gearbox.gear;
    r.fuel = this.vehicle.fuel.fraction;
    r.laps = this.session?.totalLaps ?? 0;
    r.lap = Math.min(r.laps, (row?.laps ?? 0) + 1);
    r.position = row?.position ?? 1;
    r.racers = this.rivals.length + 1;
    r.lapTime = this.race?.lapTime ?? 0;
    r.trackTemp = this.weather.trackTempC;
    r.x = position.x;
    r.z = position.z;
    this.cockpit.screens.update(r);
  }

  /** 开关地上的行车线。第一次打开才建网格:测试和截图用不到,不白花那份时间。 */
  showDrivingLine(on: boolean): void {
    this.lineShown = on;
    // 赛段上没有走线可看:靠路书。
    if (on && this.drivingLine === null && this.course !== null && !this.course.gravel) {
      this.drivingLine = new DrivingLine(this.course);
      this.scene.add(this.drivingLine.mesh);
    }
    // 暂停里切换时没有下一次 `present()`。
    this.presentLine();
  }

  private presentLine(): void {
    if (this.drivingLine === null) return;
    this.drivingLine.update(this.vehicle.arc, this.vehicle.groundSpeed, this.vehicle.gripScale);
    this.drivingLine.mesh.visible = this.lineShown && !this.vehicle.inPit;
  }

  /** 真正送进物理的那份输入(S 已经换算成刹车或倒车)。仪表画的是它。 */
  get drivenInput(): Readonly<InputFrame> {
    return this.input;
  }

  /** 对手这一步的输入,和 `rivals` 同序。引擎声要读油门。 */
  get rivalControls(): readonly Readonly<InputFrame>[] {
    return this.rivalInputs;
  }

  /** 撞击溅出来的碎片。看的是损伤涨了多少:墙、别的车、任何一侧都走这一条。 */
  private updateDebris(dt: number): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i] as Vehicle;
      const { zones, spots } = car.condition;
      let before = this.lastDamage[i];
      if (before === undefined) this.lastDamage[i] = before = { front: 0, rear: 0, left: 0, right: 0 };
      for (const zone of ZONES) {
        const grown = zones[zone] - before[zone];
        before[zone] = zones[zone];
        if (grown < 0.015) continue;
        const lengthwise = zone === 'front' || zone === 'rear';
        const sign = zone === 'front' || zone === 'left' ? 1 : -1;
        const x = lengthwise ? spots[zone] * 0.6 : sign * 0.85;
        const z = lengthwise ? sign * CAR.bodyLength * 0.46 : spots[zone] * 0.6;
        this.debris?.burst(car, x, z, 4 + 45 * grown, this.liveries[i] as Color, lengthwise ? 0.25 : 0.12);
      }
    }
    this.debris?.update(dt);
    this.tires?.update(this.cars, dt);
    this.bentRails?.update(this.cars);
  }

  private updateSmoke(dt: number): void {
    for (let i = 0; i < this.smokes.length; i++) {
      const car = i === 0 ? this.vehicle : this.rivals[i - 1];
      if (car === undefined) continue;
      this.smokes[i]?.update(dt, car.condition.zones, car.position, car.orientation, car.velocity);
    }
  }

  private stepVehicles(dt: number, locked: boolean): void {
    /*
     * 所有车先 applyForces(),物理世界只 step() 一次,再所有车 readState() ——
     * 这正是 vehicle.ts 拆分 update() 时预留的模式(见那边的类注释),
     * 现在真的用上了第二辆车。玩家和对手共享同一个 this.physics,
     * 车间碰撞在 `Physics.step()` 里算(`carContact.ts`),不用在这里额外处理。
     */
    // 尾流要在所有车都还没施力之前算好——它读的是上一帧读回来的位置,
    // 和「所有车先 applyForces 再统一 step」那条模式一致。
    if (this.rivals.length > 0) {
      allCars.length = 0;
      allCars.push(this.vehicle, ...this.rivals);
      applyDraft(allCars);
    }

    this.vehicle.applyForces(this.input, dt);
    /*
     * 每辆对手都要看到**场上所有其他车**(玩家 + 其他对手),否则对手之间
     * 会互相追尾。`rivalOpponents` 是复用的数组,每帧重填不新建。
     */
    if (this.rivals.length > 0) {
      rivalOpponents.length = 0;
      rivalOpponents.push(this.vehicle, ...this.rivals);
    }
    for (let i = 0; i < this.rivals.length; i++) {
      const rival = this.rivals[i];
      const pilot = this.rivalPilots[i];
      const input = this.rivalInputs[i];
      if (rival === undefined || pilot === undefined || input === undefined) {
        continue;
      }
      // RacingPilot 自己会跳过 `other === vehicle`,不用在这里剔除自己。
      pilot.drive(rival, input, rivalOpponents);
      if (this.crew !== null && this.session !== null && !this.forming) {
        const laps = this.standings?.rows[i + 1]?.laps ?? 0;
        const racing = !this.timed && this.session.phase === 'running' && pilot.escort === null;
        this.crew.drive(i, rival, input, rivalOpponents, dt, laps, this.session.totalLaps, this.tyreDamp, racing, this.safety);
      }
      if (locked) {
        // 冲线之后对手也收手。
        input.throttle = 0;
        input.reverse = 0;
        input.steer = 0;
        input.airBrake = 0;
      }
      rival.applyForces(input, dt);
    }
    this.physics.step();
    this.vehicle.readState(dt);
    for (const rival of this.rivals) {
      rival.readState(dt);
    }
    // 空场地没有赛道可回收,翻了就地扶正。
    const { vehicle } = this;
    if (this.track === null && vehicle.restTime >= ROLLOVER.rightAfter) vehicle.reset(vehicle.position.x, vehicle.position.z, vehicle.heading);
  }

  /**
   * 会动的那些子树:玩家、对手、幽灵、安全车。
   *
   * 给逐物体运动模糊的速度缓冲用(`Postprocess.markMoving()`)。
   */
  get movingGroups(): readonly Object3D[] {
    const groups: Object3D[] = [this.craft.group];
    for (const craft of this.rivalCrafts) {
      groups.push(craft.group);
    }
    if (this.ghost !== null) {
      groups.push(this.ghost.craft.group);
    }
    if (this.safetyModel !== null) groups.push(this.safetyModel.craft.group);
    return groups;
  }

  /** 轮子正压过多深的水坑。给声音用。 */
  get splash(): number {
    return this.effects?.splash ?? 0;
  }

  /** 飘在空中、一闪而过的:烟、火花、雨。 */
  get airborne(): readonly Object3D[] {
    const { rain } = this;
    const all: Object3D[] = [this.effects, this.replayCamera === null ? null : (this.replayEffects?.effects ?? null)].flatMap((effects) =>
      effects === null ? [] : [effects.smoke.points, effects.flames.points, effects.sparks.points, ...(effects.stones === null ? [] : [effects.stones.points]), ...(effects.drops === null ? [] : [effects.drops.points])],
    );
    if (rain !== null) all.push(rain.group);
    return all;
  }

  /** 给 HUD 的进站状态。窄接口,HUD 不该知道状态机长什么样。每帧读,所以就地改写同一个对象。 */
  get pitStatus(): PitStatus {
    const lane = this.pitLane;
    const out = this.pitShown;
    out.phase = this.pit.phase;
    out.remaining = this.pit.remaining;
    out.inside = lane !== null && insidePitBox(lane, this.vehicle.arc, this.vehicle.lateral);
    // 「在不在维修道上」直接读物理查出来的那一位,不再自己判一遍 ——
    // 楔形段的边界是按段内参数插值的,重算一次必然差一点,HUD 就会在
    // 引道上闪。
    out.inLane = this.vehicle.inPit;
    out.tyre = this.vehicle.tyre;
    out.nextTyre = this.nextTyre;
    out.offerTyre = this.nearPit && (this.vehicle.inPit || this.tyreChoice !== null || (!this.lastLap && this.nextTyre !== this.vehicle.tyre));
    out.limited = this.vehicle.inPit && this.vehicle.groundSpeed > PIT.speedLimit;
    return out;
  }

  get nextTyre(): TyreKind {
    return this.tyreChoice ?? suitedTyre(this.tyreDamp);
  }

  /** 最后一圈不劝人进站:换了胎也没有路可跑了。 */
  private get lastLap(): boolean {
    return this.session !== null && (this.standings?.rowOf('player')?.laps ?? 0) >= this.session.totalLaps - 1;
  }

  private get nearPit(): boolean {
    const lane = this.pitLane;
    if (lane === null) return false;
    const toEntry = (lane.entryRow * lane.spacing - this.vehicle.arc + lane.trackLength) % lane.trackLength;
    return this.vehicle.inPit || toEntry <= PIT_AI.choiceMetres;
  }

  /** 换下一套胎的种类。只在维修道里和快到入口时有效;作业开始后不能改。 */
  toggleTyreChoice(): void {
    if (this.rewinding || !this.nearPit || this.pit.phase === 'servicing') return;
    this.tyreChoice = this.nextTyre === 'dry' ? 'wet' : 'dry';
  }

  /** 进站开始作业那一刻的报价。 */
  private readonly quote = (): PitService =>
    serviceFor(
      this.vehicle,
      this.standings?.rowOf('player')?.laps ?? 0,
      this.session?.totalLaps ?? this.setup.laps,
      this.track?.totalLength ?? 0,
      this.nextTyre,
    );

  /**
   * 推进玩家的进站状态。返回**这一帧是否在作业中**(要锁输入 + 踩住刹车)。
   *
   * 作业做完的那一刻才真的加油/换胎/修车 —— 不是一进站就瞬间恢复。时间代价
   * 和收益必须绑在一起,否则「进站」就变成一个没有取舍的免费按钮。
   */
  private updatePit(dt: number): boolean {
    const lane = this.pitLane;
    if (lane === null || this.track === null) {
      return false;
    }
    const inside = insidePitBox(lane, this.vehicle.arc, this.vehicle.lateral);
    const busy = this.pit.update(dt, inside, this.vehicle.groundSpeed, this.quote);

    if (!busy && this.pit.phase === 'released' && this.pit.service !== null) {
      applyService(this.vehicle, this.pit.service);
      this.pit.service = null;
      this.tyreChoice = null;
    }
    return busy;
  }

  private pressPlants(): void {
    const { position, quaternion } = this.craft.group;
    nose.set(0, 0, 1).applyQuaternion(quaternion);
    SCENE_MOTION.press.value.set(position.x, position.z, nose.x, nose.z);
  }

  /** 八辆车各自挡住车底的天光。 */
  private presentGrounding(): void {
    this.pressPlants();
    setCarGlow(this.car.build.glow, this.sceneTime, this.night ? EXTRAS.glowNight : 1);
    for (let i = 0; i < this.crafts.length; i++) {
      const craft = this.crafts[i] as Craft;
      const car = i === 0 ? this.vehicle : this.rivals[i - 1];
      if (car === undefined) continue;
      let ride = 0;
      for (const wheel of car.wheelViews) ride += wheel.length / car.wheelViews.length;
      setCarGround(i, craft.group.position, craft.group.quaternion, ride);
    }
  }

  /** 八辆车的大灯照到路上。 */
  private presentBeams(): void {
    if (!this.night && this.rainfall <= 0) return;
    // 车头撞烂了,灯架也掉了。
    if (this.lightPod !== null) this.lightPod.visible = this.vehicle.condition.zones.front < PART_BREAK.bumper.at;
    for (let i = 0; i < this.crafts.length; i++) {
      const craft = this.crafts[i] as Craft;
      setBeam(i, craft.group.position, craft.group.quaternion, craft.headlight, this.lightPod?.visible === true ? 1 : 0);
    }
    if (this.night) findBeamBlocks(this.crafts.length);
  }

  private showDamage(craft: Craft, car: Vehicle, slice = this.dentSlice): Denting {
    const dent = craft.setDamage(car.condition.zones, car.condition.spots, slice);
    if (dent === 'done') this.dented.add(this.cars.indexOf(car));
    // 倒带时零件的来去由磁带管。
    if (!this.rewinding) for (const part of craft.fallen) this.debris?.drop(part, car);
    craft.fallen.length = 0;
    return dent;
  }

  present(fraction: number): void {
    const alpha = this.rewind?.active === true ? this.rewind.show(fraction) : fraction;
    // 粒子录得稀,离最近那一格差几步就用速度推几步。
    const drift = alpha + (this.rewind?.particleLag ?? 0) / FIXED_DT;
    this.presentLine();
    shownPosition.lerpVectors(this.prevPosition, this.vehicle.position, alpha);
    shownOrientation.copy(this.prevOrientation).slerp(this.vehicle.orientation, alpha);

    this.craft.group.position.copy(shownPosition);
    this.craft.group.quaternion.copy(shownOrientation);
    // 一帧只重算一辆车的钣金,其余的等它算完:连环撞时不会卡成一大顿。
    const dent = this.showDamage(this.craft, this.vehicle);
    if (dent === 'done') this.batterCockpit();
    let busy = dent !== 'idle';
    for (const smoke of this.smokes) smoke.present(drift, FIXED_DT);
    this.effects?.present(drift, FIXED_DT, this.vehicle.velocity);
    // 跟着里程走,不累加:倒带、重开、回放看到的泥都对得上。
    if (this.mud !== null && this.track !== null) this.mud.wheels.value = lerp(MUD.atStart, 1, Math.min(1, this.stageDone() / MUD.wheelsAt));
    if (this.mud !== null && this.track !== null) this.mud.level.value = lerp(MUD.atStart, 1, Math.min(1, this.stageDone() / (this.rainfall > 0 ? MUD.fullAtWet : MUD.fullAt)));
    this.craft.setBrakeGlow(brakeGlow(this.vehicle));
    this.craft.setBraking(this.vehicle.braking);
    const wheels = this.vehicle.wheelViews;
    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      if (wheel === undefined) {
        continue;
      }
      this.craft.setWheel(
        i,
        wheel.length,
        wheel.steered ? this.vehicle.steerAngle : 0,
        rollAt(wheel, alpha),
      );
    }

    for (let i = 0; i < this.rivals.length; i++) {
      const rival = this.rivals[i];
      const craft = this.rivalCrafts[i];
      const input = this.rivalInputs[i];
      const prevPos = this.rivalPrevPositions[i];
      const prevRot = this.rivalPrevOrientations[i];
      if (
        rival === undefined ||
        craft === undefined ||
        input === undefined ||
        prevPos === undefined ||
        prevRot === undefined
      ) {
        continue;
      }
      rivalShownPosition.lerpVectors(prevPos, rival.position, alpha);
      rivalShownOrientation.copy(prevRot).slerp(rival.orientation, alpha);
      craft.group.position.copy(rivalShownPosition);
      craft.group.quaternion.copy(rivalShownOrientation);
      if (!busy) busy = this.showDamage(craft, rival) !== 'idle';
      craft.setBrakeGlow(brakeGlow(rival));
      craft.setBraking(rival.braking);
      const wheels = rival.wheelViews;
      for (let w = 0; w < wheels.length; w++) {
        const wheel = wheels[w];
        if (wheel === undefined) {
          continue;
        }
        craft.setWheel(w, wheel.length, wheel.steered ? rival.steerAngle : 0, rollAt(wheel, alpha));
      }
    }

    this.ghost?.present(alpha);
    this.presentSafetyCar(alpha);

    // 阴影相机只罩住车周围一小块,必须跟着车走。
    this.presentBeams();
    this.presentGrounding();
    const centre = this.show === 'finish' ? this.stageAnchor.position : shownPosition;
    this.atmosphere.followShadow(centre.x, centre.y, centre.z);
    this.presentRays();

    SCENE_MOTION.time.value = this.sceneTime + alpha * FIXED_DT;
    this.fallenTrees?.present(this.sceneTime + alpha * FIXED_DT);
    SCENE_MOTION.focus.value.copy(centre);
    this.blimp?.update(SCENE_MOTION.time.value);

    if (this.show !== null) {
      this.presentShow(alpha);
    } else if (this.preset === 'chase') {
      this.chase.present(alpha);
    } else if (this.preset === COCKPIT_PRESET) {
      this.cockpitCamera.present(shownPosition, shownOrientation, alpha);
      this.presentCockpit();
    } else {
      this.updateFixedCamera(shownPosition);
    }
    this.presentRain(SCENE_MOTION.time.value);
  }

  /** 开始看录像。烟、胎印、碎片、领奖台都是比赛末尾的样子,和录像对不上,先收起来。 */
  beginReplay(camera: PerspectiveCamera): void {
    this.replayCamera = camera;
    if (this.replay !== null && this.replayEffects === null) {
      const { replay, field } = this;
      const effects = this.brewReplay();
      effects.ownSmoke = this.car.build.smoke;
      this.replayEffects = new ReplayEffects(effects, this.cars.length, (time, car, out) => replay.peek(time, car, out), (x, z, hit) => field.sample(x, z, hit));
    }
    if (this.replayEffects !== null) {
      this.replayEffects.effects.setWet(this.weather.damp, this.sprayBase);
      this.scene.add(this.replayEffects.effects.group);
    }
    this.cockpit?.show(false);
    const stage = [this.effects?.group, this.debris?.group, this.drivingLine?.mesh, this.safetyModel?.craft.group, this.ghost?.craft.group, ...this.smokes.map((smoke) => smoke.points)];
    for (const node of stage) if (node !== undefined) this.stow(node, false);
    for (const craft of this.crafts) {
      this.stow(craft.group, true);
      seatDriver(craft.interior, true);
    }
  }

  private stow(node: Object3D, visible: boolean): void {
    this.replayed.push([node, node.visible]);
    node.visible = visible;
  }

  /** 照 `replay.frames` 摆一帧。只动模型,真车和物理都不碰。`focus` 是镜头跟着的那辆。 */
  presentReplay(time: number, focus: number): void {
    const { replay } = this;
    if (replay === null) return;
    this.replayTime = time;
    let busy = false;
    for (let n = 0; n < this.crafts.length; n++) {
      // 钣金一帧只重算一辆,先轮到镜头里那辆。
      const i = (focus + n) % this.crafts.length;
      const craft = this.crafts[i] as Craft;
      const pose = replay.frames[i] as PoseFrame;
      craft.group.position.copy(pose.position);
      craft.group.quaternion.copy(pose.quaternion);
      if (!busy) busy = craft.setDamage(replay.zones[i] as DamageZones, this.cars[i]?.condition.spots, this.dentSlice) !== 'idle';
      craft.fallen.length = 0;
      craft.setBrakeGlow(pose.brake);
      craft.setBraking(pose.throttle < -0.5);
      const wheels = (this.cars[i] as Vehicle).wheelViews;
      let ride = 0;
      for (let w = 0; w < wheels.length; w++) {
        const length = pose.suspension[w] ?? 0;
        ride += length / wheels.length;
        craft.setWheel(w, length, wheels[w]?.steered === true ? pose.steer : 0, pose.roll[w] ?? 0);
      }
      setCarGround(i, craft.group.position, craft.group.quaternion, ride);
    }
    if (this.replayCamera !== null) this.replayEffects?.show(time, this.replayCamera.position);
    this.presentBeams();
    this.pressPlants();
    const centre = (replay.frames[focus] as PoseFrame).position;
    this.atmosphere.followShadow(centre.x, centre.y, centre.z);
    this.presentRays();
    SCENE_MOTION.time.value = this.sceneTime + time;
    SCENE_MOTION.focus.value.copy(centre);
    this.blimp?.update(SCENE_MOTION.time.value);
    this.presentRain(SCENE_MOTION.time.value);
  }

  /** 看完了:照真实状态重摆一遍。 */
  endReplay(): void {
    if (this.replayCamera === null) return;
    this.replayCamera = null;
    this.replayTime = null;
    if (this.replayEffects !== null) this.scene.remove(this.replayEffects.effects.group);
    for (const [node, visible] of this.replayed) node.visible = visible;
    this.replayed.length = 0;
    this.crafts.forEach((craft, i) => {
      if (this.show === 'finish') seatDriver(craft.interior, !craft.group.visible);
      // 赶在 `present()` 之前:那边会把重新掉下来的零件再往赛道上扔一次。
      const { zones, spots } = (this.cars[i] as Vehicle).condition;
      craft.setDamage(zones, spots);
      craft.fallen.length = 0;
    });
    this.cockpit?.show(this.preset === COCKPIT_PRESET && this.show === null);
    this.present(1);
  }

  /** 拍照的镜头绕着谁转:领奖的时候玩家的车可能还停在发车格上,没上台。 */
  get photoSubject(): Vector3 {
    return this.show === 'finish' ? this.stageAnchor.position : this.vehicle.position;
  }

  /** 拍照:世界停着,换一台相机看。从车外看就不能再用第一人称那套内饰。null = 还给比赛。 */
  lookThrough(camera: PerspectiveCamera | null): void {
    this.photoCamera = camera;
    // 世界停着,没算完的钣金等不到下一帧。
    if (camera !== null) this.cars.forEach((car, i) => this.showDamage(this.crafts[i] as Craft, car, Infinity));
    this.cockpit?.show(camera === null && this.preset === COCKPIT_PRESET && this.show === null);
  }

  /** 雨幕是跟着镜头走的一块:世界停着、只有镜头在动的时候也得挪。 */
  recentreRain(): void {
    this.presentRain(SCENE_MOTION.time.value);
  }

  setCameraPreset(preset: string): void {
    if (preset !== 'chase' && preset !== COCKPIT_PRESET && preset !== MAP_PRESET && FIXED_PRESETS[preset] === undefined) {
      throw new RangeError(`未知机位 "${preset}",可用:${CAMERA_PRESET_NAMES.join(', ')}`);
    }
    this.preset = preset;
    /*
     * 俯瞰调试机位在一千多米高,距离雾会把整张图盖成一片灰 —— 雾是给地面视角做
     * 大气透视的,这个机位只用来看赛道构图。原来靠走廊外的山撑住画面明暗,
     * 赛道周边压平之后(HANDOFF 第一百零四节)就只剩雾了。
     */
    if (this.scene.fog !== null) {
      this.savedFog ??= this.scene.fog;
    }
    this.scene.fog = preset === MAP_PRESET ? null : this.savedFog;
    this.cockpit?.show(preset === COCKPIT_PRESET && this.show === null);
    if (preset === 'chase') {
      this.chase.snapTo(this.vehicle);
    } else if (preset === COCKPIT_PRESET) {
      this.cockpitCamera.snapTo(this.vehicle);
    } else {
      this.updateFixedCamera(this.vehicle.position);
    }
  }

  get cameraPreset(): string {
    return this.preset;
  }

  resize(width: number, height: number): void {
    const aspect = width / Math.max(1, height);
    this.chase.setAspect(aspect);
    this.showCamera.aspect = aspect;
    this.showCamera.updateProjectionMatrix();
    this.cockpitCamera.setAspect(aspect);
    this.fixedCamera.aspect = aspect;
    this.fixedCamera.updateProjectionMatrix();
  }

  /** 把整条赛道框进画面。构图和自交这类问题只有从这个高度才看得出来。 */
  private frameWholeTrack(fallback: Vector3): void {
    const samples = this.track?.samples;
    if (samples === undefined || samples.length === 0) {
      this.fixedCamera.position.set(fallback.x, fallback.y + 400, fallback.z + 1);
      this.fixedCamera.up.set(0, 1, 0);
      this.fixedCamera.lookAt(fallback);
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const sample of samples) {
      minX = Math.min(minX, sample.x);
      maxX = Math.max(maxX, sample.x);
      minZ = Math.min(minZ, sample.z);
      maxZ = Math.max(maxZ, sample.z);
    }

    const centreX = (minX + maxX) / 2;
    const centreZ = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxZ - minZ);

    mapCentre.set(centreX, 0, centreZ);
    // 略微偏后而不是正上方:纯垂直俯视时 lookAt 的 roll 没有定义,画面会莫名歪掉。
    this.fixedCamera.position.set(centreX, span * 0.95, centreZ + span * 0.28);
    this.fixedCamera.up.set(0, 1, 0);
    this.fixedCamera.lookAt(mapCentre);
  }

  private updateFixedCamera(target: Vector3): void {
    if (this.preset === MAP_PRESET) {
      this.frameWholeTrack(target);
      return;
    }

    const config = FIXED_PRESETS[this.preset];
    if (config === undefined) {
      return;
    }
    // 固定机位跟着车走但不跟着车转:回归截图里车的朝向变化才看得出来。
    this.fixedCamera.position.set(
      target.x + config.side,
      target.y + config.up,
      target.z - config.back,
    );
    this.fixedCamera.up.set(0, 1, 0);
    this.fixedCamera.lookAt(target);
  }
}
