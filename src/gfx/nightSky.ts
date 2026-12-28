import {
  BackSide,
  BoxGeometry,
  Color,
  Mesh,
  MeshBasicMaterial,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { NIGHT } from '../game/tuning';

/** 下雨的夜里云满天:星星和月亮全盖住,只剩云层厚薄不匀。 */
const OVERCAST = `
        c = vec3(0.0);
        r = 3.14;
        cloud = 1.0 + 0.38 * smoothstep(0.35, 0.8, fbm(vec3(d.xz / (0.2 + up) * 0.8, 5.0)));`;

/*
 * 夜空:星星、银河、月亮、几缕被月光照到的云,地平线上一圈城市的光污染。全在着色器里算。
 * 星星钉在方向格子上,每格最多一颗,转镜头不会闪。
 */
export function createNightSky(moon: Vector3, overcast = false): Mesh {
  const material = new ShaderMaterial({
    name: 'night-sky',
    side: BackSide,
    depthWrite: false,
    uniforms: { moon: { value: moon.clone().normalize() } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0);
        gl_Position.z = gl_Position.w;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform vec3 moon;
      float hash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
      float noise(vec3 x) {
        vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      float fbm(vec3 p) { return noise(p) * 0.52 + noise(p * 2.1) * 0.27 + noise(p * 4.3) * 0.14 + noise(p * 8.9) * 0.07; }
      vec3 stars(vec3 d, float cells, float rare, float size) {
        vec3 a = abs(d); float m = max(a.x, max(a.y, a.z));
        vec3 q = d / m * cells; vec3 cell = floor(q);
        float h = hash(cell + cells);
        if (h < rare) return vec3(0.0);
        vec3 at = normalize(cell + 0.3 + 0.4 * vec3(hash(cell + 1.7), hash(cell + 5.1), hash(cell + 9.4)));
        float dist = length(d - at);
        // 比一个像素还小的星星按面积减暗,不然转镜头会闪。
        float px = max(size, 0.42 * (fwidth(d.x) + fwidth(d.y) + fwidth(d.z)));
        float bright = pow(hash(cell + 13.0), 5.0) * 2.6 + 0.16;
        vec3 tint = mix(vec3(1.0, 0.78, 0.56), vec3(0.66, 0.8, 1.0), hash(cell + 21.0));
        return tint * bright * exp(-dist * dist / (px * px)) * min(1.0, size * size / (px * px) * 2.0);
      }
      void main() {
        vec3 d = normalize(vDir);
        float up = max(d.y, 0.0);
        vec3 c = mix(vec3(0.020, 0.030, 0.058), vec3(0.0035, 0.0065, 0.017), pow(up, 0.42));
        // 光污染:低处偏暖,各个方向强弱不一。
        float town = 0.55 + 0.9 * noise(vec3(d.xz * 2.3, 4.0));
        c += vec3(0.115, 0.066, 0.034) * exp(-up * 9.0) * town;
        float clear = smoothstep(0.02, 0.3, d.y);
        // 银河。
        vec3 axis = normalize(vec3(0.42, 0.36, 0.83));
        float off = dot(d, axis) * 3.3;
        // 不用 pow:底数是负的,苹果的显卡上会算出坏值。
        float band = exp(-off * off);
        float dust = fbm(d * 5.0 + 2.0);
        c += band * clear * smoothstep(0.3, 0.75, dust) * vec3(0.022, 0.024, 0.032);
        c += (stars(d, 90.0, 0.988 - 0.018 * band, 0.0011) + stars(d, 190.0, 0.986 - 0.04 * band, 0.0007) * 0.55) * clear;
        // 月亮:有明暗面和月海,周围一圈光晕。
        float md = dot(d, moon);
        float r = acos(clamp(md, -1.0, 1.0));
        c += vec3(0.30, 0.36, 0.48) * (exp(-r * 24.0) * 0.42 + exp(-r * 5.0) * 0.07);
        float cloud = smoothstep(0.52, 0.86, fbm(vec3(d.xz / (0.14 + up) * 1.15, 1.0)) + 0.03) * smoothstep(0.0, 0.14, d.y);${overcast ? OVERCAST : ''}
        float radius = 0.0125;
        if (r < radius * 1.2) {
          vec3 side = normalize(cross(vec3(0, 1, 0), moon)); vec3 top = cross(moon, side);
          vec2 q = vec2(dot(d, side), dot(d, top)) / radius;
          float z = sqrt(max(0.0, 1.0 - dot(q, q)));
          float lit = smoothstep(-0.05, 0.35, dot(vec3(q, z), normalize(vec3(-0.55, 0.25, 0.8))));
          float sea = 0.62 + 0.55 * smoothstep(0.35, 0.65, noise(vec3(q * 2.1 + 3.0, 2.0)));
          float disc = 1.0 - smoothstep(0.93, 1.02, length(q));
          c = mix(c, vec3(1.0, 0.96, 0.88) * (lit * sea * 6.0 + 0.02), disc);
        }
        c = mix(c, vec3(0.018, 0.021, 0.030) + vec3(0.12, 0.14, 0.18) * exp(-r * 4.0) + vec3(0.050, 0.030, 0.017) * exp(-up * 5.0), cloud * 0.72);
        gl_FragColor = vec4(c * ${NIGHT.skyGain.toFixed(2)}, 1.0);
      }`,
  });
  const sky = new Mesh(new SphereGeometry(1, 48, 24), material);
  sky.name = 'atmosphere';
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  return sky;
}

/** 夜里的环境反射:夜空,加上绕车一圈的灯具 —— 夜赛的车身上一条条白色高光就是它们。 */
export function buildNightEnvironment(renderer: WebGLRenderer, moon: Vector3): WebGLRenderTarget {
  const scene = new Scene();
  const sky = createNightSky(moon);
  scene.add(sky);
  const ground = new Mesh(new SphereGeometry(40, 24, 12, 0, Math.PI * 2, Math.PI * 0.51), new MeshBasicMaterial({ color: new Color(0.02, 0.02, 0.022), side: BackSide }));
  scene.add(ground);
  const lamp = new MeshBasicMaterial({ color: new Color(...NIGHT.floodColor).multiplyScalar(NIGHT.reflectedLamp) });
  const box = new BoxGeometry(2.4, 0.7, 0.2);
  const count = 10;
  for (let i = 0; i < count; i++) {
    const mesh = new Mesh(box, lamp);
    const turn = ((i + (i % 2) * 0.24) / count) * Math.PI * 2;
    const high = i % 2 === 0 ? 0.42 : 0.85;
    mesh.position.set(Math.cos(turn) * Math.cos(high), Math.sin(high), Math.sin(turn) * Math.cos(high)).multiplyScalar(16);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  }
  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0, 0.1, 200);
  generator.dispose();
  for (const mesh of [sky, ground]) {
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
  box.dispose();
  lamp.dispose();
  return target;
}
