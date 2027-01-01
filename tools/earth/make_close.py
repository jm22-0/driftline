"""七个赛场当地的卫星照片,镜头推到最近时换上。

    python tools/earth/make_close.py public/earth [种子…]

Landsat 8 的真彩色(红绿蓝 30 米,用 15 米的全色波段锐化),美国地质调查局(USGS)的作品,公有领域。
直接从 Google 的公开存储里按窗口读,不用下整景。要 rasterio、numpy、Pillow。
中心读 `src/start/places.ts` 的 `at`,盖多大和 `CLOSE_KM` 一致。
"""

import math
import re
import sys

import numpy as np
import rasterio
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject

OUT, only = sys.argv[1], set(sys.argv[2:])
ROOT = "/vsicurl/https://storage.googleapis.com/gcp-public-data-landsat/LC08/01"
SIZE = 3072
SCENES = {
    "110": "LC08_L1TP_195026_20200624_20200707_01_T1",
    "107": "LC08_L1TP_205020_20180625_20180704_01_T1",
    "135": "LC08_L1TP_201038_20131021_20170429_01_T1",
    "325": "LC08_L1TP_039036_20180918_20180928_01_T1",
    "154": "LC08_L1TP_112037_20150505_20170409_01_T1",
    # 落在两景的接缝上,同一天一前一后拍的,拼起来用。
    "1595": "LC08_L1TP_042024_20140811_20170304_01_T1 LC08_L1TP_042025_20140811_20170304_01_T1",
    "1504": "LC08_L1TP_219015_20170710_20170725_01_T1",
}
# 灌了水的稻田和火山灰在大气顶反射率里偏紫,那一景少给点饱和度。
VIVID = {"154": 0.62}
table = open("src/start/places.ts").read()
KM = float(re.search(r"CLOSE_KM = ([\d.]+)", table)[1])


def band(scenes, number, box):
    whole = np.zeros((SIZE, SIZE), np.float32)
    for scene in scenes.split():
        path, row = scene[10:13], scene[13:16]
        out = np.zeros((SIZE, SIZE), np.float32)
        with rasterio.open(f"{ROOT}/{path}/{row}/{scene}/{scene}_B{number}.TIF") as src:
            reproject(rasterio.band(src, 1), out, dst_transform=from_bounds(*box, SIZE, SIZE), dst_crs="EPSG:4326", resampling=Resampling.cubic, src_nodata=0)
        whole = np.where(whole == 0, out, whole)
    return whole


for seed, lat, lon in re.findall(r"seed: (\d+), at: \[([-\d.]+), ([-\d.]+)\]", table):
    if only and seed not in only:
        continue
    lat, lon = float(lat), float(lon)
    up = KM / 2 / 111.195
    side = up / math.cos(math.radians(lat))
    box = (lon - side, lat - up, lon + side, lat + up)
    blue, green, red, pan = (band(SCENES[seed], n, box) for n in (2, 3, 4, 8))
    empty = float((red == 0).mean())
    # 原始数到大气顶反射率,再各减掉自己最暗的那一点:那是空气散射的蓝灰,不是地面。
    rgb = np.stack([red, green, blue], -1) * 2e-5 - 0.1
    sharp = pan * 2e-5 - 0.1
    rgb *= (sharp / np.clip(rgb @ np.array([0.5, 0.42, 0.08], np.float32), 1e-3, None))[..., None]
    rgb -= np.percentile(rgb[red > 0], 0.4, axis=0)
    rgb = np.clip(rgb / np.percentile(rgb[red > 0], 99.3), 0, 1)
    grey = rgb @ np.array([0.3, 0.6, 0.1], np.float32)
    rgb = np.clip(grey[..., None] + (rgb - grey[..., None]) * VIVID.get(seed, 1.15), 0, 1) ** (1 / 2.2)
    Image.fromarray((rgb * 255).astype(np.uint8)).save(f"{OUT}/close-{seed}.jpg", quality=80, optimize=True, progressive=True)
    print(seed, "缺", round(empty, 3))
