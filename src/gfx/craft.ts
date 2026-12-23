import {
  BoxGeometry,
  type BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  ExtrudeGeometry,
  LatheGeometry,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BodyShape,
  CAR_COLORS,
  GROUND_Y,
  VISUAL_WHEEL_R,
  WHEEL_Y,
  cabinFloorY,
  createArchLinerGeometry,
  createBodyGeometry,
  createCabinGeometry,
  createRimBarrelGeometry,
  createSpokesGeometry,
  createTireGeometry,
  tirePixels,
} from './carBody';
import { Part } from './carShell';
import { type CarStyle, PLAYER_STYLE, REAR } from './carStyles';
import type { Rng } from '../core/rng';
import type { DamageZones } from '../game/condition';
import { CarDamageRig, type DamageTarget } from './carDamage';
import { addScuffs, crackedLensTexture } from './carScuffs';
import { CAR, CRAFT, DAMAGE_LOOK } from '../game/tuning';
import type { Palette } from './palette';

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
  setThrust(level: number): void;
  /** 按分区损伤变形、刮漆、碎灯。每帧调用即可,变化够大才重算;归零完全复原。 */
  setDamage(zones: DamageZones): void;
  /**
   * 摆放一个车轮。**每帧四次,不许在这里分配对象。**
   *
   * @param index 与 `Vehicle.wheelViews` 同序:前右、前左、后右、后左
   * @param suspensionLength 悬挂长度(米),安装点到**接地点**
   * @param steerAngle 前轮转角(弧度,正 = 左);后轮传 0
   * @param rollAngle 累计滚转角(弧度)
   */
  setWheel(index: number, suspensionLength: number, steerAngle: number, rollAngle: number): void;
  /** 释放这辆车独占的 GPU 资源(几何与材质都是逐车现造的)。 */
  dispose(): void;
}

/** 造一辆车。造型全部由代码生成(`carBody.ts`),不读任何素材文件。 */
export function createCraft(_rng: Rng, palette: Palette, style: CarStyle = PLAYER_STYLE): Craft {
  const shape = new BodyShape(style);
  const group = new Group();
  group.name = 'craft';

  /*
   * 车漆是「金属漆 + 清漆」的夹层:基底中等粗糙、带一点金属感,上面一层
   * 薄而光滑的清漆负责高光。clearcoatRoughness 不给 0 —— 0 是镜子,在整片
   * 天空 IBL 下车身会变成一面反光镜(glb 车模时代人类说过「过于闪亮」)。
   */
  const flakes = flakeNormalTexture();
  const paint = new MeshPhysicalMaterial({
    color: palette.craftHull,
    // 金属漆的底层:金属片让高光带颜色、侧光处发暗(flop),这是「车漆」和
    // 「塑料」在照片上最大的区别;法线贴图是一层细碎的金属颗粒。
    roughness: 0.34,
    metalness: 0.6,
    normalMap: flakes,
    normalScale: new Vector2(0.05, 0.05),
    // 清漆层不受颗粒影响(clearcoatNormalMap 留空 = 光滑),反射清晰锐利。
    clearcoat: 1,
    clearcoatRoughness: 0.05,
  });
  // 黑色塑料件:细颗粒的粗糙度起伏(皮纹),不是一块均匀的哑光黑。
  const trim = new MeshStandardMaterial({
    color: CAR_COLORS.trim,
    roughness: 1,
    roughnessMap: grainTexture(),
    metalness: 0,
  });
  // 灯腔:透明灯罩后面一块深色的底,靠清漆层的反射读出「有一层罩子」。
  const lamp = new MeshPhysicalMaterial({
    color: CAR_COLORS.lamp,
    roughness: 0.25,
    metalness: 0.4,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
  });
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
  const glass = new MeshPhysicalMaterial({
    color: CAR_COLORS.glass,
    roughness: 0.03,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.8,
  });
  // 车尾撞坏时右半边尾灯单独熄掉。
  const tailLampRight = tailLamp.clone();
  const grille = new MeshStandardMaterial({ map: honeycombTexture(), roughness: 0.55, metalness: 0.2 });
  // 日行灯:白天也亮,前脸最容易被认出的特征。
  const drl = new MeshBasicMaterial({ color: CAR_COLORS.daytimeLight });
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

  for (const geometry of shells(shape)) {
    const mesh = new Mesh(geometry, materials);
    // 车身投影是唯一真实的高度参照,必须投也必须接(自阴影)。
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  const linerGeometry = createArchLinerGeometry();
  for (const z of [CAR.wheelBase / 2, -CAR.wheelBase / 2]) {
    for (const sign of [-1, 1]) {
      const liner = new Mesh(linerGeometry, trim);
      liner.position.set(0, WHEEL_Y, z);
      liner.scale.x = sign;
      liner.userData['damage'] = 'fixed';
      group.add(liner);
    }
  }

  addMirrors(group, shape, paint, glass);
  const interiorStart = group.children.length;
  addInterior(group, shape);
  for (const child of group.children.slice(interiorStart)) child.userData['damage'] = 'fixed';
  addTailPipes(group, shape);
  addAeroKit(group, shape, trim);
  addWing(group, shape, trim, paint);

  mergeSmallParts(group);

  // 轮子是 Group、还没挂上来,不在这张表里 —— 钣金变形,轮子不动。
  const targets: DamageTarget[] = [];
  for (const child of group.children) {
    if (child instanceof Mesh && child.userData['damage'] !== 'fixed') {
      targets.push({ mesh: child, decal: child.userData['damage'] === 'decal' });
    }
  }
  const rig = new CarDamageRig(style, targets);
  // 碎掉的灯罩。换下来的那一份不在场景树上,释放时要单独管。
  const cracked = new MeshPhysicalMaterial({ map: crackedLensTexture(), roughness: 0.3 });
  let frontBroken = false;
  let rearBroken = false;

  const glow = new Color();
  const wheels = createWheels(group, style.wheel);

  return {
    group,
    setThrust(level: number): void {
      const eased = Math.min(1, Math.max(0, level));
      const gain = CRAFT.thrusterIdleGain + (CRAFT.thrusterFullGain - CRAFT.thrusterIdleGain) * eased;
      glow.copy(CAR_COLORS.tailLamp).multiplyScalar(gain);
      tailLamp.color.copy(glow);
      // 碎掉的那半边只剩一点红塑料的底色。
      if (rearBroken) glow.copy(CAR_COLORS.tailLamp).multiplyScalar(0.03);
      tailLampRight.color.copy(glow);
    },
    setDamage(zones: DamageZones): void {
      rig.update(zones);
      rearBroken = zones.rear > DAMAGE_LOOK.lampBreak;
      if (rearBroken) tailLampRight.color.copy(CAR_COLORS.tailLamp).multiplyScalar(0.03);
      else tailLampRight.color.copy(tailLamp.color);
      const front = zones.front > DAMAGE_LOOK.lampBreak;
      if (front !== frontBroken) {
        frontBroken = front;
        materials[Part.Lamp] = front ? cracked : lamp;
        drl.color.copy(CAR_COLORS.daytimeLight).multiplyScalar(front ? 0.02 : 1);
        reflector.color.copy(CAR_COLORS.reflector).multiplyScalar(front ? 0.2 : 1);
      }
    },
    setWheel(index: number, suspensionLength: number, steerAngle: number, rollAngle: number): void {
      const node = wheels[index];
      if (node === undefined) {
        return;
      }
      /*
       * 轮心高度 = 轮半径 − 悬挂长度:`suspensionLength` 是安装点(y = 0)到
       * **接地点**的距离。写错就是轮子浮在路面上或陷进沥青里,只有看图才发现。
       */
      node.steer.position.y = VISUAL_WHEEL_R - suspensionLength;
      node.steer.rotation.y = steerAngle;
      node.roll.rotation.x = rollAngle;
    },
    dispose(): void {
      // 几何与材质全是这辆车现造的,没有跨车共享,可以整棵树扫掉。
      cracked.map?.dispose();
      cracked.dispose();
      lamp.dispose();
      const seen = new Set<object>();
      group.traverse((child) => {
        if (!(child instanceof Mesh)) {
          return;
        }
        for (const thing of [child.geometry, ...(Array.isArray(child.material) ? child.material : [child.material])]) {
          if (!seen.has(thing)) {
            seen.add(thing);
            (thing as { dispose(): void }).dispose();
          }
        }
      });
    },
  };
}

/**
 * 车壳和座舱的网格,按车型存一份母版。切轮廓一台车要几十毫秒,同场八台车(外加
 * 幽灵)各切一遍,开局就多等将近一秒。拿到的是拷贝:每辆车要单独变形、单独释放。
 */
const shellMasters = new WeakMap<CarStyle, readonly BufferGeometry[]>();

function shells(shape: BodyShape): BufferGeometry[] {
  let masters = shellMasters.get(shape.style);
  if (masters === undefined) {
    masters = [createBodyGeometry(shape), createCabinGeometry(shape)];
    shellMasters.set(shape.style, masters);
  }
  return masters.map((g) => g.clone());
}

/**
 * 排气尾管:管壁有厚度、里面是黑的。原来是两根实心圆柱,端面朝着镜头反光,
 * 追尾视角里像两个白灯泡。
 */
function addTailPipes(parent: Group, shape: BodyShape): void {
  const { x: xs, height, radius } = shape.style.exhaust;
  const pipe = new LatheGeometry(
    [
      [radius * 0.8, -0.05],
      [radius * 0.82, 0.045],
      [radius * 0.9, 0.052],
      [radius, 0.045],
      [radius, -0.08],
    ].map(([x, y]) => new Vector2(x, y)),
    24,
  );
  pipe.rotateX(-Math.PI / 2);
  const steel = new MeshStandardMaterial({ color: new Color(0.3, 0.3, 0.32), roughness: 0.3, metalness: 0.8, side: DoubleSide });
  const bore = new CircleGeometry(radius * 0.82, 24);
  bore.rotateY(Math.PI);
  const dark = new MeshBasicMaterial({ color: new Color(0.004, 0.004, 0.004) });
  const y = height + GROUND_Y;
  for (const x of xs) {
    const z = shape.rearAt(x, y);
    const tip = new Mesh(pipe, steel);
    tip.position.set(x, y, z + 0.02);
    const inside = new Mesh(bore, dark);
    inside.position.set(x, y, z - 0.01);
    parent.add(tip, inside);
  }
}

/** 沿车头(或车尾)弧面走的一片水平板:前唇和扩散器底板。 */
function lipGeometry(edge: (x: number) => number, half: number, depth: number, thickness: number): BufferGeometry {
  const outline: Vector2[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    const x = -half + (2 * half * i) / n;
    outline.push(new Vector2(x, edge(x)));
  }
  for (let i = n; i >= 0; i--) {
    const x = -half + (2 * half * i) / n;
    outline.push(new Vector2(x, edge(x) - depth));
  }
  const g = new ExtrudeGeometry(new Shape(outline), { depth: thickness, bevelEnabled: false, curveSegments: 1 });
  // 轮廓画在 (x, z) 平面上,挤出方向转成向下。
  g.rotateX(Math.PI / 2);
  return g;
}

/** 扩散器竖鳍(每台车都有),以及赛道套件的前唇和侧裙。 */
function addAeroKit(parent: Group, shape: BodyShape, trim: Material): void {
  const low = GROUND_Y + 0.27;
  for (const x of [-0.42, -0.14, 0.14, 0.42]) {
    const fin = new Mesh(new BoxGeometry(0.014, 0.12, 0.16), trim);
    fin.position.set(x, low - 0.03, shape.rearAt(x, low) + 0.05);
    parent.add(fin);
  }
  if (!shape.style.splitter) return;
  const y = GROUND_Y + 0.135;
  const lip = new Mesh(lipGeometry((x) => shape.frontAt(x, y + 0.08) + 0.035, 0.8, 0.22, 0.016), trim);
  lip.position.y = y;
  parent.add(lip);
  for (const sign of [-1, 1]) {
    const skirt = new Mesh(new BoxGeometry(0.1, 0.02, CAR.wheelBase - 0.86), trim);
    skirt.position.set(sign * (shape.style.waist - 0.05), y + 0.012, 0);
    parent.add(skirt);
  }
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
    const key = `${material.uuid}|${String(child.userData['damage'])}|${attributes}|${geometry.index !== null}`;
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
    merged.userData['damage'] = first.userData['damage'];
    for (const mesh of batch) {
      mesh.geometry.dispose();
      group.remove(mesh);
    }
    group.add(merged);
  }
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

/** 尾翼截面:前缘圆、后缘薄、上弯的翼片。弦长沿 −Z,展向 X。 */
function aerofoil(span: number, chord: number): BufferGeometry {
  const profile: [number, number][] = [];
  const n = 8;
  const camber = (t: number): number => 0.18 * chord * t * t;
  const thick = (t: number): number => chord * 0.22 * Math.sqrt(t) * (1 - t) + 0.003;
  for (let i = 0; i <= n; i++) profile.push([-(i / n) * chord, camber(i / n) + thick(i / n)]);
  for (let i = n; i >= 0; i--) profile.push([-(i / n) * chord, camber(i / n) - thick(i / n) * 0.35]);
  const outline = new Shape(profile.map(([z, y]) => new Vector2(-z, y)));
  const g = new ExtrudeGeometry(outline, { depth: span, bevelEnabled: false, curveSegments: 1 });
  // 挤出方向是 +Z、轮廓在 XY 面:转到弦长朝 −Z、展向沿 X。
  g.rotateY(Math.PI / 2);
  g.translate(-span / 2, 0, 0);
  return g;
}

/**
 * 尾翼。每一种都站在这台车自己的尾盖高度上。
 * 和车身一起投影、一起变形 —— 车尾撞瘪了,翼跟着歪。
 */
function addWing(parent: Group, shape: BodyShape, trim: MeshStandardMaterial, paint: MeshPhysicalMaterial): void {
  const { wing } = shape.style;
  const add = (geometry: BufferGeometry, material: Material, x: number, y: number, z: number, pitch = 0): void => {
    const m = new Mesh(geometry, material);
    m.position.set(x, y, z);
    m.rotation.x = pitch;
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
  };
  const deckZ = REAR + 0.3;
  const deck = Math.min(shape.crown(deckZ), shape.shoulder(deckZ));
  if (wing === 'gt') {
    const y = deck + 0.25;
    add(aerofoil(1.62, 0.24), trim, 0, y, REAR + 0.33, 0.1);
    for (const sign of [-1, 1]) {
      add(new BoxGeometry(0.008, 0.1, 0.27), trim, sign * 0.812, y - 0.005, REAR + 0.2);
      add(new BoxGeometry(0.01, 0.27, 0.07), trim, sign * 0.4, y - 0.125, REAR + 0.24, 0.12);
    }
  } else if (wing === 'roof') {
    // 车顶后沿伸出去一片,盖在后窗上面。
    const z = shape.style.glass.rear[0] + 0.2;
    add(aerofoil(1.08, 0.27), paint, 0, shape.roof(z) - 0.03, z, 0.05);
  }
}

/** 确定性的整数哈希,贴图生成用(不碰世界 RNG)。 */
function hash2(x: number, y: number, k: number): number {
  let h = (x * 374761393 + y * 668265263 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 金属漆颗粒法线:每个像素一片随机朝向、轻微倾斜的金属片。 */
function flakeNormalTexture(): DataTexture {
  const n = 128;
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
  // uv 按米:一片颗粒约 3 毫米,近看是闪点、远看融成均匀的金属感。
  tex.repeat.set(2.5, 2.5);
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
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

/** 座舱内饰:深色内衬、两张桶椅、仪表台、方向盘。只做剪影级别,透过玻璃看得出就够。 */
function addInterior(parent: Group, shape: BodyShape): void {
  const first = parent.children.length;
  const cloth = new MeshStandardMaterial({ color: new Color(0.035, 0.035, 0.038), roughness: 0.9, metalness: 0 });
  const leather = new MeshStandardMaterial({ color: new Color(0.022, 0.02, 0.019), roughness: 0.55, metalness: 0 });
  const front = 0.95;
  const rear = -1.55;
  const mid = (front + rear) / 2;
  // 内衬盆:封住座舱底,挡住车壳内壁和地面。
  const tub = new Mesh(new BoxGeometry(1.2, 0.04, front - rear - 0.3), cloth);
  tub.position.set(0, cabinFloorY(shape, mid), mid + 0.05);
  parent.add(tub);
  // 后舱隔板:座椅背后一面竖墙,中置发动机车座椅后面就是防火墙。
  const bulkhead = new Mesh(new BoxGeometry(1.15, 0.8, 0.04), cloth);
  bulkhead.position.set(0, cabinFloorY(shape, -0.7) + 0.4, -0.78);
  parent.add(bulkhead);
  for (const x of [-0.3, 0.3]) {
    const seatBase = new Mesh(new BoxGeometry(0.46, 0.1, 0.5), leather);
    seatBase.position.set(x, cabinFloorY(shape, -0.25) + 0.08, -0.3);
    const back = new Mesh(new BoxGeometry(0.46, 0.62, 0.1), leather);
    back.position.set(x, cabinFloorY(shape, -0.55) + 0.38, -0.56);
    back.rotation.x = -0.25;
    // 桶椅两侧的护翼。
    for (const s of [-1, 1]) {
      const bolster = new Mesh(new BoxGeometry(0.06, 0.5, 0.14), leather);
      bolster.position.set(x + s * 0.22, cabinFloorY(shape, -0.52) + 0.36, -0.52);
      bolster.rotation.x = -0.25;
      parent.add(bolster);
    }
    const head = new Mesh(new BoxGeometry(0.26, 0.18, 0.09), leather);
    head.position.set(x, cabinFloorY(shape, -0.6) + 0.78, -0.66);
    head.rotation.x = -0.25;
    parent.add(seatBase, back, head);
  }
  // 仪表台:风挡根部下面一条横梁。
  const dash = new Mesh(new BoxGeometry(1.2, 0.16, 0.36), cloth);
  dash.position.set(0, cabinFloorY(shape, 0.45) + 0.56, 0.5);
  parent.add(dash);
  // 方向盘(左舵,+X 是车左)。
  const wheel = new Mesh(new TorusGeometry(0.17, 0.018, 8, 28), leather);
  wheel.position.set(0.3, cabinFloorY(shape, 0.2) + 0.5, 0.28);
  wheel.rotation.x = -0.45;
  parent.add(wheel);
  for (const part of parent.children.slice(first)) part.position.z += shape.style.seat;
}

/** 后视镜:镜壳车漆色,镜面朝后。挂在 A 柱根部外侧。 */
function addMirrors(parent: Group, shape: BodyShape, paint: MeshPhysicalMaterial, glass: MeshPhysicalMaterial): void {
  // 挂在 A 柱根部外侧,跟着座舱前后、腰线高低走。
  const z = shape.cabinFront - 0.36;
  const y = shape.shoulder(z) + 0.1;
  const shell = new SphereGeometry(1, 14, 10);
  shell.scale(0.05, 0.038, 0.085);
  const face = new CircleGeometry(1, 14);
  face.scale(0.065, 0.04, 1);
  face.rotateY(Math.PI);
  const arm = new CylinderGeometry(0.012, 0.016, 0.1, 6);
  arm.rotateZ(Math.PI / 2);
  for (const sign of [-1, 1]) {
    const m = new Mesh(shell, paint);
    m.position.set(sign * 0.88, y, z);
    m.castShadow = true;
    const f = new Mesh(face, glass);
    f.position.set(sign * 0.88, y, z - 0.105);
    const a = new Mesh(arm, paint);
    a.position.set(sign * 0.8, y - 0.02, z + 0.02);
    parent.add(m, f, a);
  }
}

/** 一个车轮的两级节点:外层管转向(绕车身 Y),内层管滚转(绕轮轴 X)。 */
interface WheelNode {
  readonly steer: Group;
  readonly roll: Group;
}

/*
 * 四个轮子共用同一份几何与材质。几何在函数里建,不提到模块作用域:
 * `rotateZ` 是就地改顶点的,模块级共享几何会在第二次调用时被再转一次。
 */
function createWheels(parent: Group, style: CarStyle['wheel']): readonly WheelNode[] {
  const tireGeometry = createTireGeometry();
  const barrelGeometry = createRimBarrelGeometry();
  const spokesGeometry = createSpokesGeometry(style);
  const discGeometry = new CylinderGeometry(VISUAL_WHEEL_R * 0.66, VISUAL_WHEEL_R * 0.66, 0.028, 36);
  discGeometry.rotateZ(Math.PI / 2);
  const caliperGeometry = new BoxGeometry(0.05, 0.1, 0.16);

  const tireTex = new DataTexture(tirePixels(), 512, 64);
  tireTex.wrapS = RepeatWrapping;
  tireTex.generateMipmaps = true;
  tireTex.minFilter = LinearMipmapLinearFilter;
  tireTex.needsUpdate = true;
  // 同一张灰度图既当颜色乘数(沟底更黑)也当凹凸(沟是凹下去的)。
  const tireMaterial = new MeshStandardMaterial({
    color: CAR_COLORS.tire,
    map: tireTex,
    bumpMap: tireTex,
    bumpScale: 2.5,
    roughness: 0.88,
    metalness: 0,
  });
  /*
   * 轮辋不给高 metalness:强 IBL 下高金属度轮辋会反射整片天空、烧成一块白饼
   * (这个坑踩过三次)。真铝合金轮毂有涂层,漫反射占大头。
   */
  const rimMaterial = new MeshStandardMaterial({
    color: new Color(...style.color),
    roughness: 0.32,
    metalness: 0.75,
  });
  const discMaterial = new MeshStandardMaterial({
    color: CAR_COLORS.disc,
    roughness: 0.5,
    metalness: 0.7,
  });
  const caliperMaterial = new MeshStandardMaterial({
    color: CAR_COLORS.caliper,
    roughness: 0.45,
    metalness: 0.1,
  });

  const halfBase = CAR.wheelBase / 2;
  const halfTrack = CAR.trackWidth / 2;
  // 顺序必须与 vehicle.ts 的 wheels 数组一致:前右、前左、后右、后左。
  // +X 是车左,所以「右」在 −X;这里沿用原实现的符号(物理侧已验证过)。
  const layout: readonly (readonly [number, number])[] = [
    [halfTrack, halfBase],
    [-halfTrack, halfBase],
    [halfTrack, -halfBase],
    [-halfTrack, -halfBase],
  ];

  const nodes: WheelNode[] = [];
  for (const [x, z] of layout) {
    const outward = Math.sign(x);
    const steer = new Group();
    steer.name = 'craft-wheel';
    steer.position.set(x, 0, z);

    const roll = new Group();
    const tire = new Mesh(tireGeometry, tireMaterial);
    const barrel = new Mesh(barrelGeometry, rimMaterial);
    const spokes = new Mesh(spokesGeometry, rimMaterial);
    const disc = new Mesh(discGeometry, discMaterial);
    disc.position.x = -outward * 0.02;
    // 辐条和轮辋几何的外侧朝 +X;右侧轮子镜像过来,外侧才朝外。
    barrel.scale.x = outward;
    spokes.scale.x = outward;
    for (const mesh of [tire, barrel, spokes]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    roll.add(tire, barrel, spokes, disc);
    steer.add(roll);

    // 卡钳跟着转向、不跟着滚,卡在刹车盘后上方。
    const caliper = new Mesh(caliperGeometry, caliperMaterial);
    caliper.position.set(-outward * 0.01, VISUAL_WHEEL_R * 0.48, -Math.sign(z) * 0.08);
    steer.add(caliper);

    parent.add(steer);
    nodes.push({ steer, roll });
  }
  return nodes;
}
