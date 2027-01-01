"""七个赛场周围的高清地表,镜头落下去时换上。

    python tools/earth/make_regions.py <数据目录> public/earth [种子…]

颜色来自 Natural Earth 的 1:10m 彩图(一个像素两公里,糊),山谷的明暗来自实测高程(三百到
六百米)。数据目录里要有(都从 https://naturalearth.s3.amazonaws.com/ 下载、解压):
  10m_raster/NE1_HR_LC_SR_W_DR.zip、10m_physical/ne_10m_land.zip
高程块由脚本自己下载。块里混着好几家的数据,**带 EU-DEM 的一律不用**(它要求署名),换成粗一级的。

每个赛场出一张 near-<种子>.jpg:上半是地表,下半是陆地遮罩(JPEG 没有透明通道)。
中心和大小读 `src/start/places.ts` 的 `patch`。
"""

import io
import math
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from glob import glob

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from common import shapes, tint

Image.MAX_IMAGE_PIXELS = None
SRC, OUT = sys.argv[1:3]
only = set(sys.argv[3:])
TILES = "https://elevation-tiles-prod.s3.amazonaws.com/v2/terrarium"
FREE = {"srtm", "gmted", "etopo1"}
PER_DEGREE = 280
find = lambda name: glob(f"{SRC}/**/{name}", recursive=True)[0]
world = Image.open(find("NE1_HR_LC_SR_W_DR.tif")).convert("RGB")
W, H = world.size
coast = [ring for group in shapes(find("ne_10m_land.shp")) for ring in group]


@lru_cache(None)
def tile(z, x, y):
    """一块 256×256 的高程(米)。数据来源不全是公有领域就返回 None。"""
    for attempt in range(4):
        try:
            with urllib.request.urlopen(f"{TILES}/{z}/{x % 2**z}/{y}.png", timeout=30) as reply:
                credit = reply.headers.get("x-amz-meta-x-imagery-sources") or "?"
                if {part.strip().split("/")[0] for part in credit.split(",")} - FREE:
                    return None
                rgb = np.asarray(Image.open(io.BytesIO(reply.read())).convert("RGB"), np.float32)
                return rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
        except OSError:
            if attempt == 3:
                raise


def level(z, lon, lat):
    """某一级瓦片在这些经纬度上的高程(双线性),拿不到的地方是 NaN。"""
    px = (lon + 180) / 360 * 2**z * 256 - 0.5
    py = (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * 2**z * 256 - 0.5
    x0, x1 = int(px.min()) // 256, int(px.max() + 1) // 256
    y0, y1 = int(py.min()) // 256, int(py.max() + 1) // 256
    want = [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
    with ThreadPoolExecutor(16) as pool:
        got = list(pool.map(lambda at: tile(z, *at), want))
    blank = np.full((256, 256), np.nan, np.float32)
    rows = x1 - x0 + 1
    mosaic = np.vstack([np.hstack([t if t is not None else blank for t in got[r : r + rows]]) for r in range(0, len(got), rows)])
    px, py = px - x0 * 256, py - y0 * 256
    ix, iy = np.floor(px).astype(int), np.floor(py).astype(int)
    fx, fy = (px - ix).astype(np.float32), (py - iy)[:, None].astype(np.float32)
    at = lambda dy, dx: mosaic[np.ix_(np.clip(iy + dy, 0, mosaic.shape[0] - 1), np.clip(ix + dx, 0, mosaic.shape[1] - 1))]
    return (at(0, 0) * (1 - fx) + at(0, 1) * fx) * (1 - fy) + (at(1, 0) * (1 - fx) + at(1, 1) * fx) * fy


def blur(a, radius):
    lo, hi = float(a.min()), float(a.max())
    flat = Image.fromarray(((a - lo) / (hi - lo + 1e-9) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius))
    return np.asarray(flat, np.float32) / 255 * (hi - lo) + lo


def light(height, metres_x, metres_y):
    """西北方向的光打在地形上,平地是 1。只留比彩图一个像素更细的部分:更大的山影彩图里已经有了。"""
    dy, dx = np.gradient(height)
    dx, dy = dx / metres_x * 5, dy / metres_y * 5
    shade = (1 + (dx + dy) * 0.9) / np.sqrt(1 + dx * dx + dy * dy)
    shade = np.clip(shade, 0.1, 2.2)
    return np.clip(shade / np.clip(blur(shade, PER_DEGREE / 60 * 1.6), 0.35, None), 0.4, 1.75)


table = open("src/start/places.ts").read()
for seed, west, east, south, north in re.findall(r"seed: (\d+),.*?patch: \[([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\]", table):
    if only and seed not in only:
        continue
    west, east, south, north = map(float, (west, east, south, north))
    squeeze = math.cos(math.radians((south + north) / 2))
    size = (round((east - west) * PER_DEGREE * squeeze), round((north - south) * PER_DEGREE))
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
    land = np.asarray(mask, np.float32) / 255
    box = ((west + 180) / 360 * W, (90 - north) / 180 * H, (east + 180) / 360 * W, (90 - south) / 180 * H)
    picture = world.resize(size, Image.BICUBIC, box=box)
    day, _ = tint(picture, land)

    lon = west + (np.arange(size[0]) + 0.5) / size[0] * (east - west)
    lat = north - (np.arange(size[1]) + 0.5) / size[1] * (north - south)
    metres = 111320 / PER_DEGREE
    fine, coarse = level(9, lon, lat), level(8, lon, lat)
    if np.isnan(coarse).any():
        sys.exit(f"{seed} 的高程有一块拿不到公有领域的数据")
    bright = light(coarse, metres, metres)
    sharp = light(np.where(np.isnan(fine), coarse, fine), metres, metres)
    # 两级接缝处的高差会画出一条假悬崖,所以各自算好明暗再拼。
    hole = np.asarray(Image.fromarray((np.isnan(fine) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(4)), np.float32) / 255
    bright = bright * hole + np.nan_to_num(sharp, nan=1.0) * (1 - hole)
    # 海底的明暗彩图里有,那儿的高程只有两公里一格,不用。
    lit = 1 + (bright - 1) * land
    day = (np.clip((day / 255.0) ** 2.2 * lit[..., None], 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)
    both = np.vstack([day, np.repeat(np.asarray(mask)[..., None], 3, 2)])
    Image.fromarray(both).save(f"{OUT}/near-{seed}.jpg", quality=82, optimize=True, progressive=True)
    print(seed, both.shape, "细一级盖住", round(1 - float(np.isnan(fine).mean()), 2), "赛道附近", int(coarse.max()), "米")
