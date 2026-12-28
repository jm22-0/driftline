# driftline

浏览器里跑的写实向赛车计时赛。TypeScript + three.js,物理用 Rapier,四轮 raycast 与轮胎模型自写。

🎮 **[在线试玩](https://jm22-0.github.io/driftline/)**

## 游戏内容

- **赛道**:由 seed 程序化生成的闭环赛道,带护墙、起跑线、维修区、赛道外的程序化地形与场景。
- **比赛流程**:编队、倒计时发车、跑完指定圈数后结算(`src/game/raceSession.ts`)。
  安全车与名次表、检查点与圈计时同样在代码里。
- **倒带**:按住 R 把整个赛场倒回去,松开后从停下的那一格接着跑。
- **幽灵与记录**:赛道的圈速和操作记录保存在浏览器本地(`src/game/records.ts`)。
- **车辆**:车库里可选车型、涂装、号码与设计;车身、轮胎、内饰全部由代码生成。
- **天气与时段**:雨量由 seed 决定,可以半路变天;支持夜赛(`?night=1`)。
- **画面**:大气天空、IBL、阴影、程序化 PBR 材质,后处理链由 `src/gfx/postprocess.ts` 组织。
- **音频**:引擎、观众、环境声和两人解说放录音(`public/sounds/`),轮胎、风、撞击、雨等由 Web Audio 合成;
  录音加载失败时引擎和观众退回合成音,解说只是不出声。
- **操作方式**:键盘、鼠标自由视角(指针锁定)、触屏控件。

路线与进度见 [docs/PLAN.md](docs/PLAN.md),接手前请先读 [docs/HANDOFF.md](docs/HANDOFF.md)。

## 操作

| 键 | 作用 |
|---|---|
| `W` / `↑` | 油门 |
| `S` / `↓` | 倒车 / 刹车(菜单里写作「刹车、倒车」) |
| `A` `D` / `←` `→` | 转向 |
| `Space` / `Shift` | 刹车 |
| `R`(按住) | 倒带 |
| `C` | 切换第一人称 / 追车视角 |
| `L` | 显示 / 隐藏行车线 |
| `Enter` | 跳过编队 |
| `Esc` | 暂停 / 继续 |

- 鼠标:点击画面进入指针锁定后移动鼠标转动视角,松手会自动回正;`Esc` 退出锁定并暂停。
- 赛前的开场镜头和发车画面,点击画面或按键即可跳过。
- 触屏设备会显示触控层;桌面上可用 `?touch=1` 强制打开。

## 网址参数

以下参数都是调试和截图用的开关,定稿的数值仍只在 `src/game/tuning.ts`。

| 参数 | 作用 |
|---|---|
| `seed=N` | 指定赛道种子;带了 `seed`、`course`、`pit` 或 `test` 任一项就跳过启动界面直接进入 |
| `course=flat` | 换成没有赛道的平地,调手感用 |
| `pit=1` / `pit=entry` | 把车放在维修区车位 / 维修区入口前 |
| `test=1` | 确定性测试模式:关闭实时主循环与本地存档,由外部逐帧推进 |
| `night=1` | 夜赛 |
| `post=none` / `post=a,b` | 关掉全部后处理,或只保留列出的环节(`ao`、`haze`、`motion`、`objmotion`、`bloom`、`smaa`、`vignette`) |
| `exposure=`、`bloom=` | 覆盖曝光与泛光强度 |
| `quality=N` | 把画质锁定在第 N 档,不再自动调整 |
| `rt=0/1`、`shadows=`、`taa=`、`lens=`、`shafts=` | 反射光追、阴影、时间抗锯齿、镜头效果、光柱的开关;未指定时按设备能力决定 |
| `crowd=`、`woods=` | 观众与树林的开关 |
| `rain=0..1` | 硬性指定降雨量 |
| `shift=start@N`、`shift=stop@N`、`shift=none` | 指定比赛中途的变天 / 放晴,或关掉变天 |
| `sc=0/1` | 关闭 / 开启安全车 |
| `rewind=1` | 测试模式下也开启倒带 |
| `touch=1` | 强制显示触控控件 |
| `car`、`paint`、`number`、`design` | 指定车型、涂装、号码与设计,覆盖车库里的选择 |

## 开发

```bash
npm install
npm run dev
```

| 命令 | 作用 |
|---|---|
| `npm run dev` | 本地开发服务器 |
| `npm run build` | 生产构建到 `dist/` |
| `npm run preview` | 预览构建产物 |
| `npm run typecheck` | `tsc --noEmit` 类型检查 |
| `npm run test` | 单元测试(vitest) |
| `npm run test:visual` | 无头截图冒烟测试(Playwright) |
| `npm run shoot` | 无头截图到 `tests/visual/__output__/`,支持 `--seed`、`--camera`、`--frames`、`--throttle`、`--steer`、`--brake`、`--out`、`--no-build`,见 `scripts/shoot.ts` |
| `npm run perf` | 量每帧渲染成本(`scripts/perf.ts`) |
| `npm run curate-tracks` | 精选赛道相关的脚本(`scripts/curate-tracks.ts`) |
| `npm run loadtime` | 首屏加载耗时(`scripts/loadtime.ts`) |
| `npm run zoom`、`spin-probe`、`drift-probe`、`crowd-probe` | 调试用探针脚本,见 `scripts/` |

截图与单元测试都依赖确定性步进:同一 seed、同一输入逐帧结果一致。
无头环境用 SwiftShader 软件渲染,截图只做粗粒度回归,不做像素比对。

## 目录

```
src/
  core/    循环、时间、输入、PRNG、鼠标视角、画质调节
  game/    玩法:车辆、轮胎、赛道、比赛流程、HUD、调参 tuning.ts
  gfx/     程序化几何、材质、天空、后处理
  audio/   Web Audio 合成器、录音播放与解说
  start/   启动界面(地球仪、场地、车库)
  main.ts  入口与网址参数
tests/     unit(vitest)与 visual(Playwright 截图)
scripts/   截图、性能、探针等命令行脚本
tools/     素材生成工具,按类别分目录(blender、earth、figures、plants、sound)
public/    运行时加载的素材,来源登记在各目录的 SOURCES.md
docs/      路线图 PLAN.md、交接记录 HANDOFF.md
```

## 素材规则

仓库以文本为主,素材遵守 [CLAUDE.md](CLAUDE.md) 的约定:

- 几何体、程序化贴图、音效合成都由代码生成,不引入素材文件。
- 允许的例外,每个文件都要在同目录的 `SOURCES.md` 登记来源:
  - CC0 的实拍贴图、HDRI、录音;
  - 自己用 Blender 建的模型,生成脚本放在 `tools/blender/`;
  - 一款开源字体(Saira Semi Condensed,SIL OFL 1.1),许可全文随附。
- 物理引擎 Rapier 以 npm 依赖形式安装,wasm 内联在 JS 里,构建产物输出到 `dist/`。
- 车身不使用现成车模,由 `src/gfx/carBody.ts` 生成。
- 加载失败的素材都要能退回程序化版本。

## License

MIT
