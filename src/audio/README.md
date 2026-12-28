# src/audio

Web Audio API。录音放在 `public/sounds/`(CC0 实录和生成的解说语音,来源见那里的
`SOURCES.md`),其余声音由代码合成。录音下载或解码失败就退回合成音或不出声。

- `context.ts` —— 唯一的 `AudioContext`/主音量总线(`AudioBus`),音量与
  静音存 localStorage。切走标签页时整个挂起。
- `synth.ts` —— 波形合成的纯函数(点火脉冲、排气共振、撞击、刮擦),不碰
  Web Audio,单测直接量波形。
- `engine.ts` —— 引擎音:踩油 / 收油两段点火脉冲循环,按油门交叉淡化,播放速度
  就是转速,后接固定的排气共振(`ConvolverNode`)。**音高只由转速决定**,转速和
  挡位来自物理变速箱。录音到了之后换成十几圈实录。
- `enginePlan.ts` —— 实录的哪个转速放哪几圈、各放多响(纯算术,数据在
  `engineLoops.json`)。
- `samples.ts` —— 录音的下载和解码。
- `wind.ts` —— 气流噪声:预生成白噪声循环(用注入的 `Rng`,不调
  `Math.random()`)过低通滤波器。
- `impact.ts` —— 撞击**事件**音,放预先渲染好的波形。撞墙按「多硬(法向速度)×
  什么角度(法向/切向之比)」混合,轮胎墙、车撞车各有自己的波形。
- `scrape.ts` —— 贴墙磨过去的**持续**刮擦声(合成好的金属刮擦循环)。和撞击是
  两件事:撞击是事件,刮擦是状态。
- `skid.ts` —— 轮胎尖叫(甩尾)。高 Q 带通噪声,**抓地饱和 + 真的滑出速度**
  两个条件同时满足才响,理由见类注释。
- `surface.ts` —— 出界地面滚动噪声。低通得比气流狠得多:出界要「变粗糙」
  不是「变吵」。
- `ui.ts` —— UI 点击音,事件驱动的一次性脉冲。
- `rivals.ts` —— 最近几辆对手车的引擎声:共用一段烤好排气共振的循环,按距离
  衰减变闷、按车头方向摆声像、带一点多普勒。
- `crowd.ts` —— 观众:构造时合成的底噪和欢呼两段循环;`CrowdMood` 从位置、车速、
  名次、圈数算出贴近度和兴奋度。观众位置来自 `gfx/crowdSources.ts`。实录到了就
  换掉合成的两段,另有惊呼、喝彩几段一次性的。
- `raceMoments.ts` —— 盯着比赛状态,翻译成一件件「事」,解说和观众都听它。
- `commentator.ts` —— 解说员和搭档:现在说什么、谁接话、字幕;词在
  `commentary.json` / `banter.json`,改词要用 `tools/sound/make_commentary.py` 重新录。
- `cabin.ts` —— 车里的提示音(换挡、油量、倒计时等)。
- `rain.ts` —— 雨声和雨刮。
- `rewind.ts` —— 倒带声。
- `noise.ts` —— 共用的白噪声缓冲。

按车辆状态出声的一览:**转速/油门**→引擎,**车速**→气流,**甩尾**→轮胎尖叫,
**出界**→地面噪声,**贴墙**→刮擦,**对手的距离/方位/转速**→对手引擎,
**离观众多近、超车、过线**→观众,**撞墙 / 撞车**→撞击,**落地**→`ImpactPlayer.playLanding()`。
- `director.ts` —— `AudioDirector`,`main.ts` 唯一直接接线的入口。

`?test=1` 下不构造 `AudioDirector`(没有真实用户手势,`AudioContext` 起不来),
和 `Hud`/`Menu` 同一套约定。数值都在 `game/tuning.ts` 的
`AUDIO` / `ENGINE_SOUND` / `CRASH` / `RIVAL_SOUND` / `CROWD_SOUND` / `CABIN_SOUND` /
`RAIN_SOUND` / `REWIND_SOUND` / `RACE_CALL`。
