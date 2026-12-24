"""引擎实录 → `public/sounds/engine.mp3` + `src/audio/engineLoops.json`。

素材是同一台四缸 16 气门车在测功机上的 CC0 录音(编号和作者见 `public/sounds/SOURCES.md`):
满油门拉一次转速、收油掉一次转速,排气口和机舱各一个麦克风,再加原地怠速。

一段录音里每个转速只停留零点几秒,直接截下来循环会听出重复。所以先追出每一刻的点火相位,把录音按工作循环
切成小段,同一转速附近的小段打乱顺序、对着相位接起来,拼成几秒长的一圈。各圈都从同一个相位开始,
运行时两圈交叉淡化不会打架。

    python tools/sound/make_engine.py <放 FSD50K 原始 wav 的目录>

依赖 numpy、ffmpeg。输出由输入唯一决定(洗牌用固定种子)。
"""

import json
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
RATE = 44100
SECONDS = 2.6
"""每圈多长。"""
WRAP = 0.06
"""每圈前后多录的一截:mp3 首尾会糊,循环点避开它。"""

LOAD = [2100, 2800, 3600, 4600, 5700, 6400]
COAST = [1500, 2200, 3200, 4500, 6000]


def read(folder: Path, clip: int) -> np.ndarray:
    with wave.open(str(folder / f"{clip}.wav")) as w:
        assert w.getframerate() == RATE and w.getnchannels() == 1 and w.getsampwidth() == 2
        return np.frombuffer(w.readframes(w.getnframes()), "<i2") / 32768.0


def track(x: np.ndarray, low: float, high: float, slope: float) -> np.ndarray:
    """每个采样点的转速:点火那条谱线(转速 / 30 Hz)是低频里最亮的,动态规划找一条最顺的(每秒最多变 `slope` 转)。"""
    hop, size, bins = 256, 4096, 32768
    grid = np.arange(low, high, 10.0)
    padded = np.pad(x, size // 2, mode="reflect")
    rows = []
    for start in range(0, len(x), hop):
        spectrum = np.abs(np.fft.rfft(padded[start : start + size] * np.hanning(size), bins))
        line = np.interp(grid / 30 * bins / RATE, np.arange(len(spectrum)), spectrum)
        rows.append(np.log(line / line.max() + 1e-3))
    reach = int(np.ceil(slope * hop / RATE / 10))
    best = rows[0].copy()
    back = []
    for row in rows[1:]:
        options = np.full((2 * reach + 1, len(grid)), -1e9)
        for k in range(-reach, reach + 1):
            to = slice(max(0, k), len(grid) + min(0, k))
            of = slice(max(0, -k), len(grid) + min(0, -k))
            options[k + reach, to] = best[of]
        pick = options.argmax(0)
        back.append(pick - reach)
        best = options.max(0) + row
    at = int(best.argmax())
    path = [at]
    for step in reversed(back):
        at -= int(step[at])
        path.append(at)
    rpm = grid[np.array(path[::-1])]
    kernel = np.hanning(17)
    smooth = np.convolve(np.pad(rpm, 8, mode="edge"), kernel / kernel.sum(), "valid")
    return np.interp(np.arange(len(x)), np.arange(len(smooth)) * hop, smooth)


def cycles(x: np.ndarray, rpm: np.ndarray) -> np.ndarray:
    """每个采样点走到第几个工作循环(四冲程,一个循环两转、点四次火)。"""
    phase = np.cumsum(rpm / 120 / RATE)
    width = int(RATE * 0.05)
    kernel = np.hanning(width)
    kernel /= kernel.sum()
    for _ in range(3):
        beat = np.convolve(x * np.exp(-2j * np.pi * 4 * phase), kernel, "same")
        drift = np.unwrap(np.angle(beat)) / (2 * np.pi * 4)
        phase = phase + np.convolve(np.pad(drift, width // 2, mode="edge"), kernel, "same")[width // 2 : width // 2 + len(x)]
    return phase


def loop(parts, target: float, spread: float, dice: np.random.Generator) -> np.ndarray:
    """`parts`:(波形, 相位, 转速, 音量) 若干路,同一圈里各自拼好再相加。"""
    per = RATE * 120 / target
    count = int(round(SECONDS * target / 120))
    length = int(round(count * per))
    out = np.zeros(length)
    for x, phase, rpm, gain in parts:
        # 取目标转速附近的,不够八段就放宽:相位已经拉直,差一点转速只差一点音色。
        reach = spread
        while True:
            near = np.flatnonzero(np.abs(np.log(rpm / target)) < reach)
            starts = np.arange(np.ceil(phase[near[0]] + 0.5), np.floor(phase[near[-1]] - 2.5)) if len(near) else near
            if len(starts) >= 8:
                break
            reach *= 1.15
            assert reach < 0.6, (target, len(starts))
        moments = np.arange(len(x))
        layer = np.zeros(length)
        weight = np.zeros(length)
        order: list[float] = []
        for slot in range(0, count, 2):
            if not order:
                order = list(dice.permutation(starts))
            begin = order.pop()
            # 一段三个循环,两头各半个循环淡化;每段往后挪两个循环。
            n = int(3 * per)
            local = np.arange(n) / per
            grain = np.interp(np.interp(begin + local - 0.5, phase, moments), moments, x)
            fade = np.clip(np.minimum(local, 3 - local), 0, 1)
            place = (int(round((slot - 0.5) * per)) + np.arange(n)) % length
            np.add.at(layer, place, grain * fade)
            np.add.at(weight, place, fade)
        layer /= np.maximum(weight, 1e-3)
        out += layer * gain / np.sqrt(np.mean(layer**2))
    return out


def highpass(x: np.ndarray, cutoff: float) -> np.ndarray:
    spectrum = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / RATE)
    return np.fft.irfft(spectrum * (f**2 / (f**2 + cutoff**2)), len(x))


def loudness(x: np.ndarray) -> float:
    """A 加权均方根。"""
    f2 = np.fft.rfftfreq(len(x), 1 / RATE) ** 2
    a = 1.2589 * 12194**2 * f2**2 / ((f2 + 20.6**2) * np.sqrt((f2 + 107.7**2) * (f2 + 737.9**2)) * (f2 + 12194**2))
    return float(np.sqrt(2 * np.sum(np.abs(np.fft.rfft(x) * a) ** 2)) / len(x))


def main() -> None:
    folder = Path(sys.argv[1])
    dice = np.random.default_rng(162501)
    exhaust, bay = read(folder, 162501), read(folder, 162499)
    coast, idle = read(folder, 162502), read(folder, 162525)
    pieces = []

    def take(x, low, high, slope, begin, end):
        x = x[int(begin * RATE) : int(end * RATE)]
        rpm = track(x, low, high, slope)
        return x, cycles(x, rpm), rpm

    out = take(exhaust, 1500, 7400, 4500, 0.05, 2.15)
    # 同一次拉转速时九米外的话筒:有车间的回声,给排气口那支补上高频。
    room = (read(folder, 162500)[int(0.05 * RATE) : int(2.15 * RATE)], *out[1:])
    under = take(bay, 1200, 7600, 3500, 1.1, 4.2)
    down = take(coast, 1100, 7200, 3500, 0.05, 4.2)
    still = take(idle, 900, 1600, 600, 5.0, 6.5)
    if "--report" in sys.argv:
        for name, (x, _, rpm) in (("exhaust", out), ("bay", under), ("coast", down), ("idle", still)):
            print(name, [int(r) for r in rpm[:: int(RATE * 0.25)]])
    pieces.append(("idle", float(np.median(still[2])), loop([(*still, 1)], float(np.median(still[2])), 0.12, dice)))
    for rpm in LOAD:
        pieces.append(("load", rpm, loop([(*out, 1), (*room, 0.45), (*under, 0.6)], rpm, 0.08, dice)))
    for rpm in COAST:
        pieces.append(("coast", rpm, loop([(*down, 1)], rpm, 0.08, dice)))

    wrap = int(WRAP * RATE)
    # 打头一个尖刺:各家浏览器解 mp3 时开头多塞的空白不一样长,运行时靠它对齐。
    sheet = [np.zeros(int(0.05 * RATE)), np.array([0.95]), np.zeros(int(0.25 * RATE))]
    mark = len(sheet[0])
    at = sum(map(len, sheet))
    table = []
    for kind, rpm, wave_ in pieces:
        wave_ = highpass(wave_, 45)
        wave_ = wave_ * 0.09 / loudness(wave_)
        wave_ *= min(1.0, 0.97 / np.abs(wave_).max())
        table.append({
            "kind": kind, "rpm": round(rpm), "start": round((at + wrap - mark) / RATE, 6),
            "length": round(len(wave_) / RATE, 6), "level": round(0.09 / loudness(wave_), 3),
        })
        sheet.append(np.concatenate([wave_[-wrap:], wave_, wave_[:wrap], np.zeros(int(0.02 * RATE))]))
        at += len(sheet[-1])
    sheet.append(np.zeros(int(0.1 * RATE)))
    data = (np.concatenate(sheet) * 32767).astype("<i2").tobytes()
    target = ROOT / "public/sounds/engine.mp3"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(RATE), "-ac", "1", "-i", "-",
         "-map_metadata", "-1", "-b:a", "128k", str(target)],
        input=data, check=True,
    )
    (ROOT / "src/audio/engineLoops.json").write_text(json.dumps(table, indent=1) + "\n")
    print(target.stat().st_size, table)


main()
