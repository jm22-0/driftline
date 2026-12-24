"""人物模型:领奖的车手,看台前排的观众。不用任何现成模型。

    pip install numpy scikit-image fast-simplification
    python tools/figures/make_figures.py out.glb
    node tools/blender/pack.mjs out.glb public/models/figures.glb

身体是一堆圆台和椭球平滑融合成的距离场,抽等值面、减面,法线直接取距离场的梯度 —— 几百个
三角形也看得出衣褶。料子的交界沿着真正的分界线把三角形切开。米为单位,脚底在原点,脸朝 +Z。
每个顶点的 `_ZONE` 是它属于哪块料子(下面这一行的编号)。
"""
import json
import struct
import sys
from multiprocessing import Pool

import numpy as np
from fast_simplification import simplify
from skimage.measure import marching_cubes

SKIN, SHIRT, TROUSERS, HAIR, SHOE, TRIM, SHELL, GLASS, METAL = range(9)
V = lambda *a: np.array(a, float)


class Body:
    """一层层往上加零件。`k` 是和已有部分融合的圆滑半径。"""

    def __init__(self):
        self.parts = []

    def limb(self, a, b, ra, rb, zone, k=0.02, flat=None):
        self.parts.append(('limb', V(*a), V(*b), ra, rb, zone, k, flat))

    def ball(self, c, r, zone, k=0.02, tilt=0.0):
        self.parts.append(('ball', V(*c), V(*r), tilt, None, zone, k, None))

    def box(self, c, r, round_, zone, k=0.005):
        self.parts.append(('box', V(*c), V(*r), round_, None, zone, k, None))

    def field(self, p, zones=False):
        d = np.full(len(p), 9.0, np.float32)
        z = np.zeros(len(p), np.int8)
        for part in self.parts:
            kind = part[0]
            _, a, b, ra, rb, zone, k, flat = part
            if kind == 'limb':
                q = p - a
                axis = b - a
                h = np.clip(q @ axis / (axis @ axis), 0, 1)
                off = q - h[:, None] * axis
                if flat is not None:
                    off = off / np.array(flat)
                e = np.linalg.norm(off, axis=1) - (ra + (rb - ra) * h)
                if flat is not None:
                    e = e * min(flat)
            elif kind == 'ball':
                q = p - a
                if ra:
                    c, s = np.cos(ra), np.sin(ra)
                    q = np.stack([q[:, 0], q[:, 1] * c - q[:, 2] * s, q[:, 1] * s + q[:, 2] * c], 1)
                l = np.linalg.norm(q / b, axis=1)
                m = np.linalg.norm(q / (b * b), axis=1)
                e = l * (l - 1) / np.maximum(m, 1e-6)
            else:
                q = np.abs(p - a) - b + ra
                e = np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - ra
            h = np.clip(0.5 + 0.5 * (d - e) / k, 0, 1)
            if zones:
                z = np.where(e < d, zone, z)
            d = d * (1 - h) + e * h - k * h * (1 - h)
        if zones:
            return self.paint(p, z)
        return d - self.folds(p)

    stripes = False

    def paint(self, p, z):
        """赛车服:肩上一块、两侧各一道拼色。"""
        if not self.stripes:
            return z
        x, y = np.abs(p[:, 0]), p[:, 1]
        side = np.abs(p[:, 2]) < 0.034
        outer = ((y < 0.96) & (x > 0.13)) | ((x > 0.145) & (x < 0.19))
        yoke = (y > 1.36 - 0.35 * x) & (x < 0.2)
        return np.where((z == SHIRT) & ((side & outer & (y > 0.56) & (y < 1.36)) | yoke), TRIM, z)

    joints = ()
    crease = 0.0

    def folds(self, p):
        """关节附近的衣褶:绕着关节一圈圈的浅沟。"""
        out = np.zeros(len(p), np.float32)
        for c, axis, reach in self.joints:
            q = p - V(*c)
            near = np.exp(-(np.linalg.norm(q, axis=1) / reach) ** 2)
            u = V(*axis) / np.linalg.norm(axis)
            along = q @ u
            wobble = 0.012 * np.sin(p[:, 0] * 41 + p[:, 2] * 53)
            out += near * self.crease * np.sin((along + wobble) * 2 * np.pi / 0.045)
        return out


def person(pose, kit, build=1.0):
    """pose: 肘、手(左右各一)、膝和脚。kit: 'race' | 'fan'。左 = +X。"""
    b = Body()
    race = kit == 'race'
    top, legs = SHIRT, (SHIRT if race else TROUSERS)
    lean = pose.get('lean', 0.0)
    w = build
    # 坐着的人:胯落在椅面上,上身跟着下来。
    hip = V(0, 0.93, 0) + V(*pose.get('sit', (0, 0, 0)))
    chest = hip + V(0, 0.34, lean)
    neck = hip + V(0, 0.52, lean * 1.25)
    for s, side in ((1, 'l'), (-1, 'r')):
        foot = V(*pose.get('foot_' + side, (s * 0.13, 0.0, 0.0)))
        knee = V(*pose.get('knee_' + side, (s * 0.11, 0.5, 0.03)))
        top_leg = hip + V(s * 0.09, -0.02, 0)
        ankle = foot + V(0, 0.1, -0.02)
        b.limb(top_leg, knee, 0.088 * w, 0.062, legs, 0.03)
        b.limb(knee, ankle, 0.064, 0.052 if race else 0.058, legs, 0.04)
        b.ball(foot + V(0, 0.045, 0.045), (0.047, 0.045, 0.135), SHOE, 0.012)
        b.box(foot + V(0, 0.014, 0.045), (0.047, 0.014, 0.135), 0.012, TRIM if not race else SHOE, 0.004)
    b.limb(hip + V(-0.05, 0.02, 0), hip + V(0.05, 0.02, 0), 0.115 * w, 0.115 * w, legs, 0.06, (1, 1, 0.92))
    b.limb(hip + V(0, 0.09, 0), chest, 0.14 * w, 0.152 * w, top, 0.06, (1.14, 1, 0.8))
    b.limb(chest + V(-0.09, 0.08, 0), chest + V(0.09, 0.08, 0), 0.098, 0.098, top, 0.06, (1, 1, 0.95))
    if race:
        b.limb(hip + V(-0.03, 0.1, 0), hip + V(0.03, 0.1, 0), 0.146 * w, 0.146 * w, SHOE, 0.006, (1, 0.17, 0.82))
    for s, side in ((1, 'l'), (-1, 'r')):
        shoulder = chest + V(s * 0.185, 0.12, 0)
        elbow = V(*pose['elbow_' + side])
        hand = V(*pose['hand_' + side])
        b.limb(chest + V(s * 0.1, 0.13, 0), shoulder, 0.075, 0.066, top, 0.05)
        b.limb(shoulder, elbow, 0.064, 0.052, top, 0.04)
        way = (hand - elbow) / np.linalg.norm(hand - elbow)
        sleeve = elbow + (hand - elbow) * (0.95 if race or pose.get('long') else 0.12)
        if race or pose.get('long'):
            b.limb(elbow, sleeve, 0.052, 0.039, top, 0.045)
        else:
            b.limb(shoulder + (elbow - shoulder) * 0.6, elbow, 0.045, 0.043, SKIN, 0.006)
            b.limb(elbow, hand, 0.044, 0.029, SKIN, 0.03)
        flesh = SHOE if race else SKIN
        palm = hand + way * 0.045
        across = np.cross(way, V(0, 0, 1) if abs(way[2]) < 0.8 else V(0, 1, 0))
        across /= np.linalg.norm(across)
        if pose.get('fist_' + side):
            b.ball(palm, (0.042, 0.042, 0.042), flesh, 0.02)
        else:
            b.limb(hand, palm, 0.028, 0.034, flesh, 0.015)
            for f in range(4):
                root = palm + across * (f - 1.5) * 0.018 + way * 0.02
                b.limb(root, root + way * (0.075 - abs(f - 1.4) * 0.008) + across * (f - 1.5) * 0.004, 0.0105, 0.008, flesh, 0.006)
            b.limb(palm - across * 0.025, palm - across * 0.062 + way * 0.035, 0.012, 0.009, flesh, 0.01)
    head = neck + V(0, 0.145 if race else 0.14, 0.022 + lean * 0.3)
    b.limb(neck + V(0, -0.06, -0.015), head + V(0, -0.06, -0.012), 0.066 * w, 0.058, top if race else SKIN, 0.012)
    b.limb(neck + V(-0.02, -0.035, 0), neck + V(0.02, -0.035, 0), 0.068, 0.068, TRIM if race else top, 0.012, (1, 0.4, 1))
    if race:
        b.ball(head + V(0, 0.015, -0.008), (0.128, 0.142, 0.156), SHELL, 0.004)
        b.ball(head + V(0, -0.062, 0.05), (0.098, 0.066, 0.118), SHELL, 0.05)
        b.ball(head + V(0, 0.024, 0.026), (0.122, 0.057, 0.139), GLASS, 0.003)
        b.ball(head + V(0, 0.098, -0.03), (0.034, 0.066, 0.125), TRIM, 0.004)
    else:
        b.ball(head + V(0, 0.02, -0.008), (0.08, 0.104, 0.098), SKIN, 0.01)
        b.ball(head + V(0, -0.045, 0.028), (0.058, 0.058, 0.06), SKIN, 0.03)
        b.limb(head + V(0, 0.018, 0.084), head + V(0, -0.012, 0.1), 0.008, 0.012, SKIN, 0.012)
        for s in (1, -1):
            b.ball(head + V(s * 0.076, 0.0, -0.005), (0.012, 0.03, 0.019), SKIN, 0.006)
            b.ball(head + V(s * 0.032, 0.014, 0.084), (0.012, 0.007, 0.007), HAIR, 0.002)
        b.limb(head + V(-0.018, -0.05, 0.08), head + V(0.018, -0.05, 0.08), 0.005, 0.005, TRIM, 0.003)
        style = pose.get('hair', 'short')
        if style == 'cap':
            b.ball(head + V(0, 0.055, -0.01), (0.09, 0.08, 0.108), TRIM, 0.004)
            b.ball(head + V(0, 0.058, 0.115), (0.07, 0.009, 0.075), TRIM, 0.006, 0.12)
        else:
            b.ball(head + V(0, 0.052, -0.022), (0.088, 0.086, 0.1), HAIR, 0.006)
            if style == 'long':
                b.limb(head + V(0, 0.02, -0.055), head + V(0, -0.14, -0.075), 0.07, 0.05, HAIR, 0.03, (1.15, 1, 0.6))
    b.stripes = race
    b.crease = 0.0032 if race else 0.0026
    b.joints = [(pose.get('knee_' + a, (s * 0.11, 0.5, 0.03)), (0, 1, 0), 0.1) for s, a in ((1, 'l'), (-1, 'r'))]
    b.joints += [((s * 0.12, 0.15, 0), (0, 1, 0), 0.07) for s in (1, -1)]
    b.joints += [(tuple(hip + V(0, 0.13, 0.02)), (0, 1, 0.2), 0.12)]
    for s, a in ((1, 'l'), (-1, 'r')):
        e, h = V(*pose['elbow_' + a]), V(*pose['hand_' + a])
        if race or pose.get('long'):
            b.joints.append((e, h - e, 0.075))
    return b


def trophy(b, at):
    x, y, z = at
    b.limb((x, y - 0.09, z), (x, y - 0.06, z), 0.052, 0.048, TRIM, 0.004)
    b.limb((x, y - 0.06, z), (x, y + 0.05, z), 0.018, 0.016, METAL, 0.012)
    b.limb((x, y + 0.08, z), (x, y + 0.24, z), 0.042, 0.082, METAL, 0.02)
    b.ball((x, y + 0.25, z), (0.088, 0.045, 0.088), METAL, 0.004)
    b.ball((x, y + 0.31, z), (0.016, 0.022, 0.016), METAL, 0.01)
    for s in (1, -1):
        b.limb((x + s * 0.06, y + 0.09, z), (x + s * 0.115, y + 0.16, z), 0.009, 0.009, METAL, 0.008)
        b.limb((x + s * 0.115, y + 0.16, z), (x + s * 0.08, y + 0.23, z), 0.009, 0.009, METAL, 0.008)


UP = {'elbow_l': (0.33, 1.6, 0.03), 'hand_l': (0.3, 1.86, 0.06), 'elbow_r': (-0.33, 1.6, 0.03), 'hand_r': (-0.3, 1.86, 0.06)}
SEAT = {'sit': (0, -0.41, -0.16), 'foot_l': (0.14, 0, 0.17), 'foot_r': (-0.13, 0, 0.21), 'knee_l': (0.15, 0.5, 0.27), 'knee_r': (-0.14, 0.5, 0.28)}
STEP = {'foot_l': (0.15, 0, 0.06), 'foot_r': (-0.14, 0, -0.07), 'knee_l': (0.125, 0.5, 0.07), 'knee_r': (-0.12, 0.5, 0.0)}


def figures():
    # 冠军:一手举奖杯,一手握拳。
    p = {**STEP, **UP, 'fist_l': 1, 'fist_r': 1, 'hand_r': (-0.27, 1.86, 0.05)}
    b = person(p, 'race')
    trophy(b, (-0.26, 2.02, 0.05))
    yield 'first', b, 9000
    p = {**STEP, 'elbow_l': (0.34, 1.55, 0.05), 'hand_l': (0.33, 1.82, 0.08), 'fist_l': 1, 'elbow_r': (-0.27, 1.1, -0.05), 'hand_r': (-0.2, 0.94, 0.1), 'fist_r': 1}
    yield 'second', person(p, 'race'), 8000
    p = {'elbow_l': (0.27, 1.12, 0.09), 'hand_l': (0.06, 1.22, 0.29), 'elbow_r': (-0.27, 1.12, 0.09), 'hand_r': (-0.05, 1.22, 0.31), 'foot_l': (0.12, 0, 0), 'foot_r': (-0.16, 0, 0.03)}
    yield 'third', person(p, 'race'), 8000
    yield 'fan_stand', person({**STEP, 'elbow_l': (0.27, 1.11, -0.02), 'hand_l': (0.24, 0.88, 0.1), 'elbow_r': (-0.27, 1.11, -0.02), 'hand_r': (-0.23, 0.89, 0.12)}, 'fan', 1.04), 1500
    yield 'fan_cheer', person({**UP, **STEP, 'fist_l': 1, 'hair': 'cap'}, 'fan'), 1500
    yield 'fan_clap', person({'elbow_l': (0.26, 1.14, 0.1), 'hand_l': (0.05, 1.28, 0.29), 'elbow_r': (-0.26, 1.14, 0.1), 'hand_r': (-0.05, 1.28, 0.3), 'long': 1, 'hair': 'long'}, 'fan', 0.94), 1500
    b = person({**STEP, 'elbow_l': (0.24, 1.2, 0.15), 'hand_l': (0.07, 1.5, 0.3), 'elbow_r': (-0.24, 1.2, 0.15), 'hand_r': (-0.07, 1.5, 0.3), 'long': 1}, 'fan', 1.08)
    b.box((0, 1.57, 0.335), (0.078, 0.04, 0.006), 0.005, GLASS, 0.002)
    yield 'fan_phone', b, 1500
    yield 'fan_folded', person({**STEP, 'elbow_l': (0.26, 1.13, 0.06), 'hand_l': (-0.1, 1.17, 0.17), 'elbow_r': (-0.26, 1.13, 0.06), 'hand_r': (0.1, 1.2, 0.2), 'long': 1, 'hair': 'cap'}, 'fan', 1.1), 1500
    yield 'fan_sit', person({**SEAT, 'lean': 0.05, 'elbow_l': (0.27, 0.72, -0.08), 'hand_l': (0.15, 0.585, 0.12), 'elbow_r': (-0.27, 0.72, -0.08), 'hand_r': (-0.14, 0.585, 0.13)}, 'fan', 1.04), 1300
    yield 'fan_sit_clap', person({**SEAT, 'lean': 0.03, 'elbow_l': (0.26, 0.73, -0.03), 'hand_l': (0.05, 0.88, 0.16), 'elbow_r': (-0.26, 0.73, -0.03), 'hand_r': (-0.05, 0.88, 0.17), 'long': 1, 'hair': 'long'}, 'fan', 0.96), 1300
    yield 'fan_sit_cheer', person({**SEAT, 'elbow_l': (0.32, 1.17, -0.1), 'hand_l': (0.29, 1.43, -0.07), 'fist_l': 1, 'elbow_r': (-0.31, 1.18, -0.1), 'hand_r': (-0.3, 1.44, -0.07), 'hair': 'cap'}, 'fan', 1.08), 1300


def build(body, faces, step):
    lo, hi = V(-0.55, -0.02, -0.3), V(0.55, 2.34, 0.5)
    shape = tuple(int(np.ceil(n)) + 1 for n in (hi - lo) / step)
    axes = [lo[i] + np.arange(shape[i]) * step for i in range(3)]
    grid = np.stack(np.meshgrid(*axes, indexing='ij'), -1).reshape(-1, 3).astype(np.float32)
    d = np.concatenate([body.field(c) for c in np.array_split(grid, 40)]).reshape(shape)
    v, f, _, _ = marching_cubes(d, 0, spacing=(step,) * 3)
    v = (v + lo).astype(np.float32)
    v, f = simplify(v, f.astype(np.int32), target_count=faces, agg=3)
    v, f = split(body, v.astype(np.float32), f.astype(np.int64))
    e = 0.0025 if faces > 4000 else 0.006
    n = np.stack([body.field(v + np.eye(3)[i] * e) - body.field(v - np.eye(3)[i] * e) for i in range(3)], 1)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    zone = body.field((v[f].mean(1) - 0.001 * n[f].mean(1)), True)
    # 交界处顶点分开,颜色才不会糊在一起。
    corner = f.reshape(-1) * 16 + np.repeat(zone, 3)
    keys, index = np.unique(corner, return_inverse=True)
    src = keys // 16
    facing = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    index = index.reshape(-1, 3)
    if (facing * n[f].mean(1)).sum() < 0:
        index = index[:, ::-1]
    return v[src].astype('<f4'), n[src].astype('<f4'), (keys % 16).astype('<f4'), index.astype('<u4')


def split(body, v, f):
    """横跨两种料子的三角形沿分界线切开。"""
    zone = body.field(v, True)
    edges = np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), 1)
    edges = np.unique(edges[zone[edges[:, 0]] != zone[edges[:, 1]]], axis=0)
    lo, hi = v[edges[:, 0]].copy(), v[edges[:, 1]].copy()
    first = zone[edges[:, 0]]
    for _ in range(9):
        mid = (lo + hi) / 2
        same = (body.field(mid, True) == first)[:, None]
        lo, hi = np.where(same, mid, lo), np.where(same, hi, mid)
    at = {(int(a), int(b)): len(v) + i for i, (a, b) in enumerate(edges)}
    out, extra = [], []
    base = len(v) + len(edges)
    for t in f:
        marks = [at.get((int(min(t[i], t[(i + 1) % 3])), int(max(t[i], t[(i + 1) % 3])))) for i in range(3)]
        cuts = [i for i in range(3) if marks[i] is not None]
        if len(cuts) == 2:
            # 两刀之间的那个角单独一块。
            k = next(i for i in range(3) if marks[i] is not None and marks[i - 1] is not None)
            a, b, c = t[k], t[(k + 1) % 3], t[(k + 2) % 3]
            p, q = marks[k], marks[k - 1]
            out += [(a, p, q), (p, b, c), (p, c, q)]
        elif len(cuts) == 3:
            m = base + len(extra)
            extra.append(v[t].mean(0))
            for i in range(3):
                out += [(t[i], marks[i], m), (marks[i], t[(i + 1) % 3], m)]
        else:
            out.append(tuple(t))
    grown = np.concatenate([v, (lo + hi) / 2, np.array(extra, np.float32).reshape(-1, 3)])
    return grown.astype(np.float32), np.array(out, np.int64)


def save(path, items):
    blob, views, accessors, meshes, nodes = b'', [], [], [], []

    def add(data, kind, comp, target):
        nonlocal blob
        views.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': data.nbytes, 'target': target})
        acc = {'bufferView': len(views) - 1, 'componentType': comp, 'count': len(data) if kind != 'SCALAR' or data.ndim == 1 else data.size, 'type': kind}
        if kind == 'VEC3':
            acc['min'], acc['max'] = data.min(0).tolist(), data.max(0).tolist()
        accessors.append(acc)
        blob += data.tobytes()
        return len(accessors) - 1

    for name, (v, n, z, i) in items:
        attrs = {'POSITION': add(v, 'VEC3', 5126, 34962), 'NORMAL': add(n, 'VEC3', 5126, 34962), '_ZONE': add(z, 'SCALAR', 5126, 34962)}
        meshes.append({'name': name, 'primitives': [{'attributes': attrs, 'indices': add(i.reshape(-1), 'SCALAR', 5125, 34963)}]})
        nodes.append({'name': name, 'mesh': len(meshes) - 1})
    doc = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': list(range(len(nodes)))}], 'nodes': nodes, 'meshes': meshes,
           'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': len(blob)}]}
    text = json.dumps(doc).encode()
    text += b' ' * (-len(text) % 4)
    blob += b'\0' * (-len(blob) % 4)
    with open(path, 'wb') as out:
        out.write(struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(blob)))
        out.write(struct.pack('<I4s', len(text), b'JSON') + text + struct.pack('<I4s', len(blob), b'BIN\0') + blob)


if __name__ == '__main__':
    done, jobs = [], []
    for name, body, faces in figures():
        jobs.append((name, body, faces, 0.006 if faces > 4000 else 0.009))
    with Pool(3) as pool:
        for (name, *_), mesh in zip(jobs, pool.starmap(build, [j[1:] for j in jobs])):
            print(name, len(mesh[0]), 'vertices', len(mesh[3]), 'faces')
            done.append((name, mesh))
    save(sys.argv[1], done)
