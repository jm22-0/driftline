"""启动界面那颗地球的贴图。原始数据全部来自 Natural Earth(公有领域),这里只做调色和重画。

    python tools/earth/make_earth.py <数据目录> public/earth

数据目录里要有(都从 https://naturalearth.s3.amazonaws.com/ 下载、解压):
  50m_raster/NE1_50M_SR_W.zip、10m_cultural/ne_10m_populated_places_simple.zip、
  50m_physical/ne_50m_land.zip

输出:
  day-2k.jpg / day-8k.jpg  调成卫星照片色调的地表。先出 2k 的,8k 的到了再换上
  data.jpg                 R = 陆地,G = 夜里的灯光(按城市人口撒点),B = 浅海
"""

import struct
import sys
from glob import glob

import numpy as np
from PIL import Image, ImageDraw

from common import shapes, tint

Image.MAX_IMAGE_PIXELS = None
SRC, OUT = sys.argv[1:3]
find = lambda name: glob(f"{SRC}/**/{name}", recursive=True)[0]


def table(path):
    raw = open(path, "rb").read()
    count, head, size = struct.unpack("<iHH", raw[4:12])
    fields, at, off = {}, 32, 1
    while raw[at] != 0x0D:
        name = raw[at:at + 11].split(b"\0")[0].decode().lower()
        fields[name] = (off, raw[at + 16])
        off += raw[at + 16]
        at += 32
    for i in range(count):
        rec = raw[head + i * size:head + (i + 1) * size]
        yield {k: rec[a:a + n].decode("utf8", "ignore").strip() for k, (a, n) in fields.items()}


W, H = 8192, 4096
raster = Image.open(find("NE1_50M_SR_W.tif")).convert("RGB").resize((W, H), Image.LANCZOS)

# 陆地遮罩:画两倍大再缩,海岸线才不是锯齿。
big = Image.new("L", (W, H), 0)
pen = ImageDraw.Draw(big)
for rings in shapes(find("ne_50m_land.shp")):
    for ring in rings:
        flat = [((x + 180) / 360 * W, (90 - y) / 180 * H) for x, y in ring]
        area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))
        # 顺时针是外圈,逆时针是湖。
        pen.polygon(flat, fill=255 if area < 0 else 0)
land = np.asarray(big, np.float32) / 255

day, deep = tint(raster, land)
day8 = Image.fromarray(day)
day8.save(f"{OUT}/day-8k.jpg", quality=80, optimize=True, progressive=True)
day8.resize((2048, 1024), Image.LANCZOS).save(f"{OUT}/day-2k.jpg", quality=84, optimize=True)

# 灯光:城市中心一团,周围按人口撒一圈卫星镇,线路似的往外疏。
w, h = 4096, 2048
rng = np.random.default_rng(20)
glow = np.zeros((h, w), np.float32)
for city in table(find("ne_10m_populated_places_simple.dbf")):
    try:
        lat, lon, pop = float(city["latitude"]), float(city["longitude"]), max(2000.0, float(city["pop_max"]))
    except ValueError:
        continue
    n = int(10 + 2.4 * (pop / 4e4) ** 0.68)
    spread = 0.05 + 0.16 * (pop / 1e6) ** 0.36
    dist = np.abs(rng.standard_t(2.2, n)) * spread
    turn = rng.uniform(0, 2 * np.pi, n)
    x = ((lon + 180 + dist * np.cos(turn) / max(0.2, np.cos(np.radians(lat)))) / 360 * w).astype(int) % w
    y = np.clip(((90 - lat - dist * np.sin(turn)) / 180 * h).astype(int), 0, h - 1)
    np.add.at(glow, (y, x), 0.34 / (1 + dist / spread))
    glow[int((90 - lat) / 180 * h) % h, int((lon + 180) / 360 * w) % w] += 0.25 + min(1.2, pop / 4e6)
glow *= np.asarray(big.resize((w, h), Image.BOX), np.float32) / 255 > 0.2
def blur(a, r):
    # 浮点图没有现成的高斯,拆成两遍一维;左右首尾相接。
    k = np.exp(-0.5 * (np.arange(-int(r * 3), int(r * 3) + 1) / r) ** 2)
    k /= k.sum()
    out = sum(np.roll(a, i - len(k) // 2, 1) * v for i, v in enumerate(k))
    return sum(np.roll(out, i - len(k) // 2, 0) * v for i, v in enumerate(k))


lights = 1 - np.exp(-(blur(glow, 0.7) * 3.2 + blur(glow, 3) * 5))
shallow = np.asarray(Image.fromarray((deep * 255).astype(np.uint8)).resize((w, h), Image.BOX))
data = np.dstack([np.asarray(big.resize((w, h), Image.BOX)), (lights * 255).astype(np.uint8), shallow])
Image.fromarray(data).save(f"{OUT}/data.jpg", quality=86, subsampling=0, optimize=True)
print("done")
