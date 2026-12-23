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
  PlaneGeometry,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector2,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BodyShape,
  CAR_COLORS,
  FRONT_INTAKE,
  VISUAL_WHEEL_R,
  WHEEL_Y,
  bodyPatch,
  bodyStrip,
  bodySurfacePoint,
  cabinFloorY,
  createArchLinerGeometry,
  createBodyGeometry,
  createCabinGeometry,
  createRimBarrelGeometry,
  createSpokesGeometry,
  createTireGeometry,
  frontCapOutline,
  headlightBand,
  panelSeamPaths,
  rearPanel,
  sideIntake,
  tirePixels,
} from './carBody';
import { type CarStyle, FRONT, PLAYER_STYLE, REAR } from './carStyles';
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
  // 前灯白天不亮,靠低粗糙度的灯罩反射读出来。
  const lamp = new MeshPhysicalMaterial({
    color: CAR_COLORS.lamp,
    roughness: 0.08,
    metalness: 0.6,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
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
  const materials = [paint, trim, lamp, tailLamp, glass];
  addScuffs(paint);
  addScuffs(trim);
  // 车尾撞坏时右半边尾灯单独熄掉。
  const tailLampRight = tailLamp.clone();

  for (const geometry of [createBodyGeometry(shape), createCabinGeometry(shape)]) {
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
      liner.position.set(sign * (CAR.trackWidth / 2 - 0.06), WHEEL_Y, z);
      liner.userData['damage'] = 'fixed';
      group.add(liner);
    }
  }

  addMirrors(group, shape, paint, glass);
  const interiorStart = group.children.length;
  addInterior(group, shape);
  for (const child of group.children.slice(interiorStart)) child.userData['damage'] = 'fixed';
  const decalStart = group.children.length;
  const lamps = addPanelDetails(group, shape, lamp, paint);
  addGrilles(group, shape, trim);
  for (const child of group.children.slice(decalStart)) child.userData['damage'] = 'decal';
  addRearDetails(group, shape, trim, tailLamp, tailLampRight);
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
        lamps.setBroken(front);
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
      lamps.dispose();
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
 * 钣金缝、日行灯、前灯透镜、门把手。
 *
 * 这些是「近看像真车」的那一层:没有缝的车身读起来是一整块塑料壳。缝本身
 * 只有几毫米宽,车身网格一格五六厘米,做不成分组,所以贴表面另造细带。
 */
function addPanelDetails(
  parent: Group,
  shape: BodyShape,
  lampMaterial: MeshPhysicalMaterial,
  paint: MeshPhysicalMaterial,
): { setBroken(broken: boolean): void; dispose(): void } {
  const seam = new MeshStandardMaterial({
    // 缝线只比车身高 2 毫米,车身三角面的弦高就有这么多,会一截一截被盖住变成虚线。
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
    color: CAR_COLORS.seam,
    roughness: 0.85,
    metalness: 0,
  });
  for (const path of panelSeamPaths(shape.style)) {
    parent.add(new Mesh(bodyStrip(shape, path, 0.009, 0.002), seam));
  }
  // 门把手:嵌在门上部的一道暗槽。
  const handlePath: [number, number][] = [];
  for (let i = 0; i <= 6; i++) handlePath.push([shape.style.door[1] + 0.3 - 0.16 * (i / 6), 24.5]);
  parent.add(new Mesh(bodyStrip(shape, handlePath, 0.022, 0.003), seam));

  /*
   * 前灯组:三层叠在车身曲面上 —— 黑色外框、镀铬反光碗、透明灯罩。
   * 原来是一条细带,肩棱上曲率大,细带一扭就碎成一截截白块;面片跟随曲面
   * 法线,不会扭。灯罩半透明,透出里面的反光碗和透镜,读得出「灯组有深度」。
   */
  const bezel = new MeshStandardMaterial({
    color: CAR_COLORS.trim,
    roughness: 0.35,
    metalness: 0.3,
  });
  const reflector = new MeshStandardMaterial({
    color: new Color(0.55, 0.56, 0.58),
    roughness: 0.18,
    metalness: 1,
  });
  const lensCover = new MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.02,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  // 日行灯:白天也亮的一道细灯条,前脸最容易被认出的特征。
  const drl = new MeshBasicMaterial({ color: CAR_COLORS.daytimeLight });
  const spec = shape.style.headlight;
  const parts = spec.kind === 'round' ? roundLamps(shape, spec) : stripLamps(shape, spec);
  parent.add(
    new Mesh(parts.bezel, spec.kind === 'round' ? paint : bezel),
    new Mesh(parts.reflector, reflector),
    new Mesh(parts.drl, drl),
  );
  const cover = new Mesh(parts.cover, lensCover);
  parent.add(cover);
  const lenses: Mesh[] = [];
  for (const [x, y, z] of parts.lenses) {
    for (const sx of [1, -1]) {
      const m = new Mesh(parts.lens, lampMaterial);
      m.position.set(sx * x, y, z);
      m.scale.x = sx;
      m.userData['separate'] = true;
      lenses.push(m);
      parent.add(m);
    }
  }

  const cracked = new MeshPhysicalMaterial({
    map: crackedLensTexture(),
    roughness: 0.3,
    transparent: true,
    depthWrite: false,
  });
  const whole = {
    drl: drl.color.clone(),
    reflector: reflector.color.clone(),
  };
  return {
    setBroken(broken: boolean): void {
      cover.material = broken ? cracked : lensCover;
      drl.color.copy(whole.drl).multiplyScalar(broken ? 0.02 : 1);
      reflector.color.copy(whole.reflector).multiplyScalar(broken ? 0.25 : 1);
      // 灯碎了,里面的透镜也就没了 —— 留着会像两颗浮着的钢珠。
      for (const m of lenses) m.visible = !broken;
    },
    // 换下来的那一份不在场景树上,整树清扫扫不到它。
    dispose(): void {
      cracked.map?.dispose();
      cracked.dispose();
      lensCover.dispose();
    },
  };
}

interface LampParts {
  readonly bezel: BufferGeometry;
  readonly reflector: BufferGeometry;
  readonly cover: BufferGeometry;
  readonly drl: BufferGeometry;
  /** 灯罩下面的透镜,反射环境读出「灯组」而不是一块灰玻璃。+X 一侧的位置,另一侧镜像。 */
  readonly lens: BufferGeometry;
  readonly lenses: readonly (readonly [number, number, number])[];
}

/** 长条灯:面片贴着翼子板的曲面走。 */
function stripLamps(shape: BodyShape, spec: Extract<CarStyle['headlight'], { kind: 'strip' }>): LampParts {
  const { z: [z0, z1], centre } = headlightBand(spec);
  const patch = (grow: number, half: number, lift: number): BufferGeometry =>
    bodyPatch(shape, z0 - grow, z1 + grow, (z) => centre(z) - half, (z) => centre(z) + half, lift);
  const drlPath: [number, number][] = [];
  for (let i = 0; i <= 20; i++) {
    const z = z0 + (z1 - z0) * (0.05 + (0.9 * i) / 20);
    drlPath.push([z, centre(z) - spec.half - 0.35]);
  }
  const lens = new SphereGeometry(0.026, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  lens.rotateZ(-Math.PI / 2);
  const lenses: [number, number, number][] = [];
  for (const t of [0.32, 0.59]) {
    const z = FRONT - spec.back + spec.length * t;
    const p: [number, number, number] = [0, 0, 0];
    bodySurfacePoint(shape, z, centre(z) + 0.3, p);
    lenses.push([p[0] - 0.02, p[1], p[2]]);
  }
  return {
    bezel: patch(0.012, spec.half + 0.3, 0.0015),
    reflector: patch(0, spec.half, 0.0025),
    cover: patch(0, spec.half + 0.1, 0.009),
    drl: bodyStrip(shape, drlPath, 0.012, 0.004),
    lens,
    lenses,
  };
}

/** 圆灯:一只短筒从翼子板里探出来,略微后仰,里面是反光碗、一圈日行灯和一颗透镜。 */
function roundLamps(shape: BodyShape, spec: Extract<CarStyle['headlight'], { kind: 'round' }>): LampParts {
  const R = spec.radius;
  const at: [number, number, number] = [0, 0, 0];
  bodySurfacePoint(shape, FRONT - spec.back, spec.h, at);
  const lean = 0.5;
  const place = (geometry: BufferGeometry): BufferGeometry => {
    // 车灯自己的坐标:+Y 朝前。先放倒,再后仰,最后挪到翼子板上;右灯平移过去,不镜像绕序。
    geometry.rotateX(Math.PI / 2 - lean);
    const x = at[0] - 0.05;
    const y = at[1] - 0.045;
    const right = geometry.clone().translate(-x, y, at[2]);
    geometry.translate(x, y, at[2]);
    const both = mergeGeometries([geometry, right]);
    geometry.dispose();
    right.dispose();
    return both;
  };
  const tube = new LatheGeometry(
    [
      new Vector2(R * 1.05, -0.24),
      new Vector2(R * 1.1, 0.0),
      new Vector2(R * 1.08, 0.03),
      new Vector2(R * 0.98, 0.034),
      new Vector2(R * 0.96, 0.0),
    ],
    32,
  );
  const dome = new SphereGeometry(R * 1.35, 28, 10, 0, Math.PI * 2, 0, 0.8);
  dome.translate(0, 0.028 - R * 1.35 * Math.cos(0.8), 0);
  const bowl = new CircleGeometry(R * 0.97, 28);
  bowl.rotateX(-Math.PI / 2);
  bowl.translate(0, 0.006, 0);
  const ring = new TorusGeometry(R * 0.8, 0.006, 6, 32);
  ring.rotateX(Math.PI / 2);
  ring.translate(0, 0.016, 0);
  const lens = new SphereGeometry(R * 0.42, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  lens.rotateX(Math.PI / 2 - lean);
  const up = 0.008;
  return {
    bezel: place(tube),
    reflector: place(bowl),
    cover: place(dome),
    drl: place(ring),
    lens,
    lenses: [[at[0] - 0.05, at[1] - 0.045 + Math.sin(lean) * up, at[2] + Math.cos(lean) * up]],
  };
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
      const v = edge > 0.82 ? 78 : Math.round(8 + 22 * edge * edge);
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

function addGrilles(parent: Group, shape: BodyShape, trim: Material): void {
  const grille = new MeshStandardMaterial({
    map: honeycombTexture(),
    roughness: 0.55,
    metalness: 0.2,
  });
  const s = sideIntake(shape.style);
  if (s !== null) {
    parent.add(
      new Mesh(
        bodyPatch(
          shape,
          s.z0,
          s.z1,
          () => s.hLo,
          () => s.hHi,
          0.002,
          16,
          8,
        ),
        grille,
      ),
    );
  }
  const f = FRONT_INTAKE;
  parent.add(
    new Mesh(
      bodyPatch(
        shape,
        f.z0,
        f.z1,
        () => f.hLo,
        () => shape.style.nose.corner - 0.3,
        0.002,
        8,
        12,
      ),
      grille,
    ),
  );

  /*
   * 车头端面:整块平的黑面是前脸最「假」的地方。照车型开一两个格栅口,四周
   * 留一圈底色当唇边。车漆色的端面上,口子先垫一层黑边再铺格栅。
   */
  const { nose } = shape.style;
  const outline = frontCapOutline(shape);
  let minY = Infinity;
  let maxY = -Infinity;
  let maxX = 0;
  for (const p of outline) {
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
    maxX = Math.max(maxX, p.x);
  }
  const mouth = ([half, lo, hi]: readonly [number, number, number], grow: number, z: number, material: Material): void => {
    const x = half * maxX + grow;
    const y0 = minY + (maxY - minY) * lo - grow;
    const y1 = minY + (maxY - minY) * hi + grow;
    const plate = new Mesh(
      new ShapeGeometry(
        new Shape(
          outline.map(
            (p) =>
              new Vector2(Math.max(-x, Math.min(x, p.x * 0.95)), Math.max(y0, Math.min(y1, p.y))),
          ),
        ),
      ),
      material,
    );
    plate.position.z = FRONT + z;
    parent.add(plate);
  };
  for (const m of nose.mouths) {
    if (nose.cap === 'paint') mouth(m, 0.014, 0.003, trim);
    mouth(m, 0, 0.005, grille);
  }
}

/**
 * 车尾:贯穿式尾灯条 + 下方扩散器格栅。尾板是平的,零件贴上去不会有缝。
 */
function addRearDetails(
  parent: Group,
  shape: BodyShape,
  trim: MeshStandardMaterial,
  tailLamp: MeshBasicMaterial,
  tailLampRight: MeshBasicMaterial,
): void {
  const p = rearPanel(shape);
  const { tail, exhaust } = shape.style;
  /*
   * 立体尾灯:凹进去的烟熏黑灯腔,里面是发光件,最外层一片透明灯罩。贴一条
   * 红色薄片的话看不出深度。四种样式只换灯腔大小和里面的发光件。
   */
  const span = p.halfWidth * 2 - 0.1;
  const lampY = p.yTop - (tail === 'round' || tail === 'blocks' ? 0.1 : 0.075);
  const housing = new MeshPhysicalMaterial({
    color: new Color(0.02, 0.008, 0.008),
    roughness: 0.15,
    metalness: 0.3,
    clearcoat: 1,
  });
  // +X 是车左。左右两边材质分开,车尾撞坏时能只灭一边。
  const lit = (geometry: BufferGeometry, x: number, y: number, name = ''): void => {
    const m = new Mesh(geometry, x > 0 ? tailLamp : tailLampRight);
    m.position.set(x, y, p.z - 0.037);
    m.userData['damage'] = 'decal';
    m.name = name;
    parent.add(m);
  };
  /** 灯腔:[中心 x, 宽, 高]。贯穿式是一整条,其余左右各一个。 */
  const cavities: [number, number, number][] = [];
  if (tail === 'bar') {
    cavities.push([0, span + 0.02, 0.085]);
    for (const sign of [-1, 1]) {
      lit(new BoxGeometry((span - 0.04) / 2, 0.016, 0.01), (sign * (span - 0.04)) / 4, lampY + 0.012, 'craft-taillight');
      // 两端 C 形灯:三根细条围成一个开口朝内的框。
      const cx = sign * (p.halfWidth - 0.12);
      lit(new BoxGeometry(0.012, 0.07, 0.01), cx + sign * 0.04, lampY);
      for (const dy of [-0.03, 0.03]) lit(new BoxGeometry(0.08, 0.01, 0.01), cx, lampY + dy);
    }
    // 分段 LED:灯条下面一排小方块,近看是「灯组」而不是一根灯管。
    for (let i = 0; i < 28; i++) {
      lit(new BoxGeometry(0.018, 0.012, 0.008), -span / 2 + 0.06 + ((span - 0.12) * i) / 27, lampY - 0.018);
    }
  } else if (tail === 'slim') {
    // 两片细长灯,内侧一头往下折一小段。
    for (const sign of [-1, 1]) {
      cavities.push([sign * 0.5, 0.46, 0.05]);
      lit(new BoxGeometry(0.42, 0.014, 0.01), sign * 0.5, lampY + 0.008, 'craft-taillight');
      lit(new BoxGeometry(0.014, 0.03, 0.01), sign * 0.297, lampY - 0.004);
      for (let i = 0; i < 9; i++) lit(new BoxGeometry(0.026, 0.006, 0.008), sign * (0.34 + i * 0.043), lampY - 0.012);
    }
  } else if (tail === 'round') {
    // 一边两只圆灯,外圈亮、中间暗。
    for (const sign of [-1, 1]) {
      cavities.push([sign * 0.52, 0.4, 0.15]);
      for (const x of [0.43, 0.61]) {
        const ring = new TorusGeometry(0.052, 0.009, 8, 28);
        lit(ring, sign * x, lampY, 'craft-taillight');
        const dot = new CircleGeometry(0.02, 16);
        dot.rotateY(Math.PI);
        lit(dot, sign * x, lampY);
      }
    }
  } else {
    // 掀背:车尾两角竖着的方灯,里面一个框。
    for (const sign of [-1, 1]) {
      cavities.push([sign * 0.6, 0.27, 0.17]);
      for (const dy of [-0.062, 0.062]) lit(new BoxGeometry(0.22, 0.014, 0.01), sign * 0.6, lampY + dy, 'craft-taillight');
      for (const dx of [-0.103, 0.103]) lit(new BoxGeometry(0.014, 0.12, 0.01), sign * 0.6 + dx, lampY);
      lit(new BoxGeometry(0.13, 0.012, 0.01), sign * 0.6, lampY);
    }
  }
  const coverMaterial = new MeshPhysicalMaterial({
    color: new Color(0.6, 0.1, 0.1),
    roughness: 0.02,
    clearcoat: 1,
    transparent: true,
    opacity: 0.25,
    depthWrite: false,
  });
  for (const [x, width, height] of cavities) {
    const cavity = new Mesh(new BoxGeometry(width, height, 0.05), housing);
    cavity.position.set(x, lampY, p.z - 0.01);
    const cover = new Mesh(new BoxGeometry(width, height, 0.004), coverMaterial);
    cover.position.set(x, lampY, p.z - 0.037);
    cover.userData['damage'] = 'decal';
    parent.add(cavity, cover);
  }
  // 尾灯和扩散器之间一条散热格栅:中置发动机车尾的热风出口。
  const ventMaterial = new MeshStandardMaterial({
    map: honeycombTexture(),
    roughness: 0.55,
    metalness: 0.2,
  });
  // 尾灯之间空出来的车型,格栅抬到灯中间会和灯腔叠上,所以按尾板高度往下排。
  const vent = new Mesh(new PlaneGeometry(p.halfWidth * 2 - 0.36, 0.1), ventMaterial);
  vent.rotation.y = Math.PI;
  vent.position.set(0, lampY - (tail === 'round' || tail === 'blocks' ? 0.2 : 0.115), p.z - 0.004);
  vent.userData['damage'] = 'decal';
  parent.add(vent);
  const diffuserHeight = 0.2;
  const diffuser = new Mesh(new BoxGeometry(p.halfWidth * 2 - 0.2, diffuserHeight, 0.03), trim);
  diffuser.position.set(0, p.yBottom + diffuserHeight / 2 - 0.01, p.z - 0.008);
  parent.add(diffuser);
  // 扩散器竖鳍 + 双排气。
  for (const x of [-0.36, -0.12, 0.12, 0.36]) {
    const fin = new Mesh(new BoxGeometry(0.015, 0.14, 0.12), trim);
    fin.position.set(x, p.yBottom + 0.06, p.z - 0.04);
    parent.add(fin);
  }
  /*
   * 排气尾管:管壁有厚度、里面是黑的。原来是两根实心圆柱,端面朝着镜头反光,
   * 追尾视角里像两个白灯泡。
   */
  const pipe = new LatheGeometry(
    [
      [0.04, -0.05],
      [0.041, 0.045],
      [0.046, 0.052],
      [0.052, 0.045],
      [0.052, -0.06],
    ].map(([x, y]) => new Vector2(x, y)),
    20,
  );
  pipe.rotateX(-Math.PI / 2);
  const pipeMaterial = new MeshStandardMaterial({
    color: new Color(0.3, 0.3, 0.32),
    roughness: 0.3,
    metalness: 0.8,
    side: DoubleSide,
  });
  const bore = new CircleGeometry(0.041, 20);
  bore.rotateY(Math.PI);
  const boreMaterial = new MeshBasicMaterial({ color: new Color(0.004, 0.004, 0.004) });
  for (const x of exhaust) {
    const tip = new Mesh(pipe, pipeMaterial);
    tip.position.set(x, p.yBottom + 0.1, p.z - 0.04);
    parent.add(tip);
    const inside = new Mesh(bore, boreMaterial);
    inside.position.set(x, p.yBottom + 0.1, p.z - 0.045);
    parent.add(inside);
  }
}

/** 尾翼截面:前缘圆、后缘薄、上弯的翼片。弦长沿 −Z,展向 X。 */
function aerofoil(span: number, chord: number): BufferGeometry {
  const profile: [number, number][] = [];
  const n = 8;
  const camber = (t: number): number => 0.1 * chord * t * t;
  const thick = (t: number): number => chord * 0.16 * Math.sqrt(t) * (1 - t) + 0.003;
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
  const { wing, cabin } = shape.style;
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
    const y = deck + 0.3;
    add(aerofoil(1.62, 0.27), trim, 0, y, REAR + 0.33, 0.1);
    for (const sign of [-1, 1]) {
      add(new BoxGeometry(0.012, 0.15, 0.32), trim, sign * 0.816, y - 0.005, REAR + 0.19);
      add(new BoxGeometry(0.014, 0.33, 0.12), trim, sign * 0.4, y - 0.155, REAR + 0.24, 0.12);
    }
  } else if (wing === 'duck') {
    // 鸭尾:尾盖末端翘起来的一片,车漆色,和车身连成一体。
    add(aerofoil(1.34, 0.26), paint, 0, deck - 0.005, REAR + 0.27, 0.32);
  } else if (wing === 'roof') {
    const z = cabin.rear + 0.3;
    add(aerofoil(1.02, 0.26), trim, 0, shape.roof(z) - 0.005, z + 0.02, 0.06);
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
  const { front, rear } = PLAYER_STYLE.cabin;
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
  const z = shape.style.glass.screen + 0.27;
  const y = Math.max(shape.shoulder(z), shape.crown(z)) + 0.125;
  const shell = new SphereGeometry(1, 14, 10);
  shell.scale(0.05, 0.038, 0.085);
  const face = new CircleGeometry(1, 14);
  face.scale(0.065, 0.04, 1);
  face.rotateY(Math.PI);
  const arm = new CylinderGeometry(0.012, 0.016, 0.1, 6);
  arm.rotateZ(Math.PI / 2);
  for (const sign of [-1, 1]) {
    const m = new Mesh(shell, paint);
    m.position.set(sign * 0.83, y, z);
    m.castShadow = true;
    const f = new Mesh(face, glass);
    f.position.set(sign * 0.83, y, z - 0.105);
    const a = new Mesh(arm, paint);
    a.position.set(sign * 0.75, y - 0.02, z + 0.02);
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
