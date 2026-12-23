"""第一人称座舱的建模脚本(Blender 5.2,`pip install bpy==5.2.6`,需要 Python 3.13)。

    python tools/blender/cockpit.py public/models/cockpit.glb [预览图.png]

参照 Alpine A110 的内饰照片建模:平底方向盘(圆形大气囊盖、银色按键辐条、V 形下辐条、红色
模式钮)、固定在转向柱上的拨片、两个圆并在一起的仪表框、屏幕下一排琴键拨杆、梯形出风口、
八角空调面板、悬空中控和三角排列的 D/N/R、车身色门板框里的菱格软包、蓝色缝线。
没有用任何现成模型,也没有照搬车标。加 `--fast` 跳过烘焙和预览图,只看网格。

坐标直接用游戏里的车体坐标:+X 车左、+Y 上、+Z 车头。改了 `src/gfx/carBody.ts` 里玩家车的
座舱尺寸,这里的 `CABIN` 表要跟着改(`tests/unit/cockpit.test.ts` 会查)。
"""

import math
import random

import numpy as np
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

FAST = "--fast" in sys.argv
ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
OUT = ARGS[0]
PREVIEW = ARGS[1] if len(ARGS) > 1 else None
random.seed(7)

# z: (车肩高, 车顶高, 座舱半宽)
CABIN = [
    (-1.0, 0.484, 0.691, 0.665), (-0.8, 0.465, 0.734, 0.707), (-0.6, 0.450, 0.769, 0.737),
    (-0.4, 0.436, 0.790, 0.750), (-0.2, 0.424, 0.799, 0.758), (0.0, 0.417, 0.801, 0.763),
    (0.2, 0.412, 0.774, 0.765), (0.4, 0.408, 0.716, 0.758), (0.6, 0.403, 0.619, 0.740),
    (0.8, 0.396, 0.521, 0.713), (1.0, 0.387, 0.415, 0.665),
]
FLOOR = -0.25
X = 0.3
EYE = Vector((X, 0.575, -0.36))
HUB = Vector((X, 0.335, 0.27))
TILT = 0.36
RIM = 0.178


def cabin(z, col):
    for a, b in zip(CABIN, CABIN[1:]):
        if a[0] <= z <= b[0]:
            t = (z - a[0]) / (b[0] - a[0])
            return a[col] + (b[col] - a[col]) * t
    return (CABIN[0] if z < CABIN[0][0] else CABIN[-1])[col]


sill = lambda z: cabin(z, 1)
roof = lambda z: cabin(z, 2)
width = lambda z: cabin(z, 3)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# ── 材质:名字是和 `src/gfx/cockpit.ts` 的约定,纹理在运行时按名字接上 ──
MATS = {
    "suede": ((0.016, 0.016, 0.018), 0.95, 0), "leather": ((0.024, 0.023, 0.023), 0.55, 0),
    "quilt": ((0.03, 0.029, 0.029), 0.6, 0), "carpet": ((0.026, 0.026, 0.028), 1, 0),
    "plastic": ((0.014, 0.014, 0.015), 0.5, 0), "gloss": ((0.005, 0.005, 0.006), 0.12, 0),
    "carbon": ((0.03, 0.031, 0.034), 0.28, 0), "alu": ((0.62, 0.63, 0.65), 0.32, 1), "chrome": ((0.8, 0.81, 0.83), 0.12, 1),
    "darkalu": ((0.14, 0.145, 0.155), 0.38, 1), "thread": ((0.03, 0.17, 0.62), 0.8, 0),
    "amber": ((0.6, 0.2, 0.02), 0.5, 0), "paint": ((0.03, 0.2, 0.5), 0.3, 0), "glove": ((0.02, 0.042, 0.115), 0.85, 0),
    "suit": ((0.022, 0.034, 0.075), 0.9, 0), "trim": ((0.5, 0.5, 0.49), 0.8, 0),
    "red": ((0.5, 0.012, 0.01), 0.35, 0), "ink": ((0.6, 0.6, 0.6), 0.6, 0),
    "badge": ((0.01, 0.1, 0.62), 0.25, 1), "mirror": ((0.75, 0.78, 0.8), 0.03, 1), "belt": ((0.02, 0.09, 0.36), 0.85, 0),
}
mats = {}
for name, (color, rough, metal) in MATS.items():
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    mats[name] = m

parts = {"still": [], "wheel": [], "arm": [], "body": [], "seat": []}
group = "still"


def apply(o):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    old = o.data
    if o.type != "MESH":
        n = bpy.data.objects.new(o.name, me)
        scene.collection.objects.link(n)
        n.matrix_world = o.matrix_world
        bpy.data.objects.remove(o)
        return n
    o.modifiers.clear()
    o.data = me
    bpy.data.meshes.remove(old)
    return o


def obj(verts, faces, mat, smooth=35, bevel=0, segments=3, subsurf=0, solidify=0):
    """网格 → 法线朝外、倒角/细分、按角度平滑。"""
    me = bpy.data.meshes.new(mat)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    o = bpy.data.objects.new(mat, me)
    scene.collection.objects.link(o)
    me.materials.append(mats[mat])
    # 先取消别的选择:编辑模式会连着上一个还选中的物体一起改,单面的软包会被翻个面。
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    if solidify:
        s = o.modifiers.new("s", "SOLIDIFY")
        s.thickness = solidify
    if bevel:
        b = o.modifiers.new("b", "BEVEL")
        b.width = bevel
        b.segments = segments
        b.limit_method = "ANGLE"
        b.angle_limit = math.radians(40)
        b.harden_normals = False
    if subsurf:
        s = o.modifiers.new("u", "SUBSURF")
        s.levels = subsurf
    if bevel or subsurf or solidify:
        o = apply(o)
    finish(o, smooth)
    return o


def finish(o, smooth):
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(smooth))
    parts[group].append(o)


def loft(rings, mat, closed=True, caps=True, **kw):
    n = len(rings[0])
    verts = [p for r in rings for p in r]
    faces = []
    for i in range(len(rings) - 1):
        for j in range(n if closed else n - 1):
            a, b = i * n + j, i * n + (j + 1) % n
            faces.append((a, b, b + n, a + n))
    if caps and closed:
        faces.append(tuple(range(n)))
        faces.append(tuple(range((len(rings) - 1) * n, len(rings) * n)))
    return obj(verts, faces, mat, **kw)


def lin(a, b, n):
    return [a + (b - a) * i / n for i in range(n + 1)]


def across(xs, profile, mat, **kw):
    """沿 X 放样,profile(x) 给 (z, y)。"""
    return loft([[Vector((x, y, z)) for z, y in profile(x)] for x in xs], mat, **kw)


def rrect(w, h, r, n=5):
    out = []
    for sx, sy, a0 in ((1, 1, 0), (-1, 1, 1), (-1, -1, 2), (1, -1, 3)):
        for i in range(n + 1):
            a = (a0 + i / n) * math.pi / 2
            out.append((sx * (w / 2 - r) + math.cos(a) * r, sy * (h / 2 - r) + math.sin(a) * r))
    return out


def slab(w, h, d, r, mat, at, rx=0, ry=0, bevel=0.002, **kw):
    """正面朝驾驶员(−z)的圆角板;at 是正面中心。"""
    m = Matrix.Translation(at) @ Matrix.Rotation(ry, 4, "Y") @ Matrix.Rotation(rx, 4, "X")
    rings = [[m @ Vector((x, y, z)) for x, y in rrect(w, h, r)] for z in (0, d)]
    return loft(rings, mat, bevel=bevel, **kw)


def lathe(profile, mat, at, axis=(0, 0, -1), n=40, **kw):
    """profile: [(半径, 沿轴距离)],轴默认朝驾驶员。"""
    q = Vector((0, 0, 1)).rotation_difference(Vector(axis))
    rings = [[Vector(at) + q @ Vector((math.cos(t) * r, math.sin(t) * r, h)) for t in (k / n * math.tau for k in range(n))] for r, h in profile]
    return loft(rings, mat, **kw)


def tube(points, radius, mat, radii=None, cyclic=False, sides=4, res=8):
    cu = bpy.data.curves.new("c", "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = radius
    cu.bevel_resolution = sides
    cu.resolution_u = res
    cu.use_fill_caps = True
    s = cu.splines.new("NURBS" if len(points) > 3 else "POLY")
    s.points.add(len(points) - 1)
    for i, p in enumerate(points):
        s.points[i].co = (*p, 1)
        s.points[i].radius = radii[i] if radii else 1
    s.use_cyclic_u = cyclic
    s.use_endpoint_u = not cyclic
    s.order_u = 4 if len(points) > 3 else 2
    o = bpy.data.objects.new("c", cu)
    scene.collection.objects.link(o)
    o = apply(o)
    o.data.materials.clear()
    o.data.materials.append(mats[mat])
    finish(o, 60)
    return o


def stitches(path, normal, mat="thread", pitch=0.0062, length=0.0042, r=0.00062):
    """沿折线一针一针地排线脚。path: [Vector],normal(i) 是离开皮面的方向。"""
    total = [0]
    for a, b in zip(path, path[1:]):
        total.append(total[-1] + (b - a).length)
    verts, faces = [], []
    s, k = pitch / 2, 0
    while s < total[-1]:
        while total[k + 1] < s:
            k += 1
        a, b = path[k], path[k + 1]
        t = (s - total[k]) / max(1e-9, total[k + 1] - total[k])
        d = (b - a).normalized()
        c = a.lerp(b, t)
        up = normal(k).normalized()
        side = d.cross(up).normalized()
        base = len(verts)
        for u, h in ((-0.5, 0.25), (-0.3, 1), (0.3, 1), (0.5, 0.25)):
            for v in (-1, 0, 1):
                verts.append(c + d * u * length + side * v * r + up * r * (h if v == 0 else h * 0.35))
        for i in range(3):
            for j in range(2):
                q = base + i * 3 + j
                faces.append((q, q + 1, q + 4, q + 3))
        s += pitch
    return obj(verts, faces, mat, smooth=80)


def move(objs, m):
    for o in objs:
        o.data.transform(m)
        if m.determinant() < 0:
            o.data.flip_normals()


def quilt(grid, mat, pitch, depth):
    """grid[i][j] = (点, 法向, u, v),u/v 是米。菱格:沿两组斜线压下去。"""
    rows, cols = len(grid), len(grid[0])
    verts = []
    for i, row in enumerate(grid):
        for j, (p, n, u, v) in enumerate(row):
            a = abs(math.sin((u + v) / pitch * math.pi))
            b = abs(math.sin((u - v) / pitch * math.pi))
            edge = min(1, min(i, rows - 1 - i) / 3, min(j, cols - 1 - j) / 3)
            verts.append(p + n * depth * (math.sin(min(a, b) * math.pi / 2) ** 0.6 * edge - (1 - edge) * 0.4))
    faces = [(i * cols + j, i * cols + j + 1, (i + 1) * cols + j + 1, (i + 1) * cols + j) for i in range(rows - 1) for j in range(cols - 1)]
    # 单面片:朝向按给定法向定,不能交给"朝外"的自动判断。整片累计,单看一格会碰上沟边的陡坡。
    facing = 0
    for f in faces:
        p, q, r, t = (verts[i] for i in f)
        facing += (r - p).cross(t - q).dot(grid[f[0] // cols][f[0] % cols][1])
    if facing < 0:
        faces = [f[::-1] for f in faces]
    me = bpy.data.meshes.new(mat)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    o = bpy.data.objects.new(mat, me)
    scene.collection.objects.link(o)
    me.materials.append(mats[mat])
    finish(o, 80)
    return o


# ══ 仪表台 ══════════════════════════════════════════════════════════
HALF = 0.71
nose = lambda x: 0.475 + 0.055 * (x / HALF) ** 2
fall = lambda x: 0.02 * (x / HALF) ** 4
xs = lin(-HALF, HALF, 56)


def top_pad(x):
    z, y = nose(x), -fall(x)
    end = 0.95 - 0.2 * (x / HALF) ** 2
    return [
        (end, 0.388 + y), (z + 0.2, 0.398 + y), (z + 0.09, 0.4 + y), (z + 0.045, 0.396 + y), (z + 0.02, 0.386 + y),
        (z + 0.005, 0.37 + y), (z, 0.352 + y), (z + 0.004, 0.336 + y), (z + 0.018, 0.325 + y), (z + 0.05, 0.32 + y), (end, 0.31 + y),
    ]


across(xs, top_pad, "leather", smooth=50)
for dz, h in ((0.058, 0.3985), (0.049, 0.3972)):
    path = [Vector((x, h - fall(x), nose(x) + dz)) for x in lin(-HALF + 0.02, HALF - 0.02, 80)]
    stitches(path, lambda i: Vector((0, 1, -0.2)))
# 副驾前面一整块包皮,往下收到一道亮银饰条。
across(xs, lambda x: [(nose(x) + 0.014, 0.324 - fall(x)), (nose(x) + 0.004, 0.31 - fall(x)), (nose(x) + 0.001, 0.28 - fall(x)), (nose(x) + 0.004, 0.245 - fall(x)), (nose(x) + 0.012, 0.226 - fall(x)), (nose(x) + 0.08, 0.226 - fall(x)), (nose(x) + 0.08, 0.324 - fall(x))], "leather", smooth=60)
across(xs, lambda x: [(nose(x) + 0.01, 0.227 - fall(x)), (nose(x) - 0.002, 0.2225 - fall(x)), (nose(x) - 0.004, 0.217 - fall(x)), (nose(x) + 0.001, 0.2125 - fall(x)), (nose(x) + 0.03, 0.212 - fall(x)), (nose(x) + 0.03, 0.227 - fall(x))], "alu", smooth=50)
# 膝部:包皮,往前收。
across(xs, lambda x: [(nose(x) + 0.012, 0.2115 - fall(x)), (nose(x) + 0.014, 0.185), (nose(x) + 0.042, 0.15), (nose(x) + 0.12, 0.118), (nose(x) + 0.26, 0.1), (nose(x) + 0.26, 0.2115 - fall(x))], "leather", smooth=60)
stitches([Vector((x, 0.236 - fall(x), nose(x) + 0.0068)) for x in lin(-HALF + 0.02, HALF - 0.02, 60)], lambda i: Vector((0, -0.3, -1)))
# 两条皮带扣在包皮上。
for x0 in (-0.24, -0.43):
    face = [(0.045, 0.3985), (0.02, 0.3885), (0.004, 0.3715), (-0.0012, 0.352), (0.002, 0.334), (0.0025, 0.31), (-0.0005, 0.28), (0.0025, 0.247), (0.0095, 0.229)]
    for w0, w1, lift, mat in ((-0.017, 0.017, 0.0032, "suede"),):
        band = [[Vector((x0 + w, y - fall(x0) + (lift if z > 0.03 else lift * 0.4), nose(x0) + z - (0 if z > 0.03 else lift))) for w in lin(w0, w1, 4)] for z, y in face]
        back = [[Vector((x0 + w, y - fall(x0) - 0.004, nose(x0) + z + 0.006)) for w in lin(w1, w0, 4)] for z, y in face]
        loft([a + b for a, b in zip(band, back)], mat, smooth=60)
    for w in (-0.0135, 0.0135):
        stitches([Vector((x0 + w, y - fall(x0) + (0.0034 if z > 0.03 else 0.0013), nose(x0) + z - (0 if z > 0.03 else 0.0034))) for z, y in face], lambda i: Vector((0, 0.3, -1)) if i > 1 else Vector((0, 1, -0.3)))
    lathe([(0.0062, 0), (0.0062, 0.003), (0.004, 0.0042)], "chrome", (x0, 0.3915 - fall(x0), nose(x0) + 0.022), (0, 0.75, -0.65), n=20)


def vent(x, y, z, r=0.037):
    ax = Vector((-0.28 if x > 0 else 0.28, 0.1, -1)).normalized()
    q = Vector((0, 0, 1)).rotation_difference(ax)
    c = Vector((x, y, z))
    lathe([(r + 0.022, -0.05), (r + 0.02, -0.004), (r + 0.014, 0.004), (r + 0.007, 0.006), (r + 0.004, 0.0)], "leather", c, ax, caps=False, smooth=60)
    lathe([(r + 0.006, 0.0), (r + 0.0065, 0.008), (r + 0.003, 0.0115), (r - 0.001, 0.009), (r - 0.002, -0.004)], "chrome", c, ax, caps=False, smooth=60)
    lathe([(r - 0.001, 0.004), (r - 0.002, -0.03), (0.002, -0.031)], "gloss", c, ax, caps=False)
    for k in range(-2, 3):
        dy = k * 0.0125
        w = math.sqrt(max(0, (r - 0.003) ** 2 - dy * dy))
        ring = lambda u: [c + q @ Vector((u, dy + a, b)) for a, b in ((-0.003, 0.002), (-0.002, 0.003), (0.0045, -0.013), (0.0035, -0.0145))]
        loft([ring(-w), ring(w)], "plastic")
    # 中间的叉形连杆。
    for a in (0.7, math.pi - 0.7):
        d = Vector((math.cos(a), math.sin(a), 0))
        tube([c + q @ (d * t * (r - 0.003) + Vector((0, 0, 0.0055))) for t in (-1, -0.4, 0.4, 1)], 0.0024, "alu", radii=[0.8, 1.2, 1.2, 0.8], sides=2, res=3)
    lathe([(0.0085, 0.002), (0.0085, 0.008), (0.0068, 0.0098), (0.002, 0.0102)], "chrome", c, ax, n=24)


for x in (0.632, -0.632):
    vent(x, 0.338, nose(x) - 0.012)

# ══ 仪表罩 ══════════════════════════════════════════════════════════
def arch(w, h, z, t, y0=0.338, n=30, dy=0):
    pts = []
    for i in range(n + 1):
        a = i / n * math.pi
        c, s = math.cos(a), math.sin(a)
        pts.append(Vector((X + math.copysign(abs(c) ** 0.5, c) * w, y0 + s ** 0.55 * h + dy, z)))
    inner = []
    for i in range(n + 1):
        a = (1 - i / n) * math.pi
        c, s = math.cos(a), math.sin(a)
        inner.append(Vector((X + math.copysign(abs(c) ** 0.5, c) * (w - t), y0 + s ** 0.55 * (h - t) + dy, z)))
    return pts + inner


# 罩子上盖是碳纤维,前缘一圈翻毛皮。
loft([arch(0.166, 0.1355, 0.4, 0.011), arch(0.168, 0.138, 0.404, 0.0135), arch(0.168, 0.137, 0.43, 0.0135), arch(0.169, 0.132, 0.52, 0.0135), arch(0.172, 0.1, 0.62, 0.0135), arch(0.172, 0.066, 0.7, 0.0135)], "carbon", smooth=60)
loft([arch(0.163, 0.132, 0.39, 0.004), arch(0.1672, 0.1372, 0.392, 0.012), arch(0.1685, 0.1385, 0.398, 0.0145), arch(0.1685, 0.1385, 0.405, 0.0145)], "leather", smooth=60)
hood = arch(0.1687, 0.1387, 0.3985, 0.0135)[2:29]
stitches(hood, lambda i: (hood[i] - Vector((X, 0.35, 0.44))))
# 两个圆并在一起的开口:上沿平、下沿中间拱起来。
DIAL_Y, DIAL_X, DIAL_R = 0.405, 0.08, 0.0655


def goggles(grow, z):
    pts = []
    for s in (1, -1):
        a = lin(100, -118, 30) if s > 0 else lin(-62, -280, 30)
        for d in a:
            t = math.radians(d)
            pts.append(Vector((X + s * DIAL_X + math.cos(t) * (DIAL_R + grow), DIAL_Y + math.sin(t) * (DIAL_R + grow), z)))
    return pts


loft([goggles(0.004, 0.402), goggles(0.0, 0.4065), goggles(-0.002, 0.45)], "gloss", caps=False, smooth=60)
# 开口外面到罩子内壁之间的面板。
face = goggles(0.004, 0.402)
outer = []
for p in face:
    d = Vector((p.x - X, p.y - DIAL_Y, 0))
    outer.append(Vector((X + max(-0.158, min(0.158, d.x * 1.12)), max(0.325, min(0.4735, DIAL_Y + d.y * 1.35)), 0.408)))
loft([face, outer], "plastic", caps=False, smooth=50)
rim_line = goggles(0.0035, 0.4005)
tube([rim_line[i] for i in range(3, 59, 2)], 0.0021, "chrome", sides=3, res=4)
slab(0.05, 0.007, 0.004, 0.003, "chrome", (X, 0.4685, 0.399), bevel=0.0012)
slab(0.32, 0.15, 0.02, 0.02, "gloss", (X, 0.4, 0.4535), bevel=0.003)
slab(0.31, 0.03, 0.09, 0.01, "leather", (X, 0.331, 0.4), rx=0.25, bevel=0.004)

# ══ 中控屏与旋钮 ════════════════════════════════════════════════════
slab(0.2, 0.124, 0.011, 0.012, "gloss", (0, 0.405, 0.452), rx=-0.16, bevel=0.002)
slab(0.203, 0.127, 0.006, 0.0135, "alu", (0, 0.4047, 0.4555), rx=-0.16, bevel=0.0015)
slab(0.09, 0.06, 0.06, 0.012, "plastic", (0, 0.36, 0.475), bevel=0.004)


def octagon(w, h, c):
    return [(w / 2, h / 2 - c), (w / 2 - c, h / 2), (-w / 2 + c, h / 2), (-w / 2, h / 2 - c), (-w / 2, -h / 2 + c), (-w / 2 + c, -h / 2), (w / 2 - c, -h / 2), (w / 2, -h / 2 + c)]


def frame(rings, mat, at, rx=0, **kw):
    m = Matrix.Translation(at) @ Matrix.Rotation(rx, 4, "X")
    return loft([[m @ Vector((x, y, z)) for x, y in octagon(w, h, c)] for w, h, c, z in rings], mat, **kw)


# 屏幕下面一排五个琴键拨杆:银色、带滚花的唇口往外翘。
slab(0.206, 0.026, 0.04, 0.006, "gloss", (0, 0.3265, 0.463), bevel=0.002)
for i in range(5):
    x = (i - 2) * 0.0395
    prof = [(0.468, 0.336), (0.458, 0.3345), (0.444, 0.324), (0.4405, 0.3185), (0.4425, 0.3165), (0.448, 0.319), (0.46, 0.327), (0.468, 0.3285)]
    across([x - 0.0155, x - 0.0135, x + 0.0135, x + 0.0155], lambda _: prof, "alu", bevel=0.0008, segments=2)
    for k in range(9):
        slab(0.0014, 0.0045, 0.0012, 0.0004, "darkalu", (x + (k - 4) * 0.0028, 0.3212, 0.4412), rx=-0.6, bevel=0)
    slab(0.013, 0.0045, 0.0006, 0.0012, "red" if i == 2 else "ink", (x, 0.3298, 0.4509), rx=0.72, bevel=0)
    across([x + 0.0178, x + 0.0217], lambda _: [(0.466, 0.338), (0.452, 0.336), (0.442, 0.326), (0.446, 0.318), (0.466, 0.324)], "chrome", bevel=0.0008, segments=2)
# 梯形出风口:厚边框、斜内壁、三片宽叶。
frame([(0.262, 0.108, 0.03, 0.03), (0.262, 0.108, 0.03, 0.004), (0.252, 0.1, 0.028, -0.004), (0.226, 0.08, 0.02, -0.004), (0.204, 0.064, 0.013, 0.014), (0.2, 0.06, 0.012, 0.05)], "plastic", (0, 0.266, 0.459), smooth=30, bevel=0.0025)
frame([(0.206, 0.066, 0.012, 0), (0.206, 0.066, 0.012, 0.002)], "gloss", (0, 0.266, 0.495))
for k, w in ((0, 0.188), (1, 0.2), (2, 0.186)):
    y = 0.286 - k * 0.02
    prof = [(0.46, y - 0.004), (0.4585, y - 0.0015), (0.4605, y + 0.0005), (0.485, y + 0.006), (0.486, y + 0.003)]
    across([-w / 2, -w / 2 + 0.016, w / 2 - 0.016, w / 2], lambda x: [(z + (0.012 if abs(x) > w / 2 - 0.01 else 0), h - (0.006 if abs(x) > w / 2 - 0.01 else 0)) for z, h in prof], "plastic", bevel=0.0008, segments=2)
# 八角空调面板:两个滚花旋钮,中间六个按键。
climate = (0, 0.176, 0.468)
tilt = -0.18
frame([(0.262, 0.084, 0.03, 0.06), (0.262, 0.084, 0.03, 0.004), (0.25, 0.076, 0.027, -0.003), (0.232, 0.062, 0.022, -0.003), (0.224, 0.055, 0.02, 0.003)], "leather", climate, rx=tilt, smooth=30, bevel=0.002)
frame([(0.228, 0.058, 0.021, 0.0015), (0.228, 0.058, 0.021, 0.004)], "plastic", climate, rx=tilt)
pm = Matrix.Translation(climate) @ Matrix.Rotation(tilt, 4, "X")
ax = (pm.to_3x3() @ Vector((0, 0, -1))).normalized()
q = Vector((0, 0, 1)).rotation_difference(ax)
for x, rr in ((0.079, 0.0245), (-0.079, 0.021)):
    at = pm @ Vector((x, 0, 0.002))
    lathe([(rr + 0.0045, -0.002), (rr + 0.0045, 0.002), (rr + 0.002, 0.003)], "gloss", at, ax)
    n = 84
    rings = []
    for h, k, j in ((0.002, 1, 1), (0.0165, 0.965, 1), (0.019, 0.93, 0), (0.0192, 0.83, 0), (0.0175, 0.8, 0)):
        rings.append([at + q @ Vector((math.cos(t / n * math.tau) * (rr * k + (0.0007 if t % 2 and j else 0)), math.sin(t / n * math.tau) * (rr * k + (0.0007 if t % 2 and j else 0)), h)) for t in range(n)])
    loft(rings, "chrome", caps=False, smooth=30)
    lathe([(rr * 0.81, 0.015), (rr * 0.8, 0.0178), (0.002, 0.0182)], "gloss", at, ax)
    for k in range(9):
        a = math.radians(-120 + k * 30)
        p = at + q @ Vector((math.sin(a) * rr * 0.64, math.cos(a) * rr * 0.64, 0.0183))
        lathe([(0.0011, 0), (0.0011, 0.0003)], "red" if k == (8 if x > 0 else -1) else "ink", p, ax, n=8)
for i in range(3):
    for j in range(3 if i == 1 else 2):
        h = 0.0155 if i == 1 else 0.0238
        y = (1 - j) * 0.0165 if i == 1 else (0.5 - j) * 0.0248
        m = pm @ Matrix.Translation(((1 - i) * 0.0305, y, 0.0))
        loft([[m @ Vector((x, yy, z)) for x, yy in rrect(0.0288, h, 0.003, 3)] for z in (-0.0012, 0.003)], "plastic", bevel=0.0009, segments=2)
        for dx in (-0.003, 0, 0.003):
            loft([[m @ Vector((x + dx, yy, z)) for x, yy in rrect(0.0011, 0.0055 - abs(dx) * 500 * 0.002, 0.0003, 2)] for z in (-0.0016, 0)], "amber" if (i, j) == (1, 1) else "ink")

# ══ 悬空的中央通道 ══════════════════════════════════════════════════
deck = [(0.5, 0.165), (0.4, 0.142), (0.28, 0.12), (0.1, 0.104), (-0.12, 0.1), (-0.3, 0.1), (-0.34, 0.094)]


def bridge(x):
    e = 0.006 * max(0, (abs(x) - 0.066) / 0.012) ** 2
    return [(z, y - e) for z, y in deck] + [(z, y - 0.024 + e) for z, y in reversed(deck)]


across([-0.078, -0.075, -0.066, -0.03, 0.03, 0.066, 0.075, 0.078], bridge, "leather", smooth=50)
for s in (-1, 1):
    prof = [(z, y + 0.002) for z, y in deck] + [(z, y - 0.028) for z, y in reversed(deck)]
    across([s * 0.0785, s * 0.0825], lambda _: prof, "carbon", bevel=0.001, segments=2)
    stitches([Vector((s * 0.066, y + 0.0004, z)) for z, y in deck], lambda i: Vector((0, 1, 0)))
# 面板:两侧亮银边,中间深灰,后半段碳纤维。
def lid_y(z):
    for (z0, y0), (z1, y1) in zip(deck, deck[1:]):
        if z1 <= z <= z0:
            return y1 + (y0 - y1) * (z - z1) / (z0 - z1)
    return deck[-1][1]


def plate(zs, half, mat, lift, drop=0.004, **kw):
    rows = []
    for z in zs:
        w = half(z)
        y = lid_y(z)
        rows.append([Vector((x, y + h, z)) for x, h in ((w, -drop), (w, lift * 0.6), (w - 0.002, lift), (-w + 0.002, lift), (-w, lift * 0.6), (-w, -drop))])
    return loft(rows, mat, **kw)


taper = lambda z: 0.05 - 0.006 * max(0, (z - 0.2) / 0.2)
plate(lin(0.4, 0.045, 16), taper, "plastic", 0.0022, smooth=50)
plate(lin(0.045, -0.27, 12), taper, "carbon", 0.002, smooth=50)
for s in (-1, 1):
    tube([Vector((s * (taper(z) + 0.001), lid_y(z) + 0.0026, z)) for z in lin(0.42, -0.29, 18)], 0.0026, "chrome", sides=3, res=3)
    stitches([Vector((s * 0.0615, lid_y(z) + 0.0004, z)) for z in lin(0.45, -0.3, 60)], lambda i: Vector((0, 1, 0)))
# 前端一道碳纤维拱,连到仪表台。
rows = []
for a in lin(0, 1, 14):
    t = a * math.pi
    c, h = math.cos(t), math.sin(t) ** 0.6
    p = Vector((c * 0.058, lid_y(0.42) + 0.001 + 0.024 * h, 0.42 + 0.012 * h))
    rows.append([p + Vector((0, dy, dz)) for dy, dz in ((0, -0.012), (0.0028, -0.01), (0.0028, 0.03), (0, 0.032))])
loft(rows, "carbon", smooth=60)


def deck_frame(x, z):
    y = lid_y(z) + 0.002
    up = Vector((0, 1, -(lid_y(z + 0.02) - lid_y(z - 0.02)) / 0.04)).normalized()
    return Vector((x, y, z)), up


def letter(text, at, up, size):
    f = bpy.data.curves.new("t", "FONT")
    f.body = text
    f.size = size
    f.align_x, f.align_y = "CENTER", "CENTER"
    f.extrude = 0.00015
    t = bpy.data.objects.new("t", f)
    scene.collection.objects.link(t)
    # 字面朝上,字头朝车头;从驾驶位看 −X 是右。
    side = Vector((-1, 0, 0))
    fwd = up.cross(side)
    m = Matrix.Translation(at) @ Matrix((side, fwd, up)).transposed().to_4x4()
    t = apply(t)
    t.matrix_world = Matrix.Identity(4)
    t.data.transform(m)
    t.data.materials.clear()
    t.data.materials.append(mats["ink"])
    finish(t, 30)


# D、N、R 三角排列,每个坐在一个鼓起来的底座上。
for kind, x, z in (("D", 0.0255, 0.235), ("N", 0.0, 0.283), ("R", -0.0255, 0.235)):
    at, up = deck_frame(x, z)
    lathe([(0.0275, -0.004), (0.0255, 0.004), (0.0232, 0.0085)], "plastic", at, up, smooth=60)
    lathe([(0.0232, 0.006), (0.0232, 0.0105), (0.0218, 0.0122), (0.0182, 0.0112), (0.0172, 0.0095)], "chrome", at, up, caps=False, smooth=60)
    lathe([(0.0174, 0.006), (0.0174, 0.0102), (0.0155, 0.0114), (0.002, 0.0108)], "gloss", at, up)
    letter(kind, at + up * 0.0113, up, 0.0145)
at, up = deck_frame(0, 0.185)
lathe([(0.0115, 0), (0.0115, 0.0008), (0.0105, 0.0011)], "gloss", at, up)
letter("OFF", at + up * 0.0012, up, 0.0052)
# 车窗开关:一个下沉的托盘,两个带银条的拨片。
at, up = deck_frame(0, 0.108)
base = Matrix.Translation(at) @ Vector((0, 0, 1)).rotation_difference(up).to_matrix().to_4x4()
loft([[base @ Vector((x, -y, z)) for x, y in rrect(0.07 * k, 0.05 * k, 0.008)] for k, z in ((1, -0.004), (1, 0.003), (0.94, 0.0042), (0.88, 0.003), (0.86, -0.001))], "plastic", smooth=40)
for s in (-1, 1):
    m = base @ Matrix.Translation((s * 0.0152, 0, 0)) @ Matrix.Rotation(0.12, 4, "X")
    loft([[m @ Vector((x, -y, z)) for x, y in rrect(0.0285, 0.039, 0.003)] for z in (-0.002, 0.0055)], "gloss", bevel=0.001)
    loft([[m @ Vector((x, -y + 0.0155, z)) for x, y in rrect(0.024, 0.0045, 0.0015)] for z in (0.005, 0.0068)], "chrome", bevel=0.0005, segments=2)
# 红色启动钮。
at, up = deck_frame(0, -0.02)
lathe([(0.0265, -0.002), (0.026, 0.0035), (0.0235, 0.0055), (0.0212, 0.0045)], "chrome", at, up, caps=False, smooth=60)
lathe([(0.0214, 0.001), (0.0214, 0.0052), (0.019, 0.0074), (0.002, 0.0066)], "red", at, up)
letter("START", at + up * 0.0074, up, 0.0078)

# ══ 转向柱、拨杆、固定的铝拨片 ══════════════════════════════════════
rot = Matrix.Translation(HUB) @ Matrix.Rotation(TILT, 4, "X")
loft([[rot @ Vector((x, y - 0.006, z)) for x, y in rrect(w, h, 0.022)] for w, h, z in ((0.088, 0.078, 0.034), (0.094, 0.084, 0.04), (0.104, 0.094, 0.1), (0.12, 0.11, 0.22))], "plastic", smooth=50, bevel=0.002)
for s in (-1, 1):
    out = []
    for x, y in ((0.07, 0.012), (0.108, 0.036), (0.103, 0.07), (0.094, 0.098), (0.096, 0.108), (0.104, 0.111), (0.112, 0.106), (0.125, 0.082), (0.135, 0.05), (0.137, 0.026), (0.12, 0.006), (0.075, -0.002)):
        out.append((s * x, y))
    loft([[rot @ Vector((x, y, 0.031 + dz + abs(x) * 0.03)) for x, y in out] for dz in (0, 0.003)], "alu", bevel=0.0012, segments=2)
    p = [rot @ Vector(v) for v in ((s * 0.045, -0.02, 0.07), (s * 0.09, -0.025, 0.07), (s * 0.135, -0.03, 0.062), (s * 0.165, -0.032, 0.056))]
    tube(p, 0.0065, "plastic", radii=[1.1, 0.8, 1.0, 1.3], sides=4)

# ══ 门板:上沿漆成车身色,菱格软包,碳纤维扶手 ═══════════════════════
for s in (-1, 1):
    def card(z):
        w, t = width(z) - 0.073, sill(z) + 0.05
        arm = 0.045 * min(1, max(0, (0.36 - z) / 0.16)) * min(1, max(0, (z + 0.72) / 0.12))
        return w, t, arm

    zs = lin(-0.74, 0.62, 40)
    rows = []
    for z in zs:
        w, t, arm = card(z)
        rows.append([Vector((s * x, y, z)) for x, y in (
            (w + 0.07, t), (w - 0.008, t), (w - 0.024, t - 0.005), (w - 0.031, t - 0.018), (w - 0.031, t - 0.034), (w - 0.022, t - 0.047), (w - 0.012, t - 0.052),
            (w - 0.006, t - 0.06), (w - 0.006, t - 0.205), (w - 0.012, t - 0.23), (w - 0.03 - arm, t - 0.262), (w - 0.04 - arm, t - 0.27), (w - 0.041 - arm, t - 0.29), (w - 0.032 - arm, t - 0.305),
            (w - 0.012, t - 0.33), (w - 0.016, -0.245), (w + 0.02, -0.245))])
    loft(rows, "leather", smooth=50)
    # 车身色的一圈门板框,中间嵌菱格软包。
    def panel_at(z, drop, inset):
        w, t, _ = card(z)
        return Vector((s * (w - inset), t - drop, z))

    z0, z1 = -0.6, 0.44
    outline = lambda d: [(z0 + d, 0.056 + d), (z0 + d, 0.19 - d), (z0 + 0.03 + d, 0.2 - d), (z1 - 0.09 - d, 0.2 - d), (z1 - 0.045 - d, 0.18 - d), (z1 - d * 1.3, 0.07 + d), (z1 - 0.02 - d, 0.056 + d)]

    def dense(poly, step=0.03):
        out = []
        for a, b in zip(poly, poly[1:] + poly[:1]):
            n = max(1, int(math.dist(a, b) / step))
            out += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(n)]
        return out

    # 每一圈点数要相同:外圈按长度取点,其余圈取同样的插值位置。
    def ringed(d, inset, count=(5, 1, 28, 2, 5, 1, 28)):
        poly = outline(d)
        pts = []
        for (a, b), n in zip(zip(poly, poly[1:] + poly[:1]), count):
            pts += [panel_at(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, inset) for i in range(n)]
        return pts

    loft([ringed(0, 0.004), ringed(0.001, 0.014), ringed(0.004, 0.0175), ringed(0.018, 0.0185), ringed(0.022, 0.0165), ringed(0.024, 0.008)], "paint", caps=False, smooth=60)
    grid = []
    for z in lin(z0 + 0.018, z1 - 0.026, 260):
        # 软包的上下边跟着框走,前端随斜边收窄。
        lo = 0.178 if z < z1 - 0.11 else 0.178 - (z - z1 + 0.11) * 1.05
        hi = 0.074
        lo = max(hi + 0.004, lo)
        grid.append([(panel_at(z, hi + (lo - hi) * v, 0.0115), Vector((-s, 0, 0)), z, hi + (lo - hi) * v) for v in lin(0, 1, 34)])
    quilt(grid, "quilt", 0.05, 0.006)
    # 三色小饰牌。
    for k, mat in enumerate(("thread", "ink", "red")):
        z = z1 - 0.1 - k * 0.017
        p = [panel_at(zz, d, i) for i in (0.012, 0.0205) for zz, d in ((z, 0.08), (z - 0.0165, 0.08), (z - 0.0185, 0.0885), (z - 0.002, 0.0885))]
        loft([p[:4], p[4:]], mat, bevel=0.0006, segments=1)
    stitches([Vector((s * (card(z)[0] - 0.0315), card(z)[1] - 0.026, z)) for z in lin(-0.7, 0.58, 50)], lambda i: Vector((-s, 0, 0)))
    stitches([Vector((s * (card(z)[0] - 0.031 - card(z)[2]), card(z)[1] - 0.2625, z)) for z in lin(-0.6, 0.34, 40)], lambda i: Vector((-s * 0.3, 1, 0)))
    # 拉手。
    w, t, _ = card(0.2)
    tube([Vector((s * (w - q), t - y, z)) for q, y, z in ((0.004, 0.238, 0.1), (0.03, 0.237, 0.106), (0.038, 0.233, 0.14), (0.038, 0.225, 0.22), (0.03, 0.22, 0.256), (0.004, 0.219, 0.262))], 0.0062, "alu", sides=4)
    # 喇叭:铝圈、冲孔面。
    c = Vector((s * (card(0.45)[0] - 0.012), -0.02, 0.47))
    lathe([(0.075, -0.004), (0.076, 0.004), (0.072, 0.007), (0.068, 0.004)], "darkalu", c, (-s, 0, 0), caps=False, n=56)
    lathe([(0.069, 0.003), (0.05, 0.0055), (0.02, 0.007), (0.002, 0.0072)], "plastic", c, (-s, 0, 0), n=56)
    for ring in range(1, 7):
        for k in range(ring * 6):
            a = k / (ring * 6) * math.tau
            r = ring * 0.0102
            lathe([(0.0028, 0), (0.0028, 0.0004)], "gloss", c + Vector((-s * (0.0072 - 0.004 * (r / 0.069) ** 2), math.sin(a) * r, math.cos(a) * r)), (-s, 0, 0), n=6)

# ══ 地板、踏板、后隔板 ══════════════════════════════════════════════
across([-0.74, 0.74], lambda _: [(-0.84, FLOOR), (0.55, FLOOR), (0.86, -0.02), (0.88, 0.2), (0.92, 0.2), (0.9, -0.05), (0.57, FLOOR - 0.02), (-0.84, FLOOR - 0.02)], "carpet", smooth=30)
across([-0.73, 0.73], lambda _: [(0.7, FLOOR), (0.68, 0.34), (0.69, 0.34), (0.71, FLOOR)], "carpet")
across([-0.7, 0.7], lambda _: [(-0.8, FLOOR), (-0.86, 0.455), (-0.9, 0.455), (-0.84, FLOOR)], "carpet")
across([-0.09, 0.09], lambda _: [(0.62, FLOOR), (0.6, -0.1), (0.1, -0.16), (-0.8, -0.14), (-0.8, FLOOR)], "carpet", bevel=0.02)
for x, h, w in ((0.42, 0.11, 0.055), (0.3, 0.07, 0.075), (0.2, 0.13, 0.05)):
    m = Matrix.Translation((x, -0.09, 0.64)) @ Matrix.Rotation(0.5, 4, "X")
    loft([[m @ Vector((a, b, z)) for a, b in rrect(w, h, 0.01)] for z in (0, 0.006)], "darkalu" if x > 0.4 else "alu", bevel=0.001)
    for k in range(int(h / 0.018)):
        m2 = m @ Matrix.Translation((0, -h / 2 + 0.014 + k * 0.018, -0.001))
        loft([[m2 @ Vector((a, b, z)) for a, b in rrect(w * 0.7, 0.007, 0.003, 3)] for z in (-0.002, 0.002)], "plastic")

# ══ 后视镜、遮阳板、顶灯 ════════════════════════════════════════════
mz = 0.4
mm = Matrix.Translation((0, roof(mz) - 0.082, mz)) @ Matrix.Rotation(-0.34, 4, "Y") @ Matrix.Rotation(0.14, 4, "X")
loft([[mm @ Vector((x, y, z)) for x, y in rrect(0.21 * k, 0.06 * k, 0.024 * k, 8)] for k, z in ((0.965, 0), (1, 0.003), (1, 0.012), (0.88, 0.024), (0.6, 0.034), (0.25, 0.038))], "plastic", smooth=60)
loft([[mm @ Vector((x, y, z)) for x, y in rrect(0.196, 0.047, 0.019, 8)] for z in (-0.0008, 0.003)], "mirror")
p = mm @ Vector((0, 0, 0.034))
tube([p, p + Vector((0, 0.022, 0.012)), Vector((0, roof(mz + 0.04) - 0.03, mz + 0.045)), Vector((0, roof(mz + 0.05) - 0.012, mz + 0.05))], 0.0075, "plastic", radii=[1.3, 1, 1, 1.8])
for s in (-1, 1):
    # 遮阳板贴着顶棚:包边、一圈线脚、转轴和卡扣。
    a, b = 0.12, 0.27
    visor = lambda x, v, d=0.0: Vector((s * 0.31 + x, roof(a + (b - a) * v) - 0.026 - d, a + (b - a) * v))
    loft([[visor(x, v, d) for v, d in ((0, 0), (0.02, 0.007), (0.5, 0.009), (0.98, 0.007), (1, 0), (0.5, -0.002))] for x in lin(-0.17, 0.17, 10)], "suede", smooth=60)
    edge = [(x, 0.07) for x in lin(-0.158, 0.158, 12)] + [(0.158, v) for v in lin(0.07, 0.93, 6)] + [(x, 0.93) for x in lin(0.158, -0.158, 12)] + [(-0.158, v) for v in lin(0.93, 0.07, 6)]
    stitches([visor(x, v, 0.0085) for x, v in edge], lambda i: Vector((0, -1, 0)))
    tube([visor(-0.18, 0.97, 0.002), visor(0.18, 0.97, 0.002)], 0.0045, "plastic")
    for x in (-0.176, 0.176):
        loft([[visor(x + u, 0.97) + Vector((0, -0.004 + y, z)) for u, z in rrect(0.022, 0.026, 0.006)] for y in (0.022, 0.004, -0.004)], "plastic", bevel=0.002)
    # 化妆镜盖板。
    loft([[visor(u, 0.5 + z / 0.15, d) for u, z in rrect(0.13 * k, 0.068 * k, 0.008)] for k, d in ((1, 0.006), (1, 0.0105), (0.96, 0.0118))], "plastic", smooth=50)
    # 车门上方的拉手。
    if s < 0:
        g = lambda z, y, q: Vector((s * (width(z) * 0.79 - q), roof(z) - 0.075 - y, z))
        tube([g(-0.16, 0, 0), g(-0.15, 0.006, 0.026), g(-0.11, 0.012, 0.034), g(0.01, 0.012, 0.034), g(0.05, 0.006, 0.026), g(0.06, 0, 0)], 0.0085, "plastic", radii=[1.5, 1.2, 1, 1, 1.2, 1.5])
    # 玻璃和门板之间的胶条、锁止杆。
    tube([Vector((s * (width(z) - 0.058), sill(z) + 0.056, z)) for z in lin(-0.74, 0.6, 24)], 0.006, "plastic")
    lathe([(0.009, 0), (0.0085, 0.003), (0.0042, 0.005), (0.0042, 0.024), (0.0055, 0.027), (0.0045, 0.031), (0.001, 0.032)], "chrome", (s * (width(-0.5) - 0.1), sill(-0.5) + 0.045, -0.5), (0, 1, 0), n=24)

# 顶灯控制台:两盏阅读灯、一排按键、紧急呼叫盖板。
tz = 0.17
top = lambda x, z, d=0.0: Vector((x, roof(z) - 0.026 - d, z))
loft([[top(x * k, tz + z * k, d) for x, z in rrect(0.15, 0.15, 0.028, 8)] for k, d in ((1.04, -0.004), (1, 0.008), (0.95, 0.014), (0.9, 0.0145))], "plastic", smooth=50)
for x in (-0.042, 0.042):
    lathe([(0.021, 0), (0.0215, 0.002), (0.019, 0.0035), (0.0175, 0.002)], "darkalu", top(x, tz - 0.03, 0.0145), (0, -1, 0), caps=False, n=36)
    lathe([(0.0178, 0.0015), (0.012, 0.0032), (0.001, 0.0038)], "ink", top(x, tz - 0.03, 0.0145), (0, -1, 0), n=36)
for k in range(4):
    loft([[top(-0.0405 + k * 0.027 + x * q, tz + 0.012 + z * q, d) for x, z in rrect(0.024, 0.018, 0.003)] for q, d in ((1, 0.013), (1, 0.0168), (0.9, 0.0176))], "gloss", smooth=50)
    loft([[top(-0.0405 + k * 0.027 + x, tz + 0.012 + z, d) for x, z in rrect(0.008, 0.0016, 0.0007)] for d in (0.0174, 0.0179)], "ink")
loft([[top(x * q, tz + 0.046 + z * q, d) for x, z in rrect(0.07, 0.03, 0.006)] for q, d in ((1, 0.013), (1, 0.017), (0.94, 0.018))], "gloss", smooth=50)
loft([[top(x, tz + 0.046 + z, d) for x, z in rrect(0.026, 0.012, 0.003)] for d in (0.0178, 0.0186)], "red")

# 仪表台面:前挡下的除霜风口、中间的音箱网、日照传感器。
pad = lambda x, z: 0.3975 - fall(x)
for x0 in (-0.36, 0.36):
    loft([[Vector((x0 + x * k, pad(x0, 0) + y, 0.735 + z * k)) for x, z in rrect(0.36, 0.03, 0.012)] for k, y in ((1, -0.004), (1, 0.0035), (0.985, 0.0045), (0.97, 0.002))], "plastic", smooth=50)
    for k in range(24):
        loft([[Vector((x0 - 0.161 + k * 0.014 + x, pad(x0, 0) + y, 0.735 + z)) for x, z in rrect(0.0035, 0.021, 0.0015, 2)] for y in (0.0018, 0.0046)], "gloss")
loft([[Vector((x * k, 0.3985 + y, 0.63 + z * k)) for x, z in rrect(0.19, 0.075, 0.03, 8)] for k, y in ((1, -0.004), (1, 0.003), (0.97, 0.0045), (0.955, 0.0025))], "plastic", smooth=50)
for i in range(23):
    for j in range(8):
        x, z = -0.088 + i * 0.008 + (j % 2) * 0.004, 0.603 + j * 0.0077
        if abs(x) < 0.086:
            lathe([(0.0026, 0), (0.0026, 0.0006)], "gloss", (x, 0.401, z), (0, 1, 0), n=6)
lathe([(0.011, 0), (0.0105, 0.004), (0.006, 0.0075), (0.001, 0.0085)], "gloss", (0, 0.398, 0.72), (0, 1, 0), n=28)

# ══ 桶椅(副驾;主驾共用同一份网格)═══════════════════════════════════
group = "seat"
# 每一截:沿椅面的点、椅面法向、半宽、护翼高。
spine = []
for z, y, w, wing in ((0.13, -0.075, 0.23, 0.035), (0.09, -0.052, 0.235, 0.06), (0.0, -0.062, 0.235, 0.085), (-0.12, -0.085, 0.235, 0.1), (-0.24, -0.098, 0.23, 0.11), (-0.33, -0.08, 0.225, 0.12),
                      (-0.385, -0.02, 0.222, 0.13), (-0.42, 0.07, 0.225, 0.135), (-0.455, 0.17, 0.232, 0.13), (-0.49, 0.27, 0.235, 0.115), (-0.522, 0.36, 0.215, 0.085), (-0.545, 0.42, 0.17, 0.05), (-0.565, 0.48, 0.135, 0.04), (-0.585, 0.55, 0.125, 0.034), (-0.6, 0.6, 0.1, 0.015)):
    spine.append((Vector((0, y, z)), w, wing))
rings = []
for i, (p, w, wing) in enumerate(spine):
    t = (spine[min(i + 1, len(spine) - 1)][0] - spine[max(i - 1, 0)][0]).normalized()
    n = Vector((-1, 0, 0)).cross(t).normalized()
    if n.y < 0 and i < 5:
        n = -n
    if i >= 5 and n.z < 0:
        n = -n
    sec = []
    for u, v in ((-1.0, 0.92), (-0.93, 1.0), (-0.84, 0.9), (-0.74, 0.45), (-0.62, 0.1), (-0.4, 0.02), (0, 0), (0.4, 0.02), (0.62, 0.1), (0.74, 0.45), (0.84, 0.9), (0.93, 1.0), (1.0, 0.92), (1.05, 0.3), (1.0, -0.25), (0.5, -0.45), (-0.5, -0.45), (-1.0, -0.25), (-1.05, 0.3)):
        sec.append(p + Vector((u * w, 0, 0)) + n * (v * wing if v > 0 else v * 0.09))
    rings.append(sec)
loft(rings, "suede", subsurf=1, smooth=60)
# 两侧护翼内侧是菱格皮。
def seat_at(v):
    k = min(len(spine) - 2, int(v))
    f = v - k
    a, b = spine[k], spine[k + 1]
    t = (spine[min(k + 2, len(spine) - 1)][0] - spine[max(k - 1, 0)][0]).normalized()
    n = t.cross(Vector((1, 0, 0))).normalized()
    if n.y * 0.5 + n.z < 0:
        n = -n
    return a[0].lerp(b[0], f), a[1] + (b[1] - a[1]) * f, n


# 护翼截面:u 从椅面边缘爬到护翼顶。
WING = ((0.6, 0.12), (0.7, 0.32), (0.76, 0.55), (0.82, 0.82), (0.87, 0.96), (0.93, 1.0))
for s in (-1, 1):
    grid, run, last = [], 0, None
    for v in lin(2.0, 9.3, 200):
        p, w, n = seat_at(v)
        k = int(v)
        wing = spine[k][2] + (spine[k + 1][2] - spine[k][2]) * (v - k)
        run += (p - last).length if last else 0
        last = p
        row = []
        for f in lin(0, len(WING) - 1.0001, 26):
            i = int(f)
            u = WING[i][0] + (WING[i + 1][0] - WING[i][0]) * (f - i)
            h = WING[i][1] + (WING[i + 1][1] - WING[i][1]) * (f - i)
            out = (Vector((-s, 0, 0)) * (1 - f / 6) + n * (0.35 + f / 7)).normalized()
            row.append((p + Vector((s * u * w, 0, 0)) + n * h * wing + out * 0.003, out, run, f * 0.026))
        grid.append(row)
    quilt(grid, "quilt", 0.05, 0.006)
for s in (-1, 1):
    path = [seat_at(v)[0] + Vector((s * seat_at(v)[1] * 0.93, 0, 0)) + seat_at(v)[2] * (spine[int(v)][2] + (spine[int(v) + 1][2] - spine[int(v)][2]) * (v % 1)) for v in lin(2, 9.5, 90)]
    stitches([q + seat_at(v)[2] * 0.0004 for q, v in zip(path, lin(2, 9.5, 90))], lambda i: seat_at(2 + 7.5 * i / 90)[2])
# 肩带孔:黑洞外面一圈两头大、中间收腰的亮框。
p, w, n = seat_at(9.75)
c = p + n * 0.016
q = Matrix((Vector((1, 0, 0)), n.cross(Vector((1, 0, 0))), n)).transposed()
hole = lambda k: [(0.118 * k, 0.0), (0.098 * k, 0.03 * k), (0.06 * k, 0.036 * k), (0.034, 0.02 * k), (-0.034, 0.02 * k), (-0.06 * k, 0.036 * k), (-0.098 * k, 0.03 * k), (-0.118 * k, 0.0), (-0.098 * k, -0.03 * k), (-0.06 * k, -0.036 * k), (-0.034, -0.02 * k), (0.034, -0.02 * k), (0.06 * k, -0.036 * k), (0.098 * k, -0.03 * k)]
at_seat = lambda x, y, z: c + q @ Vector((x, y, z))
loft([[at_seat(x, y, z) for x, y in hole(k)] for k, z in ((1.1, -0.012), (1.08, 0.002), (1.0, 0.005), (0.92, 0.0), (0.88, -0.012))], "chrome", caps=False, bevel=0.002, smooth=40)
loft([[at_seat(x, y, z) for x, y in hole(0.9)] for z in (-0.012, -0.008)], "gloss")
loft([[at_seat(x, y, z) for x, y in rrect(0.056, 0.03, 0.004)] for z in (-0.01, 0.002)], "darkalu", bevel=0.002)
p, w, n = seat_at(11.7)
c = p + n * 0.013
loft([[at_seat(x, y, z) for x, y in ((0.045, 0.006), (0.036, 0.011), (-0.036, 0.011), (-0.045, 0.006), (-0.034, -0.009), (0.034, -0.009))] for z in (-0.008, 0.002)], "alu", bevel=0.0015)
# 滑轨。
for x in (-0.18, 0.18):
    across([x - 0.02, x + 0.02], lambda _: [(-0.4, FLOOR), (0.1, FLOOR), (0.1, FLOOR + 0.03), (0.06, -0.12), (-0.3, -0.16), (-0.4, FLOOR + 0.03)], "plastic", bevel=0.004)

# ══ 方向盘:局部坐标,轮心在原点,轮面朝 −z ═══════════════════════════
group = "wheel"


def rim_at(a):
    y = math.sin(a) * RIM
    flat, k = -RIM * 0.86, 0.018
    if y < flat - k:
        y = flat
    elif y < flat + k:
        y = flat + (y - flat + k) ** 2 / (4 * k)
    return Vector((math.cos(a) * RIM, y, 0))


def rim_frame(a):
    t = (rim_at(a + 0.01) - rim_at(a - 0.01)).normalized()
    return rim_at(a), Vector((t.y, -t.x, 0))


def rim_r(a):
    # 三点九点握把粗一圈,十点两点有拇指窝上方的鼓包。
    grip = max(0, math.cos(a) ** 2 - 0.5) / 0.5
    bump = math.exp(-(((math.sin(a) - 0.42) / 0.12) ** 2)) * (1 if abs(math.cos(a)) > 0.5 else 0)
    return 0.0162 + 0.0026 * grip + 0.0022 * bump


def rim_piece(a0, a1, n, mat, grow=0.0):
    rows = []
    for a in lin(a0, a1, n):
        p, o = rim_frame(a)
        r = rim_r(a) + grow
        rows.append([p + o * math.cos(b) * r + Vector((0, 0, math.sin(b) * r * 1.14)) for b in (k / 20 * math.tau for k in range(20))])
    loft(rows, mat, smooth=60)


seams = [math.radians(v) for v in (47, 87.4, 92.6, 133, 236, 304, 407)]
for i, mat in enumerate(("leather", "thread", "leather", "leather", "leather", "leather")):
    gap = 0.004
    rim_piece(seams[i] + gap, seams[i + 1] - gap, max(4, int((seams[i + 1] - seams[i]) * 26)), mat, 0.0006 if mat == "thread" else 0)
rim_piece(0, math.tau, 120, "plastic", -0.0014)
# 内侧十字缝线。
path, nor = [], []
for a in lin(math.radians(93), math.radians(447), 260):
    p, o = rim_frame(a)
    n = (-o * 0.8 + Vector((0, 0, -0.6))).normalized()
    path.append(p + Vector((n.x, n.y, n.z * 1.14)) * (rim_r(a) + 0.0001))
    nor.append(n)
# 两股线交叉着缝,像鞋带。
for flip_side in (-1, 1):
    zig, zn = [], []
    for i in range(0, len(path) - 1):
        for f in (0.0, 0.5):
            p = path[i].lerp(path[i + 1], f)
            n = nor[i]
            t = (path[i + 1] - path[i]).normalized()
            side = t.cross(n).normalized()
            k = (i * 2 + (1 if f else 0)) % 4
            zig.append(p + side * flip_side * 0.0036 * (1, 0, -1, 0)[k] + n * 0.0007)
            zn.append(n)
    verts, faces = [], []
    for p, n, a in zip(zig, zn, zig[1:] + zig[-1:]):
        t = (a - p).normalized() if (a - p).length > 1e-6 else Vector((1, 0, 0))
        side = t.cross(n).normalized() * 0.00055
        base = len(verts)
        verts += [p - side, p + n * 0.0006, p + side]
        if base:
            faces += [(base - 3, base - 2, base + 1, base), (base - 2, base - 1, base + 2, base + 1)]
    obj(verts, faces, "thread", smooth=80)


def shell(outline, mat, z_of, thick, inset=0.004, **kw):
    # 平面轮廓 → 正面边缘倒圆的一块,z_of(x, y) 给正面深度。
    cx = sum(p[0] for p in outline) / len(outline)
    cy = sum(p[1] for p in outline) / len(outline)
    def ring(d, dz):
        out = []
        for x, y in outline:
            l = math.hypot(x - cx, y - cy)
            k = 1 - d / l
            xx, yy = cx + (x - cx) * k, cy + (y - cy) * k
            out.append(Vector((xx, yy, z_of(xx, yy) + dz)))
        return out
    return loft([ring(0, thick), ring(0, inset * 0.7), ring(inset * 0.35, inset * 0.2), ring(inset, 0)], mat, **kw)


dish = lambda x, y: -0.014 + 0.013 * min(1, max(0, (math.hypot(x, y) - 0.07) / 0.095)) ** 1.4
for s in (-1, 1):
    m = lambda pts: [(s * x, y) for x, y in pts]
    # 银色外壳,里面两块深灰按键板。
    shell(m([(0.066, 0.046), (0.09, 0.051), (0.12, 0.049), (0.146, 0.041), (0.16, 0.028), (0.1655, 0.008), (0.163, -0.014), (0.153, -0.028), (0.13, -0.035), (0.1, -0.038), (0.066, -0.037)]), "alu", dish, 0.018, inset=0.006, smooth=50)
    for y0, y1 in ((0.0035, 1), (0.0015, -1)):
        pts = [(0.07, y0), (0.139, y0), (0.134, y0 + y1 * 0.013), (0.122, y0 + y1 * 0.0205), (0.096, y0 + y1 * 0.024), (0.07, y0 + y1 * 0.0245)]
        shell(m(pts), "plastic", lambda x, y: dish(x, y) - 0.0045, 0.008, inset=0.0025, smooth=50)
        for dx, mat in ((0.0, "ink"),):
            c = (0.118, y0 + y1 * 0.0105)
            shell(m([(c[0] - 0.004, c[1] + 0.0008), (c[0] + 0.004, c[1] + 0.0008), (c[0] + 0.004, c[1] - 0.0008), (c[0] - 0.004, c[1] - 0.0008)]), mat, lambda x, y: dish(x, y) - 0.0049, 0.001, inset=0.0002)
# V 形下辐条:两条腿收到圈底,中间镂空。
for s in (-1, 1):
    m = lambda pts: [(s * x, y) for x, y in pts]
    shell(m([(0.058, -0.058), (0.052, -0.09), (0.043, -0.128), (0.036, -0.15), (0.018, -0.15), (0.021, -0.126), (0.031, -0.098), (0.04, -0.066)]), "alu", dish, 0.014, inset=0.004, smooth=50)
shell([(-0.036, -0.15), (-0.03, -0.1595), (0.03, -0.1595), (0.036, -0.15), (0.028, -0.126), (-0.028, -0.126)], "alu", lambda x, y: dish(x, y) + 0.0008, 0.012, inset=0.004, smooth=50)
# 气囊盖:一个大圆盘,镀铬圈,蓝色圆牌。
lathe([(0.083, -0.016), (0.0845, 0.0), (0.0835, 0.014), (0.0795, 0.024), (0.071, 0.0305), (0.0575, 0.0338)], "leather", (0, 0, 0), n=96, smooth=70, caps=False)
lathe([(0.0578, 0.0322), (0.0572, 0.0352), (0.0555, 0.0358), (0.054, 0.0345)], "chrome", (0, 0, 0), n=96, caps=False, smooth=60)
lathe([(0.0542, 0.0338), (0.045, 0.0352), (0.031, 0.036), (0.002, 0.036)], "leather", (0, 0, 0), n=96, caps=False)
lathe([(0.0295, 0.0352), (0.0295, 0.0376), (0.028, 0.0386), (0.0272, 0.038)], "chrome", (0, 0, 0), n=64, caps=False)
lathe([(0.0274, 0.036), (0.0274, 0.0378), (0.002, 0.0384)], "badge", (0, 0, 0), n=64)
# 自己的标:两道向前的折线。
for k in (0, 1):
    x = 0.004 - k * 0.0105
    pts = [(x + 0.012, 0.0125), (x + 0.0045, 0.0125), (x - 0.0065, 0.0), (x + 0.0045, -0.0125), (x + 0.012, -0.0125), (x + 0.001, 0.0)]
    loft([[Vector((a, b, z)) for a, b in pts] for z in (-0.0375, -0.0398)], "chrome", bevel=0.0004, segments=1)
# 红色模式钮,挂在右下方。
at = (-0.084, -0.079, 0.004)
shell([(-0.05, -0.062), (-0.066, -0.05), (-0.098, -0.068), (-0.1, -0.09), (-0.084, -0.098), (-0.068, -0.09)], "plastic", lambda x, y: 0.0, 0.014, smooth=50)
lathe([(0.0178, -0.002), (0.0178, 0.0085), (0.0162, 0.0105), (0.0143, 0.009)], "chrome", at, caps=False, n=48, smooth=60)
lathe([(0.0145, 0.0), (0.0145, 0.0088), (0.0125, 0.0106), (0.002, 0.0098)], "red", at, n=48)

# ══ 戴手套的手:一节节搭起来再融成一整只 ════════════════════════════
def glove(s):
    at = lambda r, t, z: Vector((s * (RIM + r), t, z))
    made = []

    def blob(points, radii, squash=None):
        """一串球放样,球够密就成了一根。"""
        path = []
        for i in range(len(points) - 1):
            for k in range(8):
                f = k / 8
                p0 = points[max(0, i - 1)]
                p1, p2 = points[i], points[i + 1]
                p3 = points[min(len(points) - 1, i + 2)]
                q = 0.5 * ((2 * p1) + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f ** 3)
                path.append((q, radii[i] + (radii[i + 1] - radii[i]) * f))
        path.append((points[-1], radii[-1]))
        for q, r in path:
            bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=r, location=q)
            o = bpy.context.object
            if squash:
                o.scale = squash
            made.append(o)

    # 掌根到指根:四条掌骨并排。
    for i in range(4):
        t = 0.034 - i * 0.0213
        blob([at(0.046, -0.04 + (t + 0.04) * 0.5, -0.066), at(0.042, -0.018 + (t + 0.018) * 0.72, -0.042), at(0.037, t * 0.95, -0.014), at(0.033, t, 0.013)], [0.0185, 0.0185, 0.0158, 0.0128])
        r = 0.0088 if i == 3 else 0.0101
        c = 0.9 if i == 3 else 1
        blob([at(0.033, t, 0.013), at(0.0255, t + 0.001, 0.0305), at(0.005, t + 0.0015, 0.0355), at(-0.0155 * c, t + 0.0005, 0.0265), at(-0.0235 * c, t, 0.0145)],
             [r * 1.18, r * 1.12, r, r * 0.98, r * 0.88])
    # 虎口和拇指:拇指肚压在圈的正面,顺着圈往上搭。
    blob([at(0.044, -0.03, -0.062), at(0.034, 0.0, -0.051), at(0.022, 0.02, -0.0415), at(0.01, 0.0335, -0.0345), at(-0.001, 0.044, -0.0285), at(-0.0085, 0.05, -0.0245)], [0.0185, 0.018, 0.0152, 0.0126, 0.0127, 0.0102])
    # 手腕。
    blob([at(0.046, -0.036, -0.066), at(0.049, -0.046, -0.084), at(0.052, -0.055, -0.1)], [0.0252, 0.0255, 0.0255])
    bpy.ops.object.select_all(action="DESELECT")
    for o in made:
        o.select_set(True)
    bpy.context.view_layer.objects.active = made[0]
    bpy.ops.object.join()
    o = bpy.context.object
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    r = o.modifiers.new("r", "REMESH")
    r.mode = "VOXEL"
    r.voxel_size = 0.0011
    m = o.modifiers.new("m", "SMOOTH")
    m.factor, m.iterations = 0.5, 4
    d = o.modifiers.new("d", "DECIMATE")
    d.ratio = 0.2
    o = apply(o)
    o.data.materials.clear()
    o.data.materials.append(mats["glove"])
    finish(o, 80)
    # 手背的护块、收紧带、蓝色袖口。
    for i in range(4):
        t = 0.034 - i * 0.0213
        c = at(0.0475, t * 0.98, -0.001)
        q = Matrix.Translation(c) @ Matrix.Rotation(s * 0.22, 4, "Y")
        loft([[q @ Vector((s * h, y * k, z * k)) for z, y in rrect(0.026, 0.0165, 0.006, 4)] for h, k in ((-0.005, 1), (0.0012, 1), (0.0032, 0.8), (0.0036, 0.4))], "suede", smooth=60)
    ax = (at(0.052, -0.055, -0.1) - at(0.049, -0.046, -0.084)).normalized()
    c = at(0.0495, -0.0475, -0.0865)
    # 袖口顺着小臂(车体坐标里腕 → 肘)的方向,两者同轴才贴得住。
    ax = Matrix.Rotation(-TILT, 4, "X") @ Vector((s * 0.0767, -0.141, -0.2653)).normalized()
    c = Vector((s * 0.2335, -0.0625, -0.115)) - ax * 0.024
    # 收紧带,再往上是贴着手腕的针织袖口,一圈圈松紧罗纹。
    lathe([(0.0258, -0.009), (0.0272, -0.0075), (0.0275, 0.0075), (0.0258, 0.009)], "suede", c, ax, caps=False, n=48)
    cuff = [(0.0263 + 0.0044 * t ** 1.2 + 0.0005 * math.sin(t * 70), 0.007 + 0.036 * t) for t in lin(0, 1, 66)]
    lathe(cuff + [(0.0305, 0.0442), (0.029, 0.0445), (0.0278, 0.036)], "glove", c, ax, caps=False, n=48)
    lathe([(0.0304, 0.0385), (0.0313, 0.0392), (0.0315, 0.0432), (0.0305, 0.0446)], "trim", c, ax, caps=False, n=48)

for s in (1, -1):
    glove(s)

# ══ 驾驶员:手臂、身体、腿 ════════════════════════════════════════════
def tube_path(points, radii, per=14):
    """折线 → 圆滑的中心线,每一点带半径和随动坐标架。"""
    line = []
    n = len(points)
    for i in range(n - 1):
        p0, p1, p2, p3 = points[max(0, i - 1)], points[i], points[i + 1], points[min(n - 1, i + 2)]
        for k in range(per + (i == n - 2)):
            f = k / per
            q = 0.5 * ((2 * p1) + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f ** 3)
            e = f * f * (3 - 2 * f)
            line.append((q, radii[i] + (radii[i + 1] - radii[i]) * e))
    out = []
    side = Vector((1, 0, 0))
    for i, (q, r) in enumerate(line):
        d = (line[min(i + 1, len(line) - 1)][0] - line[max(i - 1, 0)][0]).normalized()
        side = (side - d * side.dot(d)).normalized()
        out.append((q, r, side.copy(), d.cross(side)))
    return out


def resample(path, step):
    """按弧长等距重取,布料的格子才是均匀的。"""
    length = [0]
    for a, b in zip(path, path[1:]):
        length.append(length[-1] + (b[0] - a[0]).length)
    count = round(length[-1] / step)
    out, j = [], 0
    for i in range(count + 1):
        t = length[-1] * i / count
        while j < len(path) - 2 and length[j + 1] < t:
            j += 1
        f = (t - length[j]) / max(1e-9, length[j + 1] - length[j])
        a, b = path[j], path[j + 1]
        out.append((a[0].lerp(b[0], f), a[1] + (b[1] - a[1]) * f, a[2].lerp(b[2], f).normalized(), a[3].lerp(b[3], f).normalized()))
    return out, length[-1]


def drape(path, step, around, slack, ease, seed, rounds=420):
    """
    袖子/裤腿:一筒比肢体长一截的布套在肢体外面,用位置约束迭代到平衡,多出来的长度自己堆成褶子。
    Blender 自带的布料求解器在这种贴身筒子上要跑几分钟,这里规则网格 + 解析碰撞,几秒钟,而且逐次一致。
    """
    rng = np.random.default_rng(seed)
    n = len(path)
    centre = np.array([tuple(p[0]) for p in path])
    radius = np.array([p[1] for p in path])
    u, v = np.array([tuple(p[2]) for p in path]), np.array([tuple(p[3]) for p in path])
    a = np.arange(around) / around * math.tau
    out = u[:, None] * np.cos(a)[None, :, None] + v[:, None] * np.sin(a)[None, :, None]
    # 初始的小起伏打破对称,褶子才会斜着长、有深有浅。
    t = np.arange(n)[:, None] * step
    bump = sum(rng.uniform(0.4, 1) * np.sin(t * rng.uniform(60, 140) + rng.integers(-3, 4) * a[None] + rng.uniform(0, 6.28)) for _ in range(9)) * 0.001
    P = centre[:, None] + out * (radius[:, None] + ease + bump)[..., None]
    fixed = np.zeros(n, bool)
    fixed[:2] = fixed[-2:] = True
    home = P.copy()
    ringlen = math.tau * (radius + ease) * 1.04 / around

    def pull(A, B, rest, k):
        d = B - A
        l = np.linalg.norm(d, axis=-1, keepdims=True)
        return d * (k * 0.5 * (l - rest) / np.maximum(l, 1e-9))

    for it in range(rounds):
        fade = min(1, it / 120)
        for start in (0, 1):
            i = np.arange(start, n - 1, 2)
            c = pull(P[i], P[i + 1], step * (1 + (slack - 1) * fade), 1)
            P[i] += c
            P[i + 1] -= c
        for start in (0, 1):
            k = np.arange(start, around, 2)
            q = (k + 1) % around
            c = pull(P[:, k], P[:, q], ringlen[:, None, None], 0.8)
            P[:, k] += c
            P[:, q] -= c
        for shift in (1, -1):
            other = np.roll(P, shift, axis=1)
            c = pull(P[:-1], other[1:], np.sqrt((step * slack) ** 2 + ringlen[:-1, None, None] ** 2), 0.12)
            P[:-1] += c
            other[1:] -= c
            P = (P + np.roll(other, -shift, axis=1)) / 2
        # 抗弯:往两侧邻点的中点靠,决定褶子的粗细。
        for gap, k in ((1, 0.22), (2, 0.05)):
            mid = (P[: -2 * gap] + P[2 * gap:]) / 2
            P[gap:-gap] += (mid - P[gap:-gap]) * k
        P += (np.roll(P, 1, 1) + np.roll(P, -1, 1) - 2 * P) * 0.03
        P[..., 1] -= 0.00004
        # 碰撞:离中心线不许比肢体半径近。只在附近一段里找最近点。
        best = np.full(P.shape[:2], 1e9)
        push = np.zeros_like(P)
        need = np.zeros(P.shape[:2])
        for off in range(-4, 5):
            j = np.clip(np.arange(n) + off, 0, n - 1)
            d = P - centre[j][:, None]
            axis = np.cross(u[j], v[j])[:, None]
            d = d - axis * np.clip((d * axis).sum(-1, keepdims=True), -1.5 * step, 1.5 * step)
            l = np.linalg.norm(d, axis=-1)
            take = l < best
            best = np.where(take, l, best)
            push = np.where(take[..., None], d / np.maximum(l, 1e-9)[..., None], push)
            need = np.where(take, (radius[j] + 0.0018)[:, None], need)
        P += push * np.maximum(0, need - best)[..., None]
        P -= push * np.maximum(0, best - need - 0.017)[..., None] * 0.3
        P[fixed] = home[fixed]
    return P


def upsample(P):
    """规则网格两个方向各加密一倍(Catmull-Rom),绕圈的方向首尾相接。"""
    a = np.roll(P, 1, 1), P, np.roll(P, -1, 1), np.roll(P, -2, 1)
    mid = (-a[0] + 9 * a[1] + 9 * a[2] - a[3]) / 16
    P = np.stack([P, mid], 2).reshape(P.shape[0], -1, 3)
    pad = np.concatenate([2 * P[:1] - P[1:2], P, 2 * P[-1:] - P[-2:-1]])
    mid = (-pad[:-3] + 9 * pad[1:-2] + 9 * pad[2:-1] - pad[3:]) / 16
    out = np.empty((P.shape[0] * 2 - 1, *P.shape[1:]))
    out[::2], out[1::2] = P, mid
    return out


def crease(P, seed, spots, depth):
    """
    大褶子:一条条斜着绕半圈的棱,谷窄棱圆。关节内侧和袖口最密,中段只剩几道长的。
    `spots` 是 (沿长度的位置, 朝向, 沿长度的散布, 条数)。
    """
    rng = np.random.default_rng(seed)
    n, around = P.shape[:2]
    t = (np.arange(n) / (n - 1))[:, None]
    a = (np.arange(around) / around * math.tau)[None]
    d = np.zeros((n, around))
    for at, facing, spread, count in spots:
        for _ in range(count):
            c, a0 = at + rng.normal(0, spread), facing + rng.normal(0, 0.7)
            w, amp, slant, bow = rng.uniform(0.012, 0.026), rng.uniform(0.45, 1), rng.normal(0, 0.05), rng.normal(0, 0.035)
            q = (a - a0 + math.pi) % math.tau - math.pi
            x = (t - c - slant * q - bow * q * q) / w
            reach = np.exp(-((q / rng.uniform(0.7, 1.5)) ** 2))
            d += amp * reach * (np.exp(-x * x) - 0.55 * np.exp(-(((x - 1.5) / 0.7) ** 2)))
    along = np.gradient(P, axis=0)
    ring = np.roll(P, -1, 1) - np.roll(P, 1, 1)
    normal = np.cross(ring, along)
    normal /= np.maximum(np.linalg.norm(normal, axis=-1, keepdims=True), 1e-9)
    if ((P - P.mean(1, keepdims=True)) * normal).sum() < 0:
        normal = -normal
    ends = np.clip(np.minimum(t / 0.03, (1 - t) / 0.16), 0, 1)
    return P + normal * (np.tanh(d * 0.8) * depth * ends)[..., None]


def cloth_tube(points, radii, seed, stripe=(), spots=(), depth=0.0045, slack=1.25, ease=0.005, step=0.0085, around=44):
    path, _ = resample(tube_path(points, radii), step)
    P = crease(upsample(drape(path, step, around, slack, ease, seed)), seed, spots, depth)
    n, around = P.shape[:2]
    me = bpy.data.meshes.new("suit")
    me.from_pydata(P.reshape(-1, 3).tolist(), [], [(i * around + j, i * around + (j + 1) % around, (i + 1) * around + (j + 1) % around, (i + 1) * around + j) for i in range(n - 1) for j in range(around)])
    o = bpy.data.objects.new("suit", me)
    scene.collection.objects.link(o)
    me.materials.append(mats["suit"])
    me.materials.append(mats["trim"])
    for poly in me.polygons:
        if poly.index % around in stripe:
            poly.material_index = 1
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    finish(o, 80)
    return o


# 直线行驶时的姿势。肩、腕、骨长和 `cockpit.ts` 里解骨骼用的是同一组数,这里的坐标以 x = X 为中线,
# 只做左臂,右臂在运行时镜像。
UPPER, FORE = 0.32, 0.31
shoulder = Vector((0.2, EYE.y - 0.2, EYE.z + 0.01))
wrist = Matrix.Rotation(TILT, 4, "X") @ Vector((0.2335, -0.0625, -0.115)) + Vector((0, HUB.y, HUB.z))
reach = wrist - shoulder
span = min(reach.length, (UPPER + FORE) * 0.995)
reach.normalize()
along = (UPPER ** 2 - FORE ** 2 + span ** 2) / (2 * span)
pole = Vector((0.55, -1, 0))
pole = (pole - reach * pole.dot(reach)).normalized()
elbow = shoulder + reach * along + pole * math.sqrt(max(0, UPPER ** 2 - along ** 2))
print("arm", tuple(shoulder), tuple(elbow), tuple(wrist))
group = "arm"
mix = lambda a, b, t: a.lerp(b, t)
cloth_tube(
    [shoulder + Vector((-0.07, 0.012, -0.03)), shoulder, mix(shoulder, elbow, 0.2), mix(shoulder, elbow, 0.55), mix(shoulder, elbow, 0.86), mix(elbow, wrist, 0.1), mix(elbow, wrist, 0.3), mix(elbow, wrist, 0.62), mix(elbow, wrist, 0.9), wrist + (wrist - elbow).normalized() * 0.012],
    [0.07, 0.068, 0.064, 0.055, 0.046, 0.046, 0.0475, 0.0375, 0.0235, 0.0205], 3, stripe=range(17, 21), spots=((0.1, 2.5, 0.05, 7), (0.33, 0.5, 0.08, 6), (0.5, 1.6, 0.035, 9), (0.55, 4.5, 0.05, 5), (0.72, 1.2, 0.07, 6), (0.88, 2, 0.04, 8)))

group = "body"
for s in (-1, 1):
    hip, knee, ankle = Vector((X + s * 0.095, 0.0, -0.27)), Vector((X + s * 0.125, 0.045, 0.17)), Vector((X + s * 0.105, -0.155, 0.52))
    cloth_tube([hip, mix(hip, knee, 0.35), mix(hip, knee, 0.8), knee, mix(knee, ankle, 0.25), mix(knee, ankle, 0.65), ankle], [0.092, 0.086, 0.068, 0.062, 0.058, 0.047, 0.042], 11 + s, slack=1.12, step=0.0115, around=48, spots=((0.06, 1.5, 0.04, 7), (0.3, 1.5, 0.09, 6), (0.55, 4.5, 0.04, 8), (0.6, 1.5, 0.05, 5), (0.9, 1.5, 0.05, 8)), depth=0.0055)
    toe = ankle + Vector((0, 0.045, 0.1))
    heel = ankle + Vector((0, -0.05, -0.012))
    loft([[heel.lerp(toe, t) + Vector((x * w, y * h, 0)) for x, y in rrect(1, 1, 0.42, 6)] for t, w, h in ((-0.12, 0.03, 0.04), (0, 0.062, 0.085), (0.25, 0.07, 0.1), (0.55, 0.082, 0.07), (0.85, 0.084, 0.05), (1.05, 0.06, 0.035), (1.1, 0.03, 0.02))], "suede", smooth=70)
# 躯干:胸口到胯,前面拉链和两条肩带。
trunk = [(Vector((X, -0.01, -0.3)), 0.165, 0.115), (Vector((X, 0.08, -0.335)), 0.15, 0.108), (Vector((X, 0.18, -0.375)), 0.155, 0.112), (Vector((X, 0.28, -0.415)), 0.168, 0.112), (Vector((X, 0.35, -0.445)), 0.17, 0.095), (Vector((X, 0.395, -0.465)), 0.115, 0.075), (Vector((X, 0.43, -0.47)), 0.062, 0.06)]
rng = random.Random(5)
folds = [(rng.uniform(0.0, 0.32), rng.uniform(-1.2, 1.2), rng.uniform(0.5, 1), rng.uniform(0.008, 0.018), rng.uniform(-0.05, 0.05)) for _ in range(16)]
rows = []
for t in lin(0, len(trunk) - 1, 90):
    i = min(len(trunk) - 2, int(t))
    f = t - i
    e = f * f * (3 - 2 * f)
    c, w, d = trunk[i][0].lerp(trunk[i + 1][0], f), trunk[i][1] + (trunk[i + 1][1] - trunk[i][1]) * e, trunk[i][2] + (trunk[i + 1][2] - trunk[i][2]) * e
    row = []
    for k in range(80):
        a = k / 80 * math.tau
        bump = sum(0.004 * amp * math.exp(-(((c.y - y0 - tilt * math.sin(a)) / width_) ** 2)) * max(0, math.cos(a - math.pi / 2 - a0)) for y0, a0, amp, width_, tilt in folds)
        row.append(c + Vector((math.cos(a) * (w + bump), 0, math.sin(a) * (d + bump))))
    rows.append(row)
loft(rows, "suit", smooth=80)


def on_chest(x, y, lift):
    """胸前表面上的一点:x 离中线,y 是高度。"""
    for (c0, w0, d0), (c1, w1, d1) in zip(trunk, trunk[1:]):
        if c0.y <= y <= c1.y:
            f = (y - c0.y) / (c1.y - c0.y)
            e = f * f * (3 - 2 * f)
            w, d = w0 + (w1 - w0) * e, d0 + (d1 - d0) * e
            return Vector((X + x, y, c0.z + (c1.z - c0.z) * f + d * math.sqrt(max(0.02, 1 - (x / w) ** 2)) + lift))
    return Vector((X + x, y, -0.4 + lift))


# 四点式安全带:两条肩带在胸口的圆扣汇合,腰带从两边过来。带子是织物,边上走线。
def strap(path, half):
    across_ = []
    for i, p in enumerate(path):
        d = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
        n = Vector((0, 0.35, 1))
        side = d.cross(n).normalized()
        n = side.cross(d).normalized()
        across_.append((p, side, n if n.z > 0 else -n))
    loft([[p + q * (half * u) + n * h for u, h in ((-1, 0), (-0.96, 0.0016), (0, 0.002), (0.96, 0.0016), (1, 0), (0, -0.0006))] for p, q, n in across_], "belt", smooth=50)
    for u in (-0.78, 0.78):
        stitches([p + q * (half * u) + n * 0.002 for p, q, n in across_], lambda i: across_[min(i, len(across_) - 1)][2], mat="trim")


buckle = on_chest(0, 0.115, 0.012)
for s in (-1, 1):
    strap([on_chest(s * (0.022 + 0.062 * min(1, t * 1.6)), 0.14 + 0.245 * t, 0.007) for t in lin(0, 1, 26)], 0.0255)
    strap([buckle.lerp(Vector((X + s * 0.185, 0.045, -0.29)), t) + Vector((0, 0, 0.018 * math.sin(t * math.pi))) for t in lin(0.1, 1, 16)], 0.0245)
    y = 0.225
    loft([[on_chest(s * 0.082, y, 0.0095) + Vector((x * k, z * k, h)) for x, z in rrect(0.062, 0.036, 0.005)] for k, h in ((1, -0.003), (1, 0.003), (0.9, 0.005))], "darkalu", bevel=0.0008)
lathe([(0.034, -0.008), (0.035, 0.004), (0.032, 0.009), (0.014, 0.012), (0.001, 0.0125)], "darkalu", buckle, (0, 0.25, 1), n=44)
lathe([(0.0125, 0.011), (0.0125, 0.0145), (0.001, 0.0155)], "red", buckle, (0, 0.25, 1), n=32)

# ══ 合并、展 uv、烘环境光遮蔽 ════════════════════════════════════════
final = {}
for name, objs in parts.items():
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.object
    o.name = name
    o.data.name = name
    # 第一套 uv:按米铺的盒式投影,给皮纹、碳纤维用。
    me = o.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    uv = me.uv_layers.new(name="detail")
    for poly in me.polygons:
        n = poly.normal
        ax = max(range(3), key=lambda k: abs(n[k]))
        for li in poly.loop_indices:
            p = me.vertices[me.loops[li].vertex_index].co
            uv.data[li].uv = ((p.z, p.y), (p.x, p.z), (p.x, p.y))[ax]
    me.uv_layers.new(name="ao")
    me.uv_layers.active_index = 1
    me.uv_layers["ao"].active_render = True
    final[name] = o
    print(name, len(me.polygons), sum(len(p.vertices) - 2 for p in me.polygons))

bpy.ops.object.select_all(action="DESELECT")
for o in final.values():
    o.select_set(True)
bpy.context.view_layer.objects.active = final["still"]
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0012, area_weight=0.2)
bpy.ops.object.mode_set(mode="OBJECT")

img = bpy.data.images.new("ao", 2048, 2048)
img.generated_color = (1, 1, 1, 1)
for m in mats.values():
    node = m.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = img
    m.node_tree.nodes.active = node

final["seat"].location = (-X, 0, 0)
driver = bpy.data.objects.new("seat_driver", final["seat"].data)
driver.location = (X, 0, 0)
scene.collection.objects.link(driver)
wheel = final["wheel"]
wheel.location = HUB
wheel.rotation_euler = (TILT, 0, 0)

# 只在烘焙时挡光的车顶和车尾。
rows = []
for z in lin(-1.0, 0.3, 8):
    rows.append([Vector((x, y, z)) for x, y in ((-width(z), sill(z)), (-width(z) * 0.78, roof(z) - 0.03), (0, roof(z)), (width(z) * 0.78, roof(z) - 0.03), (width(z), sill(z)))])
group = "still"
lid = loft(rows, "plastic", closed=False)
lid.hide_render = False

scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = 24
scene.world = bpy.data.worlds.new("w")
scene.world.light_settings.distance = 0.45
scene.render.bake.margin = 4
scene.render.bake.use_clear = False
for name, others in () if FAST else (("still", ("seat",)), ("seat", ("still",)), ("wheel", ()), ("arm", ()), ("body", ("still", "seat"))):
    for k, o in final.items():
        o.hide_render = k != name and k not in others
    driver.hide_render = "seat" not in others and name != "still"
    lid.hide_render = name not in ("still", "seat")
    bpy.ops.object.select_all(action="DESELECT")
    final[name].select_set(True)
    bpy.context.view_layer.objects.active = final[name]
    bpy.ops.object.bake(type="AO")

if PREVIEW:
    for k, o in final.items():
        o.hide_render = k == "arm"
    driver.hide_render = False
    lid.hide_render = False
    # 预览用的近似姿势,真正的手臂由运行时解骨骼。
    cam = bpy.data.cameras.new("c")
    cam.angle = math.radians(86)
    co = bpy.data.objects.new("c", cam)
    scene.collection.objects.link(co)
    scene.camera = co
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.75, 0.85, 1, 1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 1.6
    sun = bpy.data.objects.new("s", bpy.data.lights.new("s", "SUN"))
    sun.data.energy = 4
    sun.rotation_euler = Vector((0.5, -0.75, -0.6)).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(sun)
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.view_settings.exposure = 0.9
    scene.render.resolution_x, scene.render.resolution_y = 1280, 720
    for i, (eye, at) in enumerate(((EYE, (X, 0.46, 1)), (EYE + Vector((0, 0, 0.12)), (0.2, 0.24, 0.4)), (EYE, (-0.35, 0.2, 0.2)), ((0.02, 0.4, -0.12), (0.0, 0.2, 0.4)))):
        co.location = eye
        co.matrix_world = Matrix.Translation(eye) @ (Vector(at) - Vector(eye)).to_track_quat("-Z", "Y").to_matrix().to_4x4()
        scene.render.filepath = PREVIEW.replace(".png", f"{i}.png")
        bpy.ops.render.render(write_still=True)

# ══ 导出 ═════════════════════════════════════════════════════════════
bpy.data.objects.remove(lid)
wheel.location = (0, 0, 0)
wheel.rotation_euler = (0, 0, 0)
bpy.ops.object.select_all(action="DESELECT")
for o in (*final.values(), driver):
    o.hide_render = False
    o.select_set(True)
for m in mats.values():
    m.node_tree.nodes.remove(m.node_tree.nodes.active)
img.filepath_raw = OUT.replace(".glb", "-ao.webp")
img.file_format = "WEBP"
scene.render.image_settings.file_format = "WEBP"
scene.render.image_settings.quality = 82
scene.render.image_settings.color_mode = "RGB"
img.save_render(img.filepath_raw)
# 细节贴图的 uv 在运行时按米现算,模型里只留遮蔽那一套,文件小一半。
for name in parts:
    layers = final[name].data.uv_layers
    layers.remove(layers["detail"])
bpy.ops.export_scene.gltf(filepath=OUT, export_yup=False, use_selection=True, export_apply=False, export_tangents=False, export_animations=False, export_skins=False, export_morph=False)
print("done")
