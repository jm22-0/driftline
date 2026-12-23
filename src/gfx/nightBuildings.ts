import { Color, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { NIGHT } from '../game/tuning';

/*
 * 夜里房子里亮着的灯。窗户在贴图上的位置是定死的(`officeFacade` 每格三块玻璃、一格一层,
 * `garagePixels` 每格一个开间),所以直接按 UV 算:哪一块玻璃、随机亮不亮。
 */
const OFFICE = /* glsl */ `
  vec2 cell = vec2(floor(vMapUv.x * 3.0476), floor(vMapUv.y));
  vec2 at = vec2(fract(vMapUv.x * 3.0476), fract(vMapUv.y));
  // 每栋楼从 0 开始数格子,掺进大致的世界位置,楼和楼才不会亮成一样。
  vec2 block = floor((cameraPosition - vViewPosition * mat3(viewMatrix)).xz / 60.0);
  float room = fract(sin(dot(cell + block * 7.0, vec2(12.99, 78.23))) * 43758.5);
  float pane = step(0.05, at.x) * step(0.24, at.y) * step(at.y, 0.92) * step(0.02, vMapUv.x);
  float lit = step(0.72, room);
  vec3 tone = mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.95, 1.0), step(0.9, room));
  // 天花板附近亮,往下渐暗,不是一整块发光的板。
  totalEmissiveRadiance += tone * pane * lit * (0.35 + 0.65 * at.y) * (0.5 + fract(room * 37.0)) * WINDOW;`;

const GARAGE = /* glsl */ `
  vec2 at = fract(vMapUv);
  float inWall = step(0.03, vMapUv.x);
  float bay = floor(vMapUv.x);
  // 夜里车库门开着:里面是白灯,顶上最亮,地面和后墙暗一点。
  float door = step(0.16, at.x) * step(at.x, 0.84) * step(at.y, 0.58) * step(0.0, vMapUv.y) * inWall;
  float deep = smoothstep(0.0, 0.58, at.y);
  float side = 1.0 - pow(abs(at.x - 0.5) / 0.34, 4.0) * 0.45;
  float shelf = 1.0 - 0.45 * step(0.6, fract(at.x * 9.0 + bay * 0.37)) * step(at.y, 0.26);
  totalEmissiveRadiance += vec3(0.95, 0.98, 1.0) * door * (0.3 + 0.9 * deep * deep) * side * shelf * WINDOW * 1.5;
  float glass = step(0.68, at.y) * step(at.y, 0.9) * step(0.05, at.x) * inWall;
  float room = fract(sin(bay * 12.99 + floor(at.x * 6.0) * 3.1) * 43758.5);
  totalEmissiveRadiance += vec3(1.0, 0.78, 0.5) * glass * step(0.45, room) * (0.4 + room * 0.6) * WINDOW;`;

/** 给办公楼和维修楼开灯。要在它们第一次画之前调。 */
export function lightBuildings(root: Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof Mesh) || !(object.material instanceof MeshStandardMaterial)) return;
    const code = object.name === 'surroundings-offices' ? OFFICE : object.name === 'pit-garages' ? GARAGE : null;
    if (code !== null) patch(object.material, object.name, code);
    if (object.name === 'pit-garages' || object.name === 'grandstand-structure') object.material.defines = { ...object.material.defines, NIGHT_ROOFED: '' };
    if (object.name === 'start-banner') {
      object.material.emissive = new Color(0xffffff);
      object.material.emissiveMap = object.material.map;
      object.material.emissiveIntensity = NIGHT.signGlow;
    }
  });
}

function patch(material: MeshStandardMaterial, name: string, code: string): void {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>\n{${code.replaceAll('WINDOW', NIGHT.windowGlow.toFixed(2))}\n}`,
    );
  };
  material.customProgramCacheKey = () => `night-${name}`;
}
