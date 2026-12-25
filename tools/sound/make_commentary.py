"""由 src/audio/commentary.json(George)和 banter.json(两人的对话、搭档 Kate 的接话)生成解说语音
(public/sounds/voice/*.mp3)。

两个模型接力:
1. Kokoro-82M v1.0(Apache-2.0,https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX)定嗓子:用
   `CAST` 里的声音各念两段参考,一段平常说话、一段喊。放 --kokoro 指的目录:model.onnx、tokenizer.json、<声音>.bin。
2. Chatterbox(MIT,https://huggingface.co/onnx-community/chatterbox-ONNX)照着参考的嗓子演:语气、停顿、
   起伏都是它给的。放 --actor 指的目录:tokenizer.json、onnx/ 下的 speech_encoder、embed_tokens、
   language_model_q4、conditional_decoder(连同 .onnx_data)。
每句念完拿 Whisper 听写核对,念错就换个种子重念,最多 `TAKES` 遍,留最像的。

依赖:pip install onnxruntime numpy soundfile tokenizers faster-whisper espeakng-loader phonemizer-fork pyworld 'setuptools<80';还要 ffmpeg。
用法:python make_commentary.py --kokoro <目录> --actor <目录> [--missing] [--only 名字开头…]
只改节奏:python make_commentary.py --retime(要带 rubberband 的 ffmpeg)
JSON 里每句是 [文字, 激动程度 0..1]。文件名要和 src/audio/commentator.ts 的 `CLIPS` 对得上。
"""
import argparse, difflib, json, multiprocessing, os, pathlib, re, subprocess, tempfile, zlib
import numpy as np, onnxruntime as ort, soundfile as sf, pyworld as pw, espeakng_loader
from phonemizer.backend.espeak.wrapper import EspeakWrapper
from phonemizer.backend import EspeakBackend
from tokenizers import Tokenizer

CAST = {'lead': 'bm_george', 'partner': 'af_heart'}
# 参考录音念的词:平静的和喊的,演的时候按激动程度挑一段。
REFERENCE = {'calm': ('Well, it is a lovely afternoon for it. Let us see what they can do, shall we?', 1.0, .15),
             'loud': ('And here they come, down to turn one! Oh, that is absolutely brilliant!', 1.08, .9)}
TAKES = 4
# 自己用 onnxruntime 的 quantize_dynamic(MatMul → int8)压过的 conditional_decoder,快四成,
# 频谱和原版的差比原版念两次的差还小。没有就填 'conditional_decoder'。
DECODER = 'decoder_q8'
# 每秒几个音节(平静的、最激动的);最多加快到几倍,再快字就糊了;句内、句头句尾的空档最长留多久(秒)。
PACE = (5.8, 6.8)
FASTEST = 1.4
PAUSE, EDGE = .16, .03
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
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        self.net = ort.InferenceSession(str(model / 'model.onnx'), options)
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
    f0, t = pw.harvest(x, RATE, f0_floor=60, f0_ceil=600)
    sp, ap = pw.cheaptrick(x, f0, t, RATE), pw.d4c(x, f0, t, RATE)
    voiced = f0 > 0
    mean = np.exp(np.log(f0[voiced]).mean())
    f0[voiced] = mean * (1 + .26 * amount) * (f0[voiced] / mean) ** (1 + .45 * amount)
    n = sp.shape[1]
    warp = np.arange(n) / (1 + .035 * amount)
    sp = np.stack([np.interp(warp, np.arange(n), row) for row in sp])
    sp *= 10 ** (np.clip(np.arange(n) / n * 8, 0, 1) * .7 * amount)
    return pw.synthesize(f0, sp, ap, RATE).astype(np.float32)


def clips():
    """(文件名, 谁说, 文字, 激动程度)"""
    for group, lines in json.loads((ROOT / 'src/audio/commentary.json').read_text()).items():
        for k, line in enumerate(lines):
            yield f'{group}-{k}', 'lead', *line
    banter = json.loads((ROOT / 'src/audio/banter.json').read_text())
    for group, lines in banter['replies'].items():
        for k, line in enumerate(lines):
            yield f're-{group}-{k}', 'partner', *line
    for group, lines in banter['hello'].items():
        yield f'{group}-0', 'lead', *lines[0]
    for group, who in (('helloDay', 'partner'), ('helloNight', 'partner'), ('again', 'lead'),
                       ('shouts', 'partner'), ('cheers', 'partner'), ('acks', 'lead'),
                       ('backLead', 'lead'), ('backPartner', 'partner'),
                       ('gridRe', 'partner'), ('podiumRe', 'partner')):
        for k, line in enumerate(banter[group]):
            yield f'{group}-{k}', who, *line
    for topic, talk in banter['talks'].items():
        for k, line in enumerate(talk['lines']):
            yield f'talk-{topic}-{k}', *line


def syllables(text: str) -> int:
    """粗数音节:念得快不快看音节,一句里短词多时数单词会算错。"""
    total = 0
    for word in re.findall("[a-z']+", re.sub(r'\d+', lambda m: ' ' + NUMBERS.get(m[0], m[0]) + ' ', text.lower())):
        core = re.sub(r"(?<![aeiouyl])e$|(?<=[^aeioutd])e?d$|'\w*$", '', word)
        total += max(1, len(re.findall('[aeiouy]+', core)))
    return total


def tighten(x: np.ndarray, text: str, amount: float) -> np.ndarray:
    """演出来的句子忽快忽慢,慢的像在念稿。句内的空档收短,再把整句拉到解说的语速,音高不变。
    已经够快的不动,所以对着成品再跑一遍也不会越来越快。"""
    frame = RATE // 100
    level = 20 * np.log10(np.sqrt((x[:len(x) // frame * frame].reshape(-1, frame) ** 2).mean(1)) + 1e-6)
    quiet = level < np.percentile(level, 90) - 26
    keep, start, pauses = [], 0, 0.0
    edges = np.flatnonzero(np.diff(np.concatenate([[0], quiet.astype(int), [0]]))).reshape(-1, 2)
    for a, b in edges:
        if a == 0:
            start = max(0, b - int(EDGE * 100)) * frame
        elif b == len(quiet):
            # 句尾的余音多留一点。
            x = x[:(a + int(2 * EDGE * 100)) * frame]
        else:
            # 头上是余音,尾上是下一个字的起音,两头都留一点。
            spare = b - a - int(PAUSE * 100)
            if spare > 0:
                cut = a + int(PAUSE * 60)
                keep.append(x[start:cut * frame])
                start = (cut + spare) * frame
            pauses += min(b - a, PAUSE * 100) / 100
    keep.append(x[start:])
    out = keep[0]
    fade = int(.006 * RATE)
    for part in keep[1:]:
        if len(out) < fade or len(part) < fade:
            out = np.concatenate([out, part])
            continue
        ramp = np.linspace(0, 1, fade)
        out = np.concatenate([out[:-fade], out[-fade:] * (1 - ramp) + part[:fade] * ramp, part[fade:]])
    spoken = len(out) / RATE - pauses
    wanted = PACE[0] + (PACE[1] - PACE[0]) * amount
    count = syllables(text)
    if count < 4:
        return out
    speed = min(wanted * spoken / count, FASTEST)
    if speed < 1.03:
        return out
    with tempfile.TemporaryDirectory() as folder:
        a, b = f'{folder}/a.wav', f'{folder}/b.wav'
        sf.write(a, out, RATE, subtype='FLOAT')
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', a, '-af', f'rubberband=tempo={speed:.3f}:formant=preserved:transients=crisp', '-c:a', 'pcm_f32le', b], check=True)
        return sf.read(b, dtype='float32')[0]


START, STOP = 6561, 6562


class Actor:
    def __init__(self, folder: pathlib.Path):
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        load = lambda name: ort.InferenceSession(str(folder / 'onnx' / f'{name}.onnx'), options)
        self.ears, self.embed = load('speech_encoder'), load('embed_tokens')
        self.brain, self.throat = load('language_model_q4'), load(DECODER)
        self.tokens = Tokenizer.from_file(str(folder / 'tokenizer.json'))
        self.known = {}

    def say(self, reference: pathlib.Path, text: str, drama: float, seed: int) -> np.ndarray:
        if reference not in self.known:
            self.known[reference] = self.ears.run(None, {'audio_values': sf.read(reference, dtype='float32')[0][None]})
        voice, prompt, speaker, features = self.known[reference]
        rng = np.random.default_rng(seed)
        how = np.array([drama], np.float32)
        ids = np.array([self.tokens.encode(text).ids], np.int64)
        where = np.where(ids >= START, 0, np.arange(ids.shape[1])[None] - 1)
        x = np.concatenate([voice, self.embed.run(None, {'input_ids': ids, 'position_ids': where, 'exaggeration': how})[0]], 1)
        past = {i.name: np.zeros([1, 16, 0, 64], np.float32) for i in self.brain.get_inputs() if 'past' in i.name}
        mask = np.ones(x.shape[:2], np.int64)
        said = [START]
        # 每秒 25 个记号;再长就是停不下来了。
        for i in range(60 + 14 * len(text.split())):
            logits, *present = self.brain.run(None, {'inputs_embeds': x, 'attention_mask': mask, **past})
            score = logits[0, -1].astype(np.float64)
            seen = np.unique(said)
            score[seen] = np.where(score[seen] < 0, score[seen] * 1.2, score[seen] / 1.2)
            p = np.exp((score - score.max()) / .8)
            p[p < .05] = 0
            token = int(rng.choice(len(p), p=p / p.sum()))
            said.append(token)
            if token == STOP:
                break
            x = self.embed.run(None, {'input_ids': np.array([[token]], np.int64), 'position_ids': np.array([[i + 1]], np.int64), 'exaggeration': how})[0]
            mask = np.concatenate([mask, np.ones((1, 1), np.int64)], 1)
            past = dict(zip(past, present))
        speech = np.concatenate([prompt, np.array([[t for t in said if t < START]], np.int64)], 1)
        return self.throat.run(None, {'speech_tokens': speech, 'speaker_embeddings': speaker, 'speaker_features': features})[0].reshape(-1)


ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split()
TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split()
# 听写会把数字写成 27;缺一个就会把念对的当成念错,白念好几遍。
NUMBERS = {str(n): ONES[n] if n < 20 else TENS[n // 10 - 2] + (ONES[n % 10] if n % 10 else '') for n in range(100)}


def plain(text: str) -> str:
    text = re.sub(r'\d+', lambda m: NUMBERS.get(m[0], m[0]), text.lower())
    return re.sub('[^a-z]', '', text)


def check(ear, x: np.ndarray, text: str) -> tuple[float, float]:
    """念对了多少(0..1),最后一个词在第几秒收尾。"""
    at16 = np.interp(np.arange(0, len(x), RATE / 16000), np.arange(len(x)), x).astype(np.float32)
    words = [w for s in ear.transcribe(at16, beam_size=1, language='en', word_timestamps=True, condition_on_previous_text=False)[0] for w in s.words]
    heard = plain(''.join(w.word for w in words))
    return difflib.SequenceMatcher(None, heard, plain(text), autojunk=False).ratio(), words[-1].end if words else 0


tools = {}


def reference(who: str, mood: str) -> pathlib.Path:
    return pathlib.Path(tempfile.gettempdir()) / f'reference-{who}-{mood}.wav'


def make(job) -> tuple[str, float]:
    folder, out, name, who, text, amount = job
    if not tools:
        from faster_whisper import WhisperModel
        tools.update(actor=Actor(folder), ear=WhisperModel('base.en', device='cpu', compute_type='int8', cpu_threads=1))
    best = (-1.0, 0.0, np.zeros(1))
    for take in range(TAKES):
        x = tools['actor'].say(reference(who, 'loud' if amount >= .6 else 'calm'), text, .45 + .55 * amount, zlib.crc32(name.encode()) + take)
        right, end = check(tools['ear'], x, text)
        if right > best[0]:
            best = (right, end, x)
        if right > .94:
            break
    right, end, x = best
    # 它有时说完还哼一声,按听写的结尾剪掉。
    if end > 0:
        x = x[:int((end + .35) * RATE)]
    loud = np.flatnonzero(np.abs(x) > .01)
    x = x[max(0, loud[0] - 480):loud[-1] + 1800].copy()
    x[-1200:] *= np.linspace(1, 0, 1200)
    x = tighten(x, text, amount)
    wav = pathlib.Path(tempfile.gettempdir()) / f'line-{os.getpid()}.wav'
    sf.write(wav, x, RATE)
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', str(wav), '-af', AF, '-ac', '1', '-b:a', '56k',
                    '-map_metadata', '-1', str(out / f'{name}.mp3')], check=True)
    wav.unlink()
    return name, right


def retime(job) -> str:
    """只改成品的节奏,不重新念。"""
    out, name, _, text, amount = job
    path = out / f'{name}.mp3'
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', str(path), '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    with tempfile.TemporaryDirectory() as folder:
        sf.write(f'{folder}/x.wav', tighten(np.frombuffer(raw, np.float32), text, amount), RATE)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', f'{folder}/x.wav', '-ac', '1', '-b:a', '64k', '-map_metadata', '-1', str(path)], check=True)
    return name


def main() -> None:
    args = argparse.ArgumentParser()
    args.add_argument('--retime', action='store_true', help='只把已有的录音收紧、调到 PACE 的语速')
    args.add_argument('--kokoro', type=pathlib.Path)
    args.add_argument('--actor', type=pathlib.Path)
    args.add_argument('--out', type=pathlib.Path, default=ROOT / 'public/sounds/voice')
    args.add_argument('--only', nargs='*', help='只重做名字以这些开头的')
    args.add_argument('--missing', action='store_true', help='只补还没有的')
    args.add_argument('--jobs', type=int, default=4)
    a = args.parse_args()
    if a.retime:
        with multiprocessing.Pool(a.jobs) as pool:
            print('done', len(pool.map(retime, [(a.out, *clip) for clip in clips() if not a.only or clip[0].startswith(tuple(a.only))])))
        return
    if a.kokoro is None or a.actor is None:
        args.error('重新念要给 --kokoro 和 --actor')
    a.out.mkdir(parents=True, exist_ok=True)
    for who, name in CAST.items():
        voice = Voice(a.kokoro, name)
        for mood, (text, speed, amount) in REFERENCE.items():
            x = excite(voice.say(text, speed), amount)
            sf.write(reference(who, mood), x / np.abs(x).max() * .8, RATE)
    jobs = [(a.actor, a.out, *clip) for clip in clips()
            if (not a.only or clip[0].startswith(tuple(a.only))) and not (a.missing and (a.out / f'{clip[0]}.mp3').exists())]
    with multiprocessing.get_context('spawn').Pool(a.jobs) as pool:
        for name, right in pool.imap_unordered(make, jobs):
            print(name, round(right, 2), '' if right > .94 else '<- 听一下', flush=True)
    print('done', len(jobs))


if __name__ == '__main__':
    main()
