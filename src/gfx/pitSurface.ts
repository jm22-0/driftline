import { BufferAttribute, BufferGeometry, Color, Mesh, MeshStandardMaterial, Vector2, Vector4 } from 'three';
import type { Rng } from '../core/rng';
import type { Course } from '../game/course';
import { type PitLane, pitBoxCentre, rowWithin } from '../game/pitLane';
import { PIT_AI, PIT_BUILDING, TRACK } from '../game/tuning';
import type { Palette } from './palette';
import { createSurfaceTextures, layAsphalt } from './textures';
import { WEAR_GLSL } from './wearGlsl';

/*
 * 维修道的地面。
 *
 * 靠隔离墙那一半是快车道,沥青;靠车库那一半是作业区,一块块浇的浅色混凝土,有接缝、油渍,每个
 * 车位画着白框,车停进来和起步时在框里留下两道黑印。玩家的车位整块刷成蓝色。
 *
 * 几何体来自 `Course.buildPitTriangles()`,和物理查询共用同一份顶点表。
 */

/** 维修道标线宽度(米)。和发车格同一档。 */
const LINE = 0.15;
/** 车位白框:车头车尾各多远、多宽(米)。 */
const BOX_LONG = 3.1;
const BOX_WIDE = 1.5;
/** 混凝土一块多大(米):和车库的开间对齐。 */
const SLAB_LONG = PIT_BUILDING.bay;
const SLAB_WIDE = 3;
const CONCRETE: readonly [number, number, number] = [0.27, 0.265, 0.25];

/** 维修道标线着色器的参数。坐标是维修道路面 UV 的那一套:横向从内缘起算,弧长不回绕。 */
export interface PitMarkingUniforms {
  /** 快车道和作业区之间那条纵线离内缘多远(米)。 */
  laneDivider: number;
  /** 隔离墙起止处的弧长:限速区两端各一道横线,纵线也只画在这一段。 */
  wallStartArc: number;
  wallEndArc: number;
  boxStartArc: number;
  boxEndArc: number;
  /** 对手的车位:第一个在哪、一共几个。间隔是 `PIT_AI.boxSpacing`。 */
  firstStopArc: number;
  stops: number;
  /** 停好的车离内缘多远(米);玩家的车位中心在哪。 */
  stopAcross: number;
  playerArc: number;
  lineWidth: number;
  paintAlbedo: [number, number, number];
  asphaltAlbedo: [number, number, number];
}

export function pitMarkingUniforms(pit: PitLane, palette: Palette): PitMarkingUniforms {
  const base = palette.roadSurface.base;
  // 维修道路面的 v = (entryRow + j) × 行距,j 是从入口起算的行数 —— 跨过终点线
  // 也不回绕,所以这里同样从入口往后数,不能直接拿行号乘行距。
  const arcOf = (row: number): number => (pit.entryRow + ((((row - pit.entryRow) % pit.rowCount) + pit.rowCount) % pit.rowCount)) * pit.spacing;
  const boxStartArc = arcOf(pit.boxStartRow);
  // 车位的最后一行是「含」的,它那一格的后沿在下一行。
  const boxEndArc = arcOf(pit.boxEndRow) + pit.spacing;
  const wallEndArc = arcOf(pit.wallEndRow);
  const firstStopArc = boxEndArc + PIT_AI.boxFirst;
  const centre = pitBoxCentre(pit);
  return {
    laneDivider: pit.boxLateralMin - pit.lateralMin,
    wallStartArc: arcOf(pit.wallStartRow),
    wallEndArc,
    boxStartArc,
    boxEndArc,
    firstStopArc,
    stops: Math.max(1, Math.floor((wallEndArc - firstStopArc - PIT_AI.boxLast) / PIT_AI.boxSpacing) + 1),
    stopAcross: centre.lateral - pit.lateralMin,
    playerArc: (boxStartArc + boxEndArc - pit.spacing) / 2,
    lineWidth: LINE,
    paintAlbedo: [palette.roadEdge.r, palette.roadEdge.g, palette.roadEdge.b],
    asphaltAlbedo: [base[0] ?? 0.055, base[1] ?? 0.055, base[2] ?? 0.055],
  };
}

/** 顶点色在这里是**漆的反照率**:白 = 没刷漆。只有玩家的车位刷了。 */
export function createPitSurface(course: Course, rng: Rng, palette: Palette, pit: PitLane): Mesh {
  const { positions, normals, uvs, lateral, row } = course.buildPitTriangles();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));

  const triangles = positions.length / 9;
  const colors = new Float32Array(triangles * 9);
  // 快车道 / 作业区的分界,换算成 0..1 的归一化横向。
  const boxEdge = (pit.boxLateralMin - pit.lateralMin) / (pit.lateralMax - pit.lateralMin);
  for (let t = 0; t < triangles; t++) {
    const boxed = (lateral[t] ?? 0) >= boxEdge && rowWithin(pit, pit.boxStartRow, pit.boxEndRow, row[t] ?? 0);
    for (let v = 0; v < 3; v++) colors.set(boxed ? [palette.pitBox.r, palette.pitBox.g, palette.pitBox.b] : [1, 1, 1], (t * 3 + v) * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));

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
  paintPitLane(material, pit, palette);
  const mesh = new Mesh(geometry, material);
  mesh.name = 'pit-surface';
  mesh.userData['roadSurface'] = true;
  mesh.receiveShadow = true;
  return mesh;
}

function paintPitLane(material: MeshStandardMaterial, pit: PitLane, palette: Palette): void {
  const u = pitMarkingUniforms(pit, palette);
  const f = (v: number): string => v.toFixed(3);
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uPitDivider'] = { value: u.laneDivider };
    shader.uniforms['uPitWall'] = { value: new Vector2(u.wallStartArc, u.wallEndArc) };
    shader.uniforms['uPitBox'] = { value: new Vector2(u.boxStartArc, u.boxEndArc) };
    shader.uniforms['uPitStops'] = { value: new Vector4(u.firstStopArc, u.stops, u.stopAcross, u.playerArc) };
    shader.uniforms['uPitLine'] = { value: u.lineWidth };
    shader.uniforms['uPitScale'] = { value: TRACK.textureScale };
    shader.uniforms['uPitPaint'] = { value: new Color(...u.paintAlbedo) };
    shader.uniforms['uPitAsphalt'] = { value: new Color(...u.asphaltAlbedo) };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vPitPos;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvPitPos = uv;');

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
uniform float uPitDivider;
uniform vec2 uPitWall;
uniform vec2 uPitBox;
uniform vec4 uPitStops;
uniform float uPitLine;
uniform float uPitScale;
uniform vec3 uPitPaint;
uniform vec3 uPitAsphalt;
varying vec2 vPitPos;

float pitBand(float x, float lo, float hi) {
  float w = max(fwidth(x), 1e-4);
  return clamp((x - lo) / w + 0.5, 0.0, 1.0) * clamp((hi - x) / w + 0.5, 0.0, 1.0);
}
// 一辆车停进来又弹出去留下的两道黑印。along:离停车点多远(前为正),wide:离车位中线多远。
float pitRubber(float along, float wide) {
  float into = smoothstep(-13.0, -2.0, along) * (1.0 - smoothstep(-0.5, 1.5, along)) * 0.4;
  float away = smoothstep(-2.2, -0.6, along) * exp(-max(along, 0.0) / 5.5);
  float w = max(0.13, fwidth(wide) * 1.2);
  float x = (abs(wide + along * 0.012) - 0.79) / w;
  return max(into, away) * exp(-0.5 * x * x) * (0.13 / w);
}
${WEAR_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `float pitWork = 0.0;
{
  float across = vPitPos.x * uPitScale;
  float arc = vPitPos.y * uPitScale;
  float halfLine = uPitLine * 0.5;
  vec3 grain = sampledDiffuseColor.rgb / max(uPitAsphalt, vec3(1e-3));
  float inWall = pitBand(arc, uPitWall.x, uPitWall.y);
  pitWork = inWall * pitBand(across, uPitDivider, 100.0);

  // 快车道:来来回回压过的两道轮迹,中间一条滴油的深线。
  float wheel = exp(-pow((abs(across - uPitDivider * 0.5) - 0.8) / 0.45, 2.0));
  float drip = exp(-pow((across - uPitDivider * 0.5) / 0.35, 2.0)) * wearNoise(vec2(arc * 0.7, 3.0));
  diffuseColor.rgb *= (1.12 + 0.2 * (wearNoise(vec2(arc * 0.05, across * 0.3)) - 0.5)) * (1.0 - 0.18 * wheel - 0.2 * drip);

  // 作业区。
  vec2 at = vec2(arc - uPitWall.x, across - uPitDivider);
  vec2 slab = floor(at / vec2(${f(SLAB_LONG)}, ${f(SLAB_WIDE)}));
  vec2 within = at - slab * vec2(${f(SLAB_LONG)}, ${f(SLAB_WIDE)});
  float joint = min(min(within.x, ${f(SLAB_LONG)} - within.x), min(within.y, ${f(SLAB_WIDE)} - within.y));
  float cloud = wearNoise(at * vec2(0.45, 0.6) + 31.0) * 0.6 + wearNoise(at * vec2(2.1, 2.7) + 7.0) * 0.4;
  vec3 floorTone = diffuse * vec3(${CONCRETE.map(f).join(', ')}) * mix(vec3(1.0), grain, 0.4);
  floorTone *= (0.88 + 0.22 * wearHash(slab + 5.0)) * (0.78 + 0.42 * cloud);
  // 玩家的车位:蓝漆,露出底下的混凝土。
  float boxed = step(vColor.r, 0.5);
  float chipped = smoothstep(0.7, 0.84, wearNoise(at * 2.3 + 60.0) * 0.4 + wearNoise(at * 11.0) * 0.3 + wearNoise(at * 37.0) * 0.3);
  floorTone = mix(floorTone, diffuse * vColor.rgb * mix(vec3(1.0), grain, 0.3) * (0.85 + 0.3 * cloud), boxed * (1.0 - 0.45 * chipped));
  floorTone *= 1.0 - 0.6 * thinMark(joint, 0.012);
  floorTone *= 1.0 - 0.22 * smoothstep(0.55, 0.9, wearNoise(at * vec2(0.9, 1.3) + 90.0) * 0.6 + wearNoise(at * 5.0) * 0.4) * (1.0 - boxed);
  // 门前的排水沟:一条带箅子的窄槽。
  float gully = pitBand(across, uPitDivider * 2.0 - 0.42, uPitDivider * 2.0 - 0.24);
  float grate = mix(step(0.45, fract(arc * 14.0)), 0.55, smoothstep(0.02, 0.05, fwidth(arc)));
  floorTone *= 1.0 - gully * mix(0.9, 0.45, grate);
  diffuseColor.rgb = mix(diffuseColor.rgb, floorTone, pitWork);

  // 纵线:快车道和作业区的分界,只在有隔离墙的那一段(两端是引道,没有车位)。
  float divider = pitBand(across, uPitDivider - halfLine, uPitDivider + halfLine) * inWall;
  // 限速线:隔离墙起止处横跨快车道。比别的线宽一倍,这是要让人看见的那条。
  float limit = (pitBand(arc, uPitWall.x - uPitLine, uPitWall.x + uPitLine) + pitBand(arc, uPitWall.y - uPitLine, uPitWall.y + uPitLine)) * step(across, uPitDivider);
  // 玩家车位前后的横线。
  float bay = (pitBand(arc, uPitBox.x - halfLine, uPitBox.x + halfLine) + pitBand(arc, uPitBox.y - halfLine, uPitBox.y + halfLine)) * step(uPitDivider, across);
  // 车位白框,停车那道线在车头前面。
  float wide = across - uPitStops.z;
  float k = clamp(floor((arc - uPitStops.x) / ${f(PIT_AI.boxSpacing)} + 0.5), 0.0, uPitStops.y - 1.0);
  float rival = arc - uPitStops.x - k * ${f(PIT_AI.boxSpacing)};
  float mine = arc - uPitStops.w;
  float along = abs(rival) < abs(mine) ? rival : mine;
  float outer = pitBand(abs(along), -1.0, ${f(BOX_LONG)}) * pitBand(abs(wide), -1.0, ${f(BOX_WIDE)});
  float inner = pitBand(abs(along), -1.0, ${f(BOX_LONG - 0.1)}) * pitBand(abs(wide), -1.0, ${f(BOX_WIDE - 0.1)});
  float frame = outer - inner;
  float wear = 0.55 + 0.45 * smoothstep(0.3, 0.6, wearNoise(at * 3.3 + 12.0));
  float paint = clamp(max(divider, max(limit, max(bay, frame * pitWork))), 0.0, 1.0) * wear;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * uPitPaint * mix(vec3(1.0), grain, 0.35), paint);
  float rubber = max(pitRubber(rival, wide), pitRubber(mine, wide)) * pitWork;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * vec3(0.02), clamp(rubber * (0.55 + 0.5 * wearNoise(at * vec2(1.2, 14.0))), 0.0, 0.9));
}`,
      )
      // 混凝土抹得比沥青平。
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(mix(normal, nonPerturbedNormal, 0.6 * pitWork));');
  };
  material.customProgramCacheKey = () => 'driftline-pit-lane';
}
