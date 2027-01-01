"""七个赛场远处的山:真实高程和卫星照片的颜色,按极坐标采样。

    python tools/earth/make_relief.py public/earth [种子…]

以赛场为圆心,朝外一圈一圈取 `RINGS` 圈(近密远疏),每圈 `STEPS` 个方向(从正北起顺时针)。
高程块由脚本下载,**带 EU-DEM 的一律不用**(它要求署名),换成粗一级的。颜色取自 `close-<种子>.jpg`。
每个赛场出一个 relief-<种子>.bin:先是 Int16 小端的高度(米,相对赛场,已经扣掉地球曲率),再是 RGB 字节。
"""

import io
import math
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

import numpy as np
from PIL import Image

OUT, only = sys.argv[1], set(sys.argv[2:])
TILES = "https://elevation-tiles-prod.s3.amazonaws.com/v2/terrarium"
FREE = {"srtm", "gmted", "etopo1", "ned", "ned13"}
# 这几个数和 `src/gfx/farHills.ts` 里的对应。
STEPS, RINGS, NEAR, FAR = 1024, 56, 2600.0, 70000.0
EARTH = 6371000.0


@lru_cache(None)
def tile(z, x, y):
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


def height(z, lat, lon):
    """某一级瓦片在这些点上的高程(双线性);有一块不是公有领域就返回 None。"""
    px = (lon + 180) / 360 * 2**z * 256 - 0.5
    py = (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * 2**z * 256 - 0.5
    ix, iy = np.floor(px).astype(int), np.floor(py).astype(int)
    corners = [(ix + dx, iy + dy) for dy in (0, 1) for dx in (0, 1)]
    need = sorted({(int(a), int(b)) for x, y in corners for a, b in set(zip((x // 256).ravel(), (y // 256).ravel()))})
    with ThreadPoolExecutor(16) as pool:
        got = dict(zip(need, pool.map(lambda at: tile(z, *at), need)))
    if any(t is None for t in got.values()):
        return None
    out = []
    for x, y in corners:
        v = np.zeros(x.shape, np.float32)
        for (a, b), t in got.items():
            m = (x // 256 == a) & (y // 256 == b)
            v[m] = t[y[m] % 256, x[m] % 256]
        out.append(v)
    fx, fy = px - ix, py - iy
    return (out[0] * (1 - fx) + out[1] * fx) * (1 - fy) + (out[2] * (1 - fx) + out[3] * fx) * fy


away = NEAR * (FAR / NEAR) ** (np.arange(RINGS) / (RINGS - 1))
turn = np.arange(STEPS) / STEPS * 2 * math.pi
east, north = away[:, None] * np.sin(turn), away[:, None] * np.cos(turn)
source = open("src/start/places.ts").read()
km = float(re.search(r"CLOSE_KM = (\d+)", source).group(1))
for seed, la, lo in re.findall(r"seed: (\d+), at: \[([-\d.]+), ([-\d.]+)\]", source):
    if only and seed not in only:
        continue
    la, lo = float(la), float(lo)
    lat = la + north / 111320
    lon = lo + east / (111320 * math.cos(math.radians(la)))
    for z in (10, 9, 8):
        up = height(z, np.append(lat, la), np.append(lon, lo))
        if up is not None:
            break
    else:
        sys.exit(f"{seed} 的高程有一块拿不到公有领域的数据")
    up = up[:-1].reshape(east.shape) - up[-1] - (away[:, None] ** 2) / (2 * EARTH) * 0.87
    photo = Image.open(f"{OUT}/close-{seed}.jpg").convert("RGB")
    photo = np.asarray(photo.resize((750, 750), Image.BOX))
    # 照片只有三十公里半径,再远就把照片折回来用:那么远只剩一层雾色,看不出是重复的。
    fold = lambda v: np.abs((v / (km * 1000) + 0.5 + 1) % 2 - 1)
    px = np.clip((fold(east) * 750).astype(int), 0, 749)
    py = np.clip((fold(-north) * 750).astype(int), 0, 749)
    with open(f"{OUT}/relief-{seed}.bin", "wb") as f:
        f.write(np.clip(np.round(up), -32768, 32767).astype("<i2").tobytes())
        f.write(photo[py, px].astype(np.uint8).tobytes())
    angle = np.degrees(np.arctan2(up, away[:, None])).max(0)
    print(seed, "级", z, "山脊仰角(度) 每 30° 一个:", np.round(angle[:: STEPS // 12], 1), "最高", round(float(angle.max()), 1))
