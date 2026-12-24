import { type Camera, DirectionalLight, type Light, Matrix4, type Object3D, PerspectiveCamera, type Scene, ShaderChunk, ShaderLib, Vector2, Vector3, Vector4, type WebGLRenderer } from 'three';
import { NIGHT, SHADOWS, SKY } from '../game/tuning';

/*
 * 几块阴影拼在一张图里。
 *
 * 一张图盖得越远,每个像素管的地就越大,影子就越糊。所以分块:车周围一块极细,往外一块,
 * 再往外半公里一块。夜里远处的灯各照各的,那一块没有意义,换成大灯的影子。
 *
 * 不用 three 的「一盏灯一张图」:每张图占一个贴图位,而一个材质最多同时用 16 张,路面和车漆
 * 已经快满了。拼成一张,多少块都只占一个。画法是把每一块装成一盏灯交给 three 画阴影的那段
 * 代码,只有第一块清空整张图(`installShadowTiles`)。
 */

const MAX = 7;
const BEAMS = 8;

/** 世界坐标 → 拼好的图里的位置和深度。 */
const matrices = new Float32Array(MAX * 16);
/** 每块在图里占的范围:(左, 下, 右, 上)。 */
const rects = new Float32Array(MAX * 4);
/** 每块:(沿法线抬多少米, 边缘虚化几格, 深度容差, 0)。 */
const softness = new Float32Array(MAX * 4);
/** (太阳用前几块, 一格多宽, 0, 0)。 */
const state = new Float32Array(4);
/** 第几辆车的大灯用哪一块,-1 是没有影子。 */
const beamTiles = new Float32Array(BEAMS).fill(-1);

/** 别的着色器要查这张图时用。 */
export const TILE_UNIFORMS = /* glsl */ `
  uniform mat4 shadowTiles[ ${MAX} ];
  uniform vec4 shadowRects[ ${MAX} ];
  uniform vec4 shadowSoftness[ ${MAX} ];
  uniform vec4 shadowState;
  uniform float beamTiles[ ${BEAMS} ];
`;
// 类型化数组:three 克隆材质的 uniform 时按引用留着。
export const tileUniforms = {
  shadowTiles: { value: matrices },
  shadowRects: { value: rects },
  shadowSoftness: { value: softness },
  shadowState: { value: state },
  beamTiles: { value: beamTiles },
};

ShaderChunk.shadowmap_pars_fragment += /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  ${TILE_UNIFORMS}
  // 在第 i 块里查。inside 是离这块的边多远:边上 0,往里到 1。
  float tileShade( int i, vec3 at, out float inside ) {
    vec4 c = shadowTiles[ i ] * vec4( at, 1.0 );
    inside = 0.0;
    if ( c.w <= 0.0 ) return 1.0;
    vec3 p = c.xyz / c.w;
    vec4 rect = shadowRects[ i ];
    vec2 to = min( p.xy - rect.xy, rect.zw - p.xy ) / ( rect.zw - rect.xy );
    inside = clamp( ( min( to.x, to.y ) - 0.004 ) * 12.0, 0.0, 1.0 );
    if ( inside <= 0.0 || p.z > 1.0 ) return 1.0;
    return getShadow( directionalShadowMap[ 0 ], vec2( 1.0 / shadowState.y ), 1.0, shadowSoftness[ i ].z, shadowSoftness[ i ].y, vec4( p, 1.0 ) );
  }
  // 太阳(夜里是最近的那盏赛道灯)照不照得到这里。从最细的那块查起,块边上和下一块混着过渡。
  float sunShade( vec3 at, vec3 up ) {
    float shade = 0.0;
    float left = 1.0;
    for ( int i = 0; i < int( shadowState.x ); i ++ ) {
      float inside;
      float here = tileShade( i, at + up * shadowSoftness[ i ].x, inside );
      shade += left * inside * here;
      left *= 1.0 - inside;
      if ( left < 0.004 ) break;
    }
    return shade + left;
  }
  float beamShade( int car, vec3 at, vec3 up, float far ) {
    int i = int( beamTiles[ car ] );
    if ( i < 0 ) return 1.0;
    float inside;
    // 越远一格盖的地越大,要抬得越多才不会自己挡自己。
    float here = tileShade( i, at + up * ( shadowSoftness[ i ].x + far * 0.0025 ), inside );
    return mix( 1.0, here, inside );
  }
#endif
`;

const stock = 'getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] )';
if (!ShaderChunk.lights_fragment_begin.includes(stock)) throw new Error('three 的平行光阴影那一行变了,拼图阴影接不上');
/** 着色时这一点的世界坐标和(没加法线贴图的)朝向。 */
export const SHADED_AT = 'cameraPosition - vViewPosition * mat3( viewMatrix ), nonPerturbedNormal * mat3( viewMatrix )';
ShaderChunk.lights_fragment_begin = ShaderChunk.lights_fragment_begin.replace(stock, `sunShade( ${SHADED_AT} )`);

for (const lib of [ShaderLib.standard, ShaderLib.physical]) Object.assign(lib.uniforms, tileUniforms);

type ShadowPass = (lights: Light[], scene: Scene, camera: Camera) => void;

interface Tile {
  readonly light: DirectionalLight;
  /** 占哪一格:(左, 下, 宽, 高),单位是一整格。 */
  readonly rect: Vector4;
  /** 太阳那几块盖多宽(半宽,米);大灯的是 0。 */
  readonly extent: number;
}

const fit = new Matrix4();
const across = new Vector3();
const along = new Vector3();

/** 一盏太阳的几块阴影。`rich` 关着时只有原来那一块(没有显卡的浏览器、截图)。 */
export class ShadowTiles {
  private readonly tiles: Tile[] = [];
  private readonly suns: number;
  private readonly cells: number;
  private readonly centre = new Vector3();
  private readonly from = new Vector3(0, 1, 0);

  constructor(private readonly sun: DirectionalLight, private readonly night: boolean, rich: boolean, private readonly beams: Float32Array) {
    this.cells = rich ? 2 : 1;
    const size = rich ? SHADOWS.tileSize : SKY.shadowMapSize;
    sun.shadow.mapSize.set(size, size);
    if (!rich) this.add(SKY.shadowExtent, new Vector4(0, 0, 1, 1), size);
    else {
      this.add(SHADOWS.near, new Vector4(0, 0, 1, 1), size);
      this.add(SKY.shadowExtent, new Vector4(1, 0, 1, 1), size);
      if (!night) this.add(SHADOWS.far, new Vector4(0, 1, 1, 1), size);
    }
    this.suns = this.tiles.length;
    if (rich && night) {
      // 自己的大灯占一整格,别人的四盏分一格。
      this.add(0, new Vector4(0, 1, 1, 1), size);
      for (let i = 0; i < 4; i++) this.add(0, new Vector4(1 + (i % 2) / 2, 1 + Math.floor(i / 2) / 2, 0.5, 0.5), size);
    }
  }

  private add(extent: number, rect: Vector4, size: number): void {
    const light = new DirectionalLight();
    const { shadow } = light;
    const cells = new Vector2(this.cells, this.cells);
    shadow.mapSize.set(size, size);
    shadow.getFrameExtents = () => cells;
    shadow.getViewport = () => rect;
    if (extent > 0) {
      const camera = shadow.camera;
      camera.left = camera.bottom = -extent;
      camera.right = camera.top = extent;
      camera.near = 1;
      camera.far = SHADOWS.depth;
      camera.updateProjectionMatrix();
    } else {
      const camera = new PerspectiveCamera(SHADOWS.beamHigh, SHADOWS.beamWide / SHADOWS.beamHigh, SHADOWS.beamNear, NIGHT.beamReach);
      // 大灯横着照得宽,上下很窄。
      camera.aspect = Math.tan((SHADOWS.beamWide * Math.PI) / 360) / Math.tan((SHADOWS.beamHigh * Math.PI) / 360);
      camera.updateProjectionMatrix();
      Object.assign(shadow, { camera });
    }
    this.tiles.push({ light, rect, extent });
  }

  /** 太阳那几块盖着哪里、光从哪来。真正画的时候才生效。 */
  place(x: number, y: number, z: number, from: Vector3): void {
    this.centre.set(x, y, z);
    this.from.copy(from);
  }

  draw(render: ShadowPass, renderer: WebGLRenderer, scene: Scene, camera: Camera): void {
    state[0] = this.suns;
    beamTiles.fill(-1);
    for (let i = 0; i < this.suns; i++) this.aimSun(this.tiles[i] as Tile);
    let used = this.suns;
    if (this.tiles.length > this.suns) used = this.aimBeams();

    const first = this.tiles[0] as Tile;
    one[0] = first.light;
    render(one, scene, camera);
    // 第一块画的时候才有这张图,其余几块和太阳都用它。
    const { map, mapSize } = first.light.shadow;
    this.sun.shadow.map = map;
    // three 每画一盏灯都先清空整张图,后面几块不能让它清。
    const clear = renderer.clear;
    renderer.clear = keep;
    try {
      for (let i = 1; i < used; i++) {
        const { shadow } = (one[0] = (this.tiles[i] as Tile).light);
        shadow.map = map;
        shadow.mapSize.copy(mapSize);
        render(one, scene, camera);
      }
    } finally {
      renderer.clear = clear;
    }
    state[1] = 1 / (mapSize.x * this.cells);
    for (let i = 0; i < used; i++) this.publish(i);
  }

  private aimSun({ light, extent }: Tile): void {
    const { centre, from } = this;
    light.target.position.copy(centre);
    if (!this.night) {
      // 按阴影图的一格一格挪:不对齐的话车一动,所有影子的边都在爬。夜里方向自己在转,对齐也没用。
      const texel = (2 * extent) / light.shadow.mapSize.x;
      across.set(from.z, 0, -from.x).normalize();
      along.crossVectors(from, across);
      const a = centre.dot(across);
      const b = centre.dot(along);
      light.target.position.addScaledVector(across, Math.round(a / texel) * texel - a).addScaledVector(along, Math.round(b / texel) * texel - b);
    }
    light.position.copy(light.target.position).addScaledVector(from, SHADOWS.depth * 0.45);
    light.target.updateMatrixWorld();
    light.updateMatrixWorld();
  }

  /** 自己的大灯,加上离得最近的四辆。返回一共用了几块。 */
  private aimBeams(): number {
    let tile = this.suns;
    while (tile < this.tiles.length) {
      let pick = -1;
      let best: number = SHADOWS.beamWithin;
      for (let i = 0; i < BEAMS; i++) {
        if ((this.beams[i * 8 + 3] as number) <= 0 || beamTiles[i] !== -1) continue;
        const far = Math.hypot((this.beams[i * 8] as number) - this.centre.x, (this.beams[i * 8 + 2] as number) - this.centre.z);
        if (far < best) {
          best = far;
          pick = i;
        }
      }
      if (pick < 0) break;
      const { light } = this.tiles[tile] as Tile;
      light.position.fromArray(this.beams, pick * 8);
      light.target.position.fromArray(this.beams, pick * 8 + 4).add(light.position);
      light.target.updateMatrixWorld();
      light.updateMatrixWorld();
      beamTiles[pick] = tile++;
    }
    return tile;
  }

  private publish(i: number): void {
    const { light, rect, extent } = this.tiles[i] as Tile;
    const k = 1 / this.cells;
    // three 给的是「在自己那一块里的位置」,换算到整张图里。
    fit.set(rect.z * k, 0, 0, rect.x * k, 0, rect.w * k, 0, rect.y * k, 0, 0, 1, 0, 0, 0, 0, 1);
    fit.multiply(light.shadow.matrix).toArray(matrices, i * 16);
    rects[i * 4] = rect.x * k;
    rects[i * 4 + 1] = rect.y * k;
    rects[i * 4 + 2] = (rect.x + rect.z) * k;
    rects[i * 4 + 3] = (rect.y + rect.w) * k;
    const o = i * 4;
    if (extent > 0) {
      const texel = (2 * extent) / light.shadow.mapSize.x;
      softness[o] = 0.012 + texel * 0.75;
      softness[o + 1] = Math.max(1, SHADOWS.blur / texel);
      softness[o + 2] = -(0.01 + texel * 1.2) / SHADOWS.depth;
    } else {
      softness[o] = 0.02;
      softness[o + 1] = 1.6;
      softness[o + 2] = -0.00002;
    }
  }

  dispose(): void {
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    for (const { light } of this.tiles) light.shadow.map = null;
  }
}

const one: Light[] = [];
const keep = (): void => {};
const installed = new WeakSet<WebGLRenderer>();
const tiled = new WeakMap<Object3D, ShadowTiles>();

/** 之后这盏灯的阴影按 `tiles` 画。 */
export function useShadowTiles(sun: DirectionalLight, tiles: ShadowTiles): void {
  tiled.set(sun, tiles);
}

/** 接管 three 画阴影的那一步。 */
export function installShadowTiles(renderer: WebGLRenderer): void {
  // 换赛场时渲染器是同一个。
  if (installed.has(renderer)) return;
  installed.add(renderer);
  const map = renderer.shadowMap;
  const stockRender = map.render.bind(map) as ShadowPass;
  map.render = ((lights: Light[], scene: Scene, camera: Camera): void => {
    const sun = lights[0];
    const tiles = sun === undefined ? undefined : tiled.get(sun);
    if (tiles === undefined) stockRender(lights, scene, camera);
    else if (map.enabled && map.autoUpdate) tiles.draw(stockRender, renderer, scene, camera);
  }) as typeof map.render;
}
