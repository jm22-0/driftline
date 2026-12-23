# 地球贴图来源

| 文件 | 内容 | 来源 |
|---|---|---|
| `day-8k.jpg`、`day-2k.jpg` | 地表 | Natural Earth「Natural Earth I with Shaded Relief and Water」1:50m,重新调成卫星照片的色调 |
| `data.jpg` | R 陆地,G 夜里的灯光,B 海深浅 | Natural Earth 1:50m Land、1:10m Populated Places,灯光按城市人口撒点画出来 |
| `near-<种子>.jpg` | 五个赛场周围的高清地表,上半是颜色,下半是陆地 | Natural Earth「Natural Earth I with Shaded Relief, Water, and Drainages」1:10m、1:10m Land |

Natural Earth 的数据属于公有领域(<https://www.naturalearthdata.com/about/terms-of-use/>),
下载自 <https://naturalearth.s3.amazonaws.com/>。云、大气、星空是着色器现算的,没有素材。

重新生成:`python tools/earth/make_earth.py <数据目录> public/earth`(要 numpy、Pillow);高清地表用 `make_regions.py`。
