import {
  BufferAttribute, BufferGeometry, DataTexture, DoubleSide, LinearFilter, LinearMipmapLinearFilter, type Material, MeshDepthMaterial, MeshStandardMaterial, NoColorSpace,
  RepeatWrapping, RGBADepthPacking, RGFormat, SRGBColorSpace, UnsignedByteType, type Texture, TextureLoader, type WebGLProgramParametersWithUniforms,
} from 'three';
import { NEAR_TREES, PLANTS, SKY } from '../game/tuning';
import { hash01 } from './crowd';
import { capped } from './frugal';
import { PRESS_GLSL, SCENE_MOTION } from './sceneMotion';

/*
 * 实拍的树和草(Poly Haven 的 CC0 扫描模型,`tools/plants/` 拍成图集,来源见 `public/models/trees/SOURCES.md`)。
 *
 * 一棵真树几百万个三角形,全场几千棵,直接画不动。所以先从三个方向把树一层一层地拍成透明照片,
 * 游戏里按原来的深度把这几层立起来:看着有前后遮挡,动起来有视差。镜头转到哪边就换成哪边的那几层,
 * 别的整组不画,比原来那种几十张叶片乱插的树还省。从上往下看(飞进赛场时)换成平躺的两层。
 *
 * 加载失败、或者在 Node 里跑单测时是 null,调用方退回程序化的树和草。
 */

/** 近处的立体树(`nearTrees.ts`)接管到多远。0 是没有,这里的树一直画到跟前。 */
export const NEAR_TREE_REACH = { value: 0 };

const NAMES = ['fir', 'spruce', 'jacaranda', 'ash', 'olive'] as const;
export type TreeName = (typeof NAMES)[number];

/** 第几组(0–2 是三个方向,3 是俯视)、是不是远处用的、画面里的框(左下右上)、深度、图集里的框(左下宽高)。 */
type Card = readonly [number, number, number, number, number, number, number, number, number, number, number];
interface Entry {
  readonly height: number;
  readonly mean: readonly [number, number, number];
  readonly cards: readonly Card[];
}

export interface PhotoTree extends Entry {
  readonly color: Texture;
  readonly mask: Texture;
  readonly normal: Texture;
}
export interface PhotoGrass {
  readonly color: Texture;
  readonly mask: Texture;
}

let trees: ReadonlyMap<TreeName, PhotoTree> | null = null;
let grass: PhotoGrass | null = null;

export const photoTrees = (): ReadonlyMap<TreeName, PhotoTree> | null => trees;
export const photoGrass = (): PhotoGrass | null => grass;

export async function loadPhotoPlants(baseUrl: string): Promise<void> {
  if (typeof document === 'undefined' || trees !== null) return;
  const root = `${baseUrl}models/trees/`;
  const loader = new TextureLoader();
  const image = async (name: string, srgb: boolean): Promise<Texture> => {
    const t = capped(await loader.loadAsync(`${root}${name}.webp`));
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.anisotropy = 4;
    return t;
  };
  try {
    const response = await fetch(`${root}trees.json`);
    if (!response.ok) throw new Error(String(response.status));
    const table = (await response.json()) as Record<TreeName, Entry>;
    const [turf, ...all] = await Promise.all([
      Promise.all([image('grass-color', true), image('grass-mask', false)]),
      ...NAMES.map((name) => Promise.all([image(`${name}-color`, true), image(`${name}-mask`, false), image(`${name}-normal`, false)])),
    ]);
    trees = new Map(NAMES.map((name, i) => {
      const [color, mask, normal] = all[i] as [Texture, Texture, Texture];
      return [name, { ...table[name], color, mask, normal }];
    }));
    grass = { color: turf[0], mask: turf[1] };
  } catch (error) {
    console.warn('实拍的树没加载到,用程序化的:', error);
  }
}

const LEAF_TILE = 256;

/**
 * 叶子的细节:R 是这一点有没有叶子(平均约 0.5,越远 mip 越平,自然退回整块),G 是哪片叶子的明暗。
 *
 * 图集里一棵 16 米的树只有九百来像素高,一簇针叶糊成一块实心的片,近看是剪纸。这张图按
 * 一米多一格重复铺,把边缘和中间重新切成一根根、一片片。左右上下都接得上。
 */
export function leafDetailPixels(needles: boolean): Uint8Array {
  const data = new Uint8Array(LEAF_TILE * LEAF_TILE * 2);
  for (let i = 0; i < LEAF_TILE * LEAF_TILE; i++) data[i * 2 + 1] = 70;
  const kind = needles ? 1 : 2;
  const count = needles ? 1900 : 620;
  for (let k = 0; k < count; k++) {
    const cx = hash01(k, kind, 1) * LEAF_TILE;
    const cy = hash01(k, kind, 2) * LEAF_TILE;
    // 针叶大多往外、往下垂;阔叶朝哪边都有。
    const lean = needles ? (hash01(k, kind, 3) < 0.5 ? 0 : Math.PI) + (hash01(k, kind, 4) - 0.35) * 1.5 : hash01(k, kind, 3) * Math.PI;
    const long = needles ? 9 + 9 * hash01(k, kind, 5) : 7 + 5 * hash01(k, kind, 5);
    const wide = needles ? 0.9 + 0.7 * hash01(k, kind, 6) : 3.2 + 2 * hash01(k, kind, 6);
    // 后画的在上面、更亮:外层的叶子照得到光,缝里露出来的是暗的。
    const tone = 90 + (120 * k) / count + 45 * hash01(k, kind, 7);
    const [c, s] = [Math.cos(lean), Math.sin(lean)];
    const reach = Math.ceil(long);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const along = (dx * c + dy * s) / long;
        const across = (dy * c - dx * s) / (wide * (1 - 0.6 * along * along));
        const inside = 1 - along * along - across * across;
        if (inside <= 0) continue;
        const x = (Math.floor(cx) + dx + LEAF_TILE * 2) % LEAF_TILE;
        const y = (Math.floor(cy) + dy + LEAF_TILE * 2) % LEAF_TILE;
        const o = (y * LEAF_TILE + x) * 2;
        const cover = Math.min(255, 110 + 190 * inside);
        if (cover < (data[o] ?? 0) - 60) continue;
        data[o] = Math.max(cover, data[o] ?? 0);
        data[o + 1] = tone;
      }
    }
  }
  return data;
}

const details = new Map<boolean, DataTexture>();
function leafDetail(needles: boolean): DataTexture {
  const made = details.get(needles);
  if (made !== undefined) return made;
  const t = new DataTexture(leafDetailPixels(needles), LEAF_TILE, LEAF_TILE, RGFormat, UnsignedByteType);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = 4;
  t.needsUpdate = true;
  details.set(needles, t);
  return t;
}

/** 每张卡片四个角。`card`:朝外的方向(x、z)、第几组;框和深度直接写进位置里。 */
export function cardGeometry(cards: readonly Card[], far: boolean): BufferGeometry {
  const chosen = cards.filter((c) => c[1] === (far ? 1 : 0));
  const position = new Float32Array(chosen.length * 12);
  const normal = new Float32Array(chosen.length * 12);
  const uv = new Float32Array(chosen.length * 8);
  const group = new Float32Array(chosen.length * 4);
  const index: number[] = [];
  chosen.forEach(([g, , x0, y0, x1, y1, depth, u, v, w, h], i) => {
    const a = (g * Math.PI) / 3;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    for (let k = 0; k < 4; k++) {
      const right = k === 1 || k === 2;
      const top = k > 1;
      const [px, py] = [right ? x1 : x0, top ? y1 : y0];
      // 和 `tools/plants/tree.py` 的 `around()` 是同一组轴;俯视那组画面的上方是 -z。
      position.set(g === 3 ? [px, depth, -py] : [px * c + depth * s, py, -px * s + depth * c], (i * 4 + k) * 3);
      normal.set(g === 3 ? [0, 1, 0] : [s, 0, c], (i * 4 + k) * 3);
      uv.set([u + (right ? w : 0), v + (top ? h : 0)], (i * 4 + k) * 2);
      group[i * 4 + k] = g;
    }
    index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setAttribute('cardGroup', new BufferAttribute(group, 1));
  geometry.setIndex(index);
  return geometry;
}

/** 看的是哪边:对着镜头的那一组留下,别的缩成一个点。换组时两组一起淡,不会「啪」地跳一下。 */
const PICK = /* glsl */ `
  attribute float cardGroup;
  uniform float plantTime;
  uniform float nearReach;
  varying float cardShare;
  varying float nearTake;
  varying vec3 cardRight;
  varying vec3 cardUp;
  varying vec3 cardOut;
  varying float shadowFine;
  float facing( float g, vec2 d ) { float a = g * 1.0471976; return abs( dot( vec2( sin( a ), cos( a ) ), d ) ); }
`;
const PLACE = /* glsl */ `
  {
    mat3 turn = mat3( instanceMatrix );
    shadowFine = projectionMatrix[ 0 ][ 0 ] > ${(1.5 / SKY.shadowExtent).toFixed(5)} ? 1.0 : 0.0;
    vec3 middle = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
    // 影子是从太阳那边「看」过去的。
    vec3 toEye = isOrthographic ? vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] ) : normalize( cameraPosition - middle - vec3( 0.0, turn[ 1 ].y * 5.0, 0.0 ) );
    vec3 own = transpose( turn ) * toEye;
    vec2 flat2 = normalize( own.xz + vec2( 1e-5, 0.0 ) );
    float above = smoothstep( 0.62, 0.82, abs( toEye.y ) );
    if ( cardGroup > 2.5 ) cardShare = above;
    else {
      float mine = facing( cardGroup, flat2 );
      float best = max( facing( mod( cardGroup + 1.0, 3.0 ), flat2 ), facing( mod( cardGroup + 2.0, 3.0 ), flat2 ) );
      cardShare = smoothstep( -0.03, 0.03, mine - best ) * ( 1.0 - smoothstep( 0.8, 0.95, abs( toEye.y ) ) );
    }
    #ifdef USE_MAP
      // 影子不跟着退场:近处的影子也由这一种投。
      nearTake = nearReach > 0.0 ? 1.0 - smoothstep( nearReach - ${NEAR_TREES.blend.toFixed(1)}, nearReach, distance( cameraPosition.xz, middle.xz ) ) : 0.0;
    #else
      nearTake = 0.0;
    #endif
    if ( cardShare <= 0.0 || nearTake >= 1.0 ) transformed = vec3( 0.0 );
    vec3 n = normal;
    vec3 r = cardGroup > 2.5 ? vec3( 1.0, 0.0, 0.0 ) : vec3( n.z, 0.0, -n.x );
    vec3 u = cardGroup > 2.5 ? vec3( 0.0, 0.0, -1.0 ) : vec3( 0.0, 1.0, 0.0 );
    cardRight = normalize( ( viewMatrix * vec4( turn * r, 0.0 ) ).xyz );
    cardUp = normalize( ( viewMatrix * vec4( turn * u, 0.0 ) ).xyz );
    cardOut = normalize( ( viewMatrix * vec4( turn * n, 0.0 ) ).xyz );
    // 风:越高晃得越多,每棵的节奏错开。
    float beat = plantTime * 0.9 + middle.x * 0.13 + middle.z * 0.17;
    transformed.xz += transformed.y * transformed.y * ${PLANTS.sway.toFixed(5)} * vec2( sin( beat ) + 0.4 * sin( beat * 2.7 ), cos( beat * 0.8 ) );
  }
`;

/** 裁掉没有叶子的地方。远了以后每个像素里的叶子变稀,补一点,不然树会越远越秃。 */
const cut = (extra: string, boost: number): string => /* glsl */ `
  {
    vec2 size = vec2( textureSize( alphaMap, 0 ) );
    vec2 dx = dFdx( vAlphaMapUv * size ), dy = dFdy( vAlphaMapUv * size );
    float level = max( 0.0, 0.5 * log2( max( max( dot( dx, dx ), dot( dy, dy ) ), 1e-6 ) ) );
    float leafy = texture2D( alphaMap, vAlphaMapUv ).g * ( 1.0 + level * ${boost.toFixed(2)} );
    if ( leafy < 0.5 ) discard;
    ${extra}
  }
`;
const GRASS_CUT = cut('', 0.35);
/** 每帧换一批网点,时域抗锯齿叠起来就是平滑的淡入淡出。 */
const CUT = cut(`
    float edge = 1.0;
    #ifndef USE_MAP
    // 粗的那几块阴影一格几厘米到几十厘米,一片片叶子画不出来。
    if ( shadowFine > 0.5 ) {
    #else
    {
    #endif
    vec2 leaf = texture2D( leafMap, vAlphaMapUv * leafScale ).rg;
    #ifdef USE_MAP
      // 树干、树枝不切。
      float woody = smoothstep( 1.0, 1.12, diffuseColor.r / max( diffuseColor.g, 1e-3 ) );
      // 树冠里头照不到天光,只有外沿的枝梢是亮的。
      float deep = texture2D( alphaMap, vAlphaMapUv, 4.5 ).g;
      diffuseColor.rgb *= mix( mix( 0.1, 1.75, leaf.g ) * mix( 1.15, 0.55, smoothstep( 0.35, 0.95, deep ) ), 1.0, woody );
    #else
      float woody = 0.0;
    #endif
    float soft = texture2D( alphaMap, vAlphaMapUv, 1.0 ).g * ( 1.0 + level * 0.1 );
    float ragged = min( soft + ( leaf.r - 0.62 ) * 0.9, leaf.r + 0.16 );
    edge = mix( ragged, 1.0, woody );
    }
    float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy + 5.588238 * mod( floor( plantTime * 60.0 + 0.5 ), 32.0 ), vec2( 0.06711056, 0.00583715 ) ) ) );
    // 一进一出的两份要留下不同的网点,不然重叠那一段两边留的是同一批像素,树是半透明的。
    if ( cardShare < 0.5 ? grain <= 1.0 - cardShare : grain > cardShare ) discard;
    if ( grain <= nearTake ) discard;
    #ifdef USE_MAP
    // 离远了,一个像素里既有叶子也有天:按占了几成打网点,轮廓才是毛的,一刀切下来像剪纸。
    edge = clamp( ( edge - 0.5 ) * mix( 12.0, 2.2, clamp( level * 0.6, 0.0, 1.0 ) ) + 0.5, 0.0, 1.0 );
    if ( edge <= fract( grain * 7.0 + 0.37 ) ) discard;
    #else
    if ( edge < 0.5 ) discard;
    #endif`, 0.1);
const FRAGMENT = /* glsl */ `
  uniform float plantTime;
  uniform sampler2D leafMap;
  uniform float leafScale;
  varying float cardShare;
  varying float nearTake;
  varying vec3 cardRight;
  varying vec3 cardUp;
  varying vec3 cardOut;
  varying float shadowFine;
`;

function placed(shader: WebGLProgramParametersWithUniforms, detail: Texture, scale: number): void {
  shader.uniforms['nearReach'] = NEAR_TREE_REACH;
  shader.uniforms['leafMap'] = { value: detail };
  shader.uniforms['leafScale'] = { value: scale };
  shader.uniforms['plantTime'] = SCENE_MOTION.time;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${PICK}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PLACE}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FRAGMENT}`)
    .replace('#include <alphamap_fragment>', CUT);
}

/** `tint` 乘在照片颜色上:各地的树绿得不一样。 */
export function treeMaterials(tree: PhotoTree, needles: boolean): { look: Material; shadow: Material } {
  const detail = leafDetail(needles);
  const [, , x0 = 0, , x1 = 1, , , , , w = 1] = tree.cards.find((c) => c[1] === 0) ?? [];
  const scale = (x1 - x0) / w / PLANTS.leafTile;
  const look = new MeshStandardMaterial({ map: tree.color, alphaMap: tree.mask, normalMap: tree.normal, side: DoubleSide, roughness: 0.9, metalness: 0 });
  look.onBeforeCompile = (shader): void => {
    placed(shader, detail, scale);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <normal_fragment_maps>',
        `{
          vec3 n = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          // 从背面看,同一张照片当成那一侧的叶子用,朝里的法线翻出来。
          normal = normalize( cardRight * n.x + cardUp * n.y + cardOut * n.z * ( dot( cardOut, vViewPosition ) < 0.0 ? - 1.0 : 1.0 ) );
        }`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        // 叶片贴着掠射角时菲涅耳反射会把整片叶子刷白;成团的叶子互相遮挡,没有那种镜面。
        `#include <lights_physical_fragment>
        material.specularColor *= 0.35;
        material.specularColorBlended *= 0.35;
        material.specularF90 = 0.1;`,
      )
      .replace(
        '#include <lights_fragment_end>',
        // 叶子透光:逆光时太阳从另一面透过来,颜色偏黄绿。
        `#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
        {
          float through = max( dot( - normal, directionalLights[ 0 ].direction ), 0.0 );
          float glow = pow( max( dot( - normalize( vViewPosition ), directionalLights[ 0 ].direction ), 0.0 ), 4.0 );
          // 里层的叶子被外层挡着,只有晒得到的那些是亮的;全都亮的话整棵树像一片发光的纸板。
          vec3 lit = directLight.color * 0.85 + directionalLights[ 0 ].color * 0.1;
          reflectedLight.directDiffuse += lit * material.diffuseColor * vec3( 1.15, 1.05, 0.55 ) * ( through * ${PLANTS.through.toFixed(3)} + glow * ${PLANTS.glow.toFixed(3)} );
        }
        #endif
        reflectedLight.indirectDiffuse *= ${PLANTS.fill.toFixed(2)};`,
      );
  };
  const shadow = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, alphaMap: tree.mask, side: DoubleSide });
  shadow.onBeforeCompile = (shader): void => placed(shader, detail, scale);
  return { look, shadow };
}

/** 图集里每丛草的平均反照率(线性)。除掉它,颜色才跟着各地的色板走。 */
const GRASS_MEAN: readonly (readonly [number, number, number])[] = [
  [0.078, 0.093, 0.032], [0.092, 0.107, 0.038], [0.094, 0.103, 0.044], [0.043, 0.054, 0.012],
  [0.045, 0.051, 0.012], [0.068, 0.073, 0.028], [0.198, 0.185, 0.089], [0.222, 0.2, 0.102],
];

/** 第 `tile` 丛草要乘上多少才是 `color` 那种草。留一部分照片自己的颜色,几种草之间才有差别。 */
export function grassTint(tile: number, color: readonly [number, number, number], bright: number): [number, number, number] {
  const mean = GRASS_MEAN[tile] ?? [0.1, 0.1, 0.1];
  const grey = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
  // 枯草是灰黄的。色板上的黄是整片地的颜色,直接拿来染草就成了柠檬黄。
  const straw = color[0] > color[1];
  const dull = straw ? PLANTS.strawGrey : 0;
  return [0, 1, 2].map((c) => bright * (straw ? PLANTS.strawDim : 1) * Math.pow((((color[c] ?? 0) * (1 - dull) + grey * dull) * PLANTS.grassBright) / (mean[c] ?? 1), 0.8)) as [number, number, number];
}

/** 实拍草丛:图集四列两行,`grassTile` 说是第几格。`fade`:离镜头多远缩没,0 是不缩。 */
export function photoGrassMaterial(photo: PhotoGrass, fade: number): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ map: photo.color, alphaMap: photo.mask, side: DoubleSide, roughness: 0.9, metalness: 0 });
  if (fade > 0) material.defines = { ...material.defines, GRASS_FADE: fade.toFixed(1) };
  material.onBeforeCompile = (shader): void => {
    shader.uniforms['plantTime'] = SCENE_MOTION.time;
    shader.uniforms['plantPress'] = SCENE_MOTION.press;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float grassTile;\nuniform float plantTime;\nuniform vec4 plantPress;')
      .replace('#include <project_vertex>', `#include <project_vertex>\n${PRESS_GLSL}`)
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        vMapUv = ( uv + vec2( mod( grassTile, 4.0 ), grassTile < 3.5 ? 1.0 : 0.0 ) ) * vec2( 0.25, 0.5 );
        vAlphaMapUv = vMapUv;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.xz += transformed.y * ${PLANTS.grassSway.toFixed(3)} * vec2( sin( plantTime * 2.1 + instanceMatrix[ 3 ].x * 0.5 ), cos( plantTime * 1.7 + instanceMatrix[ 3 ].z * 0.5 ) );
        #ifdef GRASS_FADE
          transformed *= 1.0 - smoothstep( GRASS_FADE * 0.7, GRASS_FADE, distance( instanceMatrix[ 3 ].xz, cameraPosition.xz ) );
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <alphamap_fragment>', GRASS_CUT)
      // 卡片法线朝上,背面翻过去就成了朝下,一半草会发黑。
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal *= faceDirection;\nnonPerturbedNormal = normal;')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // 法线都朝上,太阳一低就成了一整面擦边反光,逆光的草地白得像雪。真草朝哪边的叶子都有,没有这一层。
        reflectedLight.directSpecular *= ${PLANTS.grassGloss.toFixed(3)};
        reflectedLight.indirectSpecular *= ${PLANTS.grassGloss.toFixed(3)};
        // 法线朝上是为了不闪,可草叶是立着的:太阳再高,一丛草也接不到平地那么多光。
        reflectedLight.directDiffuse *= ${PLANTS.grassUpright.toFixed(3)} / max( sunHaze.y, ${PLANTS.grassUpright.toFixed(3)} );
        // 逆光的草是透亮的黄绿色。
        float through = max( dot( - normalize( vViewPosition ) * mat3( viewMatrix ), sunHaze.xyz ), 0.0 );
        reflectedLight.directDiffuse *= 1.0 + sunHaze.w * through * through * vec3( ${PLANTS.grassThrough.map((v) => v.toFixed(3)).join(', ')} );`,
      );
  };
  return material;
}
