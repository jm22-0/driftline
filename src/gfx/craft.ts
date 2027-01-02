import {
  BackSide,
  BoxGeometry,
  CatmullRomCurve3,
  type BufferGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Texture,
  TubeGeometry,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BodyShape,
  CAR_COLORS,
  VISUAL_WHEEL_R,
  createBodyGeometry,
  createCabinGeometry,
} from './carBody';
import { createArchBacks, createArchLiners, createWheels } from './carWheels';
import { Part } from './carShell';
import { addInterior } from './carInterior';
import { addLamps, tailCoverMaterial } from './carLamps';
import { addRear } from './carRear';
import { addAero } from './carAero';
import { addAeroKit } from './carKit';
import { addMud, type CarMud } from './carMud';
import { addLivery, type Livery } from './carLivery';
import { type CarStyle, PLAYER_STYLE } from './carStyles';
import { Rng } from '../core/rng';
import type { Steps } from '../core/steps';
import type { DamageZones } from '../game/condition';
import { clamp } from '../core/mathx';
import { type CarPart, carveParts, hang, splitBumper, strain } from './carParts';
import { CarDamageRig, type DamageTarget, type Denting } from './carDamage';
import { wet } from './rainSurface';
import { Windscreen } from './windscreen';
import { addGlassCracks, addScuffs, crackedLensTexture, insideCracks } from './carScuffs';
import { addCarbonRoof, addSeams, addTrim, mirrorGlass } from './carTrim';
import type { MirrorOutline } from './cockpit';
import { CRAFT, DAMAGE_LOOK, EXTRAS, PAINT } from '../game/tuning';
import { type Palette, createPalette } from './palette';

/**
 * 车辆造型的对外接口,车头朝 +Z。几何在 `carBody.ts`。
 *
 * **所有尺寸都从 `CAR` 推,不写死。** 轮距/轴距/轮半径/悬挂行程是物理在用的
 * 同一组数,造型必须跟着它们走 —— 否则轮子会浮在地上或者陷进路面。
 */
export interface Craft {
  readonly group: Group;
  /**
   * 尾灯亮度,0..1。0 是滑行,1 是全速全油门。
   *
   * 只改亮度、不改几何:尾灯是车尾的局部坐标,拿 scale 拉长会把它拽向原点、
   * 穿进车身里。
   */
  /** 刹车灯。 */
  setBraking(on: boolean): void;
  /**
   * 按分区损伤变形、刮漆、碎灯碎玻璃、掉零件。每帧调用即可,变化够大才重算;归零完全复原。
   * `spots` 是每个区撞在哪儿,不给就当正中间。`slice` 是一次最多重算几个顶点,见 `CarDamageRig.update()`。
   *
   * 返回钣金算到哪儿了,几辆车一起撞时 `World` 靠它错开。
   */
  setDamage(zones: DamageZones, spots?: DamageZones, slice?: number): Denting;
  /** 左右后视镜还牢不牢。 */
  mirrorFirm(side: 'mirrorLeft' | 'mirrorRight'): boolean;
  /** 雨天才有。 */
  readonly windscreen: Windscreen | null;
  /** 会掉的零件。 */
  readonly parts: readonly CarPart[];
  /** 刚掉下来、还没人领走的零件。`World` 每帧取走,扔到赛道上。 */
  readonly fallen: CarPart[];
  /**
   * 摆放一个车轮。**每帧四次,不许在这里分配对象。**
   *
   * @param index 与 `Vehicle.wheelViews` 同序:前右、前左、后右、后左
   * @param suspensionLength 悬挂长度(米),安装点到**接地点**
   * @param steerAngle 前轮转角(弧度,正 = 左);后轮传 0
   * @param rollAngle 累计滚转角(弧度)
   */
  setWheel(index: number, suspensionLength: number, steerAngle: number, rollAngle: number): void;
  /** 夜里开大灯。返回的亮度由 `headlight` 读,撞碎了是 0。 */
  setNight(on: boolean): void;
  /** 大灯照得出多少光 0..1。 */
  readonly headlight: number;
  /** 左尾灯这一帧有多亮(乘在尾灯基色上)。 */
  readonly tailGlow: number;
  /** 刹车盘烧红的程度 0..1。 */
  setBrakeGlow(level: number): void;
  /** 隔着玻璃看的那套内饰。第一人称换成精细座舱时要藏掉。 */
  readonly interior: Mesh;
  /** 车顶和立柱的内衬,第一人称里换成绒布。 */
  readonly liner: Mesh;
  /** 左后视镜的镜片,第一人称在上面贴后视画面。 */
  readonly mirrorGlass: MirrorOutline;
  /** 释放这辆车独占的 GPU 资源(几何与材质都是逐车现造的)。 */
  dispose(): void;
}

/** 雨天的车:漆面挂水珠,挡风玻璃上有雨刮。`sky`、`road` 是水珠里映的天和地。 */
export interface CraftRain {
  readonly strength: number;
  readonly sky: Color;
  readonly road: Color;
}

/** 造一辆车。造型全部由代码生成(`carBody.ts`),不读任何素材文件。 */
export function createCraft(_rng: Rng, palette: Palette, style: CarStyle = PLAYER_STYLE, rain: CraftRain | null = null, livery: Livery | null = null, mud: CarMud | null = null): Craft {
  const shape = new BodyShape(style);
  const group = new Group();
  group.name = 'craft';

  // 底漆分金属漆和素色漆,外面盖一层光滑的清漆,见 `PAINT`。
  const flakes = copyOf('flake', flakeNormalTexture);
  const base = palette.craftSolid === true ? PAINT.solid : PAINT.metallic;
  const paint = new MeshPhysicalMaterial({
    color: palette.craftHull.clone().multiplyScalar(base.gain),
    roughness: base.roughness,
    metalness: base.metalness,
    normalMap: flakes,
    normalScale: new Vector2(base.flake, base.flake),
    // 清漆层不受颗粒影响(clearcoatNormalMap 留空 = 光滑),反射清晰锐利。
    clearcoat: 1,
    clearcoatRoughness: PAINT.clearcoatRoughness,
  });
  // 黑色塑料件:细颗粒的粗糙度起伏(皮纹),不是一块均匀的哑光黑。
  const trim = new MeshStandardMaterial({
    color: CAR_COLORS.trim,
    roughness: 1,
    roughnessMap: copyOf('grain', grainTexture),
    metalness: 0,
  });
  // 灯腔底板:不带清漆,反光交给外面那层灯罩,底板自己亮了就读不出深度。
  const lamp = new MeshStandardMaterial({ color: CAR_COLORS.lamp, roughness: 0.42, metalness: 0.55 });
  /*
   * 尾灯走 MeshBasicMaterial:亮度推进线性 HDR,跨过 bloom 阈值时自己烧出
   * 光晕(见 `CRAFT` 的注释)。
   */
  const tailLamp = new MeshBasicMaterial({ color: CAR_COLORS.tailLamp });
  /*
   * 玻璃半透明:不透明的深色玻璃就是一块黑壳,车看起来是实心玩具。透过玻璃
   * 看到座椅和方向盘的剪影,是「这是一辆能坐人的车」最直接的信号。
   * 反射靠清漆层,透射只给一部分(真车侧窗也有隐私膜)。
   */
  const [tintR, tintG, tintB, density] = EXTRAS.tint[style.tint ?? 0] ?? EXTRAS.tint[0];
  const glass = new MeshPhysicalMaterial({
    color: new Color(tintR, tintG, tintB),
    roughness: 0.03,
    metalness: 0,
    // 反射只由清漆那一层给:两层都反,天空叠两遍,深色玻璃看着发灰。
    specularIntensity: 0.15,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: density,
  });
  // 车尾撞坏时右半边尾灯单独熄掉。
  const tailLampRight = tailLamp.clone();
  const grille = new MeshStandardMaterial({ map: copyOf('honeycomb', honeycombTexture), roughness: 0.55, metalness: 0.2 });
  // 日行灯:白天也亮,前脸最容易被认出的特征。
  const [r, g, b] = EXTRAS.lamps[style.lamps ?? 0] ?? EXTRAS.lamps[0];
  // 换了颜色的灯不能按原来那么亮画:一过曝,什么颜色都是白的。
  const tinted = (style.lamps ?? 0) > 0;
  const top = Math.max(r, g, b) / 1.25;
  const lampColour = tinted ? new Color((r / top) * (r / top), (g / top) * (g / top), (b / top) * (b / top)) : CAR_COLORS.daytimeLight;
  const drl = new MeshBasicMaterial({ color: lampColour });
  const housing = new MeshPhysicalMaterial({
    color: CAR_COLORS.housing,
    roughness: 0.2,
    metalness: 0.2,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
  });
  const reflector = new MeshStandardMaterial({ color: CAR_COLORS.reflector, roughness: 0.15, metalness: 1 });
  const byPart: Record<Part, Material> = {
    [Part.Paint]: paint,
    [Part.Trim]: trim,
    [Part.Lamp]: lamp,
    [Part.TailLamp]: tailLamp,
    [Part.Glass]: glass,
    [Part.Grille]: grille,
    [Part.Drl]: drl,
    [Part.TailLampRight]: tailLampRight,
    [Part.TailHousing]: housing,
    [Part.Reflector]: reflector,
  };
  const materials = Object.values(byPart);
  addScuffs(paint);
  addScuffs(trim);
  // 黑车顶用的也是它。
  addScuffs(housing);
  if (style.carbon === 2) addCarbonRoof(housing, style);
  const glassDamage = addGlassCracks(glass);
  if (mud !== null) {
    for (const material of [paint, trim, housing]) addMud(material, mud, 'body');
    addMud(glass, mud, 'glass');
  }

  addSeams(paint, shape);
  if (livery !== null) addLivery(paint, style, livery);
  if (rain !== null) wet(paint, 'RAIN_BEADS');

  const [bodyShell, cabinShell] = shells(shape) as [BufferGeometry, BufferGeometry];
  // 灯具要照着变形前的车壳摆,所以赶在损伤装置切细它之前。
  const tailCover = tailCoverMaterial();
  const headCover = addLamps(group, style, bodyShell, {
    chrome: reflector,
    trim,
    drl,
    tailLeft: tailLamp,
    tailRight: tailLampRight,
    tailCover,
  });
  const [shellRest, shellBumper] = splitShell(style, bodyShell);
  const panels = [shellRest, cabinShell, shellBumper].map((geometry) => {
    const mesh = new Mesh(geometry, materials);
    // 车身投影是唯一真实的高度参照,必须投也必须接(自阴影)。
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  });
  const liners = createArchLiners(shape);
  // 不投影的话,低太阳从两边轮拱之间穿过去,车影里漏出几道弧形的亮缝。
  liners.traverse((child) => {
    child.castShadow = true;
  });
  group.add(liners);
  const bay = createCrashBay(shellRest);
  bay.front.add(createArchBacks(shape));
  group.add(bay.group);

  addTrim(group, shape, [bodyShell, cabinShell], paint, trim, rain === null);
  bodyShell.dispose();
  const interior = addInterior(group, shape);
  // 车顶和立柱的内衬:车壳只有朝外的一面,从车窗看进去顶棚和对面的立柱会是透明的。
  const lining = new MeshStandardMaterial({ color: CAR_COLORS.trim, roughness: 0.95, side: BackSide });
  const none = new MeshBasicMaterial({ visible: false });
  const liner = new Mesh(
    liningGeometry(cabinShell),
    materials.map((_, part) => (part === Part.Glass ? none : lining)),
  );
  group.add(liner);
  const crackPane = new Mesh(liner.geometry.clone(), materials.map(() => none as Material));
  (crackPane.material as Material[])[Part.Glass] = insideCracks(glassDamage);
  crackPane.name = 'inner-cracks';
  crackPane.visible = false;
  // 雨珠在它外面。
  crackPane.renderOrder = 3;
  group.add(crackPane);
  const kit = style.aero !== undefined && addAero(group, { paint, trim }, style.aero);
  // 套件拿不到时退回简单的;只剩尾翼那一半的,前面本来就要另装。
  if (!kit || style.aero === 'wing') addAeroKit(group, shape, trim);
  addRear(group, shape, { trim, paint, tailLamp }, palette.craftHull, livery?.number);

  mergeSmallParts(group);
  const model = rain === null ? style : wetModel(style);
  const parts = carveParts(group, model, panels[2] ?? null);
  const fallen: CarPart[] = [];
  let windscreen: Windscreen | null = null;
  if (rain !== null) {
    windscreen = new Windscreen(cabinShell, rain.strength, rain.sky, rain.road);
    group.add(windscreen.group);
  }

  // 轮子是 Group、还没挂上来,不在这张表里 —— 钣金变形,轮子不动。
  const targets: DamageTarget[] = [];
  for (const child of [...group.children, ...parts.flatMap((part) => part.meshes)]) {
    if (child instanceof Mesh && child.userData['damage'] !== 'fixed') {
      targets.push({ mesh: child, decal: child.userData['damage'] === 'decal' });
    }
  }
  if (windscreen !== null) targets.push({ mesh: windscreen.glass, decal: true });
  const rig = new CarDamageRig(model, targets);
  // 碎掉的灯罩。换下来的那一份不在场景树上,释放时要单独管。
  const cracked = new MeshPhysicalMaterial({ map: crackedLensTexture(), roughness: 0.3, transparent: true, depthWrite: false });
  const clearCover = headCover?.material as Material | undefined;
  let frontBroken = false;
  let leftBroken = false;
  let rightBroken = false;
  let night = false;
  const lightLamps = (): void => {
    const drive = frontBroken ? 0.02 : night && !tinted ? CRAFT.nightLampGain : 1;
    drl.color.copy(lampColour).multiplyScalar(drive);
    reflector.color.copy(CAR_COLORS.reflector).multiplyScalar(frontBroken ? 0.2 : 1);
  };

  const glow = new Color();
  const wheels = createWheels(group, style.wheel, mud);
  const bends = new Float32Array(wheels.nodes.length);

  return {
    group,
    interior,
    liner,
    mirrorGlass: mirrorGlass(shape),
    setBraking(on: boolean): void {
      glow.copy(CAR_COLORS.tailLamp).multiplyScalar(on ? CRAFT.brakeLampGain : night ? CRAFT.nightTailGain : CRAFT.tailLampGain);
      tailLamp.color.copy(glow);
      tailLampRight.color.copy(glow);
      tailCover.emissive.copy(CAR_COLORS.tailLamp).multiplyScalar(on && !(leftBroken && rightBroken) ? CRAFT.brakeCoverGlow : 0);
      // 碎掉的那半边只剩一点红塑料的底色。
      if (leftBroken) tailLamp.color.copy(CAR_COLORS.tailLamp).multiplyScalar(0.03);
      if (rightBroken) tailLampRight.color.copy(CAR_COLORS.tailLamp).multiplyScalar(0.03);
    },
    parts,
    fallen,
    windscreen,
    setNight(on: boolean): void {
      night = on;
      lightLamps();
    },
    get tailGlow(): number {
      return tailLamp.color.r / CAR_COLORS.tailLamp.r;
    },
    get headlight(): number {
      return night ? (frontBroken ? 0.12 : 1) : 0;
    },
    mirrorFirm: (side) => !parts.some((part) => part.name === side && (part.gone || part.node.position.lengthSq() > 0)),
    setDamage(zones: DamageZones, spots: DamageZones = NO_SPOTS, slice?: number): Denting {
      const dent = rig.update(zones, spots, slice);
      if (dent === 'done') {
        for (const part of parts) {
          const load = strain(part.name, zones, spots);
          hang(part, load);
          if (load >= 1 && !part.gone) fallen.push(part);
          part.gone = load >= 1;
          part.node.visible = !part.gone;
          if (part.name === 'bumper') bay.front.visible = load > DAMAGE_LOOK.loose;
        }
        // 掉漆最狠的地方也到不了区损伤以上,所以没到这个数就不会有缺口。
        bay.front.visible ||= zones.front > DAMAGE_LOOK.tear;
        bay.rear.visible = zones.rear > DAMAGE_LOOK.tear;
        bay.group.visible = bay.front.visible || bay.rear.visible;
        const { glassCrack, glassGone } = DAMAGE_LOOK;
        const crack = (amount: number): number => clamp((amount - glassCrack) / (glassGone - glassCrack), 0, 1);
        // 车顶一塌,四面的玻璃都跟着碎。
        const top = zones.roof ?? 0;
        glassDamage.cracks.set(crack(Math.max(zones.front, top)), crack(Math.max(zones.rear, top)), crack(Math.max(zones.left, top)), crack(Math.max(zones.right, top)));
        // 车顶压下来,人缩在座椅里;不挪头盔会从瘪下去的车顶里戳出来。
        interior.position.y = 0 - DAMAGE_LOOK.roofDuck * top;
        crackPane.visible = Math.max(zones.front, zones.rear, zones.left, zones.right, top) > glassCrack;
        glassDamage.roof.set(crack(top), (spots.roof ?? 0) < 0 ? -1 : 1);
        glassDamage.at.set(spots.front * 0.4 - 0.15, spots.rear * 0.4 + 0.15);
      }
      bendWheels(bends, wheels.nodes, zones, spots);
      // 撞在哪边就碎哪边,撞烂了两边都碎。
      const rear = zones.rear > DAMAGE_LOOK.lampBreak;
      const both = zones.rear > DAMAGE_LOOK.glassGone && Math.abs(spots.rear) < 0.4;
      leftBroken = rear && (both || spots.rear > 0);
      rightBroken = rear && (both || spots.rear <= 0);
      if (leftBroken) tailLamp.color.copy(CAR_COLORS.tailLamp).multiplyScalar(0.03);
      if (rightBroken) tailLampRight.color.copy(CAR_COLORS.tailLamp).multiplyScalar(0.03);
      const front = zones.front > DAMAGE_LOOK.lampBreak;
      if (front !== frontBroken) {
        frontBroken = front;
        if (headCover !== null && clearCover !== undefined) headCover.material = front ? cracked : clearCover;
        lightLamps();
      }
      return dent;
    },
    setBrakeGlow: (level) => wheels.setBrakeGlow(level),
    setWheel(index: number, suspensionLength: number, steerAngle: number, rollAngle: number): void {
      const node = wheels.nodes[index];
      if (node === undefined) {
        return;
      }
      /*
       * 轮心高度 = 轮半径 − 悬挂长度:`suspensionLength` 是安装点(y = 0)到
       * **接地点**的距离。写错就是轮子浮在路面上或陷进沥青里,只有看图才发现。
       */
      node.steer.position.y = VISUAL_WHEEL_R - suspensionLength;
      const { camber, toe, wobble, back } = DAMAGE_LOOK.wheel;
      const bend = bends[index] ?? 0;
      const side = Math.sign(node.steer.position.x);
      // 撞歪的轮子:上面往里倒,前轮往外撇、往后顶,轮辋不圆了,转起来晃。
      node.steer.rotation.set(0, steerAngle + (node.home > 0 ? side * toe * bend : 0), side * camber * bend, 'YXZ');
      node.steer.position.z = node.home - Math.sign(node.home) * back * bend;
      node.roll.rotation.set(rollAngle, 0, wobble * bend);
    },
    dispose(): void {
      // 几何、材质、贴图全是这辆车现造的,整棵树扫掉。`material.dispose()` 不带走贴图,要逐张放。
      const seen = new Set<object>();
      const free = (thing: { dispose(): void }): void => {
        if (seen.has(thing)) return;
        seen.add(thing);
        thing.dispose();
      };
      const freeMaterial = (material: Material): void => {
        // 反射图是全场共用的,归 `CarReflections` 管。
        for (const [key, value] of Object.entries(material)) if (value instanceof Texture && key !== 'envMap') free(value);
        free(material);
      };
      // 灯罩两份材质换着用,总有一份不在树上。
      freeMaterial(cracked);
      if (clearCover !== undefined) freeMaterial(clearCover);
      group.traverse((child) => {
        if (!(child instanceof Mesh)) return;
        free(child.geometry as BufferGeometry);
        for (const material of [child.material].flat() as Material[]) freeMaterial(material);
      });
    },
  };
}

/**
 * 车壳和座舱的网格,按车型存一份母版。切轮廓一台车要几十毫秒,同场八台车(外加
 * 幽灵)各切一遍,开局就多等将近一秒。拿到的是拷贝:每辆车要单独变形、单独释放。
 */
const shellMasters = new WeakMap<CarStyle, readonly BufferGeometry[]>();

/** 这种车型的车壳(不带前保险杠)和座舱,没变形的那一份。**只读**,别的车在共用。 */
export function shellsOf(style: CarStyle): readonly BufferGeometry[] {
  if (!shellMasters.has(style)) shells(new BodyShape(style)).forEach((copy) => copy.dispose());
  const [body, cabin] = shellMasters.get(style) ?? [];
  if (body === undefined || cabin === undefined) return [];
  return [splitMaster(style, body)[0], cabin];
}

/** 切好的 [车壳其余部分, 前保险杠],同样按车型存。 */
const splitMasters = new WeakMap<CarStyle, [BufferGeometry, BufferGeometry]>();

function splitMaster(style: CarStyle, shell: BufferGeometry): [BufferGeometry, BufferGeometry] {
  let masters = splitMasters.get(style);
  if (masters === undefined) {
    masters = splitBumper(shell);
    splitMasters.set(style, masters);
  }
  return masters;
}

function splitShell(style: CarStyle, shell: BufferGeometry): [BufferGeometry, BufferGeometry] {
  const [rest, bumper] = splitMaster(style, shell);
  return [rest.clone(), bumper.clone()];
}

/**
 * 把这些车型要按型号存的网格先做好,一步一步来:每次 `next()` 只做一小块,之间留给界面画一帧。
 * 八台车一口气造完要占住主线程好几秒(慢机器上),点了赛道就卡在那儿。
 */
export function* preheatCars(styles: Iterable<CarStyle>): Steps<void> {
  for (const style of styles) {
    if (preheated.has(style)) continue;
    shells(new BodyShape(style)).forEach((copy) => copy.dispose());
    yield;
    shellsOf(style);
    yield;
    const palette = createPalette(new Rng(1));
    createCraft(new Rng(1), palette, style).dispose();
    preheated.add(style);
    yield;
  }
}

/** 已经做好的车型:车库里在后台做了一部分,造赛道时接着做剩下的,不用从头来。 */
const preheated = new Set<CarStyle>();

const NO_SPOTS: DamageZones = { front: 0, rear: 0, left: 0, right: 0 };

/** 保险杠裂开、掉了以后露出来的东西:防撞梁、吸能盒、散热器、消音器,和车壳的内面。平时整组不画。 */
function createCrashBay(shell: BufferGeometry): { readonly group: Group; readonly front: Group; readonly rear: Group } {
  const group = new Group();
  group.name = 'crash-bay';
  group.visible = false;
  const front = new Group();
  const rear = new Group();
  group.add(front, rear);
  let bay = front;
  const dark = new MeshStandardMaterial({ color: 0x141516, roughness: 0.9 });
  // 车壳的里面是没上面漆的底漆,不是纯黑:黑到底的话,掉了保险杠的车头就是一个洞。
  const inside = new Mesh(shell, new MeshStandardMaterial({ color: 0x34363a, roughness: 0.95, side: BackSide }));
  inside.receiveShadow = true;
  const grain = copyOf('grain', grainTexture);
  const alloy = new MeshStandardMaterial({ color: 0x9a9da1, roughness: 0.75, metalness: 0.6, roughnessMap: grain });
  const steelwork = new MeshStandardMaterial({ color: 0x3f4246, roughness: 0.7, metalness: 0.3, roughnessMap: grain });
  const core = new MeshStandardMaterial({ map: copyOf('honeycomb', honeycombTexture), color: 0xffffff, roughness: 0.5, metalness: 0.5 });
  const rubber = new MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.65 });
  const box = (material: Material, x: number, y: number, z: number, w: number, h: number, d: number): Mesh => {
    const mesh = new Mesh(new BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    bay.add(mesh);
    return mesh;
  };
  const tube = (material: Material, radius: number, ...points: readonly (readonly [number, number, number])[]): void => {
    const path = new CatmullRomCurve3(points.map(([x, y, z]) => new Vector3(x, y, z)));
    const mesh = new Mesh(new TubeGeometry(path, 18, radius, 8), material);
    mesh.receiveShadow = true;
    bay.add(mesh);
  };
  group.add(inside);
  // 防火墙和两根前纵梁。
  box(steelwork, 0, -0.06, 1.42, 1.3, 0.44, 0.02);
  for (const x of [-0.46, 0.46]) box(steelwork, x, -0.07, 1.5, 0.08, 0.12, 0.2);
  // 散热器被顶得往后歪,上下各有一条水室。
  const radiator = box(core, 0, -0.09, 1.55, 0.72, 0.26, 0.045);
  radiator.rotation.set(-0.16, 0.05, 0.03);
  for (const [y, z] of [[0.05, 1.527], [-0.23, 1.572]] as const) box(alloy, 0, y, z, 0.76, 0.035, 0.06).rotation.set(-0.16, 0.05, 0.03);
  for (const x of [-0.385, 0.385]) box(dark, x, -0.09, 1.55, 0.04, 0.3, 0.07).rotation.set(-0.16, 0.05, 0.03);
  // 吸能盒压成手风琴。
  for (const x of [-0.46, 0.46]) {
    for (let k = 0; k < 4; k++) box(alloy, x + (k % 2 === 0 ? 0.006 : -0.006), -0.07, 1.6 + k * 0.014, k % 2 === 0 ? 0.1 : 0.084, k % 2 === 0 ? 0.11 : 0.094, 0.013);
  }
  // 撞过的梁不是直的。
  for (const side of [-1, 1]) {
    const beam = [0.03, -0.03].map((y) => box(alloy, side * 0.3, -0.07 + y, 1.655, 0.64, 0.036, 0.04));
    for (const bar of beam) bar.rotation.y = side * 0.1;
    box(steelwork, side * 0.3, -0.07, 1.645, 0.62, 0.03, 0.02).rotation.y = side * 0.1;
    // 大灯后面的支架,往下伸到前唇的拉杆,轮子前面的小油冷器和风道。
    box(steelwork, side * 0.62, 0.02, 1.52, 0.05, 0.2, 0.05).rotation.x = 0.3;
    tube(alloy, 0.009, [side * 0.34, -0.06, 1.62], [side * 0.36, -0.2, 1.6], [side * 0.4, -0.29, 1.56]);
    box(core, side * 0.61, -0.12, 1.5, 0.2, 0.2, 0.03).rotation.y = side * 0.55;
    for (const y of [-0.01, -0.23]) box(alloy, side * 0.61, y, 1.5, 0.21, 0.022, 0.04).rotation.y = side * 0.55;
    tube(rubber, 0.026, [side * 0.36, 0.02, 1.56], [side * 0.47, 0.04, 1.58], [side * 0.56, -0.03, 1.55], [side * 0.6, -0.04, 1.5]);
  }
  // 扯断的线束垂在外面。
  tube(rubber, 0.006, [-0.56, 0.06, 1.6], [-0.5, -0.08, 1.67], [-0.53, -0.2, 1.68], [-0.47, -0.26, 1.67]);
  tube(rubber, 0.005, [0.5, 0.05, 1.62], [0.42, -0.02, 1.7], [0.45, -0.16, 1.7]);
  // 吸能泡沫,撞碎了一截。
  const foam = new MeshStandardMaterial({ color: 0x55585c, roughness: 1 });
  box(foam, -0.26, -0.07, 1.685, 0.46, 0.08, 0.03).rotation.set(0.05, -0.1, 0.03);

  bay = rear;
  box(dark, 0, -0.02, -1.6, 1.46, 0.4, 0.02);
  for (const x of [-0.44, 0.44]) box(alloy, x, 0, -1.66, 0.09, 0.1, 0.14);
  for (const side of [-1, 1]) box(alloy, side * 0.31, 0, -1.72, 0.66, 0.11, 0.04).rotation.y = side * -0.07;
  // 排气的消音器横在梁底下。
  const steel = new MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.45, metalness: 0.7 });
  const muffler = new Mesh(new CylinderGeometry(0.085, 0.085, 0.62, 20), steel);
  muffler.rotation.z = Math.PI / 2;
  muffler.position.set(0, -0.17, -1.68);
  rear.add(muffler);
  mergeSmallParts(front);
  mergeSmallParts(rear);
  return { group, front, rear };
}

function shells(shape: BodyShape): BufferGeometry[] {
  let masters = shellMasters.get(shape.style);
  if (masters === undefined) {
    masters = [createBodyGeometry(shape), createCabinGeometry(shape)];
    shellMasters.set(shape.style, masters);
  }
  return masters.map((g) => g.clone());
}

const wetModels = new WeakMap<CarStyle, object>();

/** 雨天的车没有停着的雨刮,网格和干地的不一样,切好的零件不能共用(车库里是干的,进场可能下雨)。 */
function wetModel(style: CarStyle): object {
  const model = wetModels.get(style) ?? {};
  wetModels.set(style, model);
  return model;
}

/**
 * 把共用同一份材质的零碎件(钣金缝、尾灯灯珠、内饰)各并成一个网格。
 *
 * 一台车原来 116 个网格,主画面和速度缓冲各画一遍;同场 8 台车就是一千多次绘制调用。
 * 只并不投影、不透明、材质不会单独换掉的:前灯透镜撞碎时要单独藏,留着不动。
 */
function mergeSmallParts(group: Group): void {
  const batches = new Map<string, Mesh[]>();
  for (const child of group.children) {
    if (!(child instanceof Mesh) || Array.isArray(child.material)) continue;
    const material = child.material as Material;
    child.updateMatrix();
    if (child.castShadow || material.transparent || child.userData['separate'] === true || child.matrix.determinant() <= 0) {
      continue;
    }
    const geometry = child.geometry as BufferGeometry;
    const attributes = Object.keys(geometry.attributes).sort().join();
    const key = `${material.uuid}|${String(child.userData['damage'])}|${child.receiveShadow}|${attributes}|${geometry.index !== null}`;
    const batch = batches.get(key);
    if (batch === undefined) batches.set(key, [child]);
    else batch.push(child);
  }
  for (const batch of batches.values()) {
    const first = batch[0];
    if (first === undefined || batch.length < 2) continue;
    const baked = batch.map((mesh) => (mesh.geometry as BufferGeometry).clone().applyMatrix4(mesh.matrix));
    const geometry = mergeGeometries(baked);
    for (const part of baked) part.dispose();
    if (geometry === null) continue;
    const merged = new Mesh(geometry, first.material);
    merged.receiveShadow = first.receiveShadow;
    merged.userData['damage'] = first.userData['damage'];
    for (const mesh of batch) {
      mesh.geometry.dispose();
      group.remove(mesh);
    }
    group.add(merged);
  }
}

const textureMasters = new Map<string, DataTexture>();

/**
 * 每辆车一样的贴图:像素只算一次。拿到的是另一个 `Texture` 对象(随车释放),底下的图共用一份,
 * 显存里也只传一次。
 */
function copyOf(key: string, make: () => DataTexture): DataTexture {
  let master = textureMasters.get(key);
  if (master === undefined) {
    master = make();
    textureMasters.set(key, master);
  }
  const copy = master.clone();
  copy.needsUpdate = true;
  return copy;
}

/**
 * 蜂窝格栅贴图:深色孔、略亮的格栅筋。进气口原来是一块平的黑塑料,远看
 * 像车身上贴了块胶布;有了孔洞的明暗,才读得出「后面是空的、在进风」。
 */
function honeycombTexture(): DataTexture {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  // 尖顶六边形格子:一行 2 格、两行错半格,64 像素正好平铺。
  const cw = n / 2;
  const ch = n / 2;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let best = 1e9;
      for (let r = -1; r <= 2; r++) {
        for (let c = -1; c <= 2; c++) {
          const cx = c * cw + (r % 2 === 0 ? 0 : cw / 2);
          const cy = r * ch;
          const dx = Math.abs(x - cx);
          const dy = Math.abs(y - cy);
          // 六边形距离。
          const d = Math.max(dx * 0.866 + dy * 0.5, dy);
          best = Math.min(best, d);
        }
      }
      const edge = best / (cw * 0.5);
      // 孔中心最暗,靠近筋处略亮(筋的侧壁受光)。
      const v = edge > 0.82 ? 46 : Math.round(8 + 22 * edge * edge);
      const o = (y * n + x) * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v + 2;
      data[o + 3] = 255;
    }
  }
  const t = new DataTexture(data, n, n);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  t.needsUpdate = true;
  // uv 按米,一格孔约 2.2 厘米。
  t.repeat.set(1 / 0.044, 1 / 0.04);
  return t;
}

/** 确定性的整数哈希,贴图生成用(不碰世界 RNG)。 */
export function hash2(x: number, y: number, k: number): number {
  let h = (x * 374761393 + y * 668265263 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 金属漆颗粒法线:每个像素一片随机朝向、轻微倾斜的金属片。 */
function flakeNormalTexture(): DataTexture {
  const n = 256;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = hash2(x, y, 1) * Math.PI * 2;
      const t = hash2(x, y, 2) * 0.5;
      const o = (y * n + x) * 4;
      data[o] = Math.round((0.5 + 0.5 * Math.cos(a) * t) * 255);
      data[o + 1] = Math.round((0.5 + 0.5 * Math.sin(a) * t) * 255);
      data[o + 2] = 255;
      data[o + 3] = 255;
    }
  }
  const tex = new DataTexture(data, n, n);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  // uv 按米:一片颗粒约 0.8 毫米。做到 3 毫米时近看像皮革。
  tex.repeat.set(5, 5);
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  // 默认的 1 倍各向异性在车侧斜着看时会把颗粒拉成斜纹。
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** 塑料皮纹:粗糙度在 0.55~0.8 之间细碎起伏。 */
function grainTexture(): DataTexture {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = Math.round((0.55 + 0.25 * hash2(x, y, 3)) * 255);
      const o = (y * n + x) * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
  }
  const tex = new DataTexture(data, n, n);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(5, 5);
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** 每个轮子撞歪了几成(0..1):挨着撞击的那一角才歪。 */
export function bendWheels(out: Float32Array, nodes: readonly { readonly steer: Group; readonly home: number }[], zones: DamageZones, spots: DamageZones): void {
  const { from } = DAMAGE_LOOK.wheel;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node === undefined) continue;
    // 局部 +X 是左。
    const lateral = Math.sign(node.steer.position.x);
    const forward = Math.sign(node.home);
    const end = forward > 0 ? zones.front : zones.rear;
    const endSpot = forward > 0 ? spots.front : spots.rear;
    const side = lateral > 0 ? zones.left : zones.right;
    const sideSpot = lateral > 0 ? spots.left : spots.right;
    // 正中间撞两边各分一半多点,偏到底只歪那一边。
    const load = Math.max(end * clamp(0.62 + 0.5 * endSpot * lateral, 0, 1), side * clamp(0.62 + 0.5 * sideSpot * forward, 0, 1));
    out[i] = clamp((load - from) / (1 - from), 0, 1);
  }
}

/** 内衬比车壳往里收一层厚度,两张面才不会叠在一起闪。 */
function liningGeometry(shell: BufferGeometry): BufferGeometry {
  const g = shell.clone();
  const position = g.getAttribute('position');
  const normal = g.getAttribute('normal');
  for (let i = 0; i < position.count; i++) {
    position.setXYZ(i, position.getX(i) - normal.getX(i) * 0.012, position.getY(i) - normal.getY(i) * 0.012, position.getZ(i) - normal.getZ(i) * 0.012);
  }
  return g;
}
