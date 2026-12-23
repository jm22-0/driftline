"""两个贴图脚本共用的:读海岸线、把地图的淡彩调成卫星照片的色调。"""

import struct

import numpy as np


def shapes(path):
    """.shp 里每条记录的环。"""
    raw = open(path, "rb").read()
    at = 100
    while at < len(raw):
        size = struct.unpack(">i", raw[at + 4:at + 8])[0] * 2
        rec = raw[at + 8:at + 8 + size]
        at += 8 + size
        if struct.unpack("<i", rec[:4])[0] != 5:
            continue
        parts, points = struct.unpack("<2i", rec[36:44])
        starts = [*struct.unpack(f"<{parts}i", rec[44:44 + 4 * parts]), points]
        xy = np.frombuffer(rec, "<f8", points * 2, 44 + 4 * parts).reshape(-1, 2)
        yield [xy[a:b] for a, b in zip(starts, starts[1:])]


def tint(raster, land):
    """`raster` 是 Natural Earth 的彩图,`land` 是 0~1 的陆地遮罩。返回 0~255 的 RGB 和浅海的深浅。"""
    rgb = (np.asarray(raster, np.float32) / 255) ** 2.2
    grey = rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)

    # 地图用的是淡彩。真从太空看下去,植被是暗绿、荒漠是土黄,海几乎是黑的。
    deep = (np.clip((grey - 0.15) / 0.3, 0, 1) ** 1.6)[..., None]
    sea = np.array([0.003, 0.011, 0.034]) * (1 - deep) + np.array([0.014, 0.1, 0.16]) * deep
    green = np.clip((rgb[..., 1] - rgb[..., 0]) * 5 + 0.35, 0, 1)[..., None]
    ice = np.clip((rgb.min(-1) - 0.62) / 0.22, 0, 1)[..., None]
    ground = grey[..., None] ** 1.7 * (np.array([0.26, 0.36, 0.13]) * green * 0.62 + np.array([0.78, 0.53, 0.3]) * (1 - green))
    # 荒漠比林子亮,地图上两边差不多亮。
    ground *= 0.72 + 0.6 * np.clip((rgb[..., 0] - 0.55) * 2.2, 0, 1)[..., None]
    ground = ground * (1 - ice) + ice * (0.18 + 0.75 * rgb)
    day = np.where(land[..., None] > 0.5, ground, sea)
    return (np.clip(day, 0, 1) ** (1 / 2.2) * 255).astype(np.uint8), deep[..., 0]
