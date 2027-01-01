"""领航员念路书的短录音(public/sounds/codriver/*.mp3)。

只用 Kokoro-82M v1.0(Apache-2.0):路书要的就是平、快、清楚,不用演。文件名和 src/game/paceNotes.ts 的
`PACE_CLIPS` 对得上。依赖和 --kokoro 目录见 make_commentary.py。
用法:python make_codriver.py --kokoro <目录>
"""
import argparse, pathlib, subprocess, tempfile
import numpy as np, soundfile as sf
from make_commentary import RATE, ROOT, Voice

NUMBERS = {30: 'thirty', 50: 'fifty', 70: 'seventy', 100: 'one hundred', 150: 'one fifty', 200: 'two hundred', 300: 'three hundred'}
GRADES = ['hairpin', 'one', 'two', 'three', 'four', 'five', 'six']
# 头盔里对讲机的味道:中频,压得平。
AF = ('highpass=f=260,lowpass=f=5200,equalizer=f=2400:t=q:w=1:g=4,acompressor=threshold=-22dB:ratio=6:attack=3:release=70:makeup=8dB,'
      'loudnorm=I=-15:TP=-1.5:LRA=5,aresample=24000')


def lines() -> dict[str, str]:
    out = {f'{side}-{i}': f'{"Hairpin " + side if i == 0 else side.capitalize() + " " + g}.' for side in ('left', 'right') for i, g in enumerate(GRADES)}
    out |= {'crest': 'Over crest,', 'long': 'long,', 'tightens': 'tightens,', 'into': 'into,', 'finish': 'to finish.'}
    return out | {str(n): f'{word}.' for n, word in NUMBERS.items()}


def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument('--kokoro', type=pathlib.Path, required=True)
    args.add_argument('--voice', default='bf_emma')
    args.add_argument('--speed', type=float, default=1.18)
    a = args.parse_args()
    voice = Voice(a.kokoro, a.voice)
    out = ROOT / 'public/sounds/codriver'
    out.mkdir(parents=True, exist_ok=True)
    for name, text in lines().items():
        x = voice.say(text, a.speed)
        loud = np.flatnonzero(np.abs(x) > 0.02 * np.abs(x).max())
        x = x[max(0, loud[0] - int(.012 * RATE)):loud[-1] + int(.05 * RATE)]
        x[-int(.03 * RATE):] *= np.linspace(1, 0, int(.03 * RATE))
        with tempfile.NamedTemporaryFile(suffix='.wav') as wav:
            # 太短的片段 loudnorm 量不准,前后垫静音再切掉。
            pad = np.zeros(RATE)
            sf.write(wav.name, np.concatenate([pad, x, pad]), RATE)
            end = 1 + len(x) / RATE
            subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav.name, '-af', f'{AF},atrim=1:{end:.3f},asetpts=N/SR/TB', '-ac', '1', '-b:a', '56k', str(out / f'{name}.mp3')], check=True)
        print(name, text, f'{len(x) / RATE:.2f}s')


if __name__ == '__main__':
    main()
