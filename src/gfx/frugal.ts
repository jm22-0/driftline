import { type BufferAttribute, Mesh, type Object3D, SRGBColorSpace, Texture } from 'three';

/*
 * 手机省内存。
 *
 * 量过(模拟 iPhone):整场要约 1 GB 显存加 600 MB 内存,而 iPhone 上两样算在一起,Safari 过了
 * 一点几 GB 就把网页直接关掉。大头是照电脑屏幕定的精度,手机上看不出来:4K 的天空、两千像素的
 * 树图集、4096 的阴影图,还有传给显卡之后内存里留着的那份模型。
 */

/** 图最宽多少像素,超过就缩小;0 是不缩。只在手机上设。 */
let widest = 0;

export function capTextures(pixels: number): void {
  widest = pixels;
}

/** 照上限缩小一张刚下载的图。 */
export function capped(texture: Texture): Texture {
  const image = texture.image as HTMLImageElement | ImageBitmap;
  if (widest === 0 || image.width <= widest) return texture;
  const canvas = document.createElement('canvas');
  canvas.width = widest;
  canvas.height = Math.round((image.height * widest) / image.width);
  const pen = canvas.getContext('2d');
  if (pen === null) return texture;
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  texture.dispose();
  const small = new Texture(canvas);
  small.colorSpace = texture.colorSpace || SRGBColorSpace;
  small.needsUpdate = true;
  return small;
}

/** 小于这么多字节的留着,省不出什么。 */
const WORTH = 50_000;

/** 不会再动的模型,传给显卡之后把内存里那份扔掉。撞得瘪的车不在 `root` 里。 */
export function forgetOnUpload(root: Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const geometry = (object as Mesh).geometry;
    // 剔除要用包围球,扔掉之后就算不出来了。
    if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
    const all = [...Object.values(geometry.attributes), geometry.index] as (BufferAttribute | null)[];
    for (const attribute of all) {
      if (attribute === null || !('onUpload' in attribute) || attribute.array.byteLength < WORTH) continue;
      attribute.onUpload(() => {
        attribute.array = attribute.array.slice(0, 0);
      });
    }
  });
}
