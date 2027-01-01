import {
  DataTexture,
  LinearMipmapLinearFilter,
  BackSide,
  type MeshPhysicalMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  Vector2,
  Vector4,
} from 'three';
import { clamp } from '../core/mathx';

/*
 * 撞伤处的漆面:清漆哑掉,刮出底漆和裸金属。花纹按**变形前**的车身坐标取样
 * (`aRest`),钣金怎么皱,划痕都跟着走。`aDamage` 为 0 时画面和原来一样。
 */
export const NOISE_GLSL = /* glsl */ `
varying float vDamage;
float scuffHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float scuffNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(scuffHash(i), scuffHash(i + vec3(1, 0, 0)), f.x),
                 mix(scuffHash(i + vec3(0, 1, 0)), scuffHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(scuffHash(i + vec3(0, 0, 1)), scuffHash(i + vec3(1, 0, 1)), f.x),
                 mix(scuffHash(i + vec3(0, 1, 1)), scuffHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

/** 钣金上的细折:尖的脊、平的坡,比网格细得多,只能在像素里折。返回高度(米)。 */
const FOLD_GLSL = /* glsl */ `
// 四面体格子上的线性插值:一块块平面,交界是直的棱。平滑的噪声皱起来像锡纸裹着东西。
float scuffFacet(vec3 x) {
  vec3 s = x + dot(x, vec3(1.0 / 3.0));
  vec3 i = floor(s);
  vec3 f = s - i;
  vec3 g = step(f.yzx, f.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  float hi = max(f.x, max(f.y, f.z));
  float lo = min(f.x, min(f.y, f.z));
  float mid = f.x + f.y + f.z - hi - lo;
  return scuffHash(i) * (1.0 - hi) + scuffHash(i + i1) * (hi - mid) + scuffHash(i + i2) * (mid - lo) + scuffHash(i + 1.0) * lo;
}
float scuffFold(vec3 p) {
  // 车门是一整片绷着的铝板,凹得圆、折痕少;棱角多的皱褶只在头尾。
  float ends = smoothstep(1.35, 1.7, abs(p.z));
  // 斜着取样:噪声的格子跟车身对齐的话,高光会断成一级级台阶。
  vec3 q = vec3(p.x + 0.6 * p.y - 0.4 * p.z, 0.8 * p.y + 0.55 * p.z, 0.85 * p.z - 0.5 * p.y);
  float a = mix(scuffNoise(q * vec3(4.0, 4.5, 3.4) + 7.0), scuffFacet(p * vec3(5.0, 7.0, 5.0) + 7.0), 0.15 + 0.7 * ends);
  return a * mix(0.007, 0.017, ends) + scuffNoise(q * vec3(15.0, 17.0, 12.0) + 2.0) * mix(0.0008, 0.003, ends);
}
vec3 scuffBend(vec3 n, vec3 sx, vec3 sy, vec2 dh) {
  vec3 r1 = cross(sy, n);
  vec3 r2 = cross(n, sx);
  float det = dot(sx, r1);
  return normalize(abs(det) * n - sign(det) * (dh.x * r1 + dh.y * r2));
}
`;

export function addScuffs(material: MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aDamage;\nattribute vec3 aRest;\nvarying float vDamage;\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDamage = aDamage;\nvRest = aRest;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vRest;\n${NOISE_GLSL}${FOLD_GLSL}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float scuff = clamp(vDamage, 0.0, 1.0);
        float primer = 0.0;
        float bare = 0.0;
        float haze = 0.0;
        // 前后保险杠是塑料的:刮开露黑料,撞狠了裂成缺口。
        float cover = max(step(1.6, vRest.z) * step(vRest.y, 0.09), step(vRest.z, -1.74) * step(vRest.y, 0.16));
        // 绝大多数时候车是好的,别为它算这些噪声。
        if (scuff > 0.0) {
        /*
         * 一层一层磨穿:清漆先被拉毛发白,再露底漆,最狠处露铝。每一层都是**顺着刮的方向**
         * 的长条,而且成片 —— 均匀撒点读起来是灰尘,不是刮痕。侧面顺车长,头尾横着走。
         */
        vec3 along = abs(vRest.z) > 1.62 ? vRest.zyx : vRest;
        float swath = scuffNoise(along * vec3(3.0, 8.0, 1.3) + 1.7);
        // 每一道的起止错开,不然噪声格子让它们齐刷刷断在同一条竖线上。
        along.z += 0.7 * scuffNoise(vec3(along.x * 24.0, along.y * 46.0, 3.0));
        float streak = scuffNoise(along * vec3(30.0, 62.0, 1.8)) * 0.42
          + scuffNoise(along * vec3(80.0, 190.0, 5.0)) * 0.36
          + scuffNoise(along * vec3(190.0, 420.0, 11.0)) * 0.22;
        float worn = scuff * (0.1 + 0.96 * swath) + 0.5 * (streak - 0.5) * smoothstep(0.03, 0.2, scuff);
        float tear = (scuff - 0.68) * 1.3 + (scuffFacet(vRest * vec3(4.2, 7.0, 4.2) + 3.0) - 0.5) * 0.5 + (scuffFacet(vRest * 19.0) - 0.5) * 0.07;
        // 车尾越往上越结实,缺口收在牌照以下。
        tear -= step(vRest.z, 0.0) * smoothstep(0.02, 0.16, vRest.y) * 0.45;
        tear = mix(-1.0, tear, cover);
        if (tear > 0.0) discard;
        haze = smoothstep(0.3, 0.62, worn);
        primer = smoothstep(0.56, 0.62, worn);
        bare = smoothstep(0.74, 0.79, worn);
        // 折痕的棱上漆先崩掉,边缘是一小块一小块的。
        float edge = scuffFold(vRest) / 0.0205;
        float chip = smoothstep(0.72, 0.75, edge + 0.22 * (scuffNoise(vRest * 70.0) - 0.5)) * smoothstep(0.3, 0.6, scuff) * smoothstep(0.42, 0.6, swath);
        primer = max(primer, chip);
        bare = max(bare, chip * step(0.5, scuffNoise(vRest * 31.0 + 9.0)));
        /*
         * 起皮:漆跟着铝板一起弯,弯过了就整片崩掉。边是脆的、一角一角的,外圈一道灰底漆,
         * 里面是铝。凹坑外围还有零星的小崩点。
         */
        float flake = scuffNoise(vRest * vec3(7.0, 9.0, 6.0) + 21.0) * 0.5 + scuffFacet(vRest * 24.0 + 5.0) * 0.32 + scuffFacet(vRest * 61.0) * 0.18;
        float hold = mix(0.86, 0.565, smoothstep(0.12, 0.75, scuff));
        float soft = max(fwidth(flake), 0.002);
        float flaked = smoothstep(hold, hold + soft, flake) * step(0.12, scuff);
        primer = max(primer, flaked);
        bare = max(bare, smoothstep(hold + 0.028, hold + 0.028 + soft, flake) * step(0.12, scuff));
        // 蹭上来的水泥灰和轮胎黑。
        float grime = smoothstep(0.45, 0.8, scuffNoise(along * vec3(6.0, 12.0, 2.2) + 11.0)) * smoothstep(0.15, 0.7, scuff);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.72 + 0.07, haze * 0.7);
        float torn = smoothstep(-0.045, -0.03, tear);
        primer = max(primer, torn);
        bare *= 1.0 - cover;
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.15, 0.155, 0.16), vec3(0.035, 0.035, 0.037) * (0.7 + 0.8 * streak), cover), primer);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.37, 0.385) * (0.45 + 0.8 * streak), bare);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.12, 0.105), grime * 0.55);
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.6, max(haze * 0.7, primer));\nroughnessFactor = mix(roughnessFactor, 0.42, bare);',
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.0, primer);\nmetalnessFactor = mix(metalnessFactor, 0.9, bare);',
      )
      .replace(
        '#include <clearcoat_normal_fragment_begin>',
        /* glsl */ `#include <clearcoat_normal_fragment_begin>
        if (scuff > 0.0) {
          vec3 stepX = dFdx(vRest);
          vec3 stepY = dFdy(vRest);
          // 远处一个像素盖住几道折,淡掉,不然会闪。
          float fine = smoothstep(0.05, 1.0, scuff) * (1.0 - smoothstep(0.02, 0.07, length(stepX) + length(stepY)));
          float h0 = scuffFold(vRest);
          vec2 dh = vec2(scuffFold(vRest + stepX) - h0, scuffFold(vRest + stepY) - h0) * fine;
          vec3 sx = dFdx(-vViewPosition);
          vec3 sy = dFdy(-vViewPosition);
          normal = scuffBend(normal, sx, sy, dh);
          #ifdef USE_CLEARCOAT
            clearcoatNormal = scuffBend(clearcoatNormal, sx, sy, dh);
          #endif
        }`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - max(0.8 * haze, primer);\n#endif',
      );
  };
  material.customProgramCacheKey = () => 'car-scuffs';
}

export interface GlassDamage {
  /** 前、后、左、右各裂多少,0..1;左右到 1 是整块碎没了。 */
  readonly cracks: Vector4;
  /** 前后挡风玻璃上撞击点的左右位置(米)。 */
  readonly at: Vector2;
  /** 车顶塌了多少(0..1)、往哪边塌(左 +1,右 −1):前挡从顶边再裂下来。 */
  readonly roof: Vector2;
}

/**
 * 玻璃的裂纹。前后挡是夹胶玻璃:从一点放射的长裂纹加几圈同心圆,留在框里;侧窗是钢化
 * 玻璃:先满是碎纹,再整块掉光。画在材质里,因为六扇窗是同一个网格。
 */
export function addGlassCracks(material: MeshPhysicalMaterial): GlassDamage {
  // 默认的第四个分量是 1:左侧窗会一出厂就碎光。
  const damage: GlassDamage = { cracks: new Vector4(0, 0, 0, 0), at: new Vector2(), roof: new Vector2() };
  drawCracks(material, damage, false);
  return damage;
}

/** 从车里看同一套裂纹:外面那层玻璃只有朝外的一面,坐在车里看不见。没裂的地方什么都不画。 */
export function insideCracks(damage: GlassDamage): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: 0xffffff, transparent: true, depthWrite: false, side: BackSide });
  drawCracks(material, damage, true);
  return material;
}

function drawCracks(material: MeshStandardMaterial, damage: GlassDamage, inside: boolean): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uCracks'] = { value: damage.cracks };
    shader.uniforms['uCrackAt'] = { value: damage.at };
    shader.uniforms['uCrackRoof'] = { value: damage.roof };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPane;\nvarying vec3 vPaneNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPane = position;\nvPaneNormal = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec4 uCracks;\nuniform vec2 uCrackAt;\nuniform vec2 uCrackRoof;\nvarying vec3 vPane;\nvarying vec3 vPaneNormal;\n${CRACK_GLSL}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float crack = 0.0;
        if (dot(uCracks, vec4(1.0)) > 0.0) {
          vec3 pn = normalize(vPaneNormal);
          bool sideways = abs(pn.x) > max(abs(pn.y), abs(pn.z)) && abs(vPane.x) > 0.45;
          if (sideways) {
            float k = vPane.x > 0.0 ? uCracks.z : uCracks.w;
            if (k > 0.0) {
              vec2 grain = craze(vPane.zy * 75.0);
              // 一片一片往下掉,最后只剩窗框边上几粒。
              float hold = paneNoise(vPane.zy * vec2(2.3, 3.4) + 4.0) * 0.9 + grain.y * 0.1;
              if (k >= 1.0 || hold < k * 1.15 - 0.3) discard;
              crack = grain.x * smoothstep(0.0, 0.15, k);
            }
          } else {
            bool ahead = vPane.z > -0.35;
            float k = ahead ? uCracks.x : uCracks.y;
            float where = ahead ? uCrackAt.x : uCrackAt.y;
            // 斜着的玻璃沿 z 展开,圆才是圆的。
            vec2 q = vec2(vPane.x - where, vPane.z - (ahead ? 0.72 : -1.05));
            if (k > 0.0) crack = web(q, k);
            // 车顶压在前挡的上沿,从那儿往下炸开两处:塌得狠的那一侧重,另一侧轻。
            if (ahead && uCrackRoof.x > 0.0) {
              vec2 top = vec2(vPane.x - 0.42 * uCrackRoof.y, vPane.z - 0.5);
              crack = max(crack, web(top, uCrackRoof.x));
              crack = max(crack, web(vec2(vPane.x + 0.3 * uCrackRoof.y, vPane.z - 0.44), uCrackRoof.x * 0.45));
            }
          }
          ${inside ? 'diffuseColor = vec4(0.62, 0.66, 0.66, crack * 0.85);' : 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.66, 0.66), crack);\n          diffuseColor.a = mix(diffuseColor.a, 0.92, crack);'}
        }
        ${inside ? 'if (crack < 0.01) discard;' : ''}`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.7, crack);')
      // 裂纹是透光的,朝哪边都接得到天光,不能按「背光的内侧」算成黑的。
      .replace('#include <normal_fragment_maps>', inside ? '#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);' : '#include <normal_fragment_maps>');
  };
  material.customProgramCacheKey = () => (inside ? 'car-glass-cracks-inside' : 'car-glass-cracks');
}

const CRACK_GLSL = /* glsl */ `
float paneHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float paneNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(paneHash(i), paneHash(i + vec2(1, 0)), f.x), mix(paneHash(i + vec2(0, 1)), paneHash(i + 1.0), f.x), f.y);
}
const float SPOKES = 17.0;
const float STRETCH = 0.85;
vec2 shardSite(vec2 cell) {
  // 绕一圈首尾要接上。
  vec2 id = vec2(mod(cell.x, SPOKES), cell.y);
  return 0.08 + 0.84 * vec2(paneHash(id + 3.0), paneHash(id + 41.0));
}
/*
 * 夹胶玻璃挨了一下。裂纹是**碎片的边界**:在(角度, log 半径)里划分碎片,天然就是中间
 * 密、外面疏,放射的长、绕圈的短,没有两条一样。k 决定裂到多远。
 */
float web(vec2 q, float k) {
  // 撞击点附近轻微扭一下,裂纹才不会全都精确指向一个点。
  q += (vec2(paneNoise(q * 9.0), paneNoise(q * 9.0 + 31.0)) - 0.5) * 0.022;
  float r = max(length(q), 0.004);
  float reach = 0.16 + 0.95 * k;
  vec2 p = vec2((atan(q.y, q.x) / 6.2831853 + 0.5) * SPOKES, log(r / 0.01) * STRETCH);
  vec2 cell = floor(p);
  vec2 f = p - cell;
  vec2 near = vec2(0.0);
  vec2 own = vec2(0.0);
  float best = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 c = o + shardSite(cell + o) - f;
    float d = dot(c, c);
    if (d < best) { best = d; near = c; own = o; }
  }
  // 屏幕上一个像素有多宽(米)。细线窄于一个像素时按比例变淡,不会变粗。
  float px = max(length(fwidth(q)), 1e-5);
  float line = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 o = own + vec2(float(x), float(y));
    if (x == 0 && y == 0) continue;
    vec2 c = o + shardSite(cell + o) - f;
    vec2 n = normalize(c - near);
    float d = dot(0.5 * (c + near), n) / length(vec2(n.x * SPOKES / 6.2831853, n.y * STRETCH)) * r;
    vec2 a = cell + own;
    vec2 b = cell + o;
    float pick = paneHash(vec2(mod(a.x, SPOKES) + mod(b.x, SPOKES), a.y + b.y) + 7.0);
    // 绕圈的裂纹只在撞击点附近有,放射的各自停在不同的地方。
    float far = reach * mix(0.25 + 0.75 * pick, 0.08 + 0.3 * pick, smoothstep(0.55, 0.8, abs(n.y)));
    float width = 0.0007 + 0.0011 * paneHash(b + a + 19.0) * exp(-r * 5.0);
    float ink = (1.0 - smoothstep(width, width + px, d)) * min(1.0, 2.0 * width / px);
    line = max(line, ink * (1.0 - smoothstep(far * 0.75, far, r)));
  }
  // 正中间压成一小片白粉,边缘不齐。
  float dust = 1.0 - smoothstep(0.0, 0.035 + 0.03 * k, r + 0.03 * (paneNoise(q * 70.0) - 0.5));
  return max(line * 0.75, dust * (0.35 + 0.4 * paneNoise(q * 260.0)));
}
/** 钢化玻璃的碎粒。x 是发白的程度,y 是这一粒自己的随机数。 */
vec2 craze(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  float a = 9.0;
  float b = 9.0;
  float id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 c = o + vec2(paneHash(cell + o), paneHash(cell + o + 17.0)) - f;
    float d = dot(c, c);
    if (d < a) { b = a; a = d; id = paneHash(cell + o + 5.0); } else if (d < b) b = d;
  }
  // 远处看不清一粒一粒的,只剩一层均匀的白霜。
  float fade = 1.0 - smoothstep(0.25, 0.9, max(fwidth(p.x), fwidth(p.y)));
  float edge = 1.0 - smoothstep(0.02, 0.2, sqrt(b) - sqrt(a));
  return vec2(0.22 + 0.2 * id + mix(0.12, 0.45 * edge, fade), id);
}
`;

function cellHash(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const LENS_SIZE = 256;
/** 每辆车都要一张,像素只算一次。 */
let lensPixels: Uint8Array | null = null;

/** 碎灯罩:大小不一的碎片,有几片已经掉了,裂口是细线。四边接得上。 */
function drawLens(): Uint8Array {
  const size = LENS_SIZE;
  const data = new Uint8Array(size * size * 4);
  const sites: { x: number; y: number; gone: boolean; haze: number }[] = [];
  for (let i = 0; i < 30; i++) {
    // 前一半挤在撞击点附近,碎得密。
    const tight = i < 16 ? 0.32 : 1;
    sites.push({
      x: (0.45 + (cellHash(i, 1) - 0.5) * tight + 1) % 1,
      y: (0.55 + (cellHash(i, 2) - 0.5) * tight + 1) % 1,
      gone: cellHash(i, 3) < 0.3,
      haze: cellHash(i, 4),
    });
  }
  const wrap = (d: number): number => d - Math.round(d);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      let nearest = 9;
      let near = sites[0];
      for (const site of sites) {
        const dx = wrap(site.x - u);
        const dy = wrap(site.y - v);
        // 先比平方,只有可能更近的才开方(留一点余量,相差无几的照旧由开方定)。
        if (dx * dx + dy * dy > nearest * nearest * (1 + 1e-9)) continue;
        const d = Math.hypot(dx, dy);
        if (d < nearest) {
          nearest = d;
          near = site;
        }
      }
      if (near === undefined) continue;
      const nx = wrap(near.x - u);
      const ny = wrap(near.y - v);
      let edge = 9;
      for (const site of sites) {
        if (site === near) continue;
        const cx = wrap(site.x - u);
        const cy = wrap(site.y - v);
        const dx = cx - nx;
        const dy = cy - ny;
        const twice = (cx + nx) * dx + (cy + ny) * dy;
        if (twice > 2 * (edge + 1e-9) * Math.sqrt(dx * dx + dy * dy)) continue;
        edge = Math.min(edge, twice / (2 * Math.hypot(dx, dy)));
      }
      const line = clamp(1.6 - edge * size, 0, 1);
      const o = (y * size + x) * 4;
      const shade = 60 + 110 * line;
      data[o] = shade;
      data[o + 1] = shade * 1.02;
      data[o + 2] = shade * 1.04;
      data[o + 3] = Math.max(near.gone ? 0 : 18 + 60 * near.haze, 170 * line);
    }
  }
  return data;
}

export function crackedLensTexture(): DataTexture {
  lensPixels ??= drawLens();
  const texture = new DataTexture(lensPixels, LENS_SIZE, LENS_SIZE);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(1 / 0.17, 1 / 0.17);
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.needsUpdate = true;
  return texture;
}
