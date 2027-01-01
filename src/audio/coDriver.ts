import { type PaceNote, PACE_CLIPS, PaceReader, spoken } from '../game/paceNotes';
import { CO_DRIVER } from '../game/tuning';

/**
 * 领航员念路书。一条路书由几段短录音接起来(「left four」「tightens」「fifty」),
 * 全部一开场就解好:临时解码慢几十毫秒,弯已经到了。
 */
export class CoDriver {
  private readonly clips = new Map<string, AudioBuffer>();
  private readonly gain: GainNode;
  private readonly reader: PaceReader;
  private playing: AudioBufferSourceNode[] = [];
  private endsAt = 0;

  constructor(
    private readonly context: AudioContext,
    output: AudioNode,
    samples: { load(name: string): Promise<AudioBuffer | null> },
    notes: readonly PaceNote[],
  ) {
    this.reader = new PaceReader(notes);
    this.gain = context.createGain();
    this.gain.gain.value = CO_DRIVER.gain;
    this.gain.connect(output);
    for (const name of PACE_CLIPS) {
      void samples.load(`codriver/${name}`).then((buffer) => {
        if (buffer !== null) this.clips.set(name, buffer);
      });
    }
  }

  get speaking(): boolean {
    return this.context.currentTime < this.endsAt;
  }

  update(arc: number, speed: number): void {
    const note = this.reader.update(arc, speed, this.speaking);
    if (note === null) return;
    let at = this.context.currentTime + 0.02;
    this.playing = [];
    for (const name of spoken(note)) {
      const buffer = this.clips.get(name);
      if (buffer === undefined) continue;
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gain);
      source.start(at);
      this.playing.push(source);
      at += buffer.duration + CO_DRIVER.gap;
    }
    this.endsAt = at + CO_DRIVER.breath;
  }

  hush(): void {
    for (const source of this.playing) source.stop();
    this.playing = [];
    this.endsAt = 0;
  }
}
