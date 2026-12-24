import {
  BufferAttribute, BufferGeometry, DoubleSide, LinearMipmapLinearFilter, type Material, MeshDepthMaterial, MeshStandardMaterial, NoColorSpace,
  RGBADepthPacking, SRGBColorSpace, type Texture, TextureLoader, type WebGLProgramParametersWithUniforms,
} from 'three';
import { PLANTS } from '../game/tuning';
import { SCENE_MOTION } from './sceneMotion';

/*
 * 实拍的树和草(Poly Haven 的 CC0 扫描模型,`tools/plants/` 拍成图集,来源见 `public/models/trees/SOURCES.md`)。
 *
 * 一棵真树几百万个三角形,全场几千棵,直接画不动。所以先从三个方向把树一层一层地拍成透明照片,
 * 游戏里按原来的深度把这几层立起来:看着有前后遮挡,动起来有视差。镜头转到哪边就换成哪边的那几层,
 * 别的整组不画,比原来那种几十张叶片乱插的树还省。从上往下看(飞进赛场时)换成平躺的两层。
 *
 * 加载失败、或者在 Node 里跑单测时是 null,调用方退回程序化的树和草。
 */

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
    const t = await loader.loadAsync(`${root}${name}.webp`);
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
  varying float cardShare;
  varying vec3 cardRight;
  varying vec3 cardUp;
  varying vec3 cardOut;
  float facing( float g, vec2 d ) { float a = g * 1.0471976; return abs( dot( vec2( sin( a ), cos( a ) ), d ) ); }
`;
const PLACE = /* glsl */ `
  {
    mat3 turn = mat3( instanceMatrix );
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
    if ( cardShare <= 0.0 ) transformed = vec3( 0.0 );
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
    float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy + 5.588238 * mod( floor( plantTime * 60.0 + 0.5 ), 32.0 ), vec2( 0.06711056, 0.00583715 ) ) ) );
    if ( cardShare < grain ) discard;`, 0.1);
const FRAGMENT = /* glsl */ `
  uniform float plantTime;
  varying float cardShare;
  varying vec3 cardRight;
  varying vec3 cardUp;
  varying vec3 cardOut;
`;

function placed(shader: WebGLProgramParametersWithUniforms): void {
  shader.uniforms['plantTime'] = SCENE_MOTION.time;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${PICK}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PLACE}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FRAGMENT}`)
    .replace('#include <alphamap_fragment>', CUT);
}

/** `tint` 乘在照片颜色上:各地的树绿得不一样。 */
export function treeMaterials(tree: PhotoTree): { look: Material; shadow: Material } {
  const look = new MeshStandardMaterial({ map: tree.color, alphaMap: tree.mask, normalMap: tree.normal, side: DoubleSide, roughness: 0.9, metalness: 0 });
  look.onBeforeCompile = (shader): void => {
    placed(shader);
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
          reflectedLight.directDiffuse += directionalLights[ 0 ].color * material.diffuseColor * vec3( 1.15, 1.05, 0.55 ) * ( through * ${PLANTS.through.toFixed(3)} + glow * ${PLANTS.glow.toFixed(3)} );
        }
        #endif
        reflectedLight.indirectDiffuse *= ${PLANTS.fill.toFixed(2)};`,
      );
  };
  const shadow = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, alphaMap: tree.mask, side: DoubleSide });
  shadow.onBeforeCompile = placed;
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
  return [0, 1, 2].map((c) => bright * Math.pow(((color[c] ?? 0) * PLANTS.grassBright) / (mean[c] ?? 1), 0.8)) as [number, number, number];
}

/** 实拍草丛:图集四列两行,`grassTile` 说是第几格。`fade`:离镜头多远缩没,0 是不缩。 */
export function photoGrassMaterial(photo: PhotoGrass, fade: number): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ map: photo.color, alphaMap: photo.mask, side: DoubleSide, roughness: 0.9, metalness: 0 });
  if (fade > 0) material.defines = { ...material.defines, GRASS_FADE: fade.toFixed(1) };
  material.onBeforeCompile = (shader): void => {
    shader.uniforms['plantTime'] = SCENE_MOTION.time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float grassTile;\nuniform float plantTime;')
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
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal *= faceDirection;\nnonPerturbedNormal = normal;');
  };
  return material;
}
