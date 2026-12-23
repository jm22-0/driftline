"""五个赛场周围的高清地表,镜头落下去时换上。

    python tools/earth/make_regions.py <数据目录> public/earth

数据目录里要有(都从 https://naturalearth.s3.amazonaws.com/ 下载、解压):
  10m_raster/NE1_HR_LC_SR_W_DR.zip、10m_physical/ne_10m_land.zip

每个赛场出一张 near-<种子>.jpg:上半是地表,下半是陆地遮罩(JPEG 没有透明通道)。
中心和大小要和 `src/start/places.ts` 的 `patch` 一致。
"""

import re
import sys
from glob import glob

import numpy as np
from PIL import Image, ImageDraw

from common import shapes, tint

Image.MAX_IMAGE_PIXELS = None
SRC, OUT = sys.argv[1:3]
find = lambda name: glob(f"{SRC}/**/{name}", recursive=True)[0]
world = Image.open(find("NE1_HR_LC_SR_W_DR.tif")).convert("RGB")
W, H = world.size
coast = [ring for group in shapes(find("ne_10m_land.shp")) for ring in group]

table = open("src/start/places.ts").read()
for seed, west, east, south, north in re.findall(r"seed: (\d+),.*?patch: \[([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\]", table):
    west, east, south, north = map(float, (west, east, south, north))
    box = [round((west + 180) / 360 * W), round((90 - north) / 180 * H), round((east + 180) / 360 * W), round((90 - south) / 180 * H)]
    size = (box[2] - box[0], box[3] - box[1])
    # 遮罩画两倍大再缩,海岸线才不是锯齿。
    mask = Image.new("L", (size[0] * 2, size[1] * 2), 0)
    pen = ImageDraw.Draw(mask)
    for ring in coast:
        if ring[:, 0].max() < west or ring[:, 0].min() > east or ring[:, 1].max() < south or ring[:, 1].min() > north:
            continue
        area = (ring[:-1, 0] * ring[1:, 1] - ring[1:, 0] * ring[:-1, 1]).sum()
        flat = [((x - west) / (east - west) * size[0] * 2, (north - y) / (north - south) * size[1] * 2) for x, y in ring]
        pen.polygon(flat, fill=255 if area < 0 else 0)
    mask = mask.resize(size, Image.BOX)
    day, _ = tint(world.crop(box), np.asarray(mask, np.float32) / 255)
    both = np.vstack([day, np.repeat(np.asarray(mask)[..., None], 3, 2)])
    Image.fromarray(both).save(f"{OUT}/near-{seed}.jpg", quality=84, optimize=True, progressive=True)
    print(seed, both.shape)
