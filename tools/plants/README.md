# 树和草的图集

`public/models/trees/` 里的图都由这里生成。原模型几百万个三角形、几百 MB,不进仓库。

```bash
mkdir -p /tmp/plants && cd /tmp/plants
python3 <仓库>/tools/plants/fetch.py fir_tree_01 fir_sapling_medium jacaranda_tree tree_small_02 island_tree_01 grass_medium_01 grass_medium_02 \
  fern_02 nettle_plant shrub_02 shrub_03 shrub_04 dead_tree_trunk tree_stump_01 dry_branches_medium_01
cd <仓库>/tools/plants
gcc -O3 -march=native -ffast-math -shared -fPIC -o raster.so raster.c -lm
python3 bake.py /tmp/plants ../../public/models/trees
python3 grass.py /tmp/plants ../../public/models/trees
python3 undergrowth.py /tmp/plants ../../public/models/trees
# 近处那种立体的树:枝条图集、near.json、树干网格。
mkdir -p /tmp/plants-wood
python3 -I branches.py /tmp/plants ../../public/models/trees /tmp/plants-wood
node wood.mjs /tmp/plants-wood ../../public/models/trees/wood.glb
```

要 `numpy` 和 `Pillow`。倒木、树桩、枯枝另用 `deadwood.mjs`(用法写在文件头)。`raster.so` 不提交。
