# 模型来源

| 文件 | 来源 | 重新生成 |
|---|---|---|
| `cockpit.glb` | 本项目自建(Blender 5.2 脚本,没有用任何现成模型) | `python tools/blender/cockpit.py out.glb`,再 `node tools/blender/pack.mjs out.glb public/models/cockpit.glb` |
| `cockpit-ao.webp` | 同一个脚本烘焙的环境光遮蔽 | 脚本同时写出 `out-ao.webp` |
| `aero.glb` | 本项目自建(同上),玩家车的空力套件 | `node tools/blender/shape.mjs body.json`,`python tools/blender/aero.py body.json out.glb`,再用 `pack.mjs` 压缩 |
| `figures.glb` | 本项目自建(距离场脚本,没有用任何现成模型):领奖的车手、看台前排的观众 | `python tools/figures/make_figures.py out.glb`,再用 `pack.mjs` 压缩 |
| `deadwood.glb` | Poly Haven 的扫描模型(CC0):[dead_tree_trunk](https://polyhaven.com/a/dead_tree_trunk)、[tree_stump_01](https://polyhaven.com/a/tree_stump_01)、[dry_branches_medium_01](https://polyhaven.com/a/dry_branches_medium_01),减过面、贴图缩到 512 | `node tools/plants/deadwood.mjs /tmp/plants public/models/deadwood.glb` |
| `rocks.glb` | Poly Haven 的扫描模型(CC0):[namaqualand_boulder_02](https://polyhaven.com/a/namaqualand_boulder_02), [namaqualand_boulder_04](https://polyhaven.com/a/namaqualand_boulder_04), [namaqualand_boulders_01](https://polyhaven.com/a/namaqualand_boulders_01), [rock_moss_set_01](https://polyhaven.com/a/rock_moss_set_01), [namaqualand_cliff_01](https://polyhaven.com/a/namaqualand_cliff_01), [namaqualand_cliff_02](https://polyhaven.com/a/namaqualand_cliff_02), [rock_face_01](https://polyhaven.com/a/rock_face_01),减过面、贴图缩到 512/1024。拉力赛段两边的石头和崖壁 | `node tools/stage/rocks.mjs <下载目录> public/models/rocks.glb` |

造型参照真车(Alpine A110)照片的布局和比例;照片只用来看,没有进仓库,也没有复制厂商标志。
Python 环境:`pip install bpy==5.2.6 numpy`(需要 Python 3.13)。
