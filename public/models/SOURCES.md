# 模型来源

| 文件 | 来源 | 重新生成 |
|---|---|---|
| `cockpit.glb` | 本项目自建(Blender 5.2 脚本,没有用任何现成模型) | `python tools/blender/cockpit.py out.glb`,再 `node tools/blender/pack.mjs out.glb public/models/cockpit.glb` |
| `cockpit-ao.webp` | 同一个脚本烘焙的环境光遮蔽 | 脚本同时写出 `out-ao.webp` |

造型参照真车(Alpine A110)内饰照片的布局和比例;照片只用来看,没有进仓库,也没有复制厂商标志。
Python 环境:`pip install bpy==5.2.6 numpy`(需要 Python 3.13)。
