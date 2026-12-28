import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Group,
  InstancedMesh,
  LessDepth,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  Quaternion,
  RedFormat,
  type Scene,
  Texture,
  TextureLoader,
  Vector3,
} from 'three';
import { clamp, smoothstep } from '../core/mathx';
import { plantHash } from '../core/hash';
import type { Course } from '../game/course';
import { TERRAIN_MARGIN } from '../gfx/terrainMesh';
import type { Placement } from './flyIn';
import { LAND_GLSL } from './land';
import { CLOSE_KM, placeOf } from './places';

/*
 * 赛道周围那一片:只在从地球上飞下来的那几秒里有。
 *
 * 比赛用的地形只到赛道外七百来米,以前得等镜头很低了才敢从地球切过来,那时候照片早就糊了。
 * 现在从七八公里高就换成这一片:同一张照片铺成六十公里见方的地,镇子是一栋一栋的房子,镇子
 * 之间有公路。镜头落到车后面整片拆掉,比赛时一点不花。
 */

/** 房子最多几栋;手机上少盖。 */
const HOUSES = 14_000;
const HOUSES_SMALL = 3_000;
/** 地面网格一边几格,越往外格子越大。 */
const GRID = 150;

export interface Region {
  /** `low`:0 是刚接手的高度,1 是停在车后面。 */
  update(low: number): void;
  dispose(): void;
}

interface Land {
  readonly map: Texture;
  readonly half: number;
  /** 照片上某处(往东、往北多少米)的明暗和饱和度。 */
  readonly at: (east: number, north: number) => { readonly light: number; readonly vivid: number };
}

async function loadLand(seed: number, baseUrl: string, small: boolean): Promise<Land> {
  const whole = await new TextureLoader().loadAsync(`${baseUrl}earth/close-${seed}.jpg`);
  const image = whole.image as HTMLImageElement;
  let map: Texture = whole;
  let half = CLOSE_KM * 500;
  if (small) {
    // 和地球那边一样:手机上只留正中那一半。
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = image.width >> 1;
    canvas.getContext('2d')?.drawImage(image, -(image.width >> 2), -(image.height >> 2));
    whole.dispose();
    map = new Texture(canvas);
    half /= 2;
  }
  // 着色器里自己解 gamma,和地球那边走同一段。
  map.colorSpace = NoColorSpace;
  // 第一行是北边,和地球那边一样。
  map.flipY = false;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const probe = document.createElement('canvas');
  const side = (probe.width = probe.height = 512);
  const pen = probe.getContext('2d', { willReadFrequently: true });
  const reach = 10_000;
  const pixels = (image.width * reach) / (CLOSE_KM * 1000);
  pen?.drawImage(image, image.width / 2 - pixels, image.height / 2 - pixels, pixels * 2, pixels * 2, 0, 0, side, side);
  const data = pen?.getImageData(0, 0, side, side).data;
  return {
    map,
    half,
    at: (east, north) => {
      const x = clamp(Math.floor((east / reach / 2 + 0.5) * side), 0, side - 1);
      const y = clamp(Math.floor((0.5 - north / reach / 2) * side), 0, side - 1);
      const i = (y * side + x) * 4;
      const [r, g, b] = [data?.[i] ?? 0, data?.[i + 1] ?? 0, data?.[i + 2] ?? 0];
      const top = Math.max(r, g, b);
      return { light: (r * 0.3 + g * 0.6 + b * 0.1) / 255, vivid: top === 0 ? 0 : (top - Math.min(r, g, b)) / top };
    },
  };
}

/* 夜里的灯光只接在标准材质上(`nightLight.ts`),所以这一片全用它。 */

/** 照片铺的地。`cover` 是盖在比赛地形上面那一层:赛道近处透明,往外盖满,镜头越低透明的越大。 */
function landMaterial(land: Land, where: Placement, near: Texture, box: readonly number[], cover: boolean, low: { value: number }, night: boolean): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 1, transparent: cover, depthWrite: !cover, polygonOffset: cover, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      landMap: { value: land.map },
      landHalf: { value: land.half },
      landFrom: { value: [where.x, where.z, Math.cos(where.turned), Math.sin(where.turned)] },
      landNear: { value: near },
      landBox: { value: box },
      landLow: low,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec4 landFrom;\nvarying vec2 vLand;\nvarying vec2 vLandWorld;')
      // 坡的明暗照片里已经有了,再按起伏算一遍,比赛地形那一块和外面就分出一道边。
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0., 1., 0.);')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vec2 landOff = position.xz - landFrom.xy;
vLand = vec2(-landOff.x * landFrom.z + landOff.y * landFrom.w, landOff.x * landFrom.w + landOff.y * landFrom.z);
vLandWorld = position.xz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D landMap, landNear;
uniform float landHalf, landLow;
uniform vec4 landBox;
varying vec2 vLand;
varying vec2 vLandWorld;
${LAND_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb = landColor(landMap, vLand, landHalf, dFdx(vLand), dFdy(vLand));
${cover ? `float landAway = texture2D(landNear, (vLandWorld - landBox.xy) * landBox.zw).r;
diffuseColor.a = smoothstep(mix(0.08, 0.8, landLow), mix(0.5, 1.0, landLow), landAway + (landNoise(vLandWorld / 60.) - .5) * .12) * (1. - smoothstep(.85, 1., landLow));
if (diffuseColor.a < .004) discard;` : ''}`)
      .replace('#include <emissivemap_fragment>', night ? 'totalEmissiveRadiance += vec3(1., .6, .24) * landLamps(landMap, vLand, landHalf, .35) * .3;' : '');
  };
  material.customProgramCacheKey = () => `driftline-land-${cover ? 1 : 0}${night ? 1 : 0}`;
  return material;
}

/** 楼的外墙和屋顶:朝天的是屋顶的颜色,立面上有窗。 */
function houseMaterial(night: boolean): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.9 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHouse;\nvarying vec3 vFace;\nvarying float vPick;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vHouse = (position + vec3(.5, 0., .5)) * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
vFace = normal;
vPick = fract(instanceMatrix[3].x * .137 + instanceMatrix[3].z * .311);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHouse;\nvarying vec3 vFace;\nvarying float vPick;')
      .replace('#include <color_fragment>', `#include <color_fragment>
float houseWindow = 0.;
if (vFace.y > .5) {
  diffuseColor.rgb = vPick < .5 ? mix(vec3(.26, .11, .07), vec3(.36, .17, .1), fract(vPick * 7.)) : mix(vec3(.13, .135, .14), vec3(.42, .41, .39), fract(vPick * 5.));
} else {
  float run = abs(vFace.x) > .5 ? vHouse.z : vHouse.x;
  vec2 pane = vec2(run / 2.6, vHouse.y / 3.1);
  vec2 inside = abs(fract(pane) - .5);
  float seen = clamp(1.5 - fwidth(run) * 1.4, 0., 1.);
  houseWindow = step(inside.x, .26) * step(inside.y, .24) * step(1., vHouse.y);
  diffuseColor.rgb = mix(mix(vec3(.5, .47, .4), vec3(.62, .61, .58), fract(vPick * 11.)), vec3(.05, .06, .075), mix(.22, houseWindow, seen));
  ${night ? 'totalLit = step(.72, fract(sin(dot(floor(pane) + vPick * 57., vec2(12.9898, 78.233))) * 43758.5453)) * mix(.2, houseWindow, seen);' : ''}
}`)
      .replace('void main() {', 'void main() {\nfloat totalLit = 0.;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vec3(1., .62, .3) * totalLit * .5;');
  };
  material.customProgramCacheKey = () => `driftline-houses-${night ? 1 : 0}`;
  return material;
}

/** 房子的影子:同一批盒子顺着太阳压到地上。只写一次深度,叠着的地方不会更黑。 */
function shadeMaterial(sun: Vector3): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ color: 0x05070a, transparent: true, opacity: 0.5, depthFunc: LessDepth, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const lean = Math.min(3, 1 / Math.max(0.05, sun.y));
  material.onBeforeCompile = (shader) => {
    shader.uniforms['shadeLean'] = { value: [-sun.x * lean, -sun.z * lean] };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 shadeLean;')
      .replace('#include <project_vertex>', `vec4 shadeAt = instanceMatrix * vec4(position, 1.);
float shadeUp = position.y * length(instanceMatrix[1].xyz);
shadeAt.xz += shadeLean * shadeUp;
shadeAt.y += .6 - shadeUp;
vec4 mvPosition = modelViewMatrix * shadeAt;
gl_Position = projectionMatrix * mvPosition;`);
  };
  return material;
}

export async function createRegion(scene: Scene, course: Course, where: Placement, seed: number, sun: Vector3, night: boolean, small: boolean, baseUrl: string): Promise<Region | null> {
  const terrain = scene.getObjectByName('terrain');
  if (!(terrain instanceof Mesh)) return null;
  let land: Land;
  try {
    land = await loadLand(seed, baseUrl, small);
  } catch (error) {
    console.warn('赛道周围的照片没拿到,直接落下去:', error);
    return null;
  }
  const group = new Group();
  group.name = 'region';
  const low = { value: 0 };
  const [c, s] = [Math.cos(where.turned), Math.sin(where.turned)];
  const worldX = (east: number, north: number): number => where.x - east * c + north * s;
  const worldZ = (east: number, north: number): number => where.z + east * s + north * c;

  const { min, max } = terrainBox(course);
  // 离赛道多远,画成一张小图:平地那一圈外面照片才盖上来。
  const cells = 96;
  const away = new Uint8Array(cells * cells);
  for (let iz = 0; iz < cells; iz++) {
    for (let ix = 0; ix < cells; ix++) {
      const x = min.x + ((ix + 0.5) / cells) * (max.x - min.x);
      const z = min.z + ((iz + 0.5) / cells) * (max.z - min.z);
      const rim = Math.min(x - min.x, max.x - x, z - min.z, max.z - z);
      away[iz * cells + ix] = 255 * Math.max(Math.min(1, course.corridorDistance(x, z) / 360), 1 - rim / 260);
    }
  }
  const near = new DataTexture(away, cells, cells, RedFormat);
  near.minFilter = near.magFilter = LinearFilter;
  near.needsUpdate = true;
  const box = [min.x, min.z, 1 / (max.x - min.x), 1 / (max.z - min.z)];

  // 远处压平:起伏是给赛道边上看的,几十公里外的山影照片里自己有。
  const height = (x: number, z: number): number => {
    const far = Math.max(min.x - x, x - max.x, min.z - z, z - max.z, 0);
    return course.groundHeightAt(x, z) * (1 - smoothstep(200, 4000, far));
  };

  const span = (i: number): number => {
    const u = (i / GRID) * 2 - 1;
    return Math.sign(u) * (Math.abs(u) * 3200 + Math.abs(u) ** 4 * (land.half - 3200));
  };
  const at = new Float32Array((GRID + 1) ** 2 * 3);
  const index: number[] = [];
  for (let iz = 0, i = 0; iz <= GRID; iz++) {
    for (let ix = 0; ix <= GRID; ix++, i++) {
      const [x, z] = [where.x + span(ix), where.z + span(iz)];
      // 比赛地形底下沉下去,只在边上搭着一点。
      const under = Math.min(x - min.x, max.x - x, z - min.z, max.z - z);
      at.set([x, height(x, z) - (under > 60 ? 40 : 0.6), z], i * 3);
      if (ix < GRID && iz < GRID) index.push(i, i + GRID + 1, i + 1, i + 1, i + GRID + 1, i + GRID + 2);
    }
  }
  const ground = new BufferGeometry();
  ground.setAttribute('position', new BufferAttribute(at, 3));
  ground.setIndex(index);
  ground.computeVertexNormals();
  const plain = new Mesh(ground, landMaterial(land, where, near, box, false, low, night));
  const cover = new Mesh(terrain.geometry, landMaterial(land, where, near, box, true, low, night));
  cover.renderOrder = 1;

  const { towns } = placeOf(seed);
  const houses = plantHouses(towns, land, small ? HOUSES_SMALL : HOUSES, (east, north) => {
    const [x, z] = [worldX(east, north), worldZ(east, north)];
    const inside = x > min.x + 40 && x < max.x - 40 && z > min.z + 40 && z < max.z - 40;
    return inside && course.corridorDistance(x, z) < 330 ? null : new Vector3(x, height(x, z), z);
  });
  const walls = new InstancedMesh(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), houseMaterial(night), houses.length);
  houses.forEach((m, i) => walls.setMatrixAt(i, m));
  walls.frustumCulled = false;
  group.add(plain, cover, walls);
  if (!night) {
    const shade = new InstancedMesh(walls.geometry, shadeMaterial(sun), houses.length);
    shade.instanceMatrix = walls.instanceMatrix;
    shade.frustumCulled = false;
    shade.renderOrder = 2;
    group.add(shade);
  }
  const roads = layRoads(towns, (east, north) => {
    const [x, z] = [worldX(east, north), worldZ(east, north)];
    return course.corridorDistance(x, z) < 150 ? null : new Vector3(x, height(x, z) + 1.2, z);
  });
  const road = new Mesh(roads, new MeshStandardMaterial({ color: 0x4a4b4c, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
  road.renderOrder = 1;
  group.add(road);
  scene.add(group);

  return {
    update: (value) => {
      low.value = value;
    },
    dispose: () => {
      scene.remove(group);
      for (const child of group.children) {
        const mesh = child as Mesh;
        // `cover` 借的是比赛地形的网格,那份还要用。
        if (mesh !== cover) mesh.geometry.dispose();
        (mesh.material as MeshStandardMaterial).dispose();
        if (mesh instanceof InstancedMesh) mesh.dispose();
      }
      land.map.dispose();
      near.dispose();
    },
  };
}

function terrainBox(course: Course): { min: Vector3; max: Vector3 } {
  const min = new Vector3(Infinity, 0, Infinity);
  const max = new Vector3(-Infinity, 0, -Infinity);
  for (const { x, z } of course.layout.samples) {
    min.set(Math.min(min.x, x - TERRAIN_MARGIN), 0, Math.min(min.z, z - TERRAIN_MARGIN));
    max.set(Math.max(max.x, x + TERRAIN_MARGIN), 0, Math.max(max.z, z + TERRAIN_MARGIN));
  }
  return { min, max };
}

/** 沿着街区一排一排摆房子:中间密、楼高,往外稀。照片上不像镇子的地方(林子、水)不摆。 */
function plantHouses(towns: readonly (readonly [number, number, number])[], land: Land, most: number, place: (east: number, north: number) => Vector3 | null): Matrix4[] {
  const out: Matrix4[] = [];
  const turn = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const size = new Vector3();
  const total = towns.reduce((sum, [, , r]) => sum + r * r, 0);
  towns.forEach(([east, north, radius], town) => {
    const reach = radius * 1000;
    const share = (most * radius * radius) / total;
    const pitch = Math.max(26, Math.sqrt((Math.PI * reach * reach * 0.42) / share));
    const angle = plantHash(town, 3, 7) * Math.PI;
    const [ca, sa] = [Math.cos(angle), Math.sin(angle)];
    const steps = Math.ceil(reach / pitch);
    for (let i = -steps; i <= steps; i++) {
      for (let j = -steps; j <= steps; j++) {
        // 每隔几排空一条街。
        if (i % 6 === 0 || j % 4 === 0 || out.length >= most) continue;
        const roll = plantHash(i, j, 40 + town);
        const [u, v] = [(i + (plantHash(i, j, 60) - 0.5) * 0.35) * pitch, (j + (plantHash(i, j, 61) - 0.5) * 0.35) * pitch];
        const out_ = Math.hypot(u, v) / reach;
        const [e, n] = [east * 1000 + u * ca - v * sa, north * 1000 + u * sa + v * ca];
        const { light, vivid } = land.at(e, n);
        const built = smoothstep(0.34, 0.56, light) * (1 - 0.6 * smoothstep(0.2, 0.5, vivid));
        if (roll > (1.05 - out_ ** 2) * (0.12 + built)) continue;
        const spot = place(e, n);
        if (spot === null) continue;
        const tall = plantHash(i, j, 62);
        const big = plantHash(i, j, 63) > 0.93;
        const floors = big ? 2 : 2 + Math.floor(tall * 2 + (1 - out_) ** 2 * tall * 5);
        size.set((big ? 34 : 11) * (0.8 + tall * 0.6), floors * 3.1, (big ? 22 : 9.5) * (0.8 + roll * 0.6));
        // 局部的东西方向是世界的 −x,转角跟着反过来。
        const bend = place(e + ca, n + sa);
        turn.setFromAxisAngle(up, bend === null ? 0 : Math.atan2(-(bend.z - spot.z), bend.x - spot.x));
        out.push(new Matrix4().compose(spot, turn, size));
      }
    }
  });
  return out;
}

/** 镇子之间的公路,和接到赛场门口的。`place` 答空的地方断开(赛道上)。 */
function layRoads(towns: readonly (readonly [number, number, number])[], place: (east: number, north: number) => Vector3 | null): BufferGeometry {
  const links: [number, number, number, number][] = [];
  // 两个镇子的连线从赛场中间穿过去的不要。
  const passes = (e0: number, n0: number, e1: number, n1: number): boolean => {
    const [de, dn] = [e1 - e0, n1 - n0];
    const t = clamp(-(e0 * de + n0 * dn) / (de * de + dn * dn), 0, 1);
    return Math.hypot(e0 + de * t, n0 + dn * t) > 1.5;
  };
  towns.forEach(([e, n], i) => {
    // 各自连到离赛场更近的、最近的那一个;没有就连到赛场外面。
    let best = -1;
    let least = Infinity;
    towns.forEach(([e2, n2], j) => {
      const d = Math.hypot(e - e2, n - n2);
      if (j !== i && Math.hypot(e2, n2) < Math.hypot(e, n) && d < least && passes(e, n, e2, n2)) [best, least] = [j, d];
    });
    const to = towns[best];
    if (to !== undefined) links.push([e, n, to[0], to[1]]);
    else {
      const d = Math.hypot(e, n) || 1;
      links.push([e, n, (e / d) * 1.45, (n / d) * 1.45]);
    }
  });
  const at: number[] = [];
  const index: number[] = [];
  const side = new Vector3();
  links.forEach(([e0, n0, e1, n1], k) => {
    const long = Math.hypot(e1 - e0, n1 - n0) * 1000;
    const steps = Math.max(8, Math.ceil(long / 15));
    const [bow, wave] = [(plantHash(k, 5, 1) - 0.5) * 0.3, plantHash(k, 5, 2) * 6];
    const point = (t: number): Vector3 | null => {
      const swing = (Math.sin(t * Math.PI) * bow + Math.sin(t * 9 + wave) * 0.03 * Math.sin(t * Math.PI)) * 1000;
      const [de, dn] = [(e1 - e0) * 1000, (n1 - n0) * 1000];
      return place(e0 * 1000 + de * t - (dn / long) * swing * (long / 3000), n0 * 1000 + dn * t + (de / long) * swing * (long / 3000));
    };
    let joined = false;
    for (let i = 0; i <= steps; i++) {
      const [p, q] = [point(i / steps), point((i + 0.5) / steps)];
      if (p === null || q === null) {
        joined = false;
        continue;
      }
      side.set(q.z - p.z, 0, p.x - q.x).setLength(6);
      const base = at.length / 3;
      at.push(p.x + side.x, p.y, p.z + side.z, p.x - side.x, p.y, p.z - side.z);
      if (joined) index.push(base - 2, base - 1, base, base - 1, base + 1, base);
      joined = true;
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(at.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setIndex(index);
  return geometry;
}
