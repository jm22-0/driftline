# 实拍贴图来源

全部来自 Poly Haven(https://polyhaven.com),许可 **CC0**(公有领域,无署名义务)。
下载 1k JPG 后重新缩放/压缩(路面 1024²,其余 512²,质量 82)。

| 用途 | Poly Haven 资产 |
|---|---|
| 路面(实物 2 米见方) | asphalt_pit_lane |
| 路肩的碎石土(1024²,只取颜色) | grass_path_3 |
| 护墙 | concrete_wall_008 |
| 地形·荒漠 | dry_ground_rocks |
| 地形·高原岩地 | aerial_ground_rock |
| 地形·火山 | burned_ground_01 |
| 座舱皮革(只取法线和粗糙度,1024²) | brown_leather |
| 座舱麂皮、赛车服、手套(只取法线和粗糙度) | scuba_suede |
| 林下落叶(1024²,只取颜色和法线,下同) | forest_leaves_03 |
| 草地 | forrest_ground_01 |
| 荒漠树下的枯草 | withered_grass |

## 拉力赛段的地面(`stage/`)

同样来自 Poly Haven,CC0。1k JPG 转 webp,颜色、法线、高度各一张:`node tools/stage/ground.mjs <下载目录> public/textures/stage`。

| 用途 | Poly Haven 资产 |
|---|---|
| 压实的路面 | [sandy_gravel_02](https://polyhaven.com/a/sandy_gravel_02) |
| 碎石 | [rocky_trail](https://polyhaven.com/a/rocky_trail) |
| 坎上的土 | [brown_mud_dry](https://polyhaven.com/a/brown_mud_dry) |
| 岩壁 | [rock_face_03](https://polyhaven.com/a/rock_face_03) |
| 雨天的路面 | [muddy_tracks](https://polyhaven.com/a/muddy_tracks) |
| 雨天路边的稠泥 | [brown_mud_03](https://polyhaven.com/a/brown_mud_03) |

## 拉力赛段的村子(`village/`)

同样来自 Poly Haven,CC0。1k JPG 转 webp,颜色、法线各一张:`node tools/stage/village.mjs <下载目录> public/textures/village`。

| 用途 | Poly Haven 资产 |
|---|---|
| 灰泥墙(林道) | [white_stucco_02](https://polyhaven.com/a/white_stucco_02) |
| 土坯墙(荒漠) | [clay_plaster](https://polyhaven.com/a/clay_plaster) |
| 瓦顶 | [roof_3](https://polyhaven.com/a/roof_3) |
| 木板 | [old_planks_02](https://polyhaven.com/a/old_planks_02) |
| 波纹铁皮(火山) | [corrugated_iron_03](https://polyhaven.com/a/corrugated_iron_03) |
| 石墙、墙脚 | [castle_wall_slates](https://polyhaven.com/a/castle_wall_slates) |
| 石墙(荒漠、火山) | [rock_wall_10](https://polyhaven.com/a/rock_wall_10) |

## 天空(背景)

| 文件 | 来源 | 许可 | 处理 |
|---|---|---|---|
| `evening_road_01_puresky_sky.jpg` | Poly Haven `evening_road_01_puresky`(https://polyhaven.com/a/evening_road_01_puresky),4k HDR | CC0 | 线性值 ÷16 后按 γ2.2 编码为 sRGB JPG(q85);地平线以下用地平线那一行填平 |
| `kloofendal_48d_partly_cloudy_puresky_sky.jpg` | Poly Haven `kloofendal_48d_partly_cloudy_puresky`(https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky),4k HDR | CC0 | `tools/sky/make_sky.py`,÷8,校色 0.9 1.06 1.02 |
| `qwantani_afternoon_puresky_sky.jpg` | Poly Haven `qwantani_afternoon_puresky`(https://polyhaven.com/a/qwantani_afternoon_puresky),4k HDR | CC0 | 同上,÷5 |
| `kloofendal_38d_partly_cloudy_puresky_sky.jpg` | Poly Haven `kloofendal_38d_partly_cloudy_puresky`(https://polyhaven.com/a/kloofendal_38d_partly_cloudy_puresky),4k HDR | CC0 | 同上,÷8,校色 0.94 1.04 1 |
| `overcast_soil_puresky_sky.jpg` | Poly Haven `overcast_soil_puresky`(https://polyhaven.com/a/overcast_soil_puresky),4k HDR | CC0 | 下雨用。线性值 ÷6 后同样编码;地平线以下填平 |
