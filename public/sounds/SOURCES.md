# 声音来源

## 观众和环境(CC0 实录)

都是 Freesound 上 CC0(公有领域)的录音,经 FSD50K 数据集(`Fhrozen/FSD50k`,Hugging Face)下载,
每条的许可按数据集自带的 `*_clips_info_FSD50K.json` 核过。`tools/sound/make_crowd.py` 剪成这里的文件。

| 文件 | Freesound 编号 | 标题 | 作者 |
|---|---|---|---|
| crowd-bed.mp3 | 360702 | Large_crowd_far_away_stereo.wav | eguobyte |
| crowd-roar.mp3、cheer-0.mp3 | 397434 | Crowd Cheer | FoolBoyMedia |
| cheer-1.mp3 | 346684 | Crowd applause.wav | Adam_N |
| cheer-2.mp3 | 346689 | Crowd cheer 2.wav | Adam_N |
| cheer-3.mp3 | 340965 | Crowd cheering at parade | SoundsAreGr8 |
| gasp.mp3 | 333412 | Gasp 1 with surprise.wav | jayfrosting |
| night.mp3 | 395222 | crickets2.wav | AGC66 |
| birds.mp3 | 427085 | Forest Birds singing | Maxyspb |

加载失败时观众退回 `audio/crowd.ts` 合成的那两段;一次性的喊声和环境声就没有。

## 引擎(CC0 实录)

`engine.mp3`:同一台奔驰 190E 2.3-16V(四缸 16 气门)在测功机上的录音,作者 Chippy569,同样来自 Freesound CC0、经 FSD50K 下载核过许可。
`tools/sound/make_engine.py` 按点火相位切开、拼成各个转速的循环。加载失败退回 `audio/synth.ts` 合成的引擎声。

| Freesound 编号 | 标题 | 用在 |
|---|---|---|
| 162501 | 17_ShortSweep_D6.wav | 踩油门,排气口 |
| 162500 | 17_ShortSweep_Distant.wav | 踩油门,九米外 |
| 162499 | Acceleration Sweep - 4062.wav | 踩油门,机舱 |
| 162502 | 18_MedSweep_4062.wav | 收油门 |
| 162525 | 23_StartBig_D6.wav | 怠速 |

## 解说(`voice/`)

由 `tools/sound/make_commentary.py` 从 `src/audio/commentary.json`、`src/audio/banter.json` 的台词生成,不是任何真人的录音。
嗓子:Kokoro-82M v1.0,Apache License 2.0,https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX,
George 用声音 `bm_george`,搭档 Kate 用 `af_heart`(声音文件取自 npm 包 `kokoro-js` 1.2.1,同一许可)。
演法(语气、起伏、停顿):Chatterbox,MIT License,https://huggingface.co/onnx-community/chatterbox-ONNX,
照着上面两个合成嗓子念的参考录音来演,没有用任何真人的声音。
仓库里只放生成出来的音频,不放模型。加载失败就没有解说。

## 拉力赛领航员(`codriver/`)

由 `tools/sound/make_codriver.py` 从里面那张词表生成,不是任何真人的录音。
嗓子:Kokoro-82M v1.0,Apache License 2.0,https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX,声音 `bf_emma`。
仓库里只放生成出来的音频。加载失败就没有念的,画面上的路书照常。
