import { DataTexture, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, SRGBColorSpace, UnsignedByteType } from 'three';
import type { SurfaceOptions, SurfaceTextures } from './textures';

/*
 * 实拍 PBR 贴图(Poly Haven,CC0)。2026-12 人类放宽「零素材」:允许实拍贴图,
 * 前提是自己找、来源可查。清单与来源见 `public/textures/SOURCES.md`。
 *
 * **加载时把照片校准到色板。** 照片的平均反照率/粗糙度各不相同,直接用会把
 * 之前按实测反照率调好的一切(标线是「乘到沥青上的系数」、胎痕按沥青基色算
 * 颗粒系数、曝光与 bloom 阈值)全部打乱。所以逐通道把照片均值缩放到色板的
 * `base`、粗糙度均值缩放到 `roughness`,只借照片的**细节**,不借它的整体色调。
 *
 * 加载失败(或在 Node 里跑单测)时 `photoSurface` 返回 null,调用方退回程序化
 * 贴图 —— 所以单测预测的仍然是同一套几何与随机数,只是贴图细节不同。
 */

export type PhotoKey = 'road' | 'wall' | '荒漠' | '高原岩地' | '火山';

const SOURCES: Readonly<Record<PhotoKey, string>> = {
  road: 'asphalt_track',
  wall: 'concrete_wall_008',
  荒漠: 'dry_ground_rocks',
  高原岩地: 'aerial_ground_rock',
  火山: 'burned_ground_01',
};

interface RawPhoto {
  size: number;
  diff: Uint8ClampedArray;
  normal: Uint8ClampedArray;
  rough: Uint8ClampedArray;
}

const loaded = new Map<PhotoKey, RawPhoto>();

async function readPixels(url: string): Promise<{ size: number; data: Uint8ClampedArray }> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
  const size = bitmap.width;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('OffscreenCanvas 2d 不可用');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { size, data: ctx.getImageData(0, 0, size, size).data };
}

/** 加载全部实拍贴图。失败不抛:缺哪张就退回程序化那张。 */
export async function loadPhotoSurfaces(baseUrl: string): Promise<void> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return;
  await Promise.all(
    (Object.keys(SOURCES) as PhotoKey[]).map(async (key) => {
      const name = SOURCES[key];
      try {
        const [diff, normal, rough] = await Promise.all(
          ['diff', 'nor_gl', 'rough'].map((m) => readPixels(`${baseUrl}textures/${name}_${m}.jpg`)),
        );
        if (diff === undefined || normal === undefined || rough === undefined) return;
        loaded.set(key, { size: diff.size, diff: diff.data, normal: normal.data, rough: rough.data });
      } catch (error) {
        console.warn('实拍贴图加载失败,退回程序化:', name, error);
      }
    }),
  );
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const toSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

function texture(data: Uint8Array, size: number, srgb: boolean): DataTexture {
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  if (srgb) t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** 校准到色板之后的实拍贴图;没加载到就是 null。 */
export function photoSurface(key: PhotoKey, options: SurfaceOptions): SurfaceTextures | null {
  const raw = loaded.get(key);
  if (raw === undefined) return null;
  const n = raw.size * raw.size;

  // 反照率:逐通道线性均值 → 缩放到色板基色。
  const mean = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) mean[c] = (mean[c] ?? 0) + toLinear((raw.diff[i * 4 + c] ?? 0) / 255);
  }
  const gain = [0, 1, 2].map((c) => (options.base[c] ?? 0) / Math.max(1e-4, (mean[c] ?? 0) / n));
  const albedo = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = toLinear((raw.diff[i * 4 + c] ?? 0) / 255) * (gain[c] ?? 1);
      albedo[i * 4 + c] = Math.round(Math.min(1, toSrgb(v)) * 255);
    }
    albedo[i * 4 + 3] = 255;
  }

  // 粗糙度:均值缩放到色板值(three 读 G 通道)。
  let roughMean = 0;
  for (let i = 0; i < n; i++) roughMean += (raw.rough[i * 4] ?? 0) / 255;
  const roughGain = options.roughness / Math.max(1e-4, roughMean / n);
  const rough = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.min(1, ((raw.rough[i * 4] ?? 0) / 255) * roughGain) * 255);
    rough[i * 4] = v;
    rough[i * 4 + 1] = v;
    rough[i * 4 + 2] = v;
    rough[i * 4 + 3] = 255;
  }

  const normal = new Uint8Array(raw.normal);
  const map = texture(albedo, raw.size, true);
  const normalMap = texture(normal, raw.size, false);
  const roughnessMap = texture(rough, raw.size, false);
  return {
    map,
    normalMap,
    roughnessMap,
    dispose(): void {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
    },
  };
}
