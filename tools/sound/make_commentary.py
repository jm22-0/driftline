"""由 src/audio/commentary.json 生成解说语音(public/sounds/voice/*.mp3)。

模型:Kokoro-82M v1.0(Apache-2.0),https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX
  需要 onnx/model.onnx、tokenizer.json、voices/<声音>.bin,都放进 --model 指的目录。
依赖:pip install onnxruntime numpy soundfile espeakng-loader phonemizer-fork pyworld 'setuptools<80';还要 ffmpeg。

用法:python make_commentary.py --model <目录> [--voice bm_george]
JSON 里每句是 [文字, 语速, 激动程度 0..1]。换声音或改词,重跑一遍就行。
"""
import argparse, json, pathlib, subprocess, tempfile
import numpy as np, onnxruntime as ort, soundfile as sf, pyworld as pw, espeakng_loader
from phonemizer.backend.espeak.wrapper import EspeakWrapper
from phonemizer.backend import EspeakBackend

ROOT = pathlib.Path(__file__).resolve().parents[2]
RATE = 24000
# 转播的味道:切掉低频,抬一点齿音,重压缩,激动的和平静的才一样响。
AF = ('highpass=f=130,equalizer=f=250:t=q:w=1:g=-2,equalizer=f=2800:t=q:w=0.9:g=3.5,'
      'acompressor=threshold=-24dB:ratio=5:attack=4:release=90:makeup=8dB,loudnorm=I=-15:TP=-1.5:LRA=7,aresample=24000')
# espeak 的音标换成模型认识的那一套。
COMMON = [('a^ɪ', 'I'), ('a^ʊ', 'W'), ('d^ʒ', 'ʤ'), ('e^ɪ', 'A'), ('t^ʃ', 'ʧ'), ('ɔ^ɪ', 'Y'), ('ə^l', 'ᵊl'),
          ('r', 'ɹ'), ('x', 'k'), ('ç', 'k'), ('ɐ', 'ə'), ('ɬ', 'l'), ('\u0303', '')]
BRITISH = [('e^ə', 'ɛː'), ('iə', 'ɪə'), ('ə^ʊ', 'Q')]
AMERICAN = [('o^ʊ', 'O'), ('ɜːɹ', 'ɜɹ'), ('ɜː', 'ɜɹ'), ('ɪə', 'iə'), ('ː', '')]


class Voice:
    def __init__(self, model: pathlib.Path, name: str):
        EspeakWrapper.set_library(espeakng_loader.get_library_path())
        EspeakWrapper.set_data_path(espeakng_loader.get_data_path())
        self.british = name[0] == 'b'
        self.vocab = json.loads((model / 'tokenizer.json').read_text())['model']['vocab']
        self.net = ort.InferenceSession(str(model / 'model.onnx'))
        self.styles = np.fromfile(model / f'{name}.bin', dtype=np.float32).reshape(-1, 1, 256)
        self.espeak = EspeakBackend('en-gb' if self.british else 'en-us', preserve_punctuation=True, with_stress=True, tie='^')

    def say(self, text: str, speed: float) -> np.ndarray:
        p = self.espeak.phonemize([text], strip=True)[0]
        for a, b in BRITISH + COMMON if self.british else COMMON + AMERICAN:
            p = p.replace(a, b)
        ids = [self.vocab[c] for c in p.replace('^', '') if c in self.vocab]
        return self.net.run(None, {'input_ids': np.array([[0, *ids, 0]], dtype=np.int64),
                                   'style': self.styles[len(ids)],
                                   'speed': np.array([speed], dtype=np.float32)})[0].reshape(-1)


def excite(x: np.ndarray, amount: float) -> np.ndarray:
    """模型念得太平。喊起来音高整体抬、起伏拉开,喉咙绷紧共振峰也高一点、高频更足。"""
    x = x.astype(np.float64)
    f0, t = pw.harvest(x, RATE, f0_floor=60, f0_ceil=420)
    sp, ap = pw.cheaptrick(x, f0, t, RATE), pw.d4c(x, f0, t, RATE)
    voiced = f0 > 0
    mean = np.exp(np.log(f0[voiced]).mean())
    f0[voiced] = mean * (1 + .26 * amount) * (f0[voiced] / mean) ** (1 + .45 * amount)
    n = sp.shape[1]
    warp = np.arange(n) / (1 + .035 * amount)
    sp = np.stack([np.interp(warp, np.arange(n), row) for row in sp])
    sp *= 10 ** (np.clip(np.arange(n) / n * 8, 0, 1) * .7 * amount)
    return pw.synthesize(f0, sp, ap, RATE).astype(np.float32)


def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument('--model', type=pathlib.Path, required=True)
    args.add_argument('--voice', default='bm_george')
    args.add_argument('--out', type=pathlib.Path, default=ROOT / 'public/sounds/voice')
    args.add_argument('--only', nargs='*', help='只重做这几组')
    a = args.parse_args()
    voice = Voice(a.model, a.voice)
    a.out.mkdir(parents=True, exist_ok=True)
    lines = json.loads((ROOT / 'src/audio/commentary.json').read_text())
    with tempfile.TemporaryDirectory() as tmp:
        wav = f'{tmp}/line.wav'
        for name, variants in lines.items():
            if a.only and name not in a.only:
                continue
            for k, (text, speed, amount) in enumerate(variants):
                x = excite(voice.say(text, speed), amount)
                loud = np.flatnonzero(np.abs(x) > .01)
                x = x[max(0, loud[0] - 480):loud[-1] + 2400]
                sf.write(wav, x, RATE)
                subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav, '-af', AF, '-ac', '1', '-b:a', '64k',
                                '-map_metadata', '-1', str(a.out / f'{name}-{k}.mp3')], check=True)
    print('done')


if __name__ == '__main__':
    main()
