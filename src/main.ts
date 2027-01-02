import { FIRST_CAR, FirstLap, firstSetup } from './game/firstDrive';
import { fillStands } from './gfx/fans';
import { installGt7ToneMapping } from './gfx/gt7ToneMap';
import { thickenGrass } from './gfx/landscape';
import { dressStage } from './gfx/rallyStage';
import { growNearTrees } from './gfx/nearTrees';
import { growWoodland } from './gfx/woodland';
import { LensPass } from './gfx/lens';
import { LightShafts } from './gfx/lightShafts';
import { capTextures, forgetOnUpload } from './gfx/frugal';
import { loadPhotoPlants } from './gfx/photoPlants';
import { loadPhotoSurfaces } from './gfx/photoTextures';
import { type WeatherShift, forecastDamp, planShift, rainOf } from './game/weather';
import { CURATED_TRACKS } from './game/curatedTracks';
import { createFarHills, loadRelief } from './gfx/farHills';
import { loadSkyPhoto, skyLookOf } from './gfx/skyPhoto';
import {
  CustomToneMapping,
  type BufferGeometry,
  type Color,
  FogExp2,
  HalfFloatType,
  type Material,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  Points,
  type Scene,
  Texture,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { FIRST_LINEUP, drawLineup, useLineup } from './game/drivers';
import { decodeTrace } from './game/lapTrace';
import { decodeGhostInput, loadCockpitView, loadDrivingLine, loadRecord, saveDrivingLine, saveCockpitView, setStorageEnabled } from './game/records';
import {
  type InputFrame,
  KeyboardInput,
  MergedInput,
  ScriptedInput,
  createInputFrame,
} from './core/input';
import { FIXED_DT, Loop } from './core/loop';
import { fatalMessage } from './core/fatalMessage';
import { Captions } from './game/captions';
import { RewindOverlay } from './game/rewindOverlay';
import { loadNumber, loadSwitch, saveNumber, saveSwitch } from './core/preferences';
import { clamp, normalize01 } from './core/mathx';
import { Rng, parseSeed } from './core/rng';
import type { Steps } from './core/steps';
import { GamepadInput, shake } from './core/gamepad';
import { steerMenus } from './core/padMenu';
import { type CarChoice, carKey, DEFAULT_CAR, loadCar, parseCar } from './game/garage';
import { getRallyStage, type Sky, SKY_NAMES, skyOf } from './game/rallyStages';
import { getCuratedTrack } from './game/curatedTracks';
import { AUDIO, CAR, DAMAGE_LOOK, DETAIL, FAR_HILLS, FINISH_SHOW, HUD_TUNING, NIGHT, PERF, POST, RAIN, RALLY_WET, REFERENCE_TOP_SPEED, FOCUS, REPLAY_TUNING, REWIND, SEASON, SKY, STAGE_LOOK, TYRE_HEAT, WEATHER_SHIFT } from './game/tuning';
import { installTestApi } from './core/testApi';
import {
  readTelemetry as readVehicleTelemetry,
  setTelemetryEnabled,
} from './game/diagnostics';
import { SCENE_MOTION } from './gfx/sceneMotion';
import { ALL_STAGES, DEFAULT_STAGES, type PostStage, Postprocess } from './gfx/postprocess';
import { AudioDirector } from './audio/director';
import { findCrowdSources } from './gfx/crowdSources';
import { TouchOverlay, shouldShowTouchControls } from './game/touchOverlay';
import { type PerfLevel, PerfGovernor } from './core/perfGovernor';
import { Hud, formatLap } from './game/hud';
import { Minimap } from './game/hudMap';
import { loadAero } from './gfx/carAero';
import { gridShot } from './game/raceShow';
import { ShowCard } from './game/showCard';
import { loadFigures } from './gfx/figures';
import { loadCockpit } from './gfx/cockpit';
import { MouseLook } from './core/mouseLook';
import { CAMERA } from './game/tuning';
import { Menu } from './game/menu';
import { PhotoView } from './game/photoView';
import { ReplayView } from './game/replayView';
import { initPhysics, isPhysicsReady } from './game/physics';
import { type Stage, stageSteps } from './game/stage';
import { warmUp } from './gfx/warmUp';
import { ALL_STYLES, rivalStyle, styleOf } from './gfx/carStyles';
import { preheatCars } from './gfx/craft';
import { startStagePreview } from './gfx/stagePreview';
import { dissolve, flyIn, placement } from './start/flyIn';
import { askTour, type FilmSet, playTour, takeTour, takeUnlock, type TourId, TOURS } from './start/tour';
import { prefersReducedMotion } from './core/reducedMotion';
import { trackInfo } from './start/trackInfo';
import { PLACES } from './start/places';
import { lineupOf, PLAYER, roundOf, type Season } from './game/season';
import { DEFAULT_SETUP, loadSetup, type Setup, setupKey } from './game/setup';
import { loadKeys } from './core/keyBindings';
import { seasonResults } from './game/seasonRace';
import { isOpen, lacksCar, loadCampaign, type Task, taskFor } from './game/campaign';
import { eventById } from './game/campaignEvents';
import { settleTask } from './game/campaignRace';
import { addDriving, addRace, addTitle, loadCareer, saveCareer } from './game/career';
import { CLOUD, CloudSave } from './game/cloudSave';
import { createRegion } from './start/region';
import { registerOffline } from './core/offline';
import { type Choice, StartScreen } from './start/startScreen';
import { type CourseKind, World } from './game/world';
import { createGroundHit } from './game/groundQuery';
import { EVENTS, isSolo, type RaceEvent } from './game/raceEvent';
import { writePaceNotes } from './game/paceNotes';
import './style.css';

const DEFAULT_SEED = 1337;

const params = new URLSearchParams(window.location.search);
const testMode = params.get('test') === '1';

/*
 * 测试模式必须**显式**关掉本地成绩持久化。
 *
 * 隔离本来是「成立」的,但靠的是一条没人守的隐式链:testMode → 不建 Hud →
 * 没人调 race.setSeed() → race.seed 保持 null → loadRecord 不执行、saveRecord
 * 被 seed !== null 挡住。链上任何一环被重构掉(比如把 setSeed 挪进 world.ts ——
 * seed 本来就是世界状态而不是表现状态),截图测试就会开始互相污染,**而且不会
 * 有任何测试变红**。这个项目最贵的几个 bug 都是这个形状:测试因为错误的原因而绿。
 */
setStorageEnabled(!testMode);
if (!testMode) loadKeys();
/*
 * 地址里指明了去哪(种子、场地、测试)就直接进,不带参数的才走启动界面。
 * 调试、截图、存下来的链接都还照旧。
 */
const direct = testMode || ['seed', 'course', 'pit'].some((name) => params.has(name));
/** `?night=1`:夜赛。启动界面里是一个开关。 */
const nightParam = params.get('night') === '1';
// ?course=flat 切回 M1 那块带跳台的平地。调手感时没有赛道干扰更干净。
const courseKind: CourseKind = params.get('course') === 'flat' ? 'flat' : params.get('course') === 'rally' ? 'rally' : 'race';
/**
 * 手机和平板。显卡带不动电脑那一套:光追、叠帧、分块阴影、光柱、动态模糊和热浪都不开,分辨率也低一些。
 * 看主要的指点设备而不是「有没有触摸」:带触屏的笔记本还是电脑。网址里写明的开关仍然说了算。
 */
const handheld = !testMode && window.matchMedia('(pointer: coarse) and (hover: none)').matches;

// ?post=none 关掉整条后处理链,?post=bloom,smaa 只留其中几级。
// 和 ?course=flat 是一类东西:把一个变量单独拿掉,才能判断画面问题出在哪一层。
// bloom 阈值取错导致全屏蒙雾那次,就是靠它一级一级排掉的。
const postParam = params.get('post');
const stages: readonly PostStage[] =
  postParam === null
    ? DEFAULT_STAGES.filter((stage) => !handheld || (stage !== 'haze' && stage !== 'motion' && stage !== 'objmotion'))
    : postParam.split(',').filter((name): name is PostStage =>
        (ALL_STAGES as readonly string[]).includes(name),
      );

/**
 * `?quality=N` 把画质锁在第 N 档,不再自动调。
 *
 * 两个用处:低配机器上人可以自己钉死一档(自动调是试探式的,画面会来回变,
 * 有人更愿意一直低画质);以及**拍一张降档之后的图**来核这条路是通的 ——
 * SwiftShader 上每帧一秒多,间隔全被 `PERF.outlierMs` 当异常丢掉,自动调
 * 在无头环境里根本触发不了。
 */
/**
 * `?touch=1` 强制打开触屏控件。桌面上调试、以及无头测试都靠它 —— 无头
 * Chromium 默认 `maxTouchPoints` 是 0,不强制的话这层永远出不来。
 */
// 反射光追。测试默认不编进去:软件渲染追不动,画面基线也不该跟着变。
const raysParam = params.get('rt');
const shadowsParam = params.get('shadows');
const lensParam = params.get('lens');
const crowdParam = params.get('crowd');
const woodsParam = params.get('woods');
const shaftsParam = params.get('shafts');
const temporalParam = params.get('taa');
// 雨由种子定;`?rain=0..1` 硬改,截图用。
const rainParam = params.get('rain');
// 半路变天:平时每场抽一次;`?shift=start@20`、`stop@20`、`none` 硬改。截图模式不抽。
const shiftParam = params.get('shift');
/** 开哪台车:网址里写的 > 车库里存的。测试模式固定用默认那台。 */
const carParam: CarChoice | null = params.has('car') || params.has('paint') || params.has('number') || params.has('design') || params.has('build')
  ? parseCar(Object.fromEntries(params))
  : testMode ? DEFAULT_CAR : null;
const rewindWanted = !testMode || params.get('rewind') === '1';
const replayWanted = !testMode || params.get('replay') === '1';
/** 安全车和暖胎圈。测试模式的赛程、画面基线都是没有它们时定的。 */
const wantsSafetyCar = params.has('sc') ? params.get('sc') === '1' : !testMode;
const forceTouch = params.get('touch') === '1';

/**
 * `?pit=1` 把车摆进维修道的车位(拍近景),`?pit=entry` 摆在入口前的赛车线上
 * (从那里往前开一遍就把入口、限速、停车、出口全走完)。
 *
 * 和 `?course=flat` 一类:**它存在是因为某样东西不这么做就验不了。** 维修道
 * 在起跑线前 210 米到线后 150 米之间,而截图机位全跟着车走、车又起步在
 * 起跑线上 —— 想看维修道长什么样,得先在无头里开一整圈过去。上一版的维修区
 * 观感一直没验过,原因就是这个(HANDOFF 第五十八节)。
 */
const pitParam = params.get('pit');
const spawnAtPit = pitParam === '1' ? 'box' : pitParam === 'entry' ? 'entry' : null;

/** `?event=weekend|trial|school`:直接进比赛周末、计时赛或新手教学。 */
const eventParam: RaceEvent = [...EVENTS, 'school' as const].find((one) => one === params.get('event')) ?? 'race';

const qualityParam = params.get('quality');
const forcedQuality =
  qualityParam !== null ? Math.min(PERF.levels.length - 1, Math.max(0, Number(qualityParam) | 0)) : null;

/*
 * ?exposure=0.42&bloom=0.12 覆盖 tuning 里的两个逆光相关数值。
 *
 * 和 ?post= / ?course= 是同一类东西:把一个变量单独拎出来,才能判断画面问题
 * 出在哪一层。逆光强度已经被人类打回来三次,而每次「再收一档」原本都要
 * 重新 build 才能跟上一版对比 —— 有了这两个开关,一次构建就能拍完两档。
 *
 * **定稿的值仍然只住在 `tuning.ts` 里**,URL 参数不参与部署,也不进任何基准。
 */
const exposure = parseKnob(params.get('exposure'), SKY.exposure);
const bloomStrength = parseKnob(params.get('bloom'), POST.bloomStrength);

const mount = document.querySelector<HTMLDivElement>('#app');
if (mount === null) {
  throw new Error('缺少 #app 挂载点');
}

/*
 * 安卓上第一下点击就进全屏,把网址栏让出来。苹果的不这么做:iPad 全屏时往下一划就退出,打方向会误触;
 * iPhone 要从主屏幕打开(`index.html` 里那几行 meta)。
 */
if (handheld && !/iPhone|iPad|Macintosh/.test(navigator.userAgent)) {
  window.addEventListener('pointerup', () => {
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => undefined);
  }, { once: true });
}

/** 手柄。启动界面和比赛共用一个。 */
const pad = testMode ? null : new GamepadInput();
if (pad !== null) {
  pad.rumbleOn = loadSwitch('vibration', true);
  steerMenus(pad);
}

/** 从比赛里出来换赛场:车已经挑好了,不用再过一遍车库。 */
const SKIP_GARAGE = 'driftline:skip-garage';
/** 赛季里跑完一站出来:直接翻到积分榜那一页。 */
const OPEN_SEASON = 'driftline:open-season';
/** 跑完拉力赛段出来:翻到拉力赛那一页。 */
const OPEN_RALLY = 'driftline:open-rally';
/** 网址里带着生涯的哪一场(只有拉力赛段要:它是换一个页面进去的)。 */
const careerParam = params.get('career');
/** `?tour=intro|rally|national|international`:打开就放那一段介绍镜头。 */
const tourParam: TourId | null = (Object.keys(TOURS) as TourId[]).find((id) => id === params.get('tour')) ?? null;
let carKit: Promise<void> | null = null;
let assets: Promise<[void, void, void, void]> | null = null;

// 物理引擎的 wasm、贴图、场景,哪一步失败都直接把错误糊到屏幕上,比留一块黑屏好排查。
(direct ? openDirectly(mount) : openStartScreen(mount)).catch((error: unknown) => {
  showFatal(error);
});

/** 造好、还没开始跑的一局。 */
interface Prepared {
  readonly seed: number;
  readonly rng: Rng;
  readonly renderer: WebGLRenderer;
  readonly stage: Stage;
  readonly post: Postprocess;
  readonly world: World;
  /** 这一局是赛季里的哪一站;单场是 null。 */
  readonly season: Season | null;
  readonly event: RaceEvent;
  readonly task: Task | null;
  /** 第一次打开的那一圈。 */
  readonly first?: boolean;
}

/** 从启动界面进来时,开跑之前先把镜头飞过来。 */
type Arrival = Pick<StartScreen, 'land' | 'follow' | 'leave' | 'outline'>;

/** 没有显卡、靠处理器画的浏览器追不动光线,一开就掉到几帧;`?rt=1` 仍然可以硬开。 */
function wantsRays(renderer: WebGLRenderer): boolean {
  return raysParam !== null ? raysParam === '1' : !testMode && !handheld && !drawnBySoftware(renderer);
}

/** 两条进场路径造 `World` 时相同的那几项。 */
function worldOptions(renderer: WebGLRenderer): { rays: boolean; rewind: boolean; replay: boolean; safety: boolean; dentSlice: number; setup: Setup } {
  // 截图隔很多步才画一张,等不了钣金慢慢算。
  const setup = testMode ? DEFAULT_SETUP : loadSetup();
  return { rays: wantsRays(renderer), rewind: rewindWanted, replay: replayWanted, safety: wantsSafetyCar && setup.safetyCar, dentSlice: testMode ? Infinity : DAMAGE_LOOK.slice, setup };
}

/** 叠帧要连着画才有意义,截图是隔很多步画一张,默认不开;`?taa=1` 可以硬开。 */
function wantsTemporal(renderer: WebGLRenderer): boolean {
  return temporalParam !== null ? temporalParam === '1' : !testMode && !handheld && !drawnBySoftware(renderer);
}

/** 远近分块的阴影和大灯的影子,每帧要多画几遍场景。 */
function wantsRichShadows(renderer: WebGLRenderer): boolean {
  return shadowsParam !== null ? shadowsParam === '1' : !testMode && !handheld && !drawnBySoftware(renderer);
}

function drawnBySoftware(renderer: WebGLRenderer): boolean {
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name: unknown = gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL);
  return /swiftshader|llvmpipe|softpipe|basic render/i.test(String(name));
}

function createRenderer(container: HTMLDivElement): WebGLRenderer {
  const renderer = new WebGLRenderer({
    // 后处理链接上之后,canvas 自己的 MSAA 就是纯浪费:画面渲进 composer 的
    // render target,最后只往 canvas 上贴一个全屏 quad,而 quad 没有内部边缘可抗。
    // 抗锯齿由链末的 SMAA 负责。
    antialias: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(basePixelRatio());
  // 把高动态范围压进屏幕能显示的范围。没有它,亮部会直接切平成一片死白,
  // 那是「电脑画的」最明显的特征之一。
  // 实际做这一步的是链末的 OutputPass,它从 renderer 上读这两个设置。
  installGt7ToneMapping();
  renderer.toneMapping = CustomToneMapping;
  renderer.toneMappingExposure = exposure;
  renderer.shadowMap.enabled = true;
  // PCF soft:硬阴影边缘在低仰角太阳下像贴纸,而 VSM 在 SwiftShader 上不稳。
  // 出错信息要停下来等显卡编完才拿得到,一个程序等一次;截图测试和开发时才要。
  renderer.debug.checkShaderErrors = testMode || import.meta.env.DEV;
  // 别用 PCFSoft:three 第一次画影子时会把它换成这个,之前预编译的着色器就全白编了。
  renderer.shadowMap.type = PCFShadowMap;
  container.append(renderer.domElement);
  return renderer;
}

/**
 * 测试模式锁死 DPR,否则不同机器的 devicePixelRatio 会让截图分辨率漂移。
 * 实时模式下这个值会被动态画质调节继续乘一个倍率,见 `boot` 里的 `governor`。
 */
function basePixelRatio(): number {
  if (testMode) return 1;
  const budget = Math.sqrt(PERF.maxPixels / Math.max(1, window.innerWidth * window.innerHeight));
  return Math.min(window.devicePixelRatio, handheld ? PERF.handheldPixelRatio : PERF.maxPixelRatio, budget);
}

/** 车身套件。车库里先要用到,所以单独记着。 */
function loadCarKit(): Promise<void> {
  carKit ??= loadAero(import.meta.env.BASE_URL);
  return carKit;
}

/** 造场景要用的图和模型。换赛道不用重新下载。 */
function loadAssets(): Promise<[void, void, void, void]> {
  if (handheld) capTextures(PERF.handheldTexture);
  const base = import.meta.env.BASE_URL;
  assets ??= Promise.all([loadPhotoSurfaces(base), loadCarKit(), loadPhotoPlants(base), loadFigures(base)]);
  return assets;
}

function pickShift(natural: number): WeatherShift | null {
  if (shiftParam === null) return testMode ? null : planShift(natural, new Rng(Date.now()));
  const [kind, at] = shiftParam.split('@');
  if (kind !== 'start' && kind !== 'stop') return null;
  return { kind, at: Number(at) || 0, peak: rainOf(natural) > 0 ? natural : WEATHER_SHIFT.peak[1] };
}

/** 远处的山。只有五个正式赛场在地球上有位置。 */
async function raiseHills({ scene, track, atmosphere }: Stage, seed: number): Promise<void> {
  if (track === null || !PLACES.some((place) => place.seed === seed)) return;
  const relief = await loadRelief(seed, import.meta.env.BASE_URL);
  if (relief === null) return;
  const ground = track.samples.reduce((sum, { y }) => sum + y, 0) / track.samples.length;
  const { outline } = trackInfo(seed);
  const ridge = FAR_HILLS.ridge[CURATED_TRACKS.find((entry) => entry.seed === seed)?.theme ?? ''];
  scene.add(createFarHills(relief, atmosphere, placement(track, outline), ground, handheld, ridge === undefined ? null : { seed, ...ridge }));
}

/** 赛道、地形、天空:不需要物理引擎的那一半。 */
async function buildStage(renderer: WebGLRenderer, seed: number, rng: Rng, night: boolean, event: RaceEvent, alive: () => boolean = () => true, kind: CourseKind = courseKind): Promise<{ stage: Stage; post: Postprocess } | null> {
  const natural = kind === 'rally' ? 0 : forecastDamp(seed);
  // 计时赛从头到尾一个天气,不然成绩没法比。
  const shift = rainParam !== null || kind === 'rally' || isSolo(event) ? null : pickShift(natural);
  const rain = rainParam === null ? rainOf(shift?.peak ?? natural) : clamp(Number(rainParam) || 0, 0, 1);
  await loadAssets();
  const look = skyLookOf(seed);
  const clouds = rain > 0 && !night ? await loadSkyPhoto(import.meta.env.BASE_URL, 'overcast_soil_puresky') : null;
  const skyPhoto = night || clouds !== null ? null : await loadSkyPhoto(import.meta.env.BASE_URL, look.file);
  // 半路没人要了就丢下:还没画过,显存里什么都没有,不用收拾。
  const stage = await inTurns(stageSteps(rng, kind, night, rain, shift), alive);
  if (stage === null) return null;
  if (skyPhoto !== null) {
    stage.atmosphere.setSky(look);
    if (look.elevation !== null && stage.scene.fog instanceof FogExp2) stage.scene.fog.density *= SKY.dayFog;
  }
  stage.atmosphere.useShadows(renderer, wantsRichShadows(renderer), handheld, kind === 'rally');
  if (woodsParam === '1' || (woodsParam !== '0' && wantsRichShadows(renderer))) {
    await breathe();
    thickenGrass(stage.scene);
    await breathe();
    await growWoodland(stage.scene, import.meta.env.BASE_URL);
    await growNearTrees(stage.scene, import.meta.env.BASE_URL);
    if (kind === 'rally' && stage.course !== null) await dressStage(stage.scene, stage.course, stage.palette, import.meta.env.BASE_URL, stage.rain > 0);
  }
  if (crowdParam === '1' || (crowdParam !== '0' && wantsRichShadows(renderer))) fillStands(stage.scene, stage.course, stage.pitLane);
  await raiseHills(stage, seed);
  // 环境贴图要用渲染器把天空烘出来,所以只能等到这里。烘一次,天空是静态的。
  stage.scene.environment = stage.atmosphere.buildEnvironment(renderer, stage.palette.bounce, clouds ?? skyPhoto);
  stage.scene.environmentIntensity = stage.night ? NIGHT.environmentIntensity : clouds !== null ? RAIN.environmentIntensity : SKY.environmentIntensity;
  renderer.toneMappingExposure = exposure * (stage.night ? NIGHT.exposure : clouds !== null ? RAIN.exposure : kind === 'rally' && stage.palette.themeName === '高原岩地' ? STAGE_LOOK.forestExposure : stage.atmosphere.exposureLift);
  if (clouds !== null) stage.atmosphere.useClouds(stage.scene, clouds);
  else if (skyPhoto !== null && !stage.night) stage.atmosphere.useSkyPhoto(stage.scene, skyPhoto);

  // 相机每帧由 `render()` 传进来,这里先给一个占位的:加载预览要用同一条后处理链,而
  // 那时 World 还没造出来。
  const post = new Postprocess(renderer, stage.scene, new PerspectiveCamera(), stages, wantsTemporal(renderer));
  post.setBloomStrength(bloomStrength);
  // 拉力赛段的曝光本来就按树荫里的路面给，再托就发白。
  post.setDaylight(!stage.night && kind !== 'rally');
  if (shaftsParam !== '0' && wantsTemporal(renderer) && wantsRichShadows(renderer)) post.useShafts(new LightShafts(stage.atmosphere.sunLight, stage.night, rain));
  if (lensParam !== '0' && wantsTemporal(renderer)) post.useLens(new LensPass(stage.atmosphere.sunLight, stage.night, rain));
  if (handheld) forgetOnUpload(stage.scene);
  return { stage, post };
}

/** 造完赛道后最多再等引擎多久(毫秒),过了才画预览。 */
const PHYSICS_GRACE_MS = 250;

/** 地址里带了种子:不经过启动界面,直接进。 */
async function openDirectly(container: HTMLDivElement): Promise<void> {
  const seed = parseSeed(params.get('seed'), DEFAULT_SEED);
  /*
   * 物理引擎**先发起、后等**(B1,HANDOFF 第八十四节)。它占首屏 JS 的 79%,
   * 现在是单独的块:这里只开始下载,先造 `Stage` 把赛道画出来,真要造车时
   * 才 await。
   *
   * **`?test=1` 仍然在这里等完**:截图回路要求「场景一造好就能逐帧步进」,
   * 不需要也不应该经过预览画面。
   */
  const physicsReady = initPhysics();
  void loadAssets();
  if (testMode) await physicsReady;
  const renderer = createRenderer(container);
  const rng = new Rng(seed);
  const built = await buildStage(renderer, seed, rng, nightParam, eventParam);
  if (built === null) return;
  const { stage, post } = built;

  // 标记打在第一帧**之前**,和 `data-booted` 同一口径:不含着色器编译和
  // 第一次渲染(SwiftShader 上那一步就要一秒多,见下面 `data-booted` 的注释)。
  document.documentElement.dataset['staged'] = String(Math.round(performance.now()));
  // 引擎多半早下载好了,只是造赛道占着主线程、轮不到它收尾。先让一让,免得白画一遍预览。
  await Promise.race([physicsReady, new Promise((resolve) => setTimeout(resolve, PHYSICS_GRACE_MS))]);
  if (!isPhysicsReady()) {
    /*
     * 物理还没到:先画赛道。人类在 B1 选的就是这条 ——「先看到空赛道」好过
     * 白屏。`data-staged` 是这一刻,`scripts/loadtime.ts` 拿它当新的首屏指标。
     */
    const stopPreview = startStagePreview(renderer, post, stage, container);
    await physicsReady;
    stopPreview();
  }

  // 同一个 rng 接着往下用:Stage 已经取走了场景那几次,车壳/幽灵/天气接在后面,
  // 和拆分前一口气造完逐位相同(见 `stage.ts`)。
  const world = new World(rng, courseKind, { ...worldOptions(renderer), car: carParam ?? loadCar(), lineup: testMode ? FIRST_LINEUP : drawLineup(new Rng(Date.now())), skipCountdown: testMode, alone: isSolo(eventParam) }, stage);
  await boot(container, { seed, rng, renderer, stage, post, world, season: null, event: eventParam, task: rallyTask(seed) }, null);
}

/**
 * 启动界面:选赛场的时候在后面把那条赛道造好,确认之后云一散就是赛道,没有加载画面。
 *
 * 玩家停在明细上的那几秒就是造赛道的时间。换了主意就把手上这份扔掉重造。
 */
async function openStartScreen(container: HTMLDivElement): Promise<void> {
  registerOffline(import.meta.env.BASE_URL);
  const physicsReady = initPhysics();
  // 先把下载都发起,免得选好了才开始等网络。
  void loadAssets();
  let renderer: WebGLRenderer | null = null;
  /** 同一条赛道的白天和夜里各留一份,来回切不用重造。 */
  const made = new Map<string, Prepared>();
  let current: { readonly key: string; readonly result: Promise<Prepared | null> } | null = null;
  let leaving = false;
  let touring = false;
  let queue: Promise<unknown> = Promise.resolve();
  let timer = 0;

  const release = ({ post, stage, world }: Pick<Prepared, 'post' | 'stage'> & { readonly world?: World | undefined }): void => {
    world?.dispose();
    post.dispose();
    stage.atmosphere.dispose();
    disposeScene(stage.scene);
  };
  const prepare = async ({ seed, night, car, season, event, task, first, kind = courseKind }: BuildChoice, key: string): Promise<Prepared | null> => {
    const alive = (): boolean => current?.key === key;
    await physicsReady;
    if (!alive()) return null;
    const kept = made.get(key);
    if (kept !== undefined) return kept;
    for (const [old, prepared] of made) {
      if (prepared.seed === seed && carKey(prepared.world.car) === carKey(car) && prepared.season === season && prepared.task?.event === task?.event && isSolo(prepared.event) === isSolo(event)) continue;
      made.delete(old);
      release(prepared);
    }
    renderer ??= createRenderer(container);
    const rng = new Rng(seed);
    const filming = touring;
    // 介绍镜头里的天气要和字对得上,不抽变天:和计时赛一样从头到尾一个天气。
    const built = await buildStage(renderer, seed, rng, night, filming ? 'trial' : event, alive, kind);
    if (built === null) return null;
    const { stage, post } = built;
    let made3d: World | undefined;
    const discard = (): null => {
      release({ post, stage, world: made3d });
      return null;
    };
    await breathe();
    if (!alive()) return discard();
    // 车库里没来得及做好的车型先一步一步做完,不然全压在 `new World()` 那一下里。
    const own = styleOf(car);
    const grid = [own, ...FIRST_LINEUP.map((_, i) => rivalStyle(i, own))];
    if (kind !== 'rally' && (await inTurns(preheatCars(grid), alive)) === null) return discard();
    const options = worldOptions(renderer);
    const world = new World(rng, kind, { ...options, ...(filming ? { safety: false, rewind: false, replay: false } : {}), ...(first ? { setup: firstSetup(options.setup), safety: false } : task === null ? {} : { setup: { ...options.setup, laps: task.event.laps } }), task, car, lineup: task?.lineup ?? (season === null ? drawLineup(new Rng(Date.now())) : lineupOf(season, roundOf(season))), skipCountdown: filming, alone: isSolo(event) }, stage);
    made3d = world;
    await breathe();
    if (!alive()) return discard();
    // 着色器按「画进渲染目标」编译,和后处理链里真正用的那一套才对得上。
    const target = new WebGLRenderTarget(4, 4, { type: HalfFloatType });
    renderer.setRenderTarget(target);
    const compiled = renderer.compileAsync(stage.scene, world.camera);
    renderer.setRenderTarget(null);
    await compiled;
    renderer.setRenderTarget(target);
    const warmed = warmUp(renderer, stage.scene, world.camera, { alive, hurried: () => leaving });
    renderer.setRenderTarget(null);
    const wanted = await warmed;
    target.dispose();
    if (!wanted) return discard();
    // 最后整张画一遍,后处理那几级和阴影这时才编译,点了「Race」就不用再等。
    // 粗网格也趁这时做好。
    world.detail.begin(world.chase.camera.position);
    world.detail.end();
    await breathe();
    if (!alive()) return discard();
    world.renderReflections(renderer, false);
    await breathe();
    if (!alive()) return discard();
    post.render(world.chase.camera);
    if (!alive()) return discard();
    const prepared: Prepared = { seed, rng, renderer, stage, post, world, season, event, task, first };
    made.set(key, prepared);
    return prepared;
  };
  const begin = (choice: BuildChoice): Promise<Prepared | null> => {
    // 只跑正赛和整个周末用的是同一份,进场时才分。
    const key = `${choice.seed}${choice.night ? 'n' : ''}${isSolo(choice.event) ? 't' : ''}${choice.season === null ? '' : `s${choice.season.draw}-${roundOf(choice.season)}`}${choice.task === null ? '' : `c${choice.task.event.id}-${choice.task.leg}`}/${carKey(choice.car)}/${setupKey(loadSetup())}${choice.first ? 'first' : ''}${touring ? `tour-${choice.kind}` : ''}`;
    window.clearTimeout(timer);
    if (current?.key === key) return current.result;
    // 一次只造一份:上一份发现自己没人要了会自己收掉,再轮到这份。
    const result = queue.then(() => prepare(choice, key));
    current = { key, result };
    queue = result.catch(() => null);
    return result;
  };

  const asked = takeTour();
  const skipGarage = takeFlag(SKIP_GARAGE);
  let shown = Number.NaN;
  const screen = new StartScreen(container, {
    // 等镜头落稳(切昼夜时等天色转完)再动手:造赛道会占住主线程,按钮在那一下点了没反应。
    onRally: (seed, sky, career) => window.setTimeout(() => window.location.assign(stageUrl(seed, sky, career)), 650),
    onSelect: (choice) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => begin(choice).catch(showFatal), choice.seed === shown ? 2600 : 1000);
      shown = choice.seed;
    },
    onBack: () => window.clearTimeout(timer),
  }, { car: carParam ?? loadCar(), carReady: loadCarKit(), skipGarage: skipGarage || asked || tourParam !== null, openSeason: takeFlag(OPEN_SEASON), openRally: takeFlag(OPEN_RALLY) });
  document.documentElement.dataset['staged'] = String(Math.round(performance.now()));

  void preheat(() => leaving || current !== null);

  const tour = tourParam ?? (asked ? 'intro' : skipGarage ? takeUnlock(loadCampaign()) : null);
  // 靠处理器画的机器一帧一秒多,看不成;手机内存不够一个接一个地造。
  const able = (): boolean => !handheld && !prefersReducedMotion() && !drawnBySoftware((renderer ??= createRenderer(container)));
  if (tour !== null && (tourParam !== null || able())) {
    touring = true;
    const car = tour === 'intro' ? FIRST_CAR : loadCar();
    await playTour(tour, container, screen, async ({ seed, night, kind }) => {
      const ready = await begin({ seed, night, kind, car, season: null, event: 'race', task: null, first: false });
      return ready === null ? null : filmSet(container, ready);
    }).catch((error: unknown) => console.warn('介绍镜头放不了,直接进菜单:', error));
    touring = false;
    current = null;
    await queue;
    for (const [key, prepared] of made) {
      if (!key.includes('tour-')) continue;
      made.delete(key);
      release(prepared);
    }
  }

  const choice = await screen.chosen;
  // 让界面先动起来再占主线程。
  await new Promise((resolve) => setTimeout(resolve, 60));
  leaving = true;
  const prepared = await begin(choice);
  if (prepared === null) throw new Error('赛道没有造出来');
  for (const other of made.values()) if (other !== prepared) release(other);
  prepared.stage.activate();
  await boot(container, { ...prepared, event: choice.event }, screen);
}

/** 造一个世界要知道的;介绍镜头里还要说是哪一种赛场。 */
type BuildChoice = Choice & { readonly kind?: CourseKind };

/** 介绍镜头拍的那个世界:画质照玩家上次跑出来的那一档。 */
function filmSet(container: HTMLElement, { renderer, stage, post, world }: Prepared): FilmSet {
  const picked = loadNumber('picture', -1);
  const level: PerfLevel = PERF.levels[forcedQuality ?? (PERF.levels[picked] === undefined ? loadNumber('quality', 0) : picked)] ?? PERF.levels[0];
  let [width, height] = [0, 0];
  const fit = (): void => {
    [width, height] = [container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight];
    renderer.setPixelRatio(basePixelRatio() * level.scale);
    renderer.setSize(width, height, false);
    world.resize(width, height);
    post.setSize(width, height);
  };
  stage.activate();
  post.setEffectsEnabled(level.post);
  post.setShafts(level.lite !== true);
  world.detail.bias = level.lite === true ? DETAIL.liteBias : 1;
  world.setRayTracing(loadSwitch('rays', true) && level.rays === true);
  post.markMoving(world.movingGroups);
  post.drawLate(world.airborne);
  post.setMotionBlur(0, 0.5, 0.5, 0);
  post.setObjectMotionBlur(1);
  fit();
  let fresh = true;
  const usual = Math.tan((CAMERA.fovBase * Math.PI) / 360);
  return {
    world,
    draw: (camera) => {
      if (width !== (container.clientWidth || window.innerWidth) || height !== (container.clientHeight || window.innerHeight)) fit();
      if (fresh) {
        post.forgetFrames();
        post.rememberMotion(camera);
        fresh = false;
      }
      world.detail.begin(camera.position, Math.min(1, Math.tan((camera.fov * Math.PI) / 360) / usual));
      try {
        world.renderReflections(renderer, false);
        post.render(camera);
      } finally {
        world.detail.end();
      }
    },
  };
}

const stageUrl = (seed: number, sky: Sky, career: string | null): string =>
  `${window.location.pathname}?course=rally&seed=${seed}${sky === 'night' ? '&night=1' : sky === 'rain' ? `&rain=${RALLY_WET.rain}` : ''}${career === null ? '' : `&career=${career}`}`;

/** 网址说这是生涯里的一段:得真的轮到它,不然就当平时的赛段跑。 */
function rallyTask(seed: number): Task | null {
  const event = courseKind === 'rally' && !testMode ? eventById(careerParam) : null;
  if (event === null) return null;
  const campaign = loadCampaign();
  const task = taskFor(campaign, event, 0);
  const leg = event.legs[task.leg];
  return isOpen(campaign, event) && !lacksCar(campaign, event) && leg?.seed === seed && skyOf(leg.night === true, leg.rain === true) === skyOf(nightParam, Number(rainParam) > 0) ? task : null;
}

function leaveFlag(name: string): void {
  try {
    window.sessionStorage.setItem(name, '1');
  } catch {
    // 存不了就多看一眼车库。
  }
}

function takeFlag(name: string): boolean {
  try {
    const on = window.sessionStorage.getItem(name) === '1';
    window.sessionStorage.removeItem(name);
    return on;
  } catch {
    return false;
  }
}

/** 玩家在车库和地球上看的时候,把每种车先做好。`busy` 之后让给造赛道。 */
async function preheat(busy: () => boolean): Promise<void> {
  let touched = 0;
  const touch = (): void => {
    touched = performance.now();
  };
  const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
  for (const name of events) window.addEventListener(name, touch, { passive: true });
  await loadCarKit();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const steps = preheatCars(Object.values(ALL_STYLES));
  while (!busy()) {
    // 手还在动就等一等,别在拖车转的时候顿一下;一直动也不能一直等。
    for (let i = 0; i < 8 && performance.now() - touched < 250; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    if (steps.next().done === true) break;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  for (const name of events) window.removeEventListener(name, touch);
}

/** 让浏览器喘口气:处理积压的点击、画一帧。 */
function breathe(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 连着干多久(毫秒)就让一让。几步小活连着做,不必每步都停。 */
const TURN_MS = 50;

/** 一步一停地走完;半路 `alive` 说没人要了就丢下,返回 null。 */
async function inTurns<T>(steps: Steps<T>, alive: () => boolean): Promise<T | null> {
  let since = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    if (performance.now() - since < TURN_MS) continue;
    await breathe();
    if (!alive()) return null;
    since = performance.now();
  }
}

/** 换赛道时把上一份的显存还回去。共用的贴图被释放也没关系,下次用到 three 会重新上传。 */
function disposeScene(scene: Scene): void {
  scene.traverse((object) => {
    if (!(object instanceof Mesh || object instanceof Points)) return;
    (object.geometry as BufferGeometry).dispose();
    for (const material of [object.material].flat() as Material[]) {
      for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
      material.dispose();
    }
  });
  scene.environment?.dispose();
}

async function boot(container: HTMLDivElement, prepared: Prepared, arrival: Arrival | null): Promise<void> {
  const { seed, rng, renderer, stage, post, world, season, event, task, first = false } = prepared;
  useLineup(world.lineup);
  if (event !== 'race') world.startEvent(event);
  if (arrival !== null) container.classList.add('is-arriving');
  if (spawnAtPit !== null) {
    world.spawnAtPit(spawnAtPit);
  }

  /*
   * 幽灵回放:装载这个 seed 上次留下的最佳圈录制(如果有)。
   *
   * `loadRecord` 内部已经会遵守 `setStorageEnabled(!testMode)`(上面已经
   * 显式调过),测试模式下这里必然拿到 null —— 不需要再判一次 testMode,
   * 存储层的开关本身就是那道闸。
   */
  if (world.ghost !== null) {
    const record = loadRecord(seed, world.paceKey);
    const trace = record?.ghostTrace === undefined ? null : decodeTrace(record.ghostTrace);
    // 以前存的纪录只有输入。
    const bytes = trace !== null || record?.ghostInput === undefined ? null : decodeGhostInput(record.ghostInput);
    if (trace !== null) world.ghost.loadTrace(trace);
    if (bytes !== null) world.ghost.loadRecording(bytes);
    world.ghost.restartLap();
  }

  const scripted = new ScriptedInput();
  const keyboard = testMode ? null : new KeyboardInput();
  /*
   * 触屏控件(M6)。**和键盘并存**,不是二选一:平板可以接键盘,桌面也可能
   * 有触屏。合并规则是"绝对值大的赢",见 `MergedInput` 的注释 —— 后者覆盖
   * 前者的话,没在用的那一路每帧都会把另一路清零。
   */
  // 菜单要等场景造好才有,键先放上。
  let openMenu: (() => void) | null = null;
  const touch = shouldShowTouchControls(forceTouch) ? new TouchOverlay(container, () => openMenu?.(), rewindWanted ? holdRewind : undefined) : null;
  const base = keyboard ?? scripted;
  /*
   * **测试模式也建**,只要 `?touch=1`。无头 Chromium 的 `maxTouchPoints` 是 0,
   * 所以不带那个参数的回归截图一张都不会多出控件来;而带上它之后,触屏这条
   * 路就能用 `advance()` 确定性地步进验证 —— 否则只能在实时模式下等,
   * SwiftShader 上一帧一秒多,四秒钟连发车倒计时都走不完。
   */
  const others = [touch?.input, pad].filter((one) => one !== undefined && one !== null);
  const source = others.length === 0 ? base : new MergedInput([base, ...others]);
  const frame: InputFrame = createInputFrame();
  const readout = testMode
    ? null
    : new Hud(
        container,
        seed,
        world.track,
        world.race,
        courseKind === 'rally' ? null : getCuratedTrack(seed),
        world.pitLane,
        world.liveries.map(hudColor),
        // 暂停菜单盖在上面时还能用键盘按到它。
        () => {
          if (menu?.isOpen !== true) replay?.enter();
        },
        season === null ? null : { record: (results) => seasonResults(season, world.lineup, results), next: () => leave(true) },
        event === 'weekend' ? () => advanceWeekend() : null,
        world.sky,
      );
  if (readout !== null && task !== null) {
    const target = getCuratedTrack(seed)?.targetLapTime ?? 0;
    readout.career = {
      settle: (results) => {
        const lap = world.times?.best[0] ?? 0;
        return settleTask(task, results, { damage: world.vehicle.condition.damage, lapRatio: lap > 0 && target > 0 ? lap / target : Infinity });
      },
      next: () => {
        const leg = task.event.kind === 'rally' ? task.event.legs[task.leg + 1] : undefined;
        leave(false, leg === undefined ? null : stageUrl(leg.seed, skyOf(leg.night === true, leg.rain === true), task.event.id));
      },
    };
  }
  const firstLap = first ? new FirstLap() : null;
  if (readout !== null && firstLap !== null) {
    readout.coach = null;
    readout.onContinue = () => {
      askTour();
      leave(false);
    };
  }
  if (readout !== null) readout.onTyre = () => world.toggleTyreChoice();
  // 每帧就地改写,不在渲染路径上分配对象。
  const hudCar = {
    speed: 0,
    rpm: 0,
    gear: 0,
    throttle: 0,
    airBrake: 0,
    reverse: 0,
    fuel: 1,
    tireWear: 0,
    tyreFront: TYRE_HEAT.warmStartC,
    tyreRear: TYRE_HEAT.warmStartC,
    brakeHeat: 0,
    damage: world.vehicle.condition.zones,
    damageTotal: 0,
    steerPull: 0,
    wheelSlip: 0,
    offTrack: false,
    tripMetres: 0,
  };
  const hudTags = [world.vehicle, ...world.rivals].map(() => ({ x: 0, y: 0, distance: 0, visible: false }));
  // 和车身网格同序、且已经插过值:名牌挂在物理位置上会比画面里的车抖。
  const carGroups = world.movingGroups;
  const tagPoint = new Vector3();
  const hudFrame = {
    car: hudCar,
    cars: [world.vehicle, ...world.rivals],
    race: world.race,
    standings: world.standings,
    session: world.session,
    control: world.control,
    format: world.format,
    times: world.times,
    school: world.school,
    pit: world.pitStatus,
    tags: hudTags,
    arc: 0,
  };
  const projectTags = (): void => {
    world.camera.updateMatrixWorld();
    const width = container.clientWidth;
    const height = container.clientHeight;
    for (let i = 1; i < hudTags.length; i++) {
      const tag = hudTags[i];
      const group = carGroups[i];
      if (tag === undefined || group === undefined) {
        continue;
      }
      tagPoint.copy(group.position);
      tagPoint.y += HUD_TUNING.tags.height;
      tag.distance = tagPoint.distanceTo(world.camera.position);
      // 相机背后的点投影之后会翻到画面里来,要先在相机坐标里挡掉。
      tagPoint.applyMatrix4(world.camera.matrixWorldInverse);
      const ahead = tagPoint.z < 0;
      tagPoint.applyMatrix4(world.camera.projectionMatrix);
      tag.visible = ahead && Math.abs(tagPoint.x) < 0.96 && Math.abs(tagPoint.y) < 0.96;
      tag.x = (tagPoint.x * 0.5 + 0.5) * width;
      tag.y = (0.5 - tagPoint.y * 0.5) * height;
    }
  };
  /*
   * 程序化音频。测试模式不构造:`?test=1` 下没有真实用户手势,
   * `AudioContext` 起不来,建了也是空跑。`rng.fork()` 排在 World 已经
   * 消耗完的那些 fork 之后,不影响赛道/地形/配色的既有随机数序列。
   */
  const audio = testMode ? null : new AudioDirector(rng.fork(), findCrowdSources(stage.trackMesh), { night: stage.night, base: import.meta.env.BASE_URL, place: seed, lineup: world.lineup, player: { number: world.car.number, car: world.car.car }, notes: courseKind === 'rally' && stage.track !== null ? writePaceNotes(stage.track) : null });

  /*
   * 鼠标自由视角。测试模式不构造——`?test=1` 下不该有任何监听器改动相机,
   * 「同 seed 同输入逐帧复现」那条契约要求截图回路里的机位完全确定。
   */
  const mouseLook = testMode
    ? null
    : new MouseLook(renderer.domElement, {
        sensitivity: CAMERA.lookSensitivity,
        yawLimit: CAMERA.lookYawLimit,
        pitchMin: CAMERA.lookPitchMin,
        pitchMax: CAMERA.lookPitchMax,
        recenterDelay: CAMERA.lookRecenterDelay,
        recenterLambda: CAMERA.lookRecenterLambda,
      });

  // 首帧画完才在 DOM 上打标记。SwiftShader 上一帧要一秒以上,「canvas 元素出现」
  // 远早于「画面上有东西」—— 冒烟测试拿前者当后者用,后处理一接上就开始拍到空白。
  let painted = false;

  const rewindOverlay = rewindWanted ? new RewindOverlay(container) : null;
  const captions = audio === null ? null : new Captions(container);
  let captionsOn = loadSwitch('captions', true);
  let captionAt = 0;
  const showCaption = (): void => {
    const now = performance.now();
    captions?.update(audio?.caption ?? null, captionsOn && !world.rewinding, (now - captionAt) / 1000);
    captionAt = now;
  };
  // 松手之后先慢动作再回到正常速度,不然车一下子扑过来接不住。null:没在缓。
  let easing: number | null = null;
  // 触屏层在循环之前就建好了,所以是函数声明(会提升)。
  function holdRewind(held: boolean): void {
    if (held) startRewind();
    else world.releaseRewind();
  }
  const startRewind = (): void => {
    const running = world.rewinding;
    if (!world.pressRewind()) {
      // 正在自动倒的时候再按一下是停。
      if (running && !world.rewinding) endRewind();
      return;
    }
    easing = null;
    loop.timeScale = 1;
    audio?.setRewinding(true);
  };
  const endRewind = (): void => {
    audio?.setRewinding(false);
    if (!testMode) easing = performance.now();
  };
  const easeIn = (): void => {
    if (easing === null) return;
    const t = clamp((performance.now() - easing) / 1000 / REWIND.resumeEase, 0, 1);
    loop.timeScale = REWIND.resumeScale + (1 - REWIND.resumeScale) * t * t;
    if (t === 1) easing = null;
  };

  // 整页重来:World 只在进场时造一次。先淡到太空的底色,启动界面就从那片黑里亮起来。
  function leave(toSeason: boolean, to: string | null = null): void {
    audio?.fadeOut();
    leaveFlag(SKIP_GARAGE);
    if (toSeason) leaveFlag(OPEN_SEASON);
    if (courseKind === 'rally' && task === null) leaveFlag(OPEN_RALLY);
    container.classList.add('is-leaving');
    window.setTimeout(() => window.location.assign(to ?? window.location.pathname), 650);
  }

  /** 进下一节。到正赛就和直接开赛一样:扫一遍格子,再跑暖胎圈。 */
  function advanceWeekend(): void {
    if (world.upcoming === null) return;
    fadeCut();
    world.nextSession(wantsSafetyCar);
    hudCar.tripMetres = 0;
    mouseLook?.reset();
    if (!world.timed) {
      world.playShow('grid');
      audio?.grid(world.poleRival);
    }
    syncShow();
    post.forgetFrames();
  }

  const showCard = new ShowCard(container);
  const still = createInputFrame();
  let afterFinish = 0;
  let titled = false;
  let shot = -1;
  /** 镜头是切过去的:上一帧的画面不能再拿来叠。 */
  const syncShow = (): void => {
    const now = world.showing === null ? -1 : world.showing === 'finish' ? 9 : gridShot(world.showSeconds);
    if (now === shot) return;
    shot = now;
    // 扫格的最后一段落在车后;第一人称是另一个位置,淡过去。
    if (now === -1 && world.cameraPreset === 'cockpit') fadeCut();
    post.forgetFrames();
    container.classList.toggle('is-show-grid', world.showing === 'grid');
    container.classList.toggle('is-show-finish', world.showing === 'finish');
  };
  const skipShow = (): void => {
    if (world.showing !== 'grid' || menu?.isOpen === true) return;
    fadeCut();
    world.endShow();
  };
  const skipFormation = (): void => {
    fadeCut();
    world.endFormation();
  };
  /** 里程、时长、圈数攒着,跑完一场或者离开时记进生涯。 */
  const driven = { metres: 0, seconds: 0, laps: 0 };
  let crowned = false;
  const logDriving = (): void => {
    if (testMode || driven.seconds < 1) return;
    saveCareer(addDriving(loadCareer(), { car: world.car.car, ...driven }));
    driven.metres = driven.seconds = driven.laps = 0;
  };
  const logRace = (): void => {
    const results = world.session?.results ?? [];
    const own = results.find(({ id }) => id === 'player');
    driven.laps = world.race?.laps ?? 0;
    logDriving();
    // 赛段不是赛道上的一场比赛,只记里程。
    if (courseKind === 'rally') return;
    let career = addRace(loadCareer(), { circuit: seed, position: own?.position ?? 0, finished: (own?.time ?? 0) > 0 });
    const summary = readout?.summary;
    // 最后一站重开再拿一次,总冠军还是一个。
    if (summary?.over === true && summary.table[0]?.driver === PLAYER && !crowned) {
      crowned = true;
      career = addTitle(career);
    }
    saveCareer(career);
    if (CLOUD !== null) void new CloudSave(window.localStorage, CLOUD).sync();
  };
  if (!testMode) window.addEventListener('pagehide', logDriving);
  /** 比赛结束几秒后切到前三名的车。 */
  const awaitFinish = (dt: number): void => {
    if (testMode || world.timed || world.session?.phase !== 'finished') {
      afterFinish = 0;
      return;
    }
    const summary = readout?.summary ?? null;
    if (world.showing !== null) {
      // 最后一站:正赛的前三名拍完,换成全年的前三名。
      if (summary?.over !== true || titled || world.showSeconds < SEASON.titleAfter) return;
      titled = true;
      fadeCut();
      world.playShow('finish', summary.topThree);
      readout?.showTable(summary);
      return;
    }
    titled = false;
    if (afterFinish === 0) logRace();
    afterFinish += dt;
    if (afterFinish < FINISH_SHOW.after) return;
    fadeCut();
    world.playShow('finish');
    audio?.topThree();
  };

  const loop = new Loop({
    update: (dt) => {
      // 每个固定步采一次输入:采样频率和物理步长绑死,回放才可能逐帧复现。
      source.sample(frame);
      if (mouseLook !== null) {
        mouseLook.update(dt);
        world.setLookAngles(mouseLook.yaw, mouseLook.pitch, dt);
      }
      const rewinding = world.rewinding;
      world.update(frame, dt);
      if (rewinding) {
        hudCar.tripMetres = Math.max(0, hudCar.tripMetres - world.vehicle.groundSpeed * dt * world.rewindSpeed);
        if (!world.rewinding) endRewind();
        return;
      }
      hudCar.tripMetres += world.vehicle.groundSpeed * dt;
      if (world.showing === null && world.session?.phase === 'running') {
        driven.metres += world.vehicle.groundSpeed * dt;
        driven.seconds += dt;
      }
      if (pad !== null && world.showing === null) shake(pad, world.vehicle);
      audio?.update(world.vehicle, world.showing === 'finish' ? still : frame, world);
      awaitFinish(dt);
      firstLap?.update({ speed: world.vehicle.groundSpeed, braking: Math.max(frame.reverse, frame.airBrake), steering: frame.steer, running: world.session?.phase === 'running' }, dt);
    },
    render: (alpha) => {
      if (governor !== null) {
        const now = performance.now();
        if (lastFrameMs !== null && governor.sample(now - lastFrameMs)) {
          applyLevel(governor.level);
          saveNumber('quality', governor.levelIndex);
        }
        lastFrameMs = now;
      }
      easeIn();
      syncShow();
      world.present(alpha);
      showCard.update(world);
      rewindOverlay?.update(world.rewinding ? world.rewindSeconds : null);
      showCaption();
      if (readout !== null) {
        const car = world.vehicle;
        hudCar.speed = car.groundSpeed;
        hudCar.rpm = car.gearbox.rpm;
        hudCar.gear = car.gearbox.gear;
        hudCar.throttle = Math.max(0, frame.throttle);
        hudCar.airBrake = world.drivenInput.airBrake;
        hudCar.reverse = world.drivenInput.reverse;
        hudCar.fuel = car.fuel.fraction;
        hudCar.tireWear = car.condition.tireWear;
        hudCar.tyreFront = car.tyres.dryFront;
        hudCar.tyreRear = car.tyres.dryRear;
        hudCar.brakeHeat = car.condition.brakeHeat;
        hudCar.damageTotal = car.condition.damage;
        hudCar.steerPull = car.condition.steerPull;
        hudCar.offTrack = car.looseShare > 0;
        const wheels = car.wheelViews;
        const rearSpin = ((wheels[2]?.spin ?? 0) + (wheels[3]?.spin ?? 0)) / 2;
        hudCar.wheelSlip =
          car.groundSpeed > 3 ? (rearSpin * CAR.wheelRadius) / car.groundSpeed - 1 : 0;
        projectTags();
        hudFrame.pit = world.pitStatus;
        hudFrame.arc = car.arc;
        hudFrame.format = world.format;
        readout.setTrackState(world.weather, world.raining > 0.05);
        if (firstLap !== null) readout.coach = firstLap.coach;
        readout.update(hudFrame);
      }
      /*
       * 动态模糊的扩张焦点 = **速度方向在画面上的投影**,每帧现算。
       *
       * 钉死在屏幕中心是常见的偷懒做法,但过弯时明显不对:那时候光流是绕着
       * 弯心走的,焦点会挪到弯内一侧。这里取「相机位置沿速度方向前面一点」
       * 那个点投影下来,直线段它自然落在画面中心附近。
       *
       * 车几乎不动时速度方向是没有意义的(归一化会出 NaN),那时候强度本来
       * 就是 0,焦点给回中心即可。
       */
      const velocity = world.vehicle.velocity;
      const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
      let focusX = 0.5;
      let focusY = 0.5;
      let alignment = 0;
      if (speed > 0.5) {
        focusPoint
          .copy(velocity)
          .multiplyScalar(1 / speed)
          .add(world.camera.position)
          .project(world.camera);
        // 速度方向在相机背后时投影会翻到画面外,夹一下免得焦点跑到很远的地方
        // 把整幅画都算成"离焦点很远"。
        focusX = clamp(focusPoint.x * 0.5 + 0.5, -0.5, 1.5);
        focusY = clamp(focusPoint.y * 0.5 + 0.5, -0.5, 1.5);
        /*
         * 径向模糊只在「相机沿自己的视线方向前进」时才成立(那时光流才是从
         * 扩张焦点发散的径向场)。横着跟拍的固定机位、以及玩家用鼠标把视角
         * 转到侧面时,这个前提不成立 —— 用重合度当闸门自然衰减掉,不去判断
         * "现在是哪个机位"。理由与实测见 `Postprocess.setMotionBlur()`。
         */
        cameraForward.set(0, 0, -1).applyQuaternion(world.camera.quaternion);
        alignment = Math.max(
          0,
          (cameraForward.x * velocity.x + cameraForward.y * velocity.y + cameraForward.z * velocity.z) /
            speed,
        );
      }
      const speed01 = normalize01(speed, 0, REFERENCE_TOP_SPEED);
      post.setMotionBlur(speed01, focusX, focusY, alignment);
      post.setObjectMotionBlur(speed01);
      post.setHeatHaze(world.heatHaze(), SCENE_MOTION.time.value);
      draw();
      touch?.present();
      if (!painted) {
        painted = true;
        document.documentElement.dataset['painted'] = '1';
      }
    },
  });

  const resize = (): void => {
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    world.resize(width, height);
    post.setSize(width, height);
    touch?.layout();
  };
  resize();
  window.addEventListener('resize', resize);

  /*
   * 动态画质调节(M6)。**测试模式不构造** —— 分辨率会变,截图就不可复现了,
   * 和 `Hud`/`AudioDirector` 同一条处理方式。
   *
   * 判据喂的是两次渲染之间的墙钟间隔;为什么用「显示器周期的倍数」而不是
   * 绝对毫秒,见 `PerfGovernor` 的类注释。
   */
  // 网址里指定的优先,其次是设置里选的;都没有就自动调。
  const picked = testMode ? -1 : loadNumber('picture', -1);
  const fixedQuality = forcedQuality ?? (PERF.levels[picked] === undefined ? null : picked);
  const governor = testMode || fixedQuality !== null ? null : new PerfGovernor(PERF.levels, loadNumber('quality', 0));
  let lastFrameMs: number | null = null;
  let raysOn = testMode || loadSwitch('rays', true);
  let raysAfford = true;
  const applyRays = (): void => world.setRayTracing(raysOn && raysAfford);
  applyRays();
  const applySharpness = (level: PerfLevel): void => {
    renderer.setPixelRatio(basePixelRatio() * level.scale);
    post.setEffectsEnabled(level.post);
    // setPixelRatio 只改倍率,不会重建渲染目标 —— 尺寸要再走一遍。
    resize();
  };
  let usualLevel: PerfLevel = PERF.levels[0];
  const applyLevel = (level: PerfLevel): void => {
    usualLevel = level;
    raysAfford = level.rays === true;
    post.setShafts(level.lite !== true);
    world.detail.bias = level.lite === true ? DETAIL.liteBias : 1;
    applyRays();
    applySharpness(level);
  };
  if (fixedQuality !== null) {
    applyLevel(PERF.levels[fixedQuality] as PerfLevel);
  } else if (governor !== null && governor.levelIndex > 0) {
    applyLevel(governor.level);
  }

  // 每帧复用,不在渲染路径上分配对象。
  const focusPoint = new Vector3();
  const cameraForward = new Vector3();


  // 倒影和后视镜都是画面里的贴图,要赶在整帧之前画好。
  const usualLens = Math.tan((CAMERA.fovBase * Math.PI) / 360);
  /** 画布上现在这一帧是用哪台镜头画的。 */
  let drawnWith = world.camera;
  const draw = (camera: PerspectiveCamera = world.camera): void => {
    drawnWith = camera;
    // 转播镜头是长焦,把远处的车拉到眼前:网格粗细按拉近之后的距离挑。
    world.detail.begin(camera.position, Math.min(1, Math.tan((camera.fov * Math.PI) / 360) / usualLens));
    try {
      world.renderReflections(renderer, testMode);
      world.renderMirrors(renderer);
      post.render(camera);
    } finally {
      world.detail.end();
    }
  };

  /** 切机位时旧画面淡出去。上过屏的画布已经清空了,抄之前得照旧镜头再画一遍。 */
  const fadeCut = (): void => {
    draw(drawnWith);
    dissolve(renderer.domElement, container);
  };

  /** 换成一台不跟着车跑的镜头:径向模糊和热浪都是照着比赛镜头算的,对不上。 */
  const calmBlur = (wheelBlur: number): void => {
    post.setMotionBlur(0, 0.5, 0.5, 0);
    post.setObjectMotionBlur(wheelBlur);
    post.setHeatHaze([], 0);
  };
  const lookFreely = (on: boolean): void => {
    if (mouseLook !== null) mouseLook.enabled = on;
  };
  const cut = (): void => {
    post.forgetFrames();
    post.rememberMotion(world.camera);
  };

  const replay = world.replay === null ? null : new ReplayView(container, renderer.domElement, world, {
    focus: (distance) => post.focusAt(distance),
    draw: () => draw(),
    cut,
    enter: () => {
      loop.stop();
      // 录像有自己的一份水雾和烟。
      post.drawLate(world.airborne);
      audio?.hold(true);
      lookFreely(false);
      calmBlur(1);
    },
    exit: () => {
      lookFreely(true);
      audio?.hold(false);
      if (testMode) draw();
      else loop.start();
    },
  });

  // 速度缓冲只画标记过的子树。
  post.markMoving(world.movingGroups);
  post.drawLate(world.airborne);

  // 精细座舱约 4 MB,不挡首屏:测试模式里等它到齐再开始,实际游玩时到了再换上。
  const cockpitReady = loadCockpit(import.meta.env.BASE_URL)
    .then((model) => {
      if (model !== null) post.markMoving([world.installCockpit(model)]);
    })
    .catch((error: unknown) => {
      console.warn('座舱装不上,第一人称用简单内饰:', error);
    });
  // 座舱在飞行途中换上会顿一下,从启动界面进来时趁地球还盖着等它到齐。
  if (testMode || arrival !== null) await cockpitReady;

  /*
   * 「能开始画了」这个时刻。**和 `data-painted` 分开量**:后者还包含第一帧的
   * 渲染,而在 SwiftShader 上编译着色器就要一秒多,把两件事混在一个数里,
   * 首屏优化到底有没有效果就看不出来了。这一个只包含下载 + 解析 + wasm 起
   * 来 + 建世界,也就是**首屏优化真正能动的那一段**(见 `scripts/loadtime.ts`)。
   */
  document.documentElement.dataset['booted'] = String(Math.round(performance.now()));
  document.documentElement.dataset['seed'] = String(seed);

  /*
   * 暂停菜单。测试模式跳过(和 Hud 一样)——测试接口自己驱动
   * advance(),不该有真实按键能让主循环停下来。
   */
  let menu: Menu | null = null;
  let arriving = arrival !== null;
  let enterCockpit = (): void => {};
  if (!testMode) {
    // 暂停时没有下一帧了:设置改了要自己补画一张。改窗口大小会清空画布,也一样。
    const redrawIfPaused = (): void => {
      if (menu?.isOpen === true) draw();
    };
    window.addEventListener('resize', redrawIfPaused);
    let lineOn = loadDrivingLine();
    const setLine = (on: boolean): void => {
      lineOn = on;
      world.showDrivingLine(on);
      redrawIfPaused();
      menu?.setDrivingLine(on);
      saveDrivingLine(on);
    };
    let cockpitView = loadCockpitView();
    const setView = (on: boolean): void => {
      cockpitView = on;
      mouseLook?.reset();
      world.setCameraPreset(on ? 'cockpit' : 'chase');
      world.present(1);
      redrawIfPaused();
      container.classList.toggle('is-cockpit', on);
      menu?.setCockpitView(on);
      saveCockpitView(on);
    };
    const curated = courseKind === 'rally' ? null : getCuratedTrack(seed);
    const stageOf = courseKind === 'rally' ? getRallyStage(seed) : null;
    const pauseMap = world.track === null ? null : new Minimap(world.track, world.pitLane, world.liveries.map(hudColor));
    // 拍照模式要的是停住的世界,所以不碰 loop;它自己的循环只重画。
    const probe = createGroundHit();
    const photo = new PhotoView(
      container,
      renderer.domElement,
      (x, z) => {
        world.field.sample(x, z, probe);
        return probe.height;
      },
      // 墙在走廊两侧:走廊外、又低于墙顶高度的点算墙里。
      (x, y, z) => {
        world.field.sample(x, z, probe);
        return (probe.lateral < probe.wallLeft || probe.lateral > probe.wallRight) && y < probe.height + REPLAY_TUNING.photoWallHeight;
      },
      {
        draw: () => {
          world.recentreRain();
          post.focusAt(world.camera.position.distanceTo(world.vehicle.position), FOCUS.photoStop);
          draw();
        },
        enter: (camera) => {
          world.lookThrough(camera);
          // 停着拍,不用赶帧率:分辨率回到最高。它会把每一级都打开,所以放在关模糊之前。
          applySharpness(PERF.levels[0]);
          lookFreely(false);
          calmBlur(0);
          cut();
        },
        exit: () => {
          lookFreely(true);
          world.lookThrough(null);
          post.focusAt(null);
          world.recentreRain();
          applySharpness(usualLevel);
          calmBlur(0);
          cut();
          pause();
          // 菜单后面垫的还是最后一张照片,换回比赛的画面。
          draw();
        },
      },
    );
    const pause = (): void => {
      loop.stop();
      const { race, session, standings } = world;
      const row = standings?.rowOf('player');
      const status: [string, string][] = [];
      const place = world.timed ? (world.times?.order.indexOf(0) ?? 0) + 1 : (row?.position ?? 0);
      if (row !== undefined && row !== null && standings !== null && standings.rows.length > 1) status.push(['Position', `${place} / ${standings.rows.length}`]);
      if (race !== null) {
        if (session !== null) status.push(['Lap', race.outLap ? 'Out lap' : Number.isFinite(session.totalLaps) ? `${Math.min(race.laps + 1, session.totalLaps)} / ${session.totalLaps}` : String(race.laps + 1)]);
        status.push(['Current lap', race.lapTime > 0 ? formatLap(race.lapTime) : '–'], ['Best lap', race.bestLapTime > 0 ? formatLap(race.bestLapTime) : '–']);
      }
      if (governor !== null && governor.averageMs > 0) status.push(['Frame rate', `${Math.round(1000 / governor.averageMs)} fps`]);
      pauseMap?.update(hudFrame.cars);
      audio?.pause();
      container.classList.add('is-paused');
      menu?.setPad(pad?.connected === true, pad?.rumbleOn === true);
      menu?.setSession(world.format, world.upcoming);
      menu?.show(status);
    };
    const resume = (): void => {
      container.classList.remove('is-paused');
      menu?.hide();
      loop.start();
    };
    menu = new Menu(
      container,
      { volume: audio?.masterVolume ?? AUDIO.masterVolume, muted: audio?.muted ?? false, commentary: audio?.commentary ?? true, captions: captionsOn, rays: world.rayTracing === null ? null : raysOn },
      {
        onResume: () => {
          audio?.triggerUiClick();
          resume();
        },
        onPhotoMode: () => {
          menu?.hide();
          photo.enter(world.photoSubject, world.camera);
        },
        onRestart: () => {
          // 开始按钮自己解锁一次,不指望 pointerdown 冒泡到 window 那个监听器
          // ——按钮的处理器里如果有 stopPropagation,冒泡是收不到的。
          audio?.resume();
          audio?.triggerUiClick();
          mouseLook?.reset();
          world.spawnAtStart();
          world.chase.snapTo(world.vehicle);
          audio?.setRewinding(false);
          easing = null;
          loop.timeScale = 1;
          hudCar.tripMetres = 0;
          cut();
          resume();
        },
        onNextSession: () => {
          audio?.triggerUiClick();
          audio?.setRewinding(false);
          easing = null;
          loop.timeScale = 1;
          advanceWeekend();
          resume();
        },
        onToggleVibration: () => {
          if (pad === null) return;
          pad.rumbleOn = !pad.rumbleOn;
          saveSwitch('vibration', pad.rumbleOn);
          menu?.setPad(pad.connected, pad.rumbleOn);
          pad.rumble(0.5, 0.5, 200);
        },
        onChangeCircuit: () => leave(season !== null),
        onVolumeChange: (volume) => {
          audio?.setMasterVolume(volume);
        },
        onToggleMute: () => {
          if (audio === null) {
            return;
          }
          audio.setMuted(!audio.muted);
          menu?.setMuted(audio.muted);
        },
        onToggleCommentary: () => {
          if (audio === null) return;
          audio.setCommentary(!audio.commentary);
          menu?.setCommentary(audio.commentary);
        },
        onToggleCaptions: () => {
          captionsOn = !captionsOn;
          saveSwitch('captions', captionsOn);
          menu?.setCaptions(captionsOn);
        },
        onToggleRays: () => {
          raysOn = !raysOn;
          saveSwitch('rays', raysOn);
          // 自动降过档的话,玩家亲手打开就再给一次机会。
          if (raysOn) raysAfford = true;
          applyRays();
          menu?.setRays(raysOn);
        },
        onToggleDrivingLine: () => setLine(!lineOn),
        onToggleView: () => setView(!cockpitView),
      },
      stageOf !== null ? { name: stageOf.name, place: `${stageOf.terrain}${world.sky === 'day' ? '' : `, ${SKY_NAMES[world.sky].toLowerCase()}`}`, flag: '', map: pauseMap?.element ?? null } : curated === null ? null : { name: curated.name, place: curated.place, flag: curated.flag, map: pauseMap?.element ?? null },
    );

    // 教学讲的就是地上那条线,没开也给打开;不动存下来的选择。
    if ((event === 'school' || first) && !lineOn) {
      lineOn = true;
      world.showDrivingLine(true);
      menu?.setDrivingLine(true);
    } else setLine(lineOn);
    if (cockpitView && arrival === null) setView(true);
    enterCockpit = () => {
      if (cockpitView) setView(true);
    };

    openMenu = () => {
      if (!arriving && menu?.isOpen !== true && !photo.active && replay?.active !== true) pause();
    };
    // 切走标签页画面就停了;不开菜单的话,一切回来车就在两百公里的时速上接着跑。
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) openMenu?.();
    });

    window.addEventListener('keydown', (event) => {
      // 镜头还在飞:这时按键是「跳过」,不是切机位、开菜单。
      if (arriving || photo.active || replay?.active === true) return;
      // 浏览器快捷键(刷新、复制、地址栏)不算游戏按键,不然复制一下就改掉了存着的机位。
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (world.showing === 'grid' && event.code !== 'Escape') {
        skipShow();
        return;
      }
      if (event.code === 'Enter' && world.forming && menu?.isOpen !== true) {
        skipFormation();
        return;
      }
      if (event.code === 'KeyL' && !event.repeat) {
        setLine(!lineOn);
        return;
      }
      if (event.code === 'KeyR') {
        if (!event.repeat && menu?.isOpen !== true) holdRewind(true);
        return;
      }
      if (event.code === 'KeyH') {
        if (!event.repeat && menu?.isOpen !== true) audio?.honk(world.car.build.horn);
        return;
      }
      if (event.code === 'KeyT' && !event.repeat && menu?.isOpen !== true) {
        world.toggleTyreChoice();
        return;
      }
      if (event.code === 'KeyC' && !event.repeat) {
        setView(!cockpitView);
        return;
      }
      if (event.code !== 'Escape') {
        return;
      }
      event.preventDefault();
      // 按住不放不能让菜单一开一关地闪。
      if (event.repeat) return;
      if (menu?.isOpen) resume();
      else pause();
    });

    window.addEventListener('pointerdown', (event) => {
      if (photo.active || replay?.active === true) return;
      // 触屏没有回车:点那行提示就跳过。
      if (world.forming && event.target instanceof Element && event.target.closest('.hud-flagline') !== null) skipFormation();
      else skipShow();
    });

    window.addEventListener('keyup', (event) => {
      if (event.code === 'KeyH') audio?.hush();
      if (event.code === 'KeyR') world.releaseRewind();
    });
    // 切到别的窗口就收不到松手了。
    window.addEventListener('blur', () => world.releaseRewind());

    /*
     * 浏览器自动播放策略:AudioContext 必须在真实用户手势之后才会出声。
     *
     * **监听器要一直挂到上下文确认在跑为止,不能"调过一次就摘掉"。**
     * 老代码是首次按键/点击就把自己摘掉,可 `resume()` 是异步的、而且第一次
     * 未必成功(手势可能被判定为不合格,或者上下文报告 running 却仍被策略
     * 挡着)。一旦那唯一一次没生效,后面就再也没人调 resume 了——人类实际
     * 听到的「刚进游戏没声音,撞一下车之后才有」就是这么来的:后来的按键
     * 碰巧又触发了别的路径才把它解锁。
     *
     * 现在每次手势都调,直到 `isRunning` 为真才摘监听器。`resume()` 对已经
     * 在跑的上下文是空操作,重复调没有代价。
     */
    const resumeAudio = (): void => {
      if (audio === null) {
        return;
      }
      audio.resume();
      if (audio.isRunning) {
        window.removeEventListener('keydown', resumeAudio);
        window.removeEventListener('pointerdown', resumeAudio);
      }
    };
    window.addEventListener('keydown', resumeAudio);
    window.addEventListener('pointerdown', resumeAudio);
  }

  if (testMode) {
    // 测试模式下**绝不**注册 rAF:帧全部由 __DRIFTLINE_TEST__.advance() 推进。
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    installTestApi({
      ready,
      advance: (frames) => {
        if (frames !== 1) post.forgetFrames();
        // 见 `PostPipeline.rememberMotion()`:截图里高速的车不该是糊的。
        loop.advance(frames, () => {
          world.present(1);
          post.rememberMotion(world.camera);
        });
      },
      skim: (frames) => loop.skim(frames),
      setCamera: (preset, redraw = true) => {
        world.setCameraPreset(preset);
        world.present(1);
        if (redraw) draw();
      },
      setInput: (partial) => {
        scripted.set(partial);
      },
      setDamage: (front, rear, left, right) => {
        const zones = world.vehicle.condition.zones;
        zones.front = clamp(front, 0, 1);
        zones.rear = clamp(rear, 0, 1);
        zones.left = clamp(left, 0, 1);
        zones.right = clamp(right, 0, 1);
        world.present(1);
        draw();
      },
      playShow: (kind, seconds) => {
        world.playShow(kind);
        for (let i = 0; i < seconds * 60; i++) world.update(still, FIXED_DT);
        syncShow();
        world.present(1);
        draw();
      },
      setRewind: (held) => holdRewind(held),
      openReplay: () => replay?.enter() ?? false,
      nextSession: () => advanceWeekend(),
      reset: () => {
        scripted.reset();
        world.spawnAtStart();
        world.chase.snapTo(world.vehicle);
        world.present(1);
      },
      setTelemetryEnabled: (flag) => {
        setTelemetryEnabled(flag);
      },
      readVehicleTelemetry: () => readVehicleTelemetry(),
      setGhostInput: (base64) => {
        if (world.ghost === null) {
          return;
        }
        const bytes = base64 === null ? null : decodeGhostInput(base64);
        world.ghost.loadRecording(bytes);
        if (bytes !== null) {
          world.ghost.restartLap();
        }
      },
      snapshot: () => ({
        frame: loop.frame,
        elapsed: loop.elapsed,
        speed: world.vehicle.speed,
        groundSpeed: world.vehicle.groundSpeed,
        x: world.vehicle.position.x,
        y: world.vehicle.position.y,
        z: world.vehicle.position.z,
        yaw: world.vehicle.yaw,
        yawRate: world.vehicle.yawRate,
        clearance: world.vehicle.clearance,
        lateralSpeed: world.vehicle.lateralSpeed,
        grounded: world.vehicle.grounded ? 1 : 0,
        onTrack: world.vehicle.onTrack ? 1 : 0,
        // 维修道:踩没踩在那条道上、进站状态机走到哪一相位、进过几次站。
        // 限速器和圈数判定都挂在 inPit 上,不暴露就没法在无头里断言。
        inPit: world.vehicle.inPit ? 1 : 0,
        pitPhase:
          world.pit.phase === 'idle' ? 0 : world.pit.phase === 'servicing' ? 1 : 2,
        pitStops: world.pit.stops,
        lateral: world.vehicle.lateral,
        arc: world.vehicle.arc,
        laps: world.race?.laps ?? 0,
        rewinding: world.rewinding ? 1 : 0,
        lapTime: world.race?.lapTime ?? 0,
        lastLapTime: world.race?.lastLapTime ?? 0,
        bestLapTime: world.race?.bestLapTime ?? 0,
        checkpoint: world.race?.lastCheckpoint ?? 0,
        resets: world.race?.resets ?? 0,
        // 撞墙的法向/切向速度(m/s)。音频的撞击强度归一化基准要拿真实分布来定,
        // 不能拍脑袋——把它们暴露出来才能在无头环境里量。
        wallNormalSpeed: world.vehicle.wallNormalSpeed,
        wallTangentSpeed: world.vehicle.wallTangentSpeed,
        // 赛制(M7)。phase: 0=倒计时 1=比赛中 2=已结束。
        phase:
          world.session === null
            ? -1
            : world.session.phase === 'countdown'
              ? 0
              : world.session.phase === 'running'
                ? 1
                : 2,
        timed: world.timed ? 1 : 0,
        outLap: world.race?.outLap === true ? 1 : 0,
        finishedCount: world.session?.results.length ?? 0,
        totalLaps: world.session?.totalLaps ?? 0,
        // 名次(M7)。没有对手的 flat 场地是 0,不是 1——0 表示「没有名次这回事」。
        position: world.standings?.rowOf('player')?.position ?? 0,
        fieldSize: world.standings?.rows.length ?? 0,
        rivalCount: world.rivals.length,
        rivalDistance: world.standings?.rowOf('rival0')?.distance ?? 0,
        playerDistance: world.standings?.rowOf('player')?.distance ?? 0,
        // 1 = 车头正对太阳(逆光),-1 = 太阳在背后。逆光路段靠它搜,不靠猜帧数。
        sunAhead: world.sunAhead,
      }),
    });

    // 不先画一帧:第一次 `advance()` 自己会画,软件渲染上白画一帧要好几秒。
    resolveReady();
  } else {
    loop.advance(0);
    if (arrival !== null) {
      // 点过「Race」,浏览器已经准许出声。
      audio?.resume();
      // 从地球上飞下来直接落到扫发车格的第一个镜头里。
      // 第一次打开的人要的是马上开,不看扫格子,也不跑暖胎圈。
      const staged = !world.timed && !first;
      if (wantsSafetyCar && staged) world.spawnAtStart(true);
      if (staged) world.playShow('grid');
      syncShow();
      showCard.update(world);
      const goal = world.camera;
      // 着色器和贴图趁地球还盖着先上好,不然镜头一动就卡。
      const { track } = world;
      const { course, atmosphere, night } = stage;
      const where = track === null ? null : placement(track, arrival.outline);
      const region = where === null || course === null ? null : await createRegion(world.scene, course, where, seed, atmosphere.sunDirection, night, handheld, import.meta.env.BASE_URL);
      draw(goal);
      const from = await arrival.land();
      if (from === null || where === null) {
        region?.dispose();
        arrival.leave();
      } else {
        // 计时赛场上只有自己,没人解说。
        if (!isSolo(event)) audio?.welcome(world.timed ? null : world.poleRival);
        await flyIn({
          renderer,
          scene: world.scene,
          goal,
          car: (world.rivals[0] ?? world.vehicle).position,
          where,
          from,
          region,
          draw: (camera) => {
            audio?.arriving();
            showCaption();
            draw(camera);
          },
          globe: (pose, opacity) => arrival.follow(pose, opacity),
        });
      }
      if (world.cameraPreset !== 'cockpit' && loadCockpitView()) {
        fadeCut();
        enterCockpit();
        draw();
      }
      arriving = false;
      container.classList.remove('is-arriving');
    }
    loop.start();
  }
}

/** 车漆在画面上是压得很暗的深色,拿来当标记看不清:只留色相,提亮提艳。 */
function hudColor(paint: Color): string {
  const hsl = { h: 0, s: 0, l: 0 };
  paint.getHSL(hsl);
  // 白车黑车没有色相可提亮:按本色走,黑的抬一点,不然在深色地图上看不见。
  if (hsl.s < 0.2) return `#${paint.clone().setHSL(hsl.h, hsl.s, Math.max(0.08, hsl.l)).getHexString()}`;
  return `#${paint.clone().setHSL(hsl.h, 0.9, 0.3).getHexString()}`;
}

/**
 * 解析一个调试用的数值 URL 参数。**拿不准就退回 tuning 里的默认值** ——
 * 打错一个字母不该让画面变成黑屏,那会把排查引到完全错误的方向上去。
 */
function parseKnob(raw: string | null, fallback: number): number {
  if (raw === null) {
    return fallback;
  }
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * 启动失败时把原因糊到屏幕上,比留一块黑屏好排查。
 *
 * **WebGL 那一类单独给一句人话。** 跑 Lighthouse 时发现的:它那台 Chrome 拿
 * 不到 GPU,three 抛的是「Error creating WebGL context.」——对开发者够用,对
 * 用户等于没说。而这一类失败恰恰最可能落在真实用户头上(老显卡、驱动、
 * 浏览器里关掉了硬件加速、虚拟机),不是开发环境里的怪事。
 */
function showFatal(error: unknown): void {
  const node = document.createElement('div');
  node.id = 'fatal';
  node.textContent = fatalMessage(error);
  document.body.append(node);
}
