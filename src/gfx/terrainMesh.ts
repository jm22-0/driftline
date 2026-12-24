import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial, Vector2 } from 'three';
import { plantHash } from '../core/hash';
import type { Rng } from '../core/rng';
import type { Course } from '../game/course';
import { createGroundHit } from '../game/groundQuery';
import type { Palette } from './palette';
import type { PhotoKey } from './photoTextures';
import { createSurfaceTextures } from './textures';
import { GRAVEL_GLSL, gravelColor, meadowTint } from './groundDetail';
import { TRACK, WOODLAND } from '../game/tuning';
import type { ForestFloor } from './woodland';

/** 地形网格的格子边长(米)。背景地形,不需要赛道那种精度。 */
const CELL = 9;
/**
 * 赛道 AABB 之外再铺多远。够远到地平线上看不到边界。压平走廊加宽到 360 米之后,
 * 山只剩走廊外这一圈,所以从 420 放到 720,远景还留得住起伏的轮廓。
 */
const MARGIN = 720;

/**
 * 地形在路面下面**留多少不切**(米)。着色器丢掉「离路面外缘向里超过这么多」
 * 的片元。
 *
 * 不能是 0:到外缘的距离按顶点算、在三角形里线性插值,弯道上插值会比真值偏里
 * 一点 —— 取 0 的话,路面外面的地形会被误切,露出一个能看穿的洞。18 个 seed 实测
 * 插值最多偏里 0.25 米,这里给一倍余量。代价是外缘里面这半米地形照旧保留,
 * 实测最多比路面高 0.26 米(原来是 3 米)。
 */
export const SURFACE_OVERLAP = 0.5;

/** 护墙脚下碎石带的平均宽度(米,从路面外缘量)。`grass.ts` 用它让出草丛。 */
export const GRAVEL_WIDTH = 3.4;

/**
 * 赛道外的地形。
 *
 * **三个顶点全部落在条带上的三角形才跳过** —— 赛道条带会盖住那块地方,
 * 两层几何叠着只会 z-fighting。判断用的就是 `Course.sample()` 的 `onTrack`,
 * 和物理走同一条判据,不会出现「视觉上有路、物理上没有」。
 *
 * 早先是按三角形**重心**判断的,结果跨在赛道边缘的三角被整个删掉,沿着赛道
 * 两侧留下一圈能看穿的黑色缺口。宁可让边缘的三角和条带相交,也不能留洞。
 *
 * **但「相交的部分会被条带盖住」这个假设在侧倾弯里不成立**(HANDOFF 第七十节)。
 * 地形顶点落在条带上时取的是中心线高度,而侧倾弯低的一侧,路面比中心线低
 * `半宽 × tan(侧倾)` —— seed 135 实测 −23° 侧倾,地形高出路肩 3.1 米,
 * 开局第一帧就能看见一块尖角沙地压在路肩上。所以每个顶点另带一个「到路面外缘的
 * 有符号距离」(`Course.surfaceEdgeDistance()`),着色器把路面底下的那部分丢掉。
 * 几何和物理都没动:这只是渲染上的裁切。
 */
export function createTerrainMesh(course: Course, rng: Rng, palette: Palette): Mesh {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const sample of course.layout.samples) {
    minX = Math.min(minX, sample.x);
    maxX = Math.max(maxX, sample.x);
    minZ = Math.min(minZ, sample.z);
    maxZ = Math.max(maxZ, sample.z);
  }
  minX -= MARGIN;
  maxX += MARGIN;
  minZ -= MARGIN;
  maxZ += MARGIN;

  const cols = Math.ceil((maxX - minX) / CELL);
  const rows = Math.ceil((maxZ - minZ) / CELL);

  // 先把格点高度算出来复用,免得每个三角形重复求噪声。
  const heights = new Float64Array((cols + 1) * (rows + 1));
  for (let iz = 0; iz <= rows; iz++) {
    for (let ix = 0; ix <= cols; ix++) {
      heights[iz * (cols + 1) + ix] = course.groundHeightAt(minX + ix * CELL, minZ + iz * CELL);
    }
  }
  const heightAt = (ix: number, iz: number): number => heights[iz * (cols + 1) + ix] ?? 0;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  /*
   * 逐顶点法线由噪声的解析梯度求出,而不是三角面法线。
   *
   * 写实材质靠「平滑着色 + 法线贴图」出细节;用面法线的话地形就是一堆折面,
   * 贴多好的图都盖不住那个棱。
   */
  const normalAt = (ix: number, iz: number, out: number[]): void => {
    // 用压平后的格点高度求梯度。原来用裸噪声:走廊里地面是平的,法线却还是山的,
    // 平地上画出一片片根本不存在的山影。
    const x0 = Math.max(0, ix - 1);
    const x1 = Math.min(cols, ix + 1);
    const z0 = Math.max(0, iz - 1);
    const z1 = Math.min(rows, iz + 1);
    const dx = (heightAt(x1, iz) - heightAt(x0, iz)) / ((x1 - x0) * CELL);
    const dz = (heightAt(ix, z1) - heightAt(ix, z0)) / ((z1 - z0) * CELL);
    const inv = 1 / Math.hypot(-dx, 1, -dz);
    out[0] = -dx * inv;
    out[1] = inv;
    out[2] = -dz * inv;
  };
  const normalScratch = [0, 1, 0];
  const hit = createGroundHit();
  const meadow = meadowTint(palette.themeName);

  // 每个格点问一次,不是每个三角形的每个角问一次(一个格点被六个三角共用)。
  const onTrack = new Uint8Array((cols + 1) * (rows + 1));
  const edge = new Float32Array((cols + 1) * (rows + 1));
  for (let iz = 0; iz <= rows; iz++) {
    for (let ix = 0; ix <= cols; ix++) {
      const wx = minX + ix * CELL;
      const wz = minZ + iz * CELL;
      course.sample(wx, wz, hit);
      onTrack[iz * (cols + 1) + ix] = hit.onTrack ? 1 : 0;
      edge[iz * (cols + 1) + ix] = course.surfaceEdgeDistance(wx, wz);
    }
  }
  const onTrackAt = (ix: number, iz: number): boolean => onTrack[iz * (cols + 1) + ix] === 1;
  const edgeAt = (ix: number, iz: number): number => edge[iz * (cols + 1) + ix] ?? 0;
  const edges: number[] = [];
  const corridor = new Float32Array((cols + 1) * (rows + 1));
  for (let iz = 0; iz <= rows; iz++) {
    for (let ix = 0; ix <= cols; ix++) {
      corridor[iz * (cols + 1) + ix] =
        course.corridorDistance(minX + ix * CELL, minZ + iz * CELL) - course.outerHalfWidth;
    }
  }
  const corridorAt = (ix: number, iz: number): number => corridor[iz * (cols + 1) + ix] ?? Infinity;

  const emit = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number): void => {
    if (onTrackAt(ax, az) && onTrackAt(bx, bz) && onTrackAt(cx, cz)) {
      return;
    }

    const ys = [heightAt(ax, az), heightAt(bx, bz), heightAt(cx, cz)];
    edges.push(edgeAt(ax, az), edgeAt(bx, bz), edgeAt(cx, cz));
    const corners: Array<[number, number, number, number, number]> = [
      [minX + ax * CELL, ys[0] ?? 0, minZ + az * CELL, ax, az],
      [minX + bx * CELL, ys[1] ?? 0, minZ + bz * CELL, bx, bz],
      [minX + cx * CELL, ys[2] ?? 0, minZ + cz * CELL, cx, cz],
    ];
    for (const [wx, wy, wz, gx, gz] of corners) {
      positions.push(wx, wy, wz);
      normalAt(gx, gz, normalScratch);
      normals.push(normalScratch[0] ?? 0, normalScratch[1] ?? 1, normalScratch[2] ?? 0);
      uvs.push(wx / TRACK.textureScale, wz / TRACK.textureScale);
    }

    /*
     * 明暗按顶点算、跨三角形连续。原来每个三角形各抽一个随机明暗、整片涂平,草地上看得出
     * 一块块九米的三角。那次抽取要留着:少抽一次,后面所有东西的随机数都会错位。
     */
    rng.range(-0.05, 0.05);
    corners.forEach(([, wy, , gx, gz]) => {
      // 顶点色只做大尺度的明暗变化,细节交给贴图。高处略亮,让山脊读得出形状。
      const shade = 1 + Math.max(-0.12, Math.min(0.22, wy * 0.005)) + (plantHash(gx, gz, 91) - 0.5) * 0.1;
      // 平地那一圈染成草地(按主题),往外起伏处渐变回岩土 —— 和现实里「赛道周边是
      // 草坪、远处才是裸山」一致。
      const meadowWeight = 1 - smoothstepRange(TRACK.terrainFlatCore * 0.7, TRACK.terrainFlattenRadius, corridorAt(gx, gz));
      colors.push(
        shade * (1 + (meadow[0] - 1) * meadowWeight),
        shade * (1 + (meadow[1] - 1) * meadowWeight),
        shade * (1 + (meadow[2] - 1) * meadowWeight),
      );
    });
  };

  for (let iz = 0; iz < rows; iz++) {
    for (let ix = 0; ix < cols; ix++) {
      emit(ix, iz, ix, iz + 1, ix + 1, iz);
      emit(ix + 1, iz + 1, ix + 1, iz, ix, iz + 1);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(Float32Array.from(normals), 3));
  geometry.setAttribute('uv', new BufferAttribute(Float32Array.from(uvs), 2));
  geometry.setAttribute('color', new BufferAttribute(Float32Array.from(colors), 3));
  geometry.setAttribute('surfaceEdge', new BufferAttribute(Float32Array.from(edges), 1));

  const textures = createSurfaceTextures(rng, palette.terrainSurface, palette.themeName as PhotoKey);
  const material = new MeshStandardMaterial({
    map: textures.map,
    normalMap: textures.normalMap,
    roughnessMap: textures.roughnessMap,
    normalScale: new Vector2(1.1, 1.1),
    vertexColors: true,
    metalness: 0,
  });
  applyTracksideShader(material, gravelColor(palette.themeName));
  const mesh = new Mesh(geometry, material);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * 丢掉压在路面底下的地形片元。`surfaceEdge` 是顶点到路面外缘的有符号距离
 * (路面里为负),在三角形里线性插值。
 *
 * 用 `discard` 而不是在 CPU 上沿外缘裁三角形:外缘是弯的,9 米一格的三角形
 * 裁出来是一段段弦,弯道内侧的弦会落在路面外面,留出一条能看穿的缝。
 *
 * 碎石带也用这个距离画:地形一格 9 米,3 米多宽的带子靠顶点色画不出来;另铺一条
 * 网格又要和地形抢深度。石子按世界坐标逐片元算,小于一个像素时淡出成平均色,
 * 免得远处闪。
 */
function applyTracksideShader(
  material: MeshStandardMaterial,
  gravel: readonly [number, number, number],
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uSurfaceOverlap'] = { value: SURFACE_OVERLAP };
    shader.uniforms['uGravelWidth'] = { value: GRAVEL_WIDTH };
    // 直接按线性值传,不经 Color 的色彩空间转换。
    shader.uniforms['uGravelColor'] = { value: gravel };
    const forest = material.userData['forest'] as ForestFloor | undefined;
    if (forest !== undefined) {
      shader.uniforms['uCanopy'] = { value: forest.canopy };
      shader.uniforms['uCanopyBox'] = { value: forest.box };
      shader.uniforms['uGround'] = { value: forest.ground };
      shader.uniforms['uLitterColor'] = { value: forest.color };
      shader.uniforms['uMeadow'] = { value: forest.meadow };
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float surfaceEdge;
varying float vSurfaceEdge;
varying vec2 vGroundXZ;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vSurfaceEdge = surfaceEdge;
vGroundXZ = position.xz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uSurfaceOverlap;
uniform float uGravelWidth;
uniform vec3 uGravelColor;
varying float vSurfaceEdge;
varying vec2 vGroundXZ;
${GRAVEL_GLSL}
${FOREST_GLSL}
float gravelMask(vec2 p, float edge) {
  float ragged = (gravelNoise(p * 0.45) - 0.5) * 1.6 + (gravelNoise(p * 2.7) - 0.5) * 0.9;
  return 1.0 - smoothstep(-0.25, 0.35, edge + ragged - uGravelWidth);
}`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `if (vSurfaceEdge < -uSurfaceOverlap) discard;
#include <clipping_planes_fragment>`,
      )
      // 离得远(开场从空中飞下来)时贴图重复成一片格子:换成它的平均色,再盖一层大块的深浅。
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float groundPixel = min(length(dFdx(vGroundXZ)), length(dFdy(vGroundXZ)));
float farAway = smoothstep(0.1, 0.45, groundPixel);
if (farAway > 0.0) {
  vec3 plain = textureLod(map, vMapUv, 20.0).rgb;
  float patches = gravelNoise(vGroundXZ * 0.021) * 0.55 + gravelNoise(vGroundXZ * 0.075 + 9.0) * 0.3 + gravelNoise(vGroundXZ * 0.29 + 4.0) * 0.15;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * plain * (0.72 + 0.56 * patches), farAway);
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
${FOREST_COLOR}
float gravel = gravelMask(vGroundXZ, vSurfaceEdge);
if (gravel > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, uGravelColor * gravelTone(vGroundXZ), gravel);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.95, gravel);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef FOREST_FLOOR
vec3 mapN = mix( texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0, forestNormal, forestCover );
mapN.xy *= normalScale * ( 1.0 - gravel );
normal = normalize( tbn * mapN );
#else
#include <normal_fragment_maps>
#endif`,
      );
  };
  // 不同的 onBeforeCompile 要有不同的缓存键,否则 three 会把别的材质编好的程序拿来复用。
  material.customProgramCacheKey = () => 'driftline-terrain-cutout';
}

/*
 * 林地和草地(`woodland.ts` 给的照片)。照片除掉自己的平均色再乘上目标色:空地沿用顶点色定好的
 * 草色,只换细节;林下换成落叶的颜色。一张照片错开位置取两次,按大块噪声换着用,看不出重复。
 */
const FOREST_GLSL = /* glsl */ `
#ifdef FOREST_FLOOR
uniform sampler2D uCanopy;
uniform vec4 uCanopyBox;
uniform mediump sampler2DArray uGround;
uniform vec3 uLitterColor;
uniform float uMeadow;
vec4 forestTexel(vec2 p, float layer, float swap, vec2 dx, vec2 dy) {
  return mix(textureGrad(uGround, vec3(p, layer), dx, dy), textureGrad(uGround, vec3(p + vec2(0.37, 0.61), layer), dx, dy), swap);
}
// 按亮度除掉平均:照片自己的冷暖留一半。
vec3 forestTone(vec4 texel, float layer) {
  vec3 c = pow(texel.rgb, vec3(2.2));
  vec3 mean = pow(textureLod(uGround, vec3(0.5, 0.5, layer), 20.0).rgb, vec3(2.2));
  return c / max(mean, vec3(0.002));
}
#endif`;
const FOREST_COLOR = /* glsl */ `
#ifdef FOREST_FLOOR
float forestCover = 0.0;
vec3 forestNormal = vec3(0.0, 0.0, 1.0);
{
  float shade = texture2D(uCanopy, (vGroundXZ - uCanopyBox.xy) * uCanopyBox.zw).r;
  float swap = smoothstep(0.42, 0.58, gravelNoise(vGroundXZ * 0.31 + 2.0));
  vec2 lp = vGroundXZ / ${WOODLAND.litterTile.toFixed(2)};
  vec2 mp = vGroundXZ / ${WOODLAND.meadowTile.toFixed(2)};
  vec2 lx = dFdx(lp), ly = dFdy(lp), mx = dFdx(mp), my = dFdy(mp);
  vec3 litter = forestTone(forestTexel(lp, 0.0, swap, lx, ly), 0.0);
  vec3 meadow = forestTone(forestTexel(mp, 2.0, swap, mx, my), 2.0);
  // 大片的深浅,不然草地还是一整块颜色。
  float broad = 0.8 + 0.4 * (gravelNoise(vGroundXZ * 0.06 + 5.0) * 0.6 + gravelNoise(vGroundXZ * 0.23) * 0.4);
  vec3 own = diffuse * textureLod(map, vMapUv, 20.0).rgb * vColor.rgb * broad;
  diffuseColor.rgb = mix(diffuseColor.rgb, own * meadow, uMeadow);
  // 落叶是一堆一堆的:亮的叶子先盖上去,边上散着几片。
  float bright = dot(litter, vec3(0.333));
  float leaves = smoothstep(0.0, 0.3, shade - 0.34 + (gravelNoise(vGroundXZ * 0.8) - 0.5) * 0.5 + (gravelNoise(vGroundXZ * 3.1 + 6.0) - 0.5) * 0.25 + (min(bright, 2.0) - 1.0) * 0.14);
  diffuseColor.rgb = mix(diffuseColor.rgb, uLitterColor * litter * broad, leaves);
  vec3 ln = forestTexel(lp, 1.0, swap, lx, ly).xyz * 2.0 - 1.0;
  vec3 mn = forestTexel(mp, 3.0, swap, mx, my).xyz * 2.0 - 1.0;
  forestNormal = mix(mn, ln, leaves);
  forestCover = max(uMeadow, leaves);
}
#endif`;

function smoothstepRange(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
