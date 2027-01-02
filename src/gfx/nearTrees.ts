import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, InstancedMesh, LinearMipmapLinearFilter, type Material, Matrix4, Mesh, MeshStandardMaterial, NoColorSpace,
  type Object3D, RepeatWrapping, SRGBColorSpace, type Texture, TextureLoader, Vector3,
} from 'three';
import { NEAR_TREES, PLANTS } from '../game/tuning';
import { vanish } from './detail';
import { capped } from './frugal';
import { NEAR_TREE_REACH, photoTrees, type TreeName } from './photoPlants';
import { SCENE_MOTION } from './sceneMotion';

/*
 * 离得近的树:一根根立体的枝条。
 *
 * `photoPlants.ts` 那种整棵树拍成几层的做法,远看是对的,开到跟前就是几张剪纸。这里把同一棵扫描的树
 * 拆成一两百根枝条(`tools/plants/branches.py`),每根两张卡片,按原来的位置和朝向装回去,树干和粗枝是真的网格。
 * 和远处那种是同一棵树、同样大小,在 `NEAR_TREES.reach` 那里用网点互相淡入淡出。
 *
 * 只给真显卡用。影子还是远处那种投:多画一遍枝条看不出差别。没加载上就一直用几层的那种。
 */

/** 第几种枝条、中心、长轴、宽轴(单位向量)、三个方向从哪到哪(米)、照到多少天光。 */
type Twig = readonly number[];
export interface TreeKit {
  readonly mean: readonly [number, number, number];
  /** 图集里的框(左、下、宽、高):每种枝条俯着一张、侧着一张。 */
  readonly cells: readonly (readonly number[])[];
  readonly twigs: readonly Twig[];
}

/** 把枝条装回树上。`top`:树多高,算「从树冠中间往外」的朝向用。 */
export function twigGeometry(kit: TreeKit, top: number): BufferGeometry {
  const quads = kit.twigs.length * 2;
  const position = new Float32Array(quads * 12);
  const normal = new Float32Array(quads * 12);
  const right = new Float32Array(quads * 12);
  const up = new Float32Array(quads * 12);
  const color = new Float32Array(quads * 12);
  const uv = new Float32Array(quads * 8);
  const index: number[] = [];
  const n = new Vector3();
  let q = 0;
  for (const t of kit.twigs) {
    const at = (i: number): number => t[i] ?? 0;
    const m = new Vector3(at(1), at(2), at(3));
    const e1 = new Vector3(at(4), at(5), at(6));
    const e2 = new Vector3(at(7), at(8), at(9));
    const e3 = new Vector3().crossVectors(e1, e2);
    const light = 0.3 + 0.7 * at(16) ** 0.8;
    for (let side = 0; side < 2; side++) {
      const [u0 = 0, v0 = 0, w = 0, h = 0] = kit.cells[at(0) * 2 + side] ?? [];
      const across = side === 0 ? e2 : e3;
      const [lo, hi] = side === 0 ? [at(11), at(14)] : [at(12), at(15)];
      for (let k = 0; k < 4; k++) {
        const far = k === 1 || k === 2;
        const high = k > 1;
        const o = (q * 4 + k) * 3;
        n.copy(m).addScaledVector(e1, far ? at(13) : at(10)).addScaledVector(across, high ? hi : lo).toArray(position, o);
        // 整团树冠像一个毛茸茸的球那样受光。
        n.y = (n.y - top * 0.5) * 0.45 + top * 0.06;
        n.normalize().toArray(normal, o);
        e1.toArray(right, o);
        across.toArray(up, o);
        color.fill(light, o, o + 3);
        uv.set([u0 + (far ? w : 0), v0 + (high ? h : 0)], (q * 4 + k) * 2);
      }
      index.push(q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3);
      q++;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setAttribute('twigRight', new BufferAttribute(right, 3));
  geometry.setAttribute('twigUp', new BufferAttribute(up, 3));
  geometry.setAttribute('color', new BufferAttribute(color, 3));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}

const f = (v: number): string => v.toFixed(4);
/** 太远的整棵缩成一个点;风和远处那种一样吹,换的时候才对得上。 */
const PLACE = /* glsl */ `
  {
    vec3 middle = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
    twigShare = 1.0 - smoothstep( ${f(NEAR_TREES.reach - NEAR_TREES.blend)}, ${f(NEAR_TREES.reach)}, distance( cameraPosition.xz, middle.xz ) );
    if ( twigShare <= 0.0 ) transformed = vec3( 0.0 );
    float beat = plantTime * 0.9 + middle.x * 0.13 + middle.z * 0.17;
    transformed.xz += transformed.y * transformed.y * ${PLANTS.sway.toFixed(5)} * vec2( sin( beat ) + 0.4 * sin( beat * 2.7 ), cos( beat * 0.8 ) );
    #ifdef USE_ALPHAMAP
      // 每根枝条自己再轻轻颤。
      transformed += normal * 0.012 * sin( plantTime * 3.1 + dot( position, vec3( 1.7, 2.3, 1.1 ) ) + middle.x );
      mat3 turn = mat3( viewMatrix ) * mat3( modelMatrix ) * mat3( instanceMatrix );
      cardRight = normalize( turn * twigRight );
      cardUp = normalize( turn * twigUp );
    #endif
  }
`;
const GRAIN = 'fract( 52.9829189 * fract( dot( gl_FragCoord.xy + 5.588238 * mod( floor( plantTime * 60.0 + 0.5 ), 32.0 ), vec2( 0.06711056, 0.00583715 ) ) ) )';

function twigMaterial(color: Texture, mask: Texture, normal: Texture, pull: Color): MeshStandardMaterial {
  const look = new MeshStandardMaterial({ map: color, alphaMap: mask, normalMap: normal, side: DoubleSide, roughness: 0.85, metalness: 0, vertexColors: true, color: pull });
  look.onBeforeCompile = (shader): void => {
    shader.uniforms['plantTime'] = SCENE_MOTION.time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 twigRight;\nattribute vec3 twigUp;\nuniform float plantTime;\nvarying float twigShare;\nvarying vec3 cardRight;\nvarying vec3 cardUp;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PLACE}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float plantTime;\nvarying float twigShare;\nvarying vec3 cardRight;\nvarying vec3 cardUp;')
      .replace(
        '#include <alphamap_fragment>',
        `{
          vec2 size = vec2( textureSize( alphaMap, 0 ) );
          vec2 dx = dFdx( vAlphaMapUv * size ), dy = dFdy( vAlphaMapUv * size );
          float level = max( 0.0, 0.5 * log2( max( max( dot( dx, dx ), dot( dy, dy ) ), 1e-6 ) ) );
          float leafy = texture2D( alphaMap, vAlphaMapUv ).g;
          // 贴近了边缘是利落的;针叶比一个像素还细以后按占了几成打网点,时域抗锯齿叠起来才是细碎的一片,
          // 照样一刀切在一半的话,一根枝条会糊成一整块。
          leafy = mix( clamp( ( leafy - 0.5 ) * 4.0 + 0.5, 0.0, 1.0 ), leafy * ${f(NEAR_TREES.boost)}, clamp( level, 0.0, 1.0 ) );
          // 侧着看的卡片是一条线,淡掉,留下和它交叉的那一张。
          float face = abs( dot( normalize( cross( cardRight, cardUp ) ), normalize( vViewPosition ) ) );
          float grain = ${GRAIN};
          if ( leafy * smoothstep( 0.08, 0.3, face ) < grain || twigShare < grain ) discard;
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `{
          vec3 n = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          vec3 out3 = normalize( cross( cardRight, cardUp ) );
          vec3 own = cardRight * n.x + cardUp * n.y + out3 * n.z * ( dot( out3, vViewPosition ) < 0.0 ? - 1.0 : 1.0 );
          // 卡片自己的朝向只占小头:占多了,一张一张明暗不同,看着就是贴上去的片。
          normal = normalize( own * 0.34 + normalize( vNormal ) );
        }`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        material.specularColor *= 0.35;
        material.specularColorBlended *= 0.35;
        material.specularF90 = 0.1;`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
        {
          float through = max( dot( - normal, directionalLights[ 0 ].direction ), 0.0 );
          float glow = pow( max( dot( - normalize( vViewPosition ), directionalLights[ 0 ].direction ), 0.0 ), 4.0 );
          reflectedLight.directDiffuse += directionalLights[ 0 ].color * material.diffuseColor * vec3( 1.1, 1.05, 0.6 ) * ( through * ${f(PLANTS.through)} + glow * ${f(PLANTS.glow)} );
        }
        #endif
        reflectedLight.indirectDiffuse *= ${f(PLANTS.fill)};`,
      );
  };
  return look;
}

function barkMaterial(map: Texture): MeshStandardMaterial {
  const look = new MeshStandardMaterial({ map, roughness: 1, metalness: 0 });
  look.onBeforeCompile = (shader): void => {
    shader.uniforms['plantTime'] = SCENE_MOTION.time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float plantTime;\nvarying float twigShare;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PLACE}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float plantTime;\nvarying float twigShare;')
      .replace('#include <map_fragment>', `#include <map_fragment>\nif ( twigShare < ${GRAIN} ) discard;`);
  };
  return look;
}

interface Kit {
  leaf: BufferGeometry;
  leafLook: Material;
  wood: BufferGeometry;
  woodLook: Material;
}

const kits = new Map<TreeName, Promise<Kit | null>>();
let table: Promise<Record<TreeName, TreeKit>> | null = null;
let trunks: Promise<ReadonlyMap<string, BufferGeometry>> | null = null;

async function loadTrunks(root: string): Promise<ReadonlyMap<string, BufferGeometry>> {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/libs/meshopt_decoder.module.js'),
  ]);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const { scene } = await loader.loadAsync(`${root}wood.glb`);
  scene.updateMatrixWorld(true);
  const found = new Map<string, BufferGeometry>();
  scene.traverse((child) => {
    if (!(child instanceof Mesh)) return;
    const packed = child.geometry as BufferGeometry;
    // 位置量化成了整数,先换回浮点再挪回原位。
    const source = packed.getAttribute('position');
    const spot = new Float32Array(source.count * 3);
    const v = new Vector3();
    for (let i = 0; i < source.count; i++) v.fromBufferAttribute(source, i).applyMatrix4(child.matrixWorld).toArray(spot, i * 3);
    packed.setAttribute('position', new BufferAttribute(spot, 3));
    found.set(child.name, packed);
  });
  return found;
}

async function loadKit(baseUrl: string, name: TreeName): Promise<Kit | null> {
  const root = `${baseUrl}models/trees/`;
  const loader = new TextureLoader();
  const image = async (file: string, srgb: boolean): Promise<Texture> => {
    const t = capped(await loader.loadAsync(`${root}${name}-${file}.webp`));
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.anisotropy = 4;
    return t;
  };
  try {
    table ??= fetch(`${root}near.json`).then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      return (await r.json()) as Record<TreeName, TreeKit>;
    });
    trunks ??= loadTrunks(root);
    const [all, woods, color, mask, normal, bark] = await Promise.all([table, trunks, image('near-color', true), image('near-mask', false), image('near-normal', false), image('bark', true)]);
    const kit = all[name];
    const wood = woods.get(name);
    const whole = photoTrees()?.get(name);
    if (wood === undefined || whole === undefined) return null;
    bark.wrapS = bark.wrapT = RepeatWrapping;
    // 实例颜色是照几层的那种调的,两边照片平均有多亮差多少在这里补上。
    const pull = new Color().setRGB(...([0, 1, 2].map((c) => (NEAR_TREES.bright * (whole.mean[c] ?? 1)) / (kit.mean[c] ?? 1)) as [number, number, number]));
    return { leaf: twigGeometry(kit, whole.height), leafLook: twigMaterial(color, mask, normal, pull), wood, woodLook: barkMaterial(bark) };
  } catch (error) {
    console.warn('近处的树没加载上,用几层的那种:', error);
    return null;
  }
}

/** 给赛道边上的树都配一棵立体的。 */
export async function growNearTrees(scene: Object3D, baseUrl: string): Promise<void> {
  const landscape = scene.getObjectByName('landscape');
  if (landscape === undefined || photoTrees() === null) return;
  const flats: { mesh: InstancedMesh; name: TreeName }[] = [];
  landscape.traverse((child) => {
    const name = /^trees-(\w+)$/.exec(child.name)?.[1] as TreeName | undefined;
    if (child instanceof InstancedMesh && name !== undefined && photoTrees()?.has(name) === true) flats.push({ mesh: child, name });
  });
  if (flats.length === 0) return;
  const names = [...new Set(flats.map((one) => one.name))];
  for (const name of names) if (!kits.has(name)) kits.set(name, loadKit(baseUrl, name));
  const ready = new Map(await Promise.all(names.map(async (name) => [name, await kits.get(name)] as const)));
  // 有一种没加载上就都不换:远处那种退不退场是全场一个开关。
  if ([...ready.values()].some((kit) => kit === null || kit === undefined)) return;
  const m = new Matrix4();
  const tint = new Color();
  for (const { mesh, name } of flats) {
    const kit = ready.get(name);
    if (kit === null || kit === undefined || mesh.instanceColor === null) continue;
    const plots = new Map<string, number[]>();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      const key = `${Math.floor((m.elements[12] ?? 0) / NEAR_TREES.plot)},${Math.floor((m.elements[14] ?? 0) / NEAR_TREES.plot)}`;
      const list = plots.get(key);
      if (list === undefined) plots.set(key, [i]);
      else list.push(i);
    }
    for (const list of plots.values()) {
      for (const [shape, look, leafy] of [[kit.leaf, kit.leafLook, true], [kit.wood, kit.woodLook, false]] as const) {
        const near = new InstancedMesh(shape, look, list.length);
        near.name = leafy ? 'near-leaves' : 'near-wood';
        list.forEach((from, to) => {
          mesh.getMatrixAt(from, m);
          near.setMatrixAt(to, m);
          if (!leafy) return;
          mesh.getColorAt(from, tint);
          near.setColorAt(to, tint);
        });
        near.userData['cutout'] = true;
        near.receiveShadow = true;
        near.computeBoundingSphere();
        vanish(near, NEAR_TREES.reach, false);
        landscape.add(near);
      }
    }
  }
  NEAR_TREE_REACH.value = NEAR_TREES.reach;
}
