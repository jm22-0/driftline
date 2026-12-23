/*
 * 启动界面那颗地球的着色器。
 *
 * 球不是网格,是在片元里和视线求交算出来的:边缘永远是圆的,放多大都没有棱。
 * 大气按单次散射真算一遍(瑞利 + 米氏),蓝边、晨昏线上的橙红都是算出来的结果,不是贴上去的渐变。
 */

export const SCREEN_VERTEX = `#version 300 es
in vec2 corner;
out vec2 ndc;
void main() { ndc = corner; gl_Position = vec4(corner, 0., 1.); }`;

const NOISE = `
float hash13(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6. - 15.) + 10.);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p, int octaves) {
  float a = .5, s = 0.;
  for (int i = 0; i < octaves; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= .5; }
  return s;
}`;

/** 云图:开场时分块画进一张展开图,之后每帧只是采样。现算这么多层噪声,每帧都算吃不消。 */
export const CLOUD_FRAGMENT = `#version 300 es
precision highp float;
in vec2 ndc;
out vec4 color;
${NOISE}
const int STORMS = 14;
void main() {
  vec2 uv = ndc * .5 + .5;
  float lon = (uv.x - .5) * 6.2831853, lat = (.5 - uv.y) * 3.14159265;
  vec3 p = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  // 气旋:绕着风暴中心拧,越靠近中心拧得越多,两半球方向相反。
  for (int i = 0; i < STORMS; i++) {
    vec3 h = hash33(vec3(float(i) * 7.7, 3.1, 9.4));
    float slat = (h.y > .5 ? 1. : -1.) * mix(.45, 1.05, h.x), slon = h.z * 6.2831853;
    vec3 c = vec3(cos(slat) * sin(slon), sin(slat), cos(slat) * cos(slon));
    float r = mix(.14, .3, fract(h.x * 9.));
    float d = acos(clamp(dot(p, c), -1., 1.)) / r;
    float a = sign(slat) * 2.3 * exp(-d * d * 1.6);
    p = p * cos(a) + cross(c, p) * sin(a) + c * dot(c, p) * (1. - cos(a));
  }
  // 纬向拉长:风是沿着纬线吹的。
  vec3 q = p * vec3(2.6, 4.4, 2.6);
  vec3 w = vec3(fbm(q + 4.2, 4), fbm(q + 11.7, 4), fbm(q + 23.5, 4)) - .5;
  float big = fbm(q + w * 2.3, 6);
  float fine = fbm(q * 5.5 + w * 7., 6);
  float band = .10 * cos(lat * 6.) + .06 * exp(-lat * lat * 60.) - .10 * exp(-pow(abs(lat) - .42, 2.) * 40.);
  float d = big * .72 + fine * .34 + band;
  float thick = smoothstep(.5, .78, d);
  float wisp = smoothstep(.40, .66, d) * .36 * smoothstep(.3, .7, fine);
  color = vec4(clamp(max(thick, wisp), 0., 1.), 0., 0., 1.);
}`;

/** 白光那张图盖到赛道半径的几倍。 */
export const GLOW_SPAN = 1.8;

export const EARTH_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 ndc;
out vec4 color;
uniform vec3 eye, right, up, fwd, sun, spot;
uniform vec2 lens, shift, resolution;
uniform float time, focusAmount, dawn, patchAmount, clearing;
uniform vec4 patchBox;
/* 当地的卫星照片:半边长(弧度)、淡进来几成。以 spot 为中心,朝北。 */
uniform float closeHalf, closeAmount;
uniform sampler2D dayMap, dataMap, cloudMap, patchMap, glowMap, closeMap;
/* 选中的赛道:中心就是 spot;亮度、多大(弧度)。 */
uniform float glowAmount, glowSize;
/* 选中的地方的东和北。 */
uniform vec3 glowEast, glowNorth;
/* 沿着赛道跑圈的亮点。 */
uniform vec2 runner;
uniform float cloudReady;
${NOISE}
const float PI = 3.14159265;
const float TOP = 1.03;
const float H_R = .0062, H_M = .0021;
const vec3 B_R = vec3(7.4, 17.4, 42.5);
const float B_M = 9.;

vec2 sphere(vec3 o, vec3 d, float r) {
  float b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c;
  if (h < 0.) return vec2(1., -1.);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}
vec2 toUv(vec3 p) { return vec2(atan(p.x, p.z) / (2. * PI) + .5, .5 - asin(clamp(p.y, -1., 1.)) / PI); }
/* 经度在日期变更线上从 1 跳回 0,自动算的导数在那里会选到最糊的一级,露出一条缝。 */
vec4 wrapped(sampler2D map, vec2 uv) {
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x -= floor(dx.x + .5);
  dy.x -= floor(dy.x + .5);
  return textureGrad(map, uv, dx, dy);
}
float phaseM(float c) { const float g = .78; return .119 * (1. - g * g) * (1. + c * c) / ((2. + g * g) * pow(1. + g * g - 2. * g * c, 1.5)); }

/* 太阳光从大气外走到 p 剩多少。 */
vec3 sunlight(vec3 p) {
  vec2 hit = sphere(p, sun, TOP);
  float ds = hit.y / 6.;
  float r = 0., m = 0.;
  for (int j = 0; j < 6; j++) {
    float h = length(p + sun * ds * (float(j) + .5)) - 1.;
    if (h < -.002) return vec3(0.);
    r += exp(-max(h, 0.) / H_R);
    m += exp(-max(h, 0.) / H_M);
  }
  return exp(-(B_R * r + B_M * 1.1 * m) * ds);
}

vec3 scatter(vec3 o, vec3 d, float near, float far, out vec3 through) {
  const int N = 18;
  float ds = (far - near) / float(N);
  vec3 sumR = vec3(0.), sumM = vec3(0.);
  float odR = 0., odM = 0.;
  for (int i = 0; i < N; i++) {
    vec3 p = o + d * (near + ds * (float(i) + .5));
    float h = max(length(p) - 1., 0.);
    float r = exp(-h / H_R) * ds, m = exp(-h / H_M) * ds;
    odR += r;
    odM += m;
    vec3 t = exp(-(B_R * odR + B_M * 1.1 * odM)) * sunlight(p);
    sumR += t * r;
    sumM += t * m;
  }
  float c = dot(d, sun);
  through = exp(-(B_R * odR + B_M * 1.1 * odM));
  return 20. * (sumR * B_R * .0597 * (1. + c * c) + sumM * B_M * phaseM(c));
}

vec3 stars(vec3 d) {
  vec3 c = vec3(0.);
  for (int k = 0; k < 3; k++) {
    float n = 90. + 110. * float(k);
    vec3 p = d * n, id = floor(p);
    vec3 h = hash33(id + float(k) * 41.);
    float r = length(p - id - .2 - .6 * h);
    float lum = pow(fract(h.x * 57.), 14. - 3. * float(k));
    float size = .05 + .09 * lum;
    float twinkle = .8 + .2 * sin(time * (1. + 3. * h.y) + h.z * 40.);
    c += mix(vec3(.65, .78, 1.), vec3(1., .82, .62), h.z) * lum * twinkle * smoothstep(size, 0., r);
  }
  // 银河:斜着的一条带子,里面有暗尘埃。
  vec3 axis = normalize(vec3(.42, .8, -.43));
  float lane = exp(-pow(dot(d, axis) * 3.6, 2.));
  float dust = fbm(d * 5. + 3., 6);
  c += lane * smoothstep(.32, .8, dust) * mix(vec3(.05, .06, .11), vec3(.13, .10, .09), fbm(d * 3. + 9., 3)) * .75;
  return c;
}

vec4 cloudAt(vec3 p) {
  vec2 uv = toUv(p);
  uv.x += time * .00045;
  float d = wrapped(cloudMap, uv).r;
  // 凑近了一张图不够细,边上再啃出碎絮。
  float detail = fbm(p * 190. + vec3(time * .02), 4) - .47;
  return vec4(clamp(d + detail * .55 * smoothstep(.04, .4, d) * (1. - d * .6), 0., 1.) * cloudReady);
}

vec3 tone(vec3 x) { return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.); }

/* 高清地表那一块:rgb 是颜色,a 是盖住几成(边上淡掉,接得上整张的)。陆地遮罩在图的下半。 */
vec4 patchAt(vec2 uv, out float land) {
  vec2 q = (uv - patchBox.xy) * patchBox.zw;
  vec2 edge = smoothstep(vec2(0.), vec2(.09), q) * smoothstep(vec2(0.), vec2(.09), 1. - q);
  float a = edge.x * edge.y * patchAmount;
  vec2 dx = dFdx(uv) * patchBox.zw * vec2(1., .5), dy = dFdy(uv) * patchBox.zw * vec2(1., .5);
  // 上下两半挨着,边上收半个像素,免得采到对面去。
  vec2 at = vec2(clamp(q.x, 0., 1.), clamp(q.y, .004, .996) * .5);
  land = textureGrad(patchMap, at + vec2(0., .5), dx, dy).r;
  return vec4(textureGrad(patchMap, at, dx, dy).rgb, a);
}

void main() {
  vec2 q = ndc - shift;
  vec3 rd = normalize(fwd + right * q.x * lens.x + up * q.y * lens.y);
  vec3 ro = eye;
  vec3 col = vec3(0.);
  vec2 air = sphere(ro, rd, TOP);
  vec2 ground = sphere(ro, rd, 1.);
  bool hit = ground.y > 0. && ground.x > 0.;
  vec3 through = vec3(1.);

  if (!hit) {
    col = stars(rd);
    float s = dot(rd, sun);
    col += vec3(1., .93, .82) * (smoothstep(.99955, .9998, s) * 30. + pow(max(s, 0.), 900.) * 1.6 + pow(max(s, 0.), 60.) * .09);
  } else {
    vec3 n = ro + rd * ground.x;
    vec2 uv = toUv(n);
    float mu = dot(n, sun);
    float nearLand;
    vec4 near = patchAt(uv, nearLand);
    vec3 albedo = pow(mix(wrapped(dayMap, uv).rgb, near.rgb, near.a), vec3(2.2));
    vec3 data = wrapped(dataMap, uv).rgb;
    float land = mix(smoothstep(.35, .65, data.r), smoothstep(.3, .7, nearLand), near.a);
    // 当地的卫星照片。边上淡掉,接得上外面那一层;亮度按外面那层压一压,不然是一块补丁。
    vec2 local = vec2(dot(n - spot, glowEast), -dot(n - spot, glowNorth)) / closeHalf * .5 + .5;
    vec2 localEdge = smoothstep(vec2(0.), vec2(.24), local) * smoothstep(vec2(0.), vec2(.24), 1. - local);
    vec2 ldx = dFdx(local), ldy = dFdy(local);
    float close = localEdge.x * localEdge.y * closeAmount * step(0., dot(n, spot));
    if (close > 0.) {
      vec3 photo = pow(textureGrad(closeMap, local, ldx, ldy).rgb, vec3(2.2)) * .62;
      albedo = mix(albedo, photo, close);
      land = mix(land, 1., close);
    }
    // 贴图一个像素五公里,凑近了用噪声补地面的颗粒。
    float grain = fbm(n * 420., 5) - .47;
    albedo *= 1. + grain * .8 * land * focusAmount * (1. - close);
    albedo = mix(albedo * vec3(.3, .4, .55), mix(pow(albedo, vec3(1.22)) * .95, albedo, close), land);

    vec3 beam = sunlight(n * 1.0005);
    // 地形起伏:拿地表亮度当高度,向着太阳的坡亮。
    float relief = 0.;
    {
      vec3 toSun = normalize(sun - n * mu);
      // 步长跟着像素走:离得远时按贴图像素取差,画面上全是麻点。
      float texel = max(.0012, length(fwidth(n)) * 1.4);
      vec2 ahead = toUv(normalize(n + toSun * texel));
      vec2 dx = dFdx(uv), dy = dFdy(uv);
      dx.x -= floor(dx.x + .5);
      dy.x -= floor(dy.x + .5);
      relief = (dot(textureGrad(dayMap, uv, dx, dy).rgb, vec3(.33)) - dot(textureGrad(dayMap, ahead, dx, dy).rgb, vec3(.33))) * land * min(1., .004 / texel);
    }
    float direct = max(mu, 0.) * (1. + clamp(relief * mix(3.2, 1.5, focusAmount) * (1. - close), -.5, .6));
    float shade = cloudAt(normalize(n + (sun - n * mu) * .012)).x;
    vec3 lit = albedo * (beam * direct * 2.1 * (1. - .72 * shade) + vec3(.02, .035, .065) * smoothstep(-.12, .35, mu));

    // 海面:风浪把太阳的倒影揉成一大片。
    vec3 wave = normalize(n + (hash33(floor(n * 5000.)) - .5) * .012 + (vec3(fbm(n * 60. + time * .02, 3), fbm(n * 60. + 7., 3), fbm(n * 60. + 13., 3)) - .44) * .09);
    vec3 hv = normalize(sun - rd);
    float nh = max(dot(wave, hv), 0.);
    float fres = .02 + .98 * pow(1. - max(dot(n, -rd), 0.), 5.);
    lit += (1. - land) * beam * (pow(nh, 260.) * .8 + pow(nh, 50.) * .2) * (1. - shade) * step(0., mu) * (1. + 4. * fres);

    float night = 1. - smoothstep(-.14, .06, mu);
    float lamp = data.g * data.g * 1.3 + data.g * .16;
    // 灯光图一个像素五公里,凑近了是一团雾:换成一盏一盏的灯,撒在照片里开阔的地方(村镇、田边路旁)。
    float sparks = 0.;
    if (close > 0.) {
      for (int k = 0; k < 2; k++) {
        vec2 cell = local * (k == 0 ? 260. : 620.);
        vec2 id = floor(cell);
        vec3 h = hash33(vec3(id, 3. + float(k) * 9.));
        vec2 at = (id + .2 + .6 * h.xy) / (k == 0 ? 260. : 620.);
        float open = smoothstep(.16, .5, dot(textureLod(closeMap, at, 4.).rgb, vec3(.33)));
        // 聚成一片一片的,不是均匀撒。
        float town = smoothstep(.5, .78, vnoise(vec3(at * 15., 5.)));
        float on = step(h.z, (.03 + .36 * town) * open * (.35 + lamp));
        float r = length(cell - id - .2 - .6 * h.xy);
        sparks += on * (exp(-r * r * 55.) * 2.6 + exp(-r * r * 7.) * .16) * (k == 0 ? 1. : .5);
      }
    }
    lit += land * night * mix(lamp * 1.9 * (.85 + .3 * vnoise(n * 900. + time * .6)), sparks * .55, close) * vec3(1., .60, .24) * (1. - .7 * shade);
    // 月光:近处的山谷和林子还看得出轮廓。
    lit += night * close * albedo * vec3(.10, .15, .27);
    lit += night * vec3(.0016, .0026, .005) * (1. + 4. * albedo);
    col = lit;

    // 云在地面上方一点,和地面有视差。
    vec2 shell = sphere(ro, rd, 1.0045);
    if (shell.x > 0.) {
      vec3 c = ro + rd * shell.x;
      float d = cloudAt(c).x;
      vec3 cn = normalize(c);
      float cm = dot(cn, sun);
      vec3 toward = normalize(cn + (sun - cn * cm) * .010);
      float self = clamp((d - cloudAt(toward).x) * 1.6 + .5, 0., 1.);
      vec3 cl = sunlight(cn * 1.006) * smoothstep(-.06, .5, cm) * mix(.62, 1.75, self) + vec3(.035, .055, .09) * smoothstep(-.15, .3, cm) + vec3(.0025, .0035, .006);
      // 选中的赛场上空散开一个口子。
      float open = focusAmount * smoothstep(clearing, clearing * .4, acos(clamp(dot(cn, spot), -1., 1.)));
      col = mix(col, cl, d * .93 * (1. - open));
    }
  }

  if (hit && glowAmount > 0.) {
    // 一束白光打在赛道那一块:圈里亮,沿着赛道最亮,周围压暗一点衬出来。
    vec3 n = ro + rd * ground.x;
    vec2 at = vec2(dot(n, glowEast), dot(n, glowNorth)) / (max(dot(n, spot), .2) * glowSize);
    vec2 g = texture(glowMap, at / ${GLOW_SPAN.toFixed(1)} * .5 + .5).rg * step(0., dot(n, spot));
    float r = length(at);
    col *= mix(1., .58, glowAmount * smoothstep(.9, 3.2, r));
    col += (col * .55 + vec3(.05, .049, .046)) * g.g * glowAmount;
    float lead = length(at - runner);
    col += vec3(1., .985, .95) * (g.r * .5 + exp(-lead * lead * 90.) * .9 + exp(-lead * 9.) * .22) * glowAmount;
  }

  if (air.y > 0.) {
    vec3 haze = scatter(ro, rd, max(air.x, 0.), hit ? ground.x : air.y, through);
    col = col * mix(vec3(1.), through, hit ? .8 : 1.) + haze * (hit ? mix(.34, 1., pow(1. - max(dot(-rd, ro + rd * ground.x), 0.), 5.)) : 1.);
  }

  // 开场:从全黑里亮起来,太阳先勾出一道边。
  col *= dawn;
  col *= 1. - .22 * dot(ndc * .72, ndc * .72);
  col = tone(col * 1.05);
  col = pow(col, vec3(1. / 2.2));
  col += (hash13(vec3(gl_FragCoord.xy, fract(time) * 91.)) - .5) / 200.;

  color = vec4(col, 1.);
}`;

/** 赛道:像画在地面上的一条白线。 */
export const LINE_VERTEX = `#version 300 es
in vec3 position;
in vec3 side;
in vec3 extra;
uniform vec3 eye, right, up, fwd;
uniform vec2 lens, shift;
uniform float width;
out vec3 v;
out float across;
void main() {
  vec3 d = position + side * width - eye;
  float z = dot(d, fwd);
  gl_Position = vec4(dot(d, right) / lens.x + shift.x * z, dot(d, up) / lens.y + shift.y * z, 0., z);
  v = extra;
  across = extra.z;
}`;

export const LINE_FRAGMENT = `#version 300 es
precision highp float;
in vec3 v;
in float across;
out vec4 color;
uniform float reveal, alpha, shade;
void main() {
  float along = v.x;
  if (along > reveal) discard;
  float edge = abs(across);
  if (shade > .5) {
    color = vec4(0., 0., 0., exp(-edge * edge * 4.5) * smoothstep(1., .8, edge) * .55 * alpha);
    return;
  }
  float a = smoothstep(1., .5, edge) * alpha;
  color = vec4(vec3(.95, .955, .95) * a, a);
}`;

/** 赛场标记:一个亮点,外面一圈圈荡开。 */
export const PIN_VERTEX = `#version 300 es
in vec3 position;
in vec2 state;
uniform vec3 eye, right, up, fwd;
uniform vec2 lens, shift;
uniform float size;
out vec2 v;
void main() {
  vec3 d = position - eye;
  float z = dot(d, fwd);
  gl_Position = vec4(dot(d, right) / lens.x + shift.x * z, dot(d, up) / lens.y + shift.y * z, 0., z);
  gl_PointSize = size * (1. + .5 * state.y);
  v = state;
}`;

export const PIN_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v;
out vec4 color;
uniform float time;
void main() {
  vec2 p = gl_PointCoord * 2. - 1.;
  float r = length(p);
  float w = fract(time * .45 + v.x * 13.);
  float ring = smoothstep(.07, 0., abs(r - w * .95)) * (1. - w) * .8;
  float dot_ = smoothstep(.17, .11, r);
  float rim = smoothstep(.035, 0., abs(r - .27)) * (.55 + .45 * v.y);
  float glow = exp(-r * r * 9.) * .45;
  vec3 c = vec3(.92, .94, .96) * (ring + glow) + vec3(1.) * (dot_ + rim);
  color = vec4(c, clamp(dot_ + rim + ring * .5 + glow * .7, 0., 1.)) * v.x * step(r, 1.);
}`;
