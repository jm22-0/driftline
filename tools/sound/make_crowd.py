"""把 CC0 实录剪成观众声和环境声(public/sounds/*.mp3)。来源登记在 public/sounds/SOURCES.md。

用法:python make_crowd.py <放着 FSD50K wav 的目录>(文件名 = Freesound 编号)。要 numpy、soundfile、ffmpeg。

循环段:首尾交叉淡化成严格的周期信号,再在两头各多抄 PAD 秒。mp3 编码会在头上塞一段空白,
播放时只循环中间那一个周期,接缝就和编码器塞了多少空白无关。
"""
import pathlib, subprocess, sys, tempfile
import numpy as np, soundfile as sf

RATE = 44100
PAD = 0.25
OUT = pathlib.Path(__file__).resolve().parents[2] / 'public/sounds'
SRC = pathlib.Path(sys.argv[1])


def load(name, a=0.0, b=None, pitch=1.0):
    x, r = sf.read(SRC / f'{name}.wav')
    x = x if x.ndim == 1 else x.mean(1)
    x = x[int(a * r):None if b is None else int(b * r)]
    n = int(len(x) / pitch * RATE / r)
    return np.interp(np.arange(n) * pitch * r / RATE, np.arange(len(x)), x)


def norm(x, db):
    x = x * 10 ** (db / 20) / np.sqrt((x ** 2).mean())
    return np.tanh(x)


def loop(x, seconds, fade=1.2):
    n, f = int(seconds * RATE), int(fade * RATE)
    assert len(x) >= n + f, (len(x) / RATE, seconds)
    y, t = x[:n].copy(), np.linspace(0, np.pi / 2, f)
    y[:f] = x[:f] * np.sin(t) + x[n:n + f] * np.cos(t)
    return y


def wide(y):
    """同一段错开半个周期放到另一边:两耳听到的不是同一个人,人群才有宽度。"""
    return np.stack([y + .35 * np.roll(y, len(y) // 2), np.roll(y, len(y) // 2 - 5000) + .35 * y], 1)


def write(name, x, looped):
    if looped:
        p = int(PAD * RATE)
        x = np.concatenate([x[-p:], x, x[:p]])
    with tempfile.TemporaryDirectory() as tmp:
        sf.write(f'{tmp}/a.wav', x, RATE)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', f'{tmp}/a.wav', '-b:a', '96k', '-map_metadata', '-1', str(OUT / f'{name}.mp3')], check=True)
    print(name, round(len(x) / RATE, 2), 's')


def shot(x, attack, release):
    x = x.copy()
    a, r = int(attack * RATE), int(release * RATE)
    x[:a] *= np.linspace(0, 1, a)
    x[-r:] *= np.linspace(1, 0, r) ** 2
    return x


# 一千来人隔着一段距离聊天。
write('crowd-bed', norm(wide(loop(load('360702', 0.2), 9)), -22), True)
# 球赛赢了的那一下,取中间一直在喊的那段。
write('crowd-roar', norm(wide(loop(load('397434', 1.5, 16), 12)), -17), True)
write('cheer-0', norm(np.stack([shot(load('397434', 0, 8), .02, 3), shot(load('397434', .4, 8.4), .05, 3)], 1), -17), False)
write('cheer-1', norm(shot(load('346684', .4, 6), .02, 1.5), -18), False)
write('cheer-2', norm(shot(load('346689', 3.6, 9.5), .05, 2), -18), False)
write('cheer-3', norm(shot(load('340965', 0, 2), .02, .5), -19), False)
# 惊呼的录音只有十来个人:错开、变调叠成一片。
n = int(3.6 * RATE)
gasp = np.zeros((n, 2))
for i, pitch in enumerate([1, .9, 1.08, .84, 1.15, .95, 1.03, .88, 1.1]):
    x, at = load('333412', pitch=pitch), int((i * 7 % 9) * .022 * RATE)
    m = min(len(x), n - at)
    gasp[at:at + m] += x[:m, None] * np.array([1 - i % 3 * .3, .4 + i % 3 * .3])
write('gasp', norm(gasp, -20), False)
write('night', norm(wide(loop(load('395222', .2), 11)), -26), True)
write('birds', norm(wide(loop(load('427085', .3), 21)), -26), True)
