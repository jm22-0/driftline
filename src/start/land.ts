/*
 * 从空中看的地面:卫星照片加补出来的细节。地球和真赛道周围那一片用的是同一段,两边才接得上。
 *
 * 照片一个像素二十米(公有领域里没有更细的),镜头落到七八公里高时已经放大两三倍,糊成一片。
 * 所以按照片的颜色认出这里是林子、田、镇子还是荒地,各补各的细节:树冠一团一团,田一块一块,
 * 镇子里一排排屋顶,荒地上是冲沟。小于一个画面像素的淡掉,离得远时和原来的照片一样。
 */

/** 地球半径(米)。 */
export const EARTH_RADIUS = 6_371_000;

/** 照片正中往东、往北多少米 → 地面颜色。`map` 是照片,`half` 是它盖住的半边长(米)。 */
export const LAND_GLSL = /* glsl */ `
float landHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float landNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(landHash(i), landHash(i + vec2(1., 0.)), f.x), mix(landHash(i + vec2(0., 1.)), landHash(i + vec2(1., 1.)), f.x), f.y);
}
/* 三次样条取样:放大之后双线性会露出一格一格的菱形。 */
vec3 landPhoto(sampler2D map, vec2 uv, vec2 dx, vec2 dy) {
  vec2 size = vec2(textureSize(map, 0));
  if (max(length(dx * size), length(dy * size)) > .9) return textureGrad(map, uv, dx, dy).rgb;
  vec2 at = uv * size - .5, i = floor(at), f = at - i;
  vec2 w0 = (1. - f) * (1. - f) * (1. - f) / 6., w1 = (4. - 6. * f * f + 3. * f * f * f) / 6.;
  vec2 w3 = f * f * f / 6., w2 = 1. - w0 - w1 - w3;
  vec2 a = w0 + w1, b = w2 + w3;
  vec2 p = (i - .5 + w1 / a) / size, q = (i + 1.5 + w3 / b) / size;
  vec3 soft = a.y * (a.x * textureLod(map, vec2(p.x, p.y), 0.).rgb + b.x * textureLod(map, vec2(q.x, p.y), 0.).rgb)
    + b.y * (a.x * textureLod(map, vec2(p.x, q.y), 0.).rgb + b.x * textureLod(map, vec2(q.x, q.y), 0.).rgb);
  // 样条会抹掉一层,补一点锐度回来。
  return clamp(soft * 1.6 - textureLod(map, uv, 1.6).rgb * .6, 0., 1.);
}
/* 大小为 size 米的东西,一个画面像素 px 米时还看得见几成。 */
float landSeen(float size, float px) { return clamp(1.6 - 3.2 * px / size, 0., 1.); }

vec3 landColor(sampler2D map, vec2 p, float halfSize, vec2 pdx, vec2 pdy) {
  vec2 flip = vec2(.5, -.5) / halfSize;
  vec2 uv = p * flip + .5;
  vec3 t = landPhoto(map, uv, pdx * flip, pdy * flip);
  float px = max(length(pdx), length(pdy));
  vec3 c = pow(t, vec3(2.2)) * .62;
  if (px > 40.) return c;
  float lum = dot(t, vec3(.3, .6, .1));
  float hi = max(t.r, max(t.g, t.b)), lo = min(t.r, min(t.g, t.b));
  float sat = (hi - lo) / max(hi, .05);
  float forest = smoothstep(.36, .22, lum) * smoothstep(-.03, .02, t.g - t.r);
  float town = smoothstep(.56, .72, lum) * smoothstep(.22, .1, sat);
  float farm = (1. - forest) * (1. - town) * smoothstep(-.06, .03, t.g - t.r);
  float bare = (1. - forest) * (1. - town) * (1. - farm);

  // 树冠:大团小团叠着,背光的一侧暗。
  float clumps = 0.;
  clumps += (landNoise(p / 34.) - .5) * landSeen(68., px);
  clumps += (landNoise(p / 13. + 7.) - .5) * .9 * landSeen(26., px);
  float lit = (landNoise(p / 13. + vec2(7.35, 6.7)) - landNoise(p / 13. + 7.)) * landSeen(26., px);
  float tone = 1. + forest * (clumps * .9 + lit * .9);

  // 田块:每片地各有各的朝向,块与块之间一道田埂或树篱。
  vec2 region = floor(p / 900. + (landNoise(p / 420.) - .5) * .5);
  float turn = landHash(region + 3.) * 3.14;
  mat2 spin = mat2(cos(turn), -sin(turn), sin(turn), cos(turn));
  vec2 plot = spin * p / vec2(210., 74.);
  plot.x += landHash(vec2(floor(plot.y), 5.)) * 1.7;
  vec2 id = floor(plot), in_ = fract(plot);
  float edge = min(min(in_.x, 1. - in_.x) * 210., min(in_.y, 1. - in_.y) * 74.);
  float kind = landHash(id + 11.);
  float furrow = sin((spin * p).y * 1.1) * landSeen(11., px) * .06;
  tone += farm * ((kind - .5) * .34 * landSeen(150., px) + furrow + (landNoise(p / 22.) - .5) * .14 * landSeen(44., px));
  tone *= 1. - farm * .26 * smoothstep(5. + px, 1., edge) * landSeen(30., px) * step(.35, landHash(id + 2.));

  // 荒地:顺着坡的冲沟和碎石。
  // 只把坐标推歪一点,不能按地方转:离原点几公里,转一点点就拧成一圈圈年轮。
  vec2 fall = mat2(.8, -.6, .6, .8) * p + 90. * vec2(landNoise(p / 260.), landNoise(p / 260. + 8.));
  float gully = landNoise(fall / vec2(21., 130.)) * .6 + landNoise(fall / vec2(9., 60.) + 5.) * .4;
  tone += bare * ((gully - .5) * .42 * landSeen(42., px) + (landNoise(p / 9.) - .5) * .3 * landSeen(18., px) + (landNoise(p / 31. + 3.) - .5) * .22 * landSeen(62., px));
  // 再近,照片只剩一团一团的颜色,还带着大气的蓝:换成林地、田地本来的颜色,深浅仍跟着照片。
  float ownColor = smoothstep(7., 1.6, px) * .85;
  if (ownColor > 0.) {
    vec3 crop = kind < .55 ? mix(vec3(.075, .115, .03), vec3(.11, .15, .045), kind * 1.8) : mix(vec3(.2, .17, .075), vec3(.13, .1, .06), (kind - .55) * 2.2);
    vec3 own = vec3(.032, .05, .018) * forest + crop * farm;
    float level = dot(c, vec3(.3, .6, .1));
    float usual = .03 * forest + .1 * farm;
    c = mix(c, own * mix(1., clamp(level / max(usual, .01), .5, 1.6), .5), ownColor * smoothstep(.3, .8, forest + farm));
  }
  c *= max(tone, .2);

  // 镇子:街区里一栋一栋的屋顶,中间是路和院子里的树。
  float roofs = town * landSeen(46., px);
  if (roofs > 0.) {
    vec2 lot = spin * p / vec2(31., 24.);
    vec2 house = floor(lot), at = fract(lot);
    float pick = landHash(house + 21.);
    // 每栋各偏一点、歪一点,不然是一片地砖。
    vec2 shove = (vec2(landHash(house + 61.), landHash(house + 71.)) - .5) * .34;
    float skew = (landHash(house + 81.) - .5) * .7;
    vec2 wide = .16 + .13 * vec2(landHash(house + 31.), landHash(house + 41.));
    vec2 off = at - .5 - shove;
    vec2 away = abs(off + vec2(-off.y, off.x) * skew) - wide;
    float soft = px / 26. + .03;
    float roof = smoothstep(soft, -soft, max(away.x, away.y)) * step(.38, pick);
    vec3 tile = mix(vec3(.19, .1, .07), mix(vec3(.11, .11, .115), vec3(.34, .33, .31), landHash(house + 51.)), step(.6, pick));
    vec3 yard = mix(vec3(.05, .075, .03), vec3(.13, .13, .125), smoothstep(.35, .6, landNoise(p / 17.)));
    vec3 street = vec3(.16, .158, .15);
    vec2 block = abs(fract(spin * p / vec2(155., 96.)) - .5);
    float road = max(smoothstep(.5 - (4. + px) / 155., .5 - 2. / 155., block.x), smoothstep(.5 - (4. + px) / 96., .5 - 2. / 96., block.y));
    vec3 built = mix(mix(yard, tile, roof), street, road);
    c = mix(c, built * (dot(c, vec3(.33)) / .2) * .85, roofs * .6);
  }
  return c;
}

/* 夜里:一盏一盏的灯,聚在照片里开阔的地方(村镇、田边路旁)。map 是照片。 */
float landLamps(sampler2D map, vec2 p, float halfSize, float busy) {
  float sum = 0.;
  for (int k = 0; k < 2; k++) {
    float pitch = k == 0 ? 230. : 97.;
    vec2 cell = p / pitch, id = floor(cell);
    vec2 h = vec2(landHash(id + float(k) * 9.), landHash(id + 63. + float(k) * 9.));
    vec2 at = (id + .2 + .6 * h) * pitch * vec2(.5, -.5) / halfSize + .5;
    float open = smoothstep(.16, .5, dot(textureLod(map, at, 4.).rgb, vec3(.33)));
    float town = smoothstep(.5, .78, landNoise((id + .5) * pitch / 4000.));
    float on = step(landHash(id + 17.), (.03 + .36 * town) * open * (.35 + busy));
    float r = length(cell - id - .2 - .6 * h);
    sum += on * (exp(-r * r * 55.) * 2.6 + exp(-r * r * 7.) * .16) * (k == 0 ? 1. : .5);
  }
  return sum;
}`;
