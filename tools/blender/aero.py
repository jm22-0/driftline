"""玩家车的空力套件建模脚本(Blender 5.2,`pip install bpy==5.2.6`,需要 Python 3.13)。

    node tools/blender/shape.mjs /tmp/body.json
    python tools/blender/aero.py /tmp/body.json /tmp/aero.glb
    node tools/blender/pack.mjs /tmp/aero.glb public/models/aero.glb

参照 Alpine A110 的赛道版照片建模:前唇、前角的双层小翼、机盖出风口的导流盖、门槛刀片、
后轮后面的黑色侧板、桁架支架的尾翼。没有用任何现成模型,也没有照搬车标。

所有零件都贴着车壳的底稿长(往车壳上打射线取位置和法线)。车壳改了要重新跑一遍。
坐标是游戏里的车体坐标:+X 车左、+Y 上、+Z 车头。
"""

import json
import math
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

BODY, OUT = sys.argv[1:3]
data = json.load(open(BODY))
G = data["ground"]
tree = BVHTree.FromPolygons([Vector(v) for v in data["verts"]], data["faces"])

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# 材质名是和 `src/gfx/carAero.ts` 的约定。
MATS = {"carbon": ((0.03, 0.03, 0.032), 0.3), "gloss": ((0.008, 0.008, 0.009), 0.12), "trim": ((0.02, 0.02, 0.02), 0.7), "paint": ((0.01, 0.1, 0.5), 0.2), "lens": ((0.8, 0.8, 0.78), 0.1)}
mats = {}
for name, (color, rough) in MATS.items():
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    mats[name] = m
objs = []


def lin(a, b, n):
    return [a + (b - a) * i / n for i in range(n + 1)]


def smooth(a, b, v):
    t = min(1, max(0, (v - a) / (b - a)))
    return t * t * (3 - 2 * t)


def curve(points):
    """折线 → 单调的平滑插值。"""
    def f(v):
        if v <= points[0][0]:
            return points[0][1]
        for (a, p), (b, q) in zip(points, points[1:]):
            if v <= b:
                return p + (q - p) * smooth(a, b, v)
        return points[-1][1]
    return f


# ── 车壳上取点 ────────────────────────────────────────────────────────
def hit(origin, direction, what):
    at, normal, _, _ = tree.ray_cast(Vector(origin), Vector(direction).normalized())
    if at is None:
        raise SystemExit(f"射线没碰到车壳:{what} {origin}")
    return at, normal if normal.dot(Vector(direction)) < 0 else -normal


def top(x, z):
    return hit((x, 1.0, z), (0, -1, 0), "上表面")


def side(s, h, z):
    """离地 h、前后 z 处的侧面。"""
    return hit((s * 2, G + h, z), (-s, 0, 0), "侧面")


def nose(x, h):
    return hit((x, G + h, 4), (0, 0, -1), "车头")


# ── 建网格 ────────────────────────────────────────────────────────────
def obj(verts, faces, mat, bevel=0.0, segments=3, thick=0.0, subsurf=0, angle=35):
    me = bpy.data.meshes.new(mat)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    o = bpy.data.objects.new(mat, me)
    scene.collection.objects.link(o)
    me.materials.append(mats[mat])
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    if subsurf:
        o.modifiers.new("u", "SUBSURF").levels = subsurf
    if thick:
        s = o.modifiers.new("s", "SOLIDIFY")
        s.thickness = thick
        s.offset = 0
        s.use_even_offset = True
    if bevel:
        b = o.modifiers.new("b", "BEVEL")
        b.width = bevel
        b.segments = segments
        b.limit_method = "ANGLE"
        b.angle_limit = math.radians(40)
    for m in list(o.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
    objs.append(o)
    return o


def loft(rings, mat, closed=True, caps=True, **kw):
    n = len(rings[0])
    faces = []
    for i in range(len(rings) - 1):
        for j in range(n if closed else n - 1):
            a, b = i * n + j, i * n + (j + 1) % n
            faces.append((a, b, b + n, a + n))
    if closed and caps:
        faces += [tuple(range(n)), tuple(range((len(rings) - 1) * n, len(rings) * n))]
    return obj([p for r in rings for p in r], faces, mat, **kw)


def plate(outline, x, half, mat, **kw):
    """侧视轮廓 [(z, 离地高度)] 往两边挤出 half。"""
    return loft([[Vector((x + s * half, G + h, z)) for z, h in outline] for s in (-1, 1)], mat, **kw)


# ══ 前唇:沿车头弧面探出去,两端翘起来包住前角 ═══════════════════════════
HALF = 0.855
reach = lambda x: 0.055 + 0.02 * smooth(0.45, 0.8, abs(x))
# 贴着黑色下沿取,再高一点就打进格栅的凹口里了。
# 最外面几厘米下沿已经收进去了,照前角的弧度接着往外延。
def edge(x):
    x, rim = abs(x), 0.79
    if x <= rim:
        return nose(x, 0.155)[0].z
    a, b = nose(rim - 0.03, 0.155)[0].z, nose(rim, 0.155)[0].z
    slope = (b - a) / 0.03
    return b + slope * (x - rim) * 1.15
lift = lambda x: 0.012 * smooth(0.62, HALF, abs(x))
rings = []
for x in lin(-HALF, HALF, 72):
    z, y = edge(x) + reach(x), G + 0.112 + lift(x)
    rings.append([Vector((x, y + dy, z + dz)) for dz, dy in ((0, 0.002), (-0.012, 0.0085), (-0.09, 0.013), (-0.22, 0.013), (-0.22, 0), (-0.02, -0.002))])
loft(rings, "carbon", bevel=0.0015)
# 上面叠一层短的,前唇才不是一片孤零零的板。
rings = []
for x in lin(-0.62, 0.62, 48):
    z, y = edge(x) + reach(x) - 0.03, G + 0.132
    fade = 1 - smooth(0.5, 0.62, abs(x))
    rings.append([Vector((x, y + dy * (0.3 + 0.7 * fade), z + dz)) for dz, dy in ((0, 0), (-0.02, 0.012), (-0.09, 0.03), (-0.09, -0.004))])
loft(rings, "gloss", bevel=0.001)
for s in (-1, 1):
    z = edge(s * 0.84) + reach(0.84)
    plate([(z + 0.004, 0.105), (z + 0.002, 0.155), (z - 0.05, 0.195), (z - 0.2, 0.2), (z - 0.24, 0.17), (z - 0.24, 0.105)], s * HALF, 0.005, "carbon", bevel=0.0018)

# 大嘴里的四根横条。
for h in (0.236, 0.27, 0.304, 0.338):
    half = 0.5 if h < 0.3 else 0.555 - (h - 0.29) * 1.3
    rings = []
    for x in lin(-half, half, 40):
        z = -0.034
        y = G + h
        # 嘴往里凹,取的是凹口两侧车漆面的弧,不能打到格栅底上去。
        front = nose(x, 0.392)[0].z + 0.012
        rings.append([Vector((x, y + dy, front + z + dz)) for dz, dy in ((0, 0), (-0.006, 0.0045), (-0.03, 0.007), (-0.03, 0.001))])
    loft(rings, "trim", bevel=0.0008)

# ══ 前角小翼:一片竖的底板,上下两层往外翘的刀片 ═══════════════════════
for s in (-1, 1):
    def corner(t, h, grow):
        z = 1.915 - 0.205 * t
        p, n = side(s, h, z)
        n = Vector((n.x, n.y * 0.3, n.z)).normalized()
        return p + n * grow
    # 底板。
    rows = []
    for t in lin(0, 1, 10):
        low, high = 0.36 + 0.02 * t, 0.475 + 0.1 * t
        rows.append([corner(t, h, 0.004) for h in lin(low, high, 5)])
    loft(rows, "gloss", closed=False, thick=0.006, bevel=0.0012)
    for base, rise, depth in ((0.385, 0.045, 0.082), (0.475, 0.065, 0.066)):
        rows = []
        for t in lin(0, 1, 16):
            h = base + rise * t ** 1.4
            d = depth * smooth(-0.15, 0.55, t) * (1 - 0.25 * smooth(0.75, 1, t))
            root = corner(t, h, 0)
            out = (corner(t, h, 1) - root)
            out.y = 0
            out.normalize()
            row = []
            for u in (0, 0.35, 0.7, 0.92, 1):
                row.append(root + out * (0.002 + d * u) + Vector((0, 0.02 * u ** 3 * smooth(0, 0.6, t), 0)))
            rows.append(row)
        loft(rows, "carbon", closed=False, thick=0.0055, bevel=0.0016, subsurf=1)

# ══ 机盖:两个朝后张口的导流盖,和前面那道横缝的翻边 ═══════════════════════
def on_top(x, z, h):
    p, n = top(x, z)
    return Vector((p.x, p.y, p.z)) + Vector((0, 1, 0)) * h

for s in (-1, 1):
    rows = []
    for t in lin(0, 1, 14):
        z = 1.475 - 0.085 * t
        x0, x1 = 0.232 - 0.022 * t, 0.418 + 0.012 * t
        row = []
        for u in lin(0, 1, 14):
            # 边上贴着机盖,中间拱起来;越往后拱得越高,口子就开在后沿。
            arch = (1 - (2 * u - 1) ** 4) * smooth(-0.1, 1, t) * 0.03
            x = s * (x0 + (x1 - x0) * u)
            row.append((x, z, arch))
        rows.append(row)
    # 开口上方没有车壳可打,用口子前后两边的高度连一条直线。
    def skin(x, z):
        a, b = top(x, 1.49)[0], top(x, 1.285)[0]
        k = (1.49 - z) / (1.49 - 1.285)
        return a.y + (b.y - a.y) * k
    loft([[Vector((x, skin(x, z) + arch + 0.0015, z)) for x, z, arch in row] for row in rows], "paint", closed=False, thick=0.003, bevel=0.0008)
    # 口子里的两片导流板。
    for z in (1.365, 1.405):
        rows = [[Vector((s * x, skin(s * x, z) - 0.034 + 0.03 * v, z - 0.03 * v)) for v in lin(0, 1, 4)] for x in lin(0.225, 0.42, 8)]
        loft(rows, "gloss", closed=False, thick=0.003, bevel=0.0008)

rows = []
for x in lin(-0.325, 0.325, 40):
    fade = 1 - smooth(0.2, 0.325, abs(x))
    z0 = 1.69 - 0.03 * smooth(0.2, 0.325, abs(x))
    y = top(x, 1.698)[0].y
    rows.append([Vector((x, y + dy * fade + 0.0015, z0 + dz)) for dz, dy in ((0.03, -0.0075), (0.012, 0.002), (-0.004, 0.007), (-0.016, 0.0065), (-0.024, 0.0))])
loft(rows, "paint", closed=False, thick=0.0025, bevel=0.0008)

# ══ 门槛刀片:前薄后宽,后端翘起一片小翼 ═══════════════════════════════
for s in (-1, 1):
    rings = []
    for z in lin(0.9, -0.9, 48):
        base = abs(side(s, 0.235, z)[0].x)
        t = (0.9 - z) / 1.8
        out = 0.012 + 0.05 * smooth(0, 0.8, t)
        kick = 0.055 * smooth(0.8, 1, t) ** 2
        y = G + 0.112
        rings.append([Vector((s * (base + o), y + h, z)) for o, h in ((-0.12, 0), (-0.12, 0.012), (out * 0.6, 0.012 + kick * 0.35), (out, 0.012 + kick), (out + 0.004, 0.006 + kick), (out * 0.6, kick * 0.2))])
    loft(rings, "carbon", bevel=0.0016)

# ══ 后轮后面的黑色侧板 ════════════════════════════════════════════════
WHEEL, ARCH = 0.325, 0.36
for s in (-1, 1):
    front = lambda h: -1.3 - math.sqrt(max(0, (ARCH + 0.012) ** 2 - (h - WHEEL) ** 2))
    back = curve([(0.24, -1.86), (0.4, -1.99), (0.52, -1.965), (0.615, -1.86)])
    rows = []
    for h in lin(0.25, 0.615, 22):
        row = []
        for u in lin(0, 1, 20):
            z = front(h) + (back(h) - front(h)) * u
            p, n = side(s, h, z)
            # 中间竖着折一道棱,光打上去分得出两个面。
            crest = 0.02 * (1 - abs(u - 0.42) / 0.58) * smooth(0.25, 0.33, h) * (1 - smooth(0.52, 0.615, h))
            row.append(p + Vector((n.x, 0, n.z)).normalized() * (0.0045 + max(0, crest)))
        rows.append(row)
    loft(rows, "gloss", closed=False, thick=0.007, bevel=0.0016, angle=28)
    for h in (0.36, 0.4, 0.44):
        rows = []
        for u in lin(0.5, 0.9, 10):
            z = front(h) + (back(h) - front(h)) * u
            p, n = side(s, h, z)
            n = Vector((n.x, 0, n.z)).normalized()
            fade = math.sin((u - 0.5) / 0.4 * math.pi) ** 0.5 if 0.5 < u < 0.9 else 0
            rows.append([p + n * (0.01 + 0.016 * fade * v) + Vector((0, -0.014 * v, 0)) for v in lin(0, 1, 3)])
        loft(rows, "trim", closed=False, thick=0.004, bevel=0.0008)

# ══ 尾翼 ═════════════════════════════════════════════════════════════
def aerofoil(chord, camber, thick, n=16):
    """前缘在原点、往 −z 走的倒置翼型(下凸)。"""
    up, low = [], []
    for i in range(n + 1):
        c = 0.5 - 0.5 * math.cos(math.pi * i / n)
        t = 5 * thick * (0.2969 * math.sqrt(c) - 0.126 * c - 0.3516 * c * c + 0.2843 * c ** 3 - 0.1015 * c ** 4)
        m = -camber * 4 * c * (1 - c)
        up.append((-c * chord, m + t * chord * 0.6))
        low.append((-c * chord, m - t * chord))
    return up + low[::-1][1:-1]


SPAN, LEAD, HEIGHT = 0.76, -1.80, 1.115
def section(x):
    a = 0.16 + 0.05 * smooth(0.3, 0.7, abs(x))
    drop = -0.012 * smooth(0.45, SPAN, abs(x))
    return [Vector((x, G + HEIGHT + drop + y * math.cos(a) - z * math.sin(a), LEAD + z * math.cos(a) + y * math.sin(a))) for z, y in aerofoil(0.265, 0.016, 0.1)]

loft([section(x) for x in lin(-SPAN, SPAN, 44)], "carbon", bevel=0)
# 后缘上翻的小立边。
trail = lambda x: section(x)[16]
loft([[trail(x) + Vector((0, dy, dz)) for dz, dy in ((0.004, -0.003), (0.001, 0.02), (-0.003, 0.02), (-0.004, -0.003))] for x in lin(-SPAN, SPAN, 44)], "gloss", bevel=0.0006)
for s in (-1, 1):
    y0 = HEIGHT
    plate([(LEAD + 0.03, y0 - 0.012), (LEAD + 0.012, y0 + 0.026), (LEAD - 0.12, y0 + 0.062), (LEAD - 0.29, y0 + 0.085), (LEAD - 0.305, y0 + 0.07),
           (LEAD - 0.292, y0 - 0.05), (LEAD - 0.25, y0 - 0.085), (LEAD - 0.07, y0 - 0.072), (LEAD + 0.01, y0 - 0.045)], s * SPAN, 0.0055, "carbon", bevel=0.0018)

# 桁架支架:外框加两根斜撑,中间是空的。
for s in (-1, 1):
    x = s * 0.42
    y_under = min(p.y for p in section(x)) - G
    deck = lambda z: top(x, z)[0].y - G - 0.004
    a, b = (-1.735, deck(-1.735)), (-1.955, deck(-1.955))
    c, d = (-1.855, y_under + 0.012), (-1.985, y_under + 0.02)
    def bar(p, q, w):
        dz, dy = q[0] - p[0], q[1] - p[1]
        l = math.hypot(dz, dy)
        nz, ny = -dy / l * w, dz / l * w
        plate([(p[0] - nz, p[1] - ny), (p[0] + nz, p[1] + ny), (q[0] + nz, q[1] + ny), (q[0] - nz, q[1] - ny)], x, 0.0065, "gloss", bevel=0.0018)
    bar(a, c, 0.0085)
    bar(b, d, 0.0085)
    bar(b, c, 0.0065)
    bar((a[0] + 0.006, a[1] + 0.004), (b[0] - 0.006, b[1] + 0.004), 0.007)
    bar(c, d, 0.007)
    for z in (-1.76, -1.93):
        p = top(x, z)[0]
        loft([[p + Vector((0.013 * k * math.cos(i * math.tau / 20), h, 0.013 * k * math.sin(i * math.tau / 20))) for i in range(20)] for k, h in ((1.6, -0.003), (1.6, 0.004), (0.9, 0.0055), (0.6, 0.011), (0.1, 0.0115))], "gloss")

# ══ 翼子板上的侧标灯 ══════════════════════════════════════════════════
for s in (-1, 1):
    for k, (mat, grow, lift_) in enumerate((("gloss", 1.0, 0.001), ("lens", 0.8, 0.0035))):
        rings = []
        for q, h in ((1, -0.002), (0.97, 0.6), (0.7, 1), (0.02, 1.15)):
            ring = []
            for i in range(28):
                a = i * math.tau / 28
                cz = math.copysign(abs(math.cos(a)) ** 0.7, math.cos(a)) * 0.034 * grow * q
                cy = math.copysign(abs(math.sin(a)) ** 0.8, math.sin(a)) * 0.0125 * grow * q
                p, n = side(s, 0.665 + cy, 0.835 + cz)
                ring.append(p + n * (lift_ + 0.0035 * h))
            rings.append(ring)
        loft(rings, mat, angle=50)

# ══ 按材质合并、导出 ══════════════════════════════════════════════════
final = []
sorted_ = {name: [o for o in objs if o.data.materials[0].name == name] for name in mats}
for name, same in sorted_.items():
    if not same:
        continue
    bpy.ops.object.select_all(action="DESELECT")
    for o in same:
        o.select_set(True)
    bpy.context.view_layer.objects.active = same[0]
    bpy.ops.object.join()
    o = bpy.context.object
    o.name = o.data.name = name
    final.append(o)
    print(name, sum(len(p.vertices) - 2 for p in o.data.polygons))

bpy.ops.object.select_all(action="DESELECT")
for o in final:
    o.select_set(True)
bpy.ops.export_scene.gltf(filepath=OUT, export_yup=False, use_selection=True, export_apply=False, export_texcoords=False, export_tangents=False, export_animations=False, export_skins=False, export_morph=False)
print("done")
