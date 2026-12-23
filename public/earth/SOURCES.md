# 地球贴图来源

| 文件 | 内容 | 来源 |
|---|---|---|
| `day-8k.jpg`、`day-2k.jpg` | 地表 | Natural Earth「Natural Earth I with Shaded Relief and Water」1:50m,重新调成卫星照片的色调 |
| `data.jpg` | R 陆地,G 夜里的灯光,B 海深浅 | Natural Earth 1:50m Land、1:10m Populated Places,灯光按城市人口撒点画出来 |
| `near-<种子>.jpg` | 五个赛场周围的高清地表,上半是颜色,下半是陆地 | Natural Earth「Natural Earth I with Shaded Relief, Water, and Drainages」1:10m、1:10m Land;山谷明暗按 AWS Terrain Tiles 的高程算,只用其中 SRTM、GMTED2010、ETOPO1 的块 |

Natural Earth 的数据属于公有领域(<https://www.naturalearthdata.com/about/terms-of-use/>),
下载自 <https://naturalearth.s3.amazonaws.com/>。
高程块下载自 <https://elevation-tiles-prod.s3.amazonaws.com/>;SRTM、GMTED2010(NASA / USGS)和 ETOPO1(NOAA)
是美国政府作品,公有领域。带 EU-DEM 的块要求署名,脚本按响应头里的来源跳过。云、大气、星空是着色器现算的,没有素材。

重新生成:`python tools/earth/make_earth.py <数据目录> public/earth`(要 numpy、Pillow);高清地表用 `make_regions.py`。
