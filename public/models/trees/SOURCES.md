# 树和草

由 `tools/plants/` 从 [Poly Haven](https://polyhaven.com) 的扫描模型拍成的图集。原模型全部 CC0 1.0(公有领域,不要求署名)。
模型没有原样放进来:一棵几百万个三角形,游戏里画的是它一层一层的照片。

| 文件 | 原模型 |
|---|---|
| `fir-*` | https://polyhaven.com/a/fir_tree_01 (第 a 棵) |
| `spruce-*` | https://polyhaven.com/a/fir_sapling_medium (第 a 棵) |
| `jacaranda-*` | https://polyhaven.com/a/jacaranda_tree |
| `ash-*` | https://polyhaven.com/a/tree_small_02 |
| `olive-*` | https://polyhaven.com/a/island_tree_01 |
| `grass-*` | https://polyhaven.com/a/grass_medium_01 、 https://polyhaven.com/a/grass_medium_02 |
| `undergrowth-*` | https://polyhaven.com/a/fern_02 、 https://polyhaven.com/a/nettle_plant 、 https://polyhaven.com/a/shrub_02 、 https://polyhaven.com/a/shrub_03 、 https://polyhaven.com/a/shrub_04 |

`trees.json`:每张卡片立在哪、对应图集里哪一格。加载失败时退回程序化的树和草。

`<树名>-near-*`、`<树名>-bark`、`near.json`、`wood.glb` 是近处那种立体的树(`tools/plants/branches.py`、`wood.mjs`):同一批原模型拆成枝条,
每种枝条拍两张,照原位装回去;树干和粗枝是减过面的网格,树皮取自原模型的贴图。没加载上时近处也用一层一层的照片树。
