import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Material,
  Mesh,
  MeshStandardMaterial,
  Vector2,
  Vector3,
} from 'three';
import type { Course } from '../game/course';
import type { Rng } from '../core/rng';
import { finish, type Steps } from '../core/steps';
import type { Palette } from './palette';
import { type PitLane, pitRowIndex, pitWallAtRow } from '../game/pitLane';
import { createPitSurface } from './pitSurface';
import { createSurfaceTextures, layAsphalt } from './textures';
import { GRAIN_MEAN, grainTexture } from './photoTextures';
import { clamp, lerp } from '../core/mathx';
import { RACE_FORMAT, TRACK, WEATHER, WET_ROAD, RUNOFF } from '../game/tuning';
import { racingLine } from '../game/racingLine';
import type { RoadWetness, WetRoadField } from '../game/wetRoad';
import { gridPlacement } from '../game/startGrid';
import { createBarriers } from './barriers';
import { createBrakeBoards } from './brakeBoards';
import { createPitEntry } from './pitEntry';
import { createTrackLettering } from './trackLettering';
import { createStartFacilities } from './startFacilities';
import { raisedKerbs } from './kerbMesh';
import { landscapeSteps } from './landscape';
import { createSurroundings, planSurroundings } from './surroundings';
import { createTrackBridge } from './trackBridge';
import { createTrackside } from './trackside';
import { createTireWalls } from './tireWalls';
import { GRAVEL_GLSL, gravelColor, meadowTint } from './groundDetail';
import { grassFrom } from './grass';
import { WEAR_GLSL } from './wearGlsl';

/**
 * 路面标线的尺寸(米)。**在着色器里按真实宽度画,不走顶点色。**
 *
 * 顶点色的最小单位是一列(`LATERAL_DIVISIONS` = 10,一列 2.9 米),用它画出来的
 * 「边线」是一条 2.9 米宽的带子,「起跑线」是三行 = 18 米深的色块 —— 那不是
 * 标线,是色带。着色器拿插值出来的横向位置和弧长,能画到厘米级。
 *
 * 数值参照:赛道边线(track limits 那条白线)真实宽度 10~20 cm,这里取 25 cm
 * —— 追尾机位下 15 cm 的线在 30 米外已经小于一个像素,会闪。起跑/终点线
 * 取 60 cm。
 */
const EDGE_LINE_WIDTH = 0.25;
const START_LINE_DEPTH = 0.6;

/**
 * 弯道路肩(kerb)红白条每段多长。FIA 标准路肩红白每段 1.5~2 米。
 *
 * 真实赛道的路肩只铺在弯里:入弯、弯心、出弯这几处车会压上去的地方,直道没有。哪几行
 * 算「弯里」见 `corners.ts`,多宽见 `TRACK.kerbWidth`(物理也读它)。两侧都铺:弯心在
 * 内侧、出弯在外侧,连续弯里两边都用得上。
 *
 * **只是漆,没有高度**:真路肩是凸起的,压上去车会颠,那要动 `Course` 的几何。
 */
const KERB_STRIPE_LENGTH = 1.8;

/**
 * 发车格:每个车位一个朝前开口的「匚」形白框(F1 那种),车头顶着前面那道横线。
 *
 * 位置来自 `gridPlacement()` —— 和 `World` 摆车用的是同一个函数。
 */
const GRID_LINE_WIDTH = 0.15;
/** 框的半宽(米)。车宽 1.8 米,两边各留 0.4。 */
const GRID_HALF_WIDTH = 1.3;
/** 两侧短边往后伸多长(米)。 */
const GRID_SIDE_LENGTH = 1.2;
/** 横线在车辆中心前方多远(米)。车长 4.2 米,车头前留 0.4。 */
const GRID_FRONT_OFFSET = 2.5;
const GRID_SLOTS = RACE_FORMAT.rivalCount + 1;

/**
 * 赛车线上的橡胶痕迹(HANDOFF 第七十三节)。
 *
 * 真实赛道跑过一个周末,走线上会压出一条比周围沥青深的带子 —— 弯里和刹车区
 * 最重,直道上只有淡淡一条。它是「这条路有车跑过」最省的线索,也顺带告诉玩家
 * 线该怎么走。
 *
 * - 宽度按高斯算,`RUBBER_HALF_WIDTH` 是 1σ:车宽 1.9 米加上每圈走线的散布,
 *   压出来的带子大约 4~5 米宽。
 * - 压暗的比例:直道 `RUBBER_STRAIGHT`,曲率到 `RUBBER_FULL_CURVATURE` 时到
 *   `RUBBER_CORNER`。橡胶本身近乎黑,但只是薄薄一层嵌在颗粒里,不会把沥青盖死。
 */
const RUBBER_HALF_WIDTH = 1.9;
const RUBBER_STRAIGHT = 0.2;
const RUBBER_CORNER = 0.48;
/** 曲率到多大算「重弯」(1/m)。半径 50 米。 */
const RUBBER_FULL_CURVATURE = 0.02;
/** 走线沿赛道方向平滑多长(米)。真车切弯是渐进的,不是 AI 瞄点那样一步跳过去。 */
const RUBBER_SMOOTH_METRES = 24;

/**
 * 赛道条带、边线、路肩、护栏、起跑线。
 *
 * 几何体全部来自 `Course.buildRibbonTriangles()`,和物理查询共用同一份顶点表 ——
 * 一旦这里自己算一套,车就会浮在路面上方或者陷进侧倾里。
 */
/**
 * `pit` 传进来就多铺一条维修道的路面,并且在隔离墙上开出入口/出口的缺口。
 * 传 null 就没有(`flat` 那块平地)。
 *
 * 路面上的标记都不加贴片 —— 多一块几何体既要对齐赛道侧倾又会 z-fighting:
 * 赛道的边线、路肩、起跑线在着色器里画(`applyRoadMarkings()`),维修道的
 * 引道和车位用顶点色涂。
 */
export function createTrackMesh(
  course: Course,
  rng: Rng,
  palette: Palette,
  pit: PitLane | null = null,
): Group {
  return finish(trackMeshSteps(course, rng, palette, pit));
}

/** 和 `createTrackMesh()` 造的一样,一步一停。 */
export function* trackMeshSteps(course: Course, rng: Rng, palette: Palette, pit: PitLane | null): Steps<Group> {
  const group = new Group();
  group.name = 'track';
  group.add(createRibbon(course, rng, palette, pit));
  yield;
  if (pit !== null) {
    group.add(createPitSurface(course, rng, palette, pit));
    yield;
  }
  group.add(createBarriers(course, rng, palette, pit));
  yield;
  // 不消耗随机数:放在最后也不影响前面几样拿到的随机序列。
  group.add(createBrakeBoards(course, pit));
  if (pit !== null) group.add(createPitEntry(course, pit));
  yield;
  group.add(createStartFacilities(course, palette, pit));
  yield;
  group.add(createTrackLettering(course, 'DRIFTLINE'));
  group.add(createTrackside(course, palette, pit));
  group.add(createTrackBridge(course, pit));
  yield;
  group.add(createSurroundings(course, pit));
  yield;
  group.add(yield* landscapeSteps(course, palette, pit, planSurroundings(course, pit)));
  yield;
  const tireWalls = createTireWalls(course);
  if (tireWalls !== null) {
    group.add(tireWalls);
  }
  return group;
}

function createRibbon(course: Course, rng: Rng, palette: Palette, pit: PitLane | null): Mesh {
  const { positions, normals, uvs, lateral } = course.buildRibbonTriangles();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  // 用条带网格算出的平滑法线,不要 computeVertexNormals 的面法线 ——
  // 面法线会让路面变成一段段折面,法线贴图再细也盖不住。
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));

  const triangles = positions.length / 9;
  const colors = new Float32Array(triangles * 9);
  const markings = new Float32Array(triangles * 3);
  const rubbers = new Float32Array(triangles * 6);
  const rubber = rubberLine(course);
  // 一格两个三角、六个顶点,各自落在这一行还是下一行(`Course.buildRibbonTriangles()` 的顺序)。
  const quadRowOffset = [0, 0, 1, 1, 1, 0];
  const tint = new Color();

  // 归一化的路面/路肩分界。lateral 是 -1..1,覆盖含路肩的外缘半宽。
  const roadEdge = course.halfWidth / course.outerHalfWidth;
  const rowCount = course.layout.samples.length;
  const columnWidth = course.lateralStep / course.outerHalfWidth;
  const rowTriangles = triangles / rowCount;

  /*
   * 顶点色在这里是**贴图的乘数**,基准值 1。它现在只剩一个用途:维修道引道。
   *
   * 引道:隔离墙的两个缺口那一段,把**路肩**涂成维修道的颜色。这是玩家唯一
   * 看得见的「从这里切出去」的线索 —— 缺口在墙上,而墙从赛车线上是看不出哪儿
   * 断的。判定和物理的走廊开口用的是同一批行号(`pitRowIndex` +
   * `pitWallAtRow`),差一行就会出现「看着能进、开过去撞墙」。
   *
   * **边线、路肩、起跑线原来也走这里,那是一个语义错误**(HANDOFF 第六十九节):
   * palette 里那几个值是按**绝对反照率**写的(注释:「标线是脏白不是纯白」→
   * 0.42),而这里把它们当成乘到 0.055 沥青上的系数 —— 0.42 × 0.055 = 0.023,
   * **白线画出来比沥青还暗**;路肩 = 沙地色 × 0.8 × 0.055 ≈ 0.01,近乎黑。
   * 俯视剖面实测:沥青 34~45,「白线」16~29,路肩 15~21,而旁边沙地 68~77。
   * 现在这三样在着色器里按真实宽度、按绝对反照率画(见 `applyRoadMarkings()`)。
   *
   * `marking` 属性告诉着色器这一块画什么,三档:
   *
   * - `1`:边线 + 路肩渐变到地形色(常态);
   * - `0.5`:只画边线,路肩保持沥青 —— 引道那几行里**边线所在的那一列**;
   * - `0`:都不画 —— 引道本身(涂了维修道的颜色)。
   *
   * 要分三档是因为边线所在那一列横跨路面边缘,而路肩渐变从路面边缘就开始;
   * 只分两档的话,引道那几行里这一列会先渐变成沙地色、到 8.7 米再硬接回引道的
   * 沥青色,切出一道看得见的边。
   */
  for (let t = 0; t < triangles; t++) {
    const row = Math.floor(t / rowTriangles);
    const signed = lateral[t] ?? 0;
    const approachRow = pit !== null && pitRowIndex(pit, row) >= 0 && !pitWallAtRow(pit, row);
    // 按格算而不是按三角形心:形心离格中心有 1/3 格的偏差,路宽一变就会判错格。
    const colLeft = -1 + Math.floor((signed + 1) / columnWidth) * columnWidth;
    const approach = approachRow && colLeft >= roadEdge;
    const edgeColumnOnApproach = approachRow && !approach && colLeft + columnWidth > roadEdge;
    const marking = approach ? 0 : edgeColumnOnApproach ? 0.5 : 1;
    if (approach) {
      tint.copy(palette.pitApron);
    } else {
      tint.setRGB(1, 1, 1);
    }

    // 每个三角形的明暗抖动保留 —— 它也保证了 rng 的取用次数和原来一样,
    // 后面 `createSurfaceTextures(rng, …)` 拿到的还是同一段随机数。
    tint.multiplyScalar(1 + rng.range(-0.03, 0.03));
    for (let v = 0; v < 3; v++) {
      const o = (t * 3 + v) * 3;
      colors[o] = tint.r;
      colors[o + 1] = tint.g;
      colors[o + 2] = tint.b;
      markings[t * 3 + v] = marking;
      const vertexRow = (row + (quadRowOffset[((t % 2) * 3 + v) % 6] ?? 0)) % rowCount;
      rubbers[(t * 3 + v) * 2] = rubber.offset[vertexRow] ?? 0;
      rubbers[(t * 3 + v) * 2 + 1] = rubber.strength[vertexRow] ?? 0;
    }
  }

  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.setAttribute('marking', new BufferAttribute(markings, 1));
  geometry.setAttribute('rubber', new BufferAttribute(rubbers, 2));

  // 路肩红白条:每个顶点带它**自己那一行**开不开(不是三角形所在的行 ——
  // 那样一格的前后两排顶点同值,条带会在行边界上硬切)。行号从 UV 的 v 反推。
  const kerbRows = course.kerbs;
  const kerb = new Float32Array(triangles * 3);
  for (let i = 0; i < kerb.length; i++) {
    const row = Math.round(((uvs[i * 2 + 1] ?? 0) * TRACK.textureScale) / course.layout.spacing);
    kerb[i] = kerbRows[row % rowCount] ?? 0;
  }
  geometry.setAttribute('kerb', new BufferAttribute(kerb, 1));

  // 砂石坑多宽,一侧一个数:同一侧的顶点全取同一行的值,横着插值才不会变。
  const traps = new Float32Array(triangles * 3);
  for (let i = 0; i < traps.length; i++) {
    const across = uvs[i * 2] ?? 0;
    const row = Math.round(((uvs[i * 2 + 1] ?? 0) * TRACK.textureScale) / course.layout.spacing);
    traps[i] = Math.abs(across) < 0.01 ? 0 : course.edgeAt(row, across) - course.outerHalfWidth;
  }
  geometry.setAttribute('trap', new BufferAttribute(traps, 1));

  const textures = createSurfaceTextures(rng, palette.roadSurface, 'road');
  layAsphalt(textures);
  const material = new MeshStandardMaterial({
    map: textures.map,
    normalMap: textures.normalMap,
    roughnessMap: textures.roughnessMap,
    normalScale: new Vector2(0.8, 0.8),
    vertexColors: true,
    metalness: 0.02,
  });
  applyRoadMarkings(material, course, palette);
  const mesh = new Mesh(geometry, material);
  mesh.name = 'track-ribbon';
  // 见 `applyTrackDamp()`:所有沥青路面都要打这个标记,少一块就会干在雨里。
  mesh.userData['roadSurface'] = true;
  mesh.receiveShadow = true;
  mesh.add(createKerbs(course, rubber, material));
  return mesh;
}

/** 抬起来的路缘,搭在条带上:材质是条带那一份,红白条就自动落在上面。 */
function createKerbs(course: Course, rubber: { offset: Float32Array; strength: Float32Array }, material: MeshStandardMaterial): Mesh {
  const raised = raisedKerbs(course);
  const count = raised.kerb.length;
  const rubbers = new Float32Array(count * 2);
  raised.rows.forEach((row, i) => rubbers.set([rubber.offset[row] ?? 0, rubber.strength[row] ?? 0], i * 2));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(raised.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(raised.normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(raised.uvs, 2));
  geometry.setAttribute('kerb', new BufferAttribute(raised.kerb, 1));
  geometry.setAttribute('rubber', new BufferAttribute(rubbers, 2));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  geometry.setAttribute('marking', new BufferAttribute(new Float32Array(count).fill(1), 1));
  geometry.setAttribute('trap', new BufferAttribute(new Float32Array(count), 1));
  const mesh = new Mesh(geometry, material);
  // 不打 `roadSurface`:材质就是条带那份,条带湿了它跟着湿;两个都打会被改两遍。
  mesh.name = 'raised-kerbs';
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * 每一行的走线位置(米,**条带 UV 的横向口径**)和橡胶深浅(0..1 的压暗比例)。
 *
 * 位置直接读 `racingLine()`,痕迹就压在对手真正跑的地方。符号要翻一次:走线的偏移
 * 沿 (tz, -tx),条带沿 (-tz, tx) —— 原来没翻,痕迹一直画在弯的外侧。
 */
export function rubberLine(course: Course): { offset: Float32Array; strength: Float32Array } {
  const { samples, spacing } = course.layout;
  const count = samples.length;
  const line = racingLine(course.layout);
  const rawOffset = line.offset.map((v) => -v);
  const rawStrength = line.curvature.map((kappa) =>
    lerp(RUBBER_STRAIGHT, RUBBER_CORNER, clamp(kappa / RUBBER_FULL_CURVATURE, 0, 1)),
  );

  const window = Math.max(1, Math.round(RUBBER_SMOOTH_METRES / spacing / 2));
  const offset = new Float32Array(count);
  const strength = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let sumOffset = 0;
    let sumStrength = 0;
    for (let k = -window; k <= window; k++) {
      const j = (i + k + count) % count;
      sumOffset += rawOffset[j] ?? 0;
      sumStrength += rawStrength[j] ?? 0;
    }
    offset[i] = sumOffset / (window * 2 + 1);
    strength[i] = sumStrength / (window * 2 + 1);
  }
  return { offset, strength };
}

/** 着色器里的数字统一写三位小数。 */
const f = (x: number): string => x.toFixed(3);

/** 路缘外绿漆带的绝对反照率(线性):晒褪了色的路面漆,不是荧光绿。 */
const APRON_GREEN: readonly [number, number, number] = [0.045, 0.16, 0.07];

/** 路面标线着色器的参数。导出给单测核对:数值要和设计意图一致。 */
export interface RoadMarkingUniforms {
  /** 路面半宽(米):边线的外沿、路肩的起点。 */
  halfWidth: number;
  /** 贴图的世界尺度(米),UV × 它 = 米。 */
  textureScale: number;
  edgeLineWidth: number;
  startLineDepth: number;
  /** 边线、起跑线、路肩的**绝对**反照率(线性空间)。 */
  paintAlbedo: [number, number, number];
  startAlbedo: [number, number, number];
  shoulderAlbedo: [number, number, number];
  /** 路肩上散碎石、墙根草皮的绝对反照率。 */
  gravelAlbedo: [number, number, number];
  vergeAlbedo: [number, number, number];
  /** 草皮从硬路面外多远开始(米)。 */
  vergeFrom: number;
  /** 沥青贴图的基色 —— 用来把贴图采样换算成「颗粒系数」。 */
  asphaltAlbedo: [number, number, number];
  kerbWidth: number;
  kerbStripeLength: number;
  kerbRedAlbedo: [number, number, number];
  /** 整圈长度(米)。发车格在起跑线后面,弧长要绕回去算。 */
  trackLength: number;
  /**
   * 每个发车格前横线的位置:`[弧长, 横向]`(米),**条带 UV 的坐标系** ——
   * 横向和 `gridPlacement()` 的符号相反(条带的正方向是赛道左手)。
   */
  gridSlots: [number, number][];
  gridLineWidth: number;
  gridHalfWidth: number;
  gridSideLength: number;
  /** 离起跑线多远以内才可能有发车格(米)。着色器拿它跳过其余路面。 */
  gridReach: number;
}

export function roadMarkingUniforms(course: Course, palette: Palette): RoadMarkingUniforms {
  const base = palette.roadSurface.base;
  const ground = palette.terrainSurface.base;
  const meadow = meadowTint(palette.themeName);
  const spacing = course.layout.spacing;
  // 和条带 UV 同一把尺:行数 × 行距。`layout.totalLength` 是样条的真实长度,
  // 和它差一个取整。
  const trackLength = course.layout.samples.length * spacing;
  const gridSlots: [number, number][] = [];
  let gridReach = 0;
  for (let slot = 0; slot < GRID_SLOTS; slot++) {
    const { back, lateral } = gridPlacement(slot, spacing, course.halfWidth);
    gridReach = Math.max(gridReach, back + GRID_SIDE_LENGTH + 1, GRID_FRONT_OFFSET + 1);
    const arc = (((GRID_FRONT_OFFSET - back) % trackLength) + trackLength) % trackLength;
    gridSlots.push([arc, -lateral]);
  }
  return {
    halfWidth: course.halfWidth,
    textureScale: TRACK.textureScale,
    edgeLineWidth: EDGE_LINE_WIDTH,
    startLineDepth: START_LINE_DEPTH,
    paintAlbedo: [palette.roadEdge.r, palette.roadEdge.g, palette.roadEdge.b],
    startAlbedo: [palette.startLine.r, palette.startLine.g, palette.startLine.b],
    shoulderAlbedo: [palette.shoulder.r, palette.shoulder.g, palette.shoulder.b],
    gravelAlbedo: [...gravelColor(palette.themeName)],
    vergeAlbedo: [
      (ground[0] ?? 0) * meadow[0] * 0.75,
      (ground[1] ?? 0) * meadow[1] * 0.75,
      (ground[2] ?? 0) * meadow[2] * 0.75,
    ],
    vergeFrom: grassFrom(palette.themeName),
    asphaltAlbedo: [base[0] ?? 0.055, base[1] ?? 0.055, base[2] ?? 0.055],
    kerbWidth: TRACK.kerbWidth,
    kerbStripeLength: KERB_STRIPE_LENGTH,
    kerbRedAlbedo: [palette.kerbRed.r, palette.kerbRed.g, palette.kerbRed.b],
    trackLength,
    gridSlots,
    gridLineWidth: GRID_LINE_WIDTH,
    gridHalfWidth: GRID_HALF_WIDTH,
    gridSideLength: GRID_SIDE_LENGTH,
    gridReach,
  };
}

/**
 * 在路面材质上画标线:边线、起跑线、路肩。**按绝对反照率、按真实宽度。**
 *
 * ## 为什么不用顶点色
 *
 * 两个原因,见 `createRibbon()` 里那段注释:顶点色是乘数,而 palette 的值是
 * 绝对反照率(白线被乘成了黑线);而且顶点色最细只能到一列 2.9 米。
 *
 * ## 横向位置和弧长从 UV 来
 *
 * 条带的 UV 就是「横向米数 / 贴图尺度」和「弧长 / 贴图尺度」
 * (`Course.buildRibbonTriangles()`),乘回去就是米。所以不需要新的顶点属性
 * 来传位置,和物理查询用的是同一套坐标。
 *
 * ## 沥青的颗粒要留着
 *
 * 标线和路肩不是贴上去的色块:漆刷在沥青上,底下的颗粒照样透出来;路肩是碎石
 * 和土,也有颗粒。所以用「这一点的贴图采样 / 沥青基色」当颗粒系数乘上去,
 * 漆面只保留一部分(漆会把缝隙填平)。
 *
 * ## 潮湿路面
 *
 * `applyTrackDamp()` 改的是 `material.color`,也就是着色器里的 `diffuse`。
 * 这里的反照率全部乘了 `diffuse`,所以下雨时标线和路肩跟着一起变湿。
 */
/** 路面湿度与积水的 uniform,按材质记下来,每次重画时由 `applyRoadWet()` 改值。 */
interface RoadWetUniforms {
  uWetOff: { value: number };
  uWetLine: { value: number };
  uPuddleFill: { value: number };
  uPuddles: { value: Float32Array };
}
const roadWetByMaterial = new WeakMap<Material, RoadWetUniforms>();

function applyRoadMarkings(material: MeshStandardMaterial, course: Course, palette: Palette): void {
  const u = roadMarkingUniforms(course, palette);
  const turf = grainTexture('turf');
  const soil = grainTexture('soil');
  const wet: RoadWetUniforms = {
    uWetOff: { value: 0 },
    uWetLine: { value: 0 },
    uPuddleFill: { value: 0 },
    uPuddles: { value: new Float32Array(WET_ROAD.maxPuddles * 4) },
  };
  roadWetByMaterial.set(material, wet);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wet);
    shader.uniforms['uMarkHalfWidth'] = { value: u.halfWidth };
    shader.uniforms['uMarkTextureScale'] = { value: u.textureScale };
    shader.uniforms['uMarkEdgeWidth'] = { value: u.edgeLineWidth };
    shader.uniforms['uMarkStartDepth'] = { value: u.startLineDepth };
    shader.uniforms['uMarkPaint'] = { value: new Color(...u.paintAlbedo) };
    shader.uniforms['uMarkStart'] = { value: new Color(...u.startAlbedo) };
    shader.uniforms['uMarkShoulder'] = { value: new Color(...u.shoulderAlbedo) };
    shader.uniforms['uMarkGravel'] = { value: new Color(...u.gravelAlbedo) };
    shader.uniforms['uMarkVergeFrom'] = { value: u.vergeFrom };
    shader.uniforms['uMarkVerge'] = { value: new Color(...u.vergeAlbedo) };
    shader.uniforms['uMarkAsphalt'] = { value: new Color(...u.asphaltAlbedo) };
    shader.uniforms['uMarkKerbWidth'] = { value: u.kerbWidth };
    shader.uniforms['uMarkKerbStripe'] = { value: u.kerbStripeLength };
    shader.uniforms['uMarkKerbRed'] = { value: new Color(...u.kerbRedAlbedo) };
    shader.uniforms['uMarkApron'] = { value: new Color(...APRON_GREEN) };
    shader.uniforms['uMarkLength'] = { value: u.trackLength };
    shader.uniforms['uMarkGrid'] = { value: u.gridSlots.map(([arc, lateral]) => new Vector2(arc, lateral)) };
    shader.uniforms['uMarkGridReach'] = { value: u.gridReach };
    shader.uniforms['uMarkGridBox'] = {
      value: new Vector3(u.gridLineWidth, u.gridHalfWidth, u.gridSideLength),
    };
    shader.uniforms['uRubberHalfWidth'] = { value: RUBBER_HALF_WIDTH };
    shader.uniforms['uTurf'] = { value: turf };
    shader.uniforms['uSoil'] = { value: soil };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float marking;
attribute float kerb;
attribute float trap;
attribute vec2 rubber;
varying vec2 vRubber;
varying vec2 vMarkPos;
varying float vMarking;
varying float vKerb;
varying float vTrap;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
vMarkPos = uv;
vMarking = marking;
vKerb = kerb;
vTrap = trap;
vRubber = rubber;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uMarkHalfWidth;
uniform float uMarkTextureScale;
uniform float uMarkEdgeWidth;
uniform float uMarkStartDepth;
uniform vec3 uMarkPaint;
uniform vec3 uMarkStart;
uniform vec3 uMarkShoulder;
uniform vec3 uMarkGravel;
uniform vec3 uMarkVerge;
uniform float uMarkVergeFrom;
uniform vec3 uMarkAsphalt;
uniform float uMarkKerbWidth;
uniform float uMarkKerbStripe;
uniform vec3 uMarkKerbRed;
uniform vec3 uMarkApron;
uniform float uMarkLength;
uniform float uWetOff;
uniform float uWetLine;
uniform float uPuddleFill;
uniform vec4 uPuddles[${WET_ROAD.maxPuddles}];
uniform vec2 uMarkGrid[${GRID_SLOTS}];
uniform vec3 uMarkGridBox;
uniform float uMarkGridReach;
uniform float uRubberHalfWidth;
uniform sampler2D uTurf;
uniform sampler2D uSoil;
varying vec2 vRubber;
varying vec2 vMarkPos;
varying float vMarking;
varying float vTrap;
varying float vKerb;

// 一段 [lo, hi] 区间的抗锯齿掩码。线在远处会细于一个像素,硬边会闪。
float markBand(float x, float lo, float hi) {
  float w = max(fwidth(x), 1e-4);
  return clamp((x - lo) / w + 0.5, 0.0, 1.0) * clamp((hi - x) / w + 0.5, 0.0, 1.0);
}

${WEAR_GLSL}
${GRAVEL_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float looseGround = 0.0;
float roadRelief = 0.0;
float roadSealed = 0.0;
float roadMask = 0.0;
float roadWet = 0.0;
float wetLocal = 0.0;
float puddleMask = 0.0;
{
  float lateral = vMarkPos.x * uMarkTextureScale;
  float arc = vMarkPos.y * uMarkTextureScale;
  float side = abs(lateral);
  float lineEnabled = step(0.25, vMarking);
  float shoulderEnabled = step(0.75, vMarking);

  // 沥青颗粒系数:贴图采样 / 沥青基色,在 1 附近浮动。
  vec3 grain = sampledDiffuseColor.rgb / max(uMarkAsphalt, vec3(1e-3));

  float onRoad = step(side, uMarkHalfWidth);
  // 白线外那一条硬边也是同一层沥青,调色要一起调,不然白线外面是一圈发蓝的黑边。
  float onAsphalt = max(onRoad, shoulderEnabled);

  /*
   * 大尺度色斑:真实路面是一块块不同年份铺的、被太阳晒得深浅不一,补丁接缝
   * 沿横向。没有这层,十几米宽的沥青是一张匀净的地毯 —— 这正是「模型场景」
   * 的观感来源之一。
   */
  float patchTone = wearNoise(vec2(lateral * 0.09, arc * 0.025)) * 0.6 + wearNoise(vec2(lateral * 0.4, arc * 0.11)) * 0.4;
  diffuseColor.rgb *= 0.95 + 0.1 * patchTone;

  /*
   * 沥青的粗糙感。和实拍的公路全景比过:细颗粒的明暗起伏是均值的 0.12~0.32,十几厘米
   * 以上的云斑只有 0.03~0.07。原来正好反过来(0.05 和 0.12),读起来是一张糊的图。
   * 所以颗粒交给照片,噪声只补石子那一级,大尺度的起伏压到看不出云的程度。
   *
   * 同一张照片转个角度、放大到两倍多再叠一层:远一点还看得见粗石子,2 米一格的重复也打散了。
   */
  vec2 roadAt = vec2(lateral, arc);
  float footprint = length(vec2(fwidth(lateral), fwidth(arc)));
  float chip = (wearNoise(roadAt * 70.0) - 0.5) * (1.0 - smoothstep(0.006, 0.02, footprint));
  float clump = (wearNoise(roadAt * 13.0 + 3.0) - 0.5) * (1.0 - smoothstep(0.03, 0.1, footprint));
  roadMask = onRoad;
  roadRelief = chip * 0.003 + clump * 0.0012;
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
  float stones = dot(grain, LUMA);
  float stonesWide = dot(texture2D(map, mat2(0.8, 0.6, -0.6, 0.8) * roadAt / 4.7 + 0.37).rgb, LUMA) / max(dot(uMarkAsphalt, LUMA), 1e-3);
  // 指数就是颗粒的反差。和实机画面量过:再大,车速下的路面是一片雪花点。
  float aggregate = clamp(pow(max(stones, 0.02), 0.48) * pow(max(stonesWide, 0.02), 0.34), 0.35, 2.4);
  // 石子大多是灰的,少数带点褐;路面整体读成偏暖的中性灰。
  vec3 chips = mix(vec3(1.0), grain / max(stones, 0.05), 0.3) * vec3(1.015, 1.0, 0.975);
  // 晒旧的干沥青比新铺的灰:反照率 0.055 是新沥青,跑了几年的赛道在 0.1 上下,赛车线才显得深。
  vec3 coarse = chips * aggregate * (1.0 + chip * 0.2 + clump * 0.1) * 1.9;
  diffuseColor.rgb *= mix(vec3(1.0), coarse / max(sampledDiffuseColor.rgb, vec3(1e-3)) * uMarkAsphalt, onAsphalt);

  /*
   * 摊铺留下的痕迹:分幅摊铺的纵向接缝(每幅颜色略有不同)、隔一段一道的横向
   * 接头、挖开重铺的方形补丁。位置都由弧长哈希决定。没有裂缝:能办比赛的路面不许有。
   */
  float laneWidth = uMarkHalfWidth * 2.0 / 3.0;
  float seamAt = lateral + (wearNoise(vec2(arc * 0.6, 21.0)) - 0.5) * 0.04;
  float lane = floor((seamAt + uMarkHalfWidth) / laneWidth);
  float bay = floor(arc / 74.0);
  diffuseColor.rgb *= mix(1.0, 0.94 + 0.12 * wearHash(vec2(lane, bay)), onRoad);
  float seamDistance = abs(abs(seamAt) - laneWidth * 0.5);
  float seam = thinMark(seamDistance, 0.012) * (0.35 + 0.65 * wearNoise(vec2(arc * 0.3, lane)));
  float jointDistance = (fract(arc / 74.0 + 0.5) - 0.5) * 74.0 + (wearNoise(vec2(lateral * 1.7, 33.0)) - 0.5) * 0.08;
  seam = max(seam, thinMark(jointDistance, 0.03) * 0.8);

  float patchCell = floor(arc / 41.0);
  vec2 patchId = vec2(patchCell, 61.0);
  float sealed = 0.0;
  if (wearHash(patchId) < 0.3) {
    vec2 patchHalf = vec2(0.8 + 1.1 * wearHash(patchId + 3.0), 1.5 + 6.0 * wearHash(patchId + 7.0));
    vec2 patchMid = vec2((wearHash(patchId + 11.0) - 0.5) * 2.0 * (uMarkHalfWidth - 2.6), (0.3 + 0.4 * wearHash(patchId + 13.0)) * 41.0);
    vec2 q = abs(vec2(lateral, arc - patchCell * 41.0) - patchMid) - patchHalf;
    float outside = max(q.x, q.y);
    float inPatch = 1.0 - smoothstep(-0.01, 0.01 + footprint, outside);
    diffuseColor.rgb *= mix(1.0, 0.78 + 0.16 * wearHash(patchId + 19.0), inPatch * onRoad);
    sealed = thinMark(outside, 0.02) * 0.9;
  }

  diffuseColor.rgb *= 1.0 - clamp(max(seam * 0.4, sealed * 0.6), 0.0, 0.8) * onRoad;
  roadSealed = sealed * onRoad;

  /*
   * 潮湿不是整条路一起湿:走线被轮胎压干了,水留在低处、接缝和路边,凸起的石子
   * 先干。原来整条路同一个反光度,迎着太阳就是一整片白。
   */
  float pool = wearNoise(roadAt * vec2(0.5, 0.12) + 87.0) * 0.6 + wearNoise(roadAt * vec2(1.7, 0.7) + 14.0) * 0.4;
  roadWet = smoothstep(0.4, 0.95, pool + 0.12 * smoothstep(0.4, 1.0, side / uMarkHalfWidth) - 0.3 * exp(-0.5 * pow((lateral - vRubber.x) / 1.5, 2.0)));
  roadWet *= 1.0 - 0.6 * smoothstep(-0.3, 0.4, chip + clump * 0.4);
  // 雨下大了整条路都盖着一层水,只剩深浅;还按一滩一滩算的话,远处的路面是一片迷彩。
  roadWet = mix(roadWet, 0.72 + 0.28 * roadWet, smoothstep(0.45, 0.85, uWetOff));
  // 压干的地方颜色也要跟着变回干沥青,不然是一条没有反光的黑路。
  diffuseColor.rgb *= mix(vec3(1.0), 1.0 / max(diffuse, vec3(0.3)), 0.8 * (1.0 - roadWet) * onRoad);
  /*
   * 雨后的赛线和积水。公式与 game/wetRoad.ts 一致,车上的抓地读的也是它。
   * uWetOff 为 0(干路)时整段不执行,干的比赛逐位不变。乘的是相对 applyTrackDamp
   * 那一档的比值,所以线外那一档恰好是 1,不会把整路重复压暗。
   */
  if (uWetOff > 0.0) {
    float lineDist = abs(lateral - vRubber.x);
    wetLocal = mix(uWetLine, uWetOff, smoothstep(${f(WET_ROAD.lineBand[0])}, ${f(WET_ROAD.lineBand[1])}, lineDist));
    for (int i = 0; i < ${WET_ROAD.maxPuddles}; i++) {
      vec4 p = uPuddles[i];
      if (p.z <= 0.0) continue;
      float d = arc - p.x;
      d -= uMarkLength * floor(d / uMarkLength + 0.5);
      float e = length(vec2(d / p.z, (lateral - p.y) / p.w)) / max(uPuddleFill, 1e-3);
      puddleMask = max(puddleMask, 1.0 - smoothstep(0.7, 1.0, e));
    }
    puddleMask *= onRoad;
    float darkRatio = (1.0 - ${f(WEATHER.dampDarken)} * wetLocal) / (1.0 - ${f(WEATHER.dampDarken)} * uWetOff);
    diffuseColor.rgb *= mix(1.0, darkRatio, onRoad) * (1.0 - ${f(WET_ROAD.puddleDarken)} * puddleMask);
  }
  roadRelief -= seam * 0.003 * (1.0 - smoothstep(0.02, 0.06, footprint));

  /*
   * 橡胶痕迹:几百圈里每辆车压的位置都差一点,叠出来是一条四五米宽、边上散开的深色带,
   * 里面是许多顺着行车方向的细条,不是两道粗杠。凸起的石子先被磨黑,凹处还是灰的。
   */
  float rd = lateral - vRubber.x;
  float broad = exp(-0.5 * pow(rd / uRubberHalfWidth, 2.0));
  float strands = (wearNoise(vec2(rd * 5.0, arc * 0.021 + 3.0)) * 0.5 + wearNoise(vec2(rd * 13.0, arc * 0.034 + 11.0)) * 0.5);
  strands = mix(0.5, strands, 1.0 - smoothstep(0.05, 0.25, fwidth(lateral)));
  float rubberBand = broad * (0.35 + 1.3 * strands) * onRoad * (0.8 + 0.4 * wearNoise(vec2(arc * 0.04, 7.0)));
  diffuseColor.rgb *= 1.0 - clamp(vRubber.y * rubberBand * clamp(0.7 + 0.3 * aggregate, 0.6, 1.4), 0.0, 0.85);

  /*
   * 刹车/甩尾留下的黑色胎痕:按 18 米一格,每格最多两组,弯里(橡胶强)出现得多。
   * 每组是左右两道细痕,沿弧长横向漂移一点、渐隐。
   */
  float skid = 0.0;
  float cell = floor(arc / 18.0);
  float cellT = fract(arc / 18.0);
  for (int k = 0; k < 2; k++) {
    vec2 id = vec2(cell, float(k));
    float h0 = wearHash(id);
    if (h0 > vRubber.y * 1.6 + 0.08) continue;
    float h1 = wearHash(id + 17.0);
    float h2 = wearHash(id + 41.0);
    float startT = h1 * 0.4;
    float len = 0.25 + 0.5 * h2;
    float t = (cellT - startT) / len;
    if (t < 0.0 || t > 1.0) continue;
    float lat0 = vRubber.x + (wearHash(id + 5.0) - 0.5) * 3.0 + (h2 - 0.5) * 1.6 * t * t;
    float fade = smoothstep(0.0, 0.15, t) * (1.0 - smoothstep(0.55, 1.0, t));
    float d = lateral - lat0;
    skid = max(skid, (thinMark(d - 0.78, 0.085) + thinMark(d + 0.78, 0.085)) * fade * (0.3 + 0.35 * h1));
  }
  // 胶只蹭在凸起的石子上,还带着胎纹的细条。
  skid *= clamp(0.55 + 0.45 * aggregate, 0.5, 1.3) * (0.65 + 0.7 * wearNoise(vec2(lateral * 38.0, arc * 0.4)));
  diffuseColor.rgb *= 1.0 - clamp(skid * onRoad, 0.0, 0.65);

  /*
   * 路缘积尘:车很少压到的边上 2~3 米,风吹来的沙土薄薄盖一层,斑驳不连续。
   */
  float dustZone = smoothstep(uMarkHalfWidth - 2.8, uMarkHalfWidth - 0.2, side) * onRoad;
  float dust = dustZone * smoothstep(0.35, 0.8, wearNoise(vec2(lateral * 0.7, arc * 0.12)));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * uMarkShoulder * grain, dust * 0.4);

  /*
   * 路肩:沥青边缘破碎参差 → 被车带出来的碎石 → 压实的土 → 墙根草皮。
   *
   * 原来是把沥青贴图整体染成土色、平滑渐变过去 —— 颗粒还是沥青的颗粒,7 米宽的
   * 带子读起来是「刷了漆的柏油」。真实的路边是几种材料一层层接过去,接缝不齐。
   * 几何上那段高度渐变(Course.buildRibbon)没动,这里只换表面。
   */
  float kerbOn = smoothstep(0.45, 0.55, vKerb) * shoulderEnabled;
  float beyond = side - uMarkHalfWidth;
  if (beyond > 0.0 && shoulderEnabled > 0.5) {
    vec2 gp = vec2(lateral, arc);
    float sideId = lateral > 0.0 ? 11.0 : 29.0;
    float ragged = (wearNoise(gp * vec2(0.9, 0.45)) - 0.5) * 0.4 + (wearNoise(gp * 4.3) - 0.5) * 0.22 + (wearNoise(gp * 17.0) - 0.5) * 0.08;
    // 有红白条的地方,沥青基座一直铺到红白条外沿。
    float pavedTo = mix(${TRACK.pavedMargin.toFixed(3)}, uMarkKerbWidth + ${TRACK.kerbMargin.toFixed(3)}, kerbOn);
    looseGround = smoothstep(-0.08, 0.14, beyond - pavedTo + ragged);
    rainDrains = looseGround;

    float broadTone = wearNoise(gp * vec2(0.5, 0.17));
    // 实拍的碎石土和草皮:各取两个尺度,免得一格一格看得出重复。
    vec3 soilPhoto = texture2D(uSoil, gp / 1.3).rgb * 0.6 + texture2D(uSoil, mat2(0.8, 0.6, -0.6, 0.8) * gp / 3.7).rgb * 0.4;
    vec3 turfPhoto = texture2D(uTurf, gp / 1.7).rgb * 0.6 + texture2D(uTurf, mat2(0.6, 0.8, -0.8, 0.6) * gp / 4.9).rgb * 0.4;
    soilPhoto /= ${f(GRAIN_MEAN)};
    turfPhoto /= ${f(GRAIN_MEAN)};
    vec3 dirt = uMarkShoulder * soilPhoto * (0.85 + 0.3 * broadTone);
    vec3 rubble = mix(uMarkShoulder, uMarkGravel, 0.65) * gravelTone(gp) * mix(vec3(1.0), soilPhoto, 0.5);
    float stoneAmount = 1.0 - smoothstep(1.2, 4.6, beyond + (wearNoise(gp * vec2(0.35, 0.12) + 5.0) - 0.5) * 3.0);
    vec3 ground = mix(dirt, rubble, 0.15 + 0.7 * stoneAmount);

    // 跑出去的车压出来的两道辙:石子被拨开,露出压实的暗土。断断续续,左右游移。
    float rutAt = 2.2 + (wearNoise(vec2(arc * 0.021, sideId)) - 0.5) * 2.4;
    float rutOn = smoothstep(0.42, 0.68, wearNoise(vec2(arc * 0.028, sideId + 40.0)) + 0.25 * vKerb);
    float rutRagged = (wearNoise(gp * vec2(3.0, 1.1)) - 0.5) * 0.12;
    float rut = thinMark(beyond - rutAt - 0.78 + rutRagged, 0.17) + thinMark(beyond - rutAt + 0.78 + rutRagged, 0.17);
    ground = mix(ground, dirt * 0.55, clamp(rut * rutOn, 0.0, 1.0) * 0.95);

    // 草皮:潮湿的赛道一直长到离路一米多,干旱的只在墙根有。
    float verge = smoothstep(uMarkVergeFrom, uMarkVergeFrom + 1.1, beyond - pavedTo * 0.6 + (wearNoise(gp * vec2(0.8, 0.4) + 19.0) - 0.5) * 1.8 + (wearNoise(gp * 5.0) - 0.5) * 0.7);
    float near = 1.0 - smoothstep(0.01, 0.05, footprint);
    float blades = (wearNoise(gp * vec2(46.0, 38.0)) - 0.5) * near + (wearNoise(gp * vec2(17.0, 13.0) + 4.0) - 0.5) * (1.0 - smoothstep(0.04, 0.16, footprint));
    float mown = wearNoise(gp * vec2(1.3, 0.5) + 61.0);
    vec3 grass = uMarkVerge * turfPhoto * (1.0 + 0.4 * blades) * (0.78 + 0.44 * wearNoise(gp * vec2(2.4, 1.6) + 27.0));
    // 一块块晒黄的。
    grass = mix(grass, grass * vec3(1.55, 1.18, 0.9), 0.75 * smoothstep(0.5, 0.8, mown));
    ground = mix(ground, grass, verge * 0.92);

    // 砂石坑:一整片均匀的圆砾石,耙出一道道浅沟。四周留一圈草。
    float trapEdge = uMarkHalfWidth + ${TRACK.shoulderWidth.toFixed(3)} + vTrap;
    float bed = smoothstep(${f(RUNOFF.bedFrom)}, ${f(RUNOFF.bedFull)}, vTrap)
      * smoothstep(-0.12, 0.16, beyond - pavedTo - ${f(RUNOFF.bedGap)} + ragged)
      * smoothstep(-0.12, 0.16, trapEdge - ${f(RUNOFF.bedWall)} - side + ragged);
    if (bed > 0.0) {
      float rakeFade = 1.0 - smoothstep(0.08, 0.3, footprint);
      float rakeWave = sin((beyond + (wearNoise(gp * vec2(0.3, 0.12) + 71.0) - 0.5) * 1.6) * ${f((Math.PI * 2) / 0.42)});
      // 铺进去的河砾石,比当地的碎石浅、偏黄,和沥青一眼分得开。
      vec3 pebbles = vec3(${RUNOFF.bedColor.map(f).join(', ')}) * gravelTone(gp * 0.8) * (0.86 + 0.3 * wearNoise(gp * vec2(0.16, 0.06) + 83.0));
      ground = mix(ground, pebbles * (1.0 + 0.07 * rakeWave * rakeFade), bed);
      roadRelief = mix(roadRelief, rakeWave * 0.012 * rakeFade, bed);
      roadMask = max(roadMask, bed * rakeFade);
    }

    diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * ground, looseGround);
    // 沥青比旁边的土高出几厘米,边沿底下总有一道阴影,没有它两种材料像印在同一张纸上。
    diffuseColor.rgb *= 1.0 - 0.5 * thinMark(beyond - pavedTo + ragged - 0.05, 0.035);
  }

  vec3 paintGrain = mix(vec3(1.0), grain, 0.35);

  // 路肩红白条:边线外侧那一米,只在弯里。红白沿弧长交替;用三角波而不是
  // fract 取阈值,远处才能按像素宽度抗锯齿,不闪。
  float kerbBand = markBand(side, uMarkHalfWidth, uMarkHalfWidth + uMarkKerbWidth);
  float wave = abs(fract(arc / (2.0 * uMarkKerbStripe)) - 0.5) * 2.0;
  float white = clamp((wave - 0.5) / max(fwidth(wave), 1e-4) + 0.5, 0.0, 1.0);
  vec3 kerbColor = mix(uMarkKerbRed, uMarkPaint, white);
  // 每个弯都有车轮骑上去:靠路面这半边磨出灰底、蹭满黑胶,外半边落灰。崭新的红白条只有模型里才有。
  float kerbAcross = clamp((side - uMarkHalfWidth) / uMarkKerbWidth, 0.0, 1.0);
  float kerbScuff = wearNoise(vec2(arc * 0.22, side * 5.0)) * 0.6 + wearNoise(vec2(arc * 1.7, side * 11.0) + 23.0) * 0.4;
  float kerbBlack = (1.0 - smoothstep(0.1, 0.8, kerbAcross)) * smoothstep(0.32, 0.72, kerbScuff);
  float kerbBare = smoothstep(0.62, 0.72, wearNoise(vec2(arc * 3.1, side * 9.0) + 47.0)) * (1.0 - 0.5 * kerbAcross);
  kerbColor = mix(kerbColor, vec3(0.2, 0.195, 0.185), 0.6 * kerbBare);
  kerbColor = mix(kerbColor, uMarkShoulder, 0.22 * smoothstep(0.4, 0.8, wearNoise(vec2(arc * 0.6, side * 3.0) + 9.0)));
  kerbColor *= 1.0 - 0.55 * kerbBlack;
  /*
   * 红白条是一块块混凝土,往外翘、横着一道道棱。坡是真抬起来的(见 kerbMesh.ts),
   * 棱太细,只做进法线;块和块、块和路面之间的缝是黑的。
   */
  float ribFade = 1.0 - smoothstep(0.06, 0.2, footprint);
  float kerbOnly = kerbBand * kerbOn;
  float rib = 0.5 + 0.5 * cos(arc * ${f((Math.PI * 2) / 0.3)});
  roadRelief = mix(roadRelief, rib * 0.012 * ribFade + chip * 0.002, kerbOnly);
  roadMask = max(roadMask, kerbOnly);
  kerbColor *= mix(1.0, 0.8 + 0.28 * rib, ribFade);
  float blockGap = abs(fract(arc / uMarkKerbStripe + 0.5) - 0.5) * uMarkKerbStripe;
  kerbColor *= 1.0 - 0.6 * max(thinMark(blockGap, 0.012), thinMark(side - uMarkHalfWidth, 0.018));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * kerbColor * paintGrain, kerbBand * kerbOn);

  // 红白条外面的绿漆带:刷在硬边上,靠外的一侧被带上来的碎石盖掉一些。
  float apron = markBand(side, uMarkHalfWidth + uMarkKerbWidth, uMarkHalfWidth + uMarkKerbWidth + ${TRACK.kerbMargin.toFixed(3)});
  float apronWear = 0.45 + 0.5 * smoothstep(0.2, 0.55, wearNoise(vec2(arc * 0.5, lateral * 2.3)));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * uMarkApron * paintGrain, apron * kerbOn * apronWear * (1.0 - looseGround));

  // 边线:紧贴路面边缘内侧。漆面只透出一部分颗粒。
  float edge = markBand(side, uMarkHalfWidth - uMarkEdgeWidth, uMarkHalfWidth) * lineEnabled;
  // 起跑/终点线:弧长 0 处横跨路面。
  float start = markBand(arc, 0.0, uMarkStartDepth) * step(side, uMarkHalfWidth) * lineEnabled;

  // 发车格:前横线 + 两条往后伸的短边。弧长绕回到 [-L/2, L/2] 再比,
  // 起跑线后面的格子弧长接近整圈长度。
  float grid = 0.0;
  // 整圈路面只有起跑线附近几十米有格子,其余像素不进这个循环:软件渲染下
  // 这一段占了路面着色的可见份额(实测每帧 +7% → 见 HANDOFF)。
  float fromStart = arc - uMarkLength * floor(arc / uMarkLength + 0.5);
  if (abs(fromStart) < uMarkGridReach)
  for (int i = 0; i < ${GRID_SLOTS}; i++) {
    float along = arc - uMarkGrid[i].x;
    along -= uMarkLength * floor(along / uMarkLength + 0.5);
    float across = lateral - uMarkGrid[i].y;
    float front = markBand(along, 0.0, uMarkGridBox.x) * markBand(across, -uMarkGridBox.y, uMarkGridBox.y);
    float sides = markBand(along, -uMarkGridBox.z, uMarkGridBox.x) *
      (markBand(across, -uMarkGridBox.y, -uMarkGridBox.y + uMarkGridBox.x) +
       markBand(across, uMarkGridBox.y - uMarkGridBox.x, uMarkGridBox.y));
    grid = max(grid, max(front, sides));
  }

  // 漆面磨损:边线一段段掉漆、发灰,不是一条崭新的白线。
  float paintWear = 0.55 + 0.45 * smoothstep(0.25, 0.6, wearNoise(vec2(arc * 0.35, lateral * 1.7)));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * uMarkPaint * paintGrain, max(edge * paintWear, grid * lineEnabled));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * uMarkStart * paintGrain, start);
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
// 碎石和土没有沥青那层光泽;下雨时也渗水,不像沥青那样积出镜面。
roughnessFactor = mix(roughnessFactor, 0.95 * mix(1.0, roughness, 0.4), looseGround);
// roughness 这个 uniform 在干路面上是 1,越湿越低(applyTrackDamp)。
float roadDry = max(smoothstep(0.55, 1.0, roughness), 1.0 - roadWet);
float dryRoughness = clamp(roughnessFactor / max(roughness, 0.05) * 1.12, 0.88, 1.0);
roughnessFactor = mix(mix(roughnessFactor, dryRoughness, roadDry), roughnessFactor, looseGround);
// 灌缝胶比沥青光滑,迎光时是一条条发亮的线。
roughnessFactor = mix(roughnessFactor, 0.55 * mix(1.0, roughness, 0.6), roadSealed * 0.8);
// 赛线干得快、线外和积水滑:粗糙度的比值同上,积水直接压到镜面。
if (uWetOff > 0.0) {
  float roughRatio = mix(1.0, ${f(WEATHER.dampRoughness)}, wetLocal) / mix(1.0, ${f(WEATHER.dampRoughness)}, uWetOff);
  roughnessFactor *= mix(1.0, roughRatio, roadMask);
  roughnessFactor = mix(roughnessFactor, ${f(WET_ROAD.puddleRoughness)}, puddleMask);
}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  // 上面那几层起伏是米为单位的高度,按屏幕导数换成法线(和 three 的 bumpMap 同一个算法)。
  vec3 px = dFdx(-vViewPosition);
  vec3 py = dFdy(-vViewPosition);
  vec3 r1 = cross(py, nonPerturbedNormal);
  vec3 r2 = cross(nonPerturbedNormal, px);
  float det = dot(px, r1) * faceDirection;
  // 高度在路边不清零、只遮掉结果:清零的话路缘石边上会切出一圈假台阶。
  vec3 slope = roadMask * sign(det) * (dFdx(roadRelief) * r1 + dFdy(roadRelief) * r2);
  normal = normalize(abs(det) * normal - slope);
}`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
/*
 * 掠射角的菲涅耳反射:真实沥青的石子互相遮挡,几乎没有镜面;而标准材质在掠射角
 * 总会升到全反射,整条路对着天空就是一面磨砂玻璃。干的时候压掉,湿的时候水膜填平
 * 了石子,反射留着。
 */
// 路肩的碎石和土不积水膜,干湿都没有镜面。
float roadShine = mix(0.7, 0.3, max(roadDry * (1.0 - roadSealed), looseGround));
material.specularColor *= roadShine;
material.specularColorBlended *= roadShine;
material.specularF90 = roadShine;`,
      );
  };
  // 不同的 onBeforeCompile 要有不同的缓存键,否则 three 会把别的材质编好的程序拿来复用。
  material.customProgramCacheKey = () => 'driftline-road-markings';
}

/**
 * 把路面改成潮湿的样子。`damp` 是 0..1(见 `game/weather.ts`)。
 *
 * 湿沥青**又暗又亮** —— 水膜填平了表面的孔隙,反射变强而漫反射变弱。这两件
 * 事必须一起做:只调暗会变成"脏路面",只调亮会变成"塑料路面"。
 *
 * 做成**事后调用**而不是造网格时传参,是为了不动 `World` 里随机数的取用
 * 顺序:天气本身要消耗一次 `rng.fork()`,如果排在赛道生成之前,同一个 seed
 * 会生成出**另一条赛道** —— 精选赛道的目标时间、玩家存的最佳圈全部作废。
 * 所以天气那次取数排在构造函数最后,路面湿度只能回过头来抹。
 */
/**
 * 把赛线、积水的湿度写进路面的 uniform。`applyTrackDamp()` 管整路的暗和糙,这里管赛线
 * 比线外干多少、水在哪里积。逻辑在 `game/wetRoad.ts`,这里只搬数。
 */
export function applyRoadWet(track: Group, wetness: RoadWetness, field: WetRoadField): void {
  track.traverse((child) => {
    if (!(child instanceof Mesh) || child.userData['roadSurface'] !== true) {
      return;
    }
    const wet = roadWetByMaterial.get(child.material as Material);
    if (wet === undefined) {
      return;
    }
    wet.uWetOff.value = clamp(wetness.offDamp, 0, 1);
    wet.uWetLine.value = clamp(wetness.lineDamp, 0, 1);
    wet.uPuddleFill.value = clamp(wetness.fill, 0, 1);
    wet.uPuddles.value = field.packed;
  });
}

export function applyTrackDamp(track: Group, damp: number): void {
  const wet = clamp(damp, 0, 1);
  if (wet <= 0) {
    return;
  }
  /*
   * **按标记遍历,不要按名字点名。**
   *
   * 上一版写死了 `getObjectByName('track-ribbon')`,而维修道那一轮多铺了一块
   * `pit-surface` —— 于是潮湿赛道上维修道是干的,紧挨着湿赛道,一眼就看出来
   * (seed 5,damp 0.79)。**点名式的写法没法在加新路面时提醒任何人**,所以
   * 改成认 `userData.roadSurface` 这个标记:漏打标记会被单测抓到
   * (它断言打了标记的不止一块,而且每一块都真的变湿了)。
   */
  track.traverse((child) => {
    if (!(child instanceof Mesh) || child.userData['roadSurface'] !== true) {
      return;
    }
    const material = child.material as MeshStandardMaterial;
    material.color.setScalar(1 - WEATHER.dampDarken * wet);
    material.roughness = lerp(1, WEATHER.dampRoughness, wet);
  });
}
