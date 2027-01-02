"""把 Poly Haven 的 .hdr 天空转成游戏用的 JPG,并量出太阳方位、仰角和天光。

    python tools/sky/make_sky.py <in.hdr> <out.jpg> <比例> [红 绿 蓝]

线性值 / 比例 后按 sRGB 编码;地平线以下用地平线那一行填平(反正被地形挡住)。
末尾三个数给天空校色(有几张的蓝天拍得发紫)。
"""
import sys

import numpy as np
from PIL import Image


def read_hdr(path):
    data = open(path, 'rb').read()
    at = data.index(b'\n\n') + 2
    end = data.index(b'\n', at)
    _, h, _, w = data[at:end].split()
    h, w = int(h), int(w)
    at = end + 1
    rgbe = np.zeros((h, 4, w), np.uint8)
    for y in range(h):
        at += 4
        for c in range(4):
            x = 0
            while x < w:
                n = data[at]
                if n > 128:
                    rgbe[y, c, x:x + n - 128] = data[at + 1]
                    x += n - 128
                    at += 2
                else:
                    rgbe[y, c, x:x + n] = np.frombuffer(data, np.uint8, n, at + 1)
                    x += n
                    at += n + 1
    e = rgbe[:, 3].astype(np.float32)
    return rgbe[:, :3].transpose(0, 2, 1) * np.where(e > 0, np.exp2(e - 136), 0)[..., None]


def measure(sky):
    """太阳的 u 和仰角;去掉太阳之后照在平地上的天光。"""
    h, w, _ = sky.shape
    top = sky[:h // 2]
    light = top.mean(2)
    y, x = np.unravel_index(np.argmax(light), light.shape)
    lift = np.pi / 2 - (np.arange(h // 2) + 0.5) / h * np.pi
    turn = (np.arange(w) + 0.5) / w * 2 * np.pi
    a = np.sin(lift)[:, None] * np.sin(lift[y]) + np.cos(lift)[:, None] * np.cos(lift[y]) * np.cos(turn - turn[x])
    clear = np.where((a > np.cos(np.radians(4)))[..., None], 0, top)
    share = np.sin(lift) * np.cos(lift) * (np.pi / h) * (2 * np.pi / w)
    return (x + 0.5) / w, np.degrees(lift[y]), light.max(), (clear * share[:, None, None]).sum((0, 1))


def encode(sky, scale):
    c = np.clip(sky / scale, 0, 1)
    return np.where(c < 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


if __name__ == '__main__':
    source, out, scale = sys.argv[1], sys.argv[2], float(sys.argv[3])
    sky = read_hdr(source)
    u, lift, peak, ground = measure(sky)
    print(f'sun u {u:.4f}, elevation {lift:.1f}, peak {peak:.0f}, sky on ground {ground.round(3)}')
    if len(sys.argv) > 4:
        sky *= np.float32(sys.argv[4:7])
    half = sky.shape[0] // 2
    sky[half:] = sky[half - 1]
    Image.fromarray((encode(sky, scale) * 255 + 0.5).astype(np.uint8)).save(out, quality=85)
