import { afterEach, describe, expect, it, vi } from 'vitest';
import { Commentator, RecordedVoice } from '../../src/audio/commentator';
import { Samples } from '../../src/audio/samples';
import { Rng } from '../../src/core/rng';
import { RACE_CALL } from '../../src/game/tuning';

type Answer = { readonly status: number; readonly type?: string } | 'offline';

/** 假的服务器:照 `answers` 一次次答,最后一个一直用下去。 */
function server(...answers: readonly Answer[]) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    const answer = answers[Math.min(asked.length, answers.length - 1)] as Answer;
    asked.push(url);
    if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({
      ok: answer.status === 200,
      status: answer.status,
      headers: new Headers({ 'content-type': answer.type ?? 'audio/mpeg' }),
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
    });
  });
  const node = { gain: { value: 0 }, pan: { value: 0 }, connect: (next: unknown) => next, start: () => {}, buffer: null };
  const context = {
    currentTime: 0,
    createGain: () => node,
    createStereoPanner: () => node,
    createBufferSource: () => ({ ...node }),
    decodeAudioData: () => Promise.resolve({ duration: 2 }),
  };
  return { asked, context, samples: new Samples(context as unknown as AudioContext, '/') };
}

/** 让排着的 promise 都跑完。 */
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe('录音下载', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('网断了一下不算没有录音,下回要用再下', async () => {
    const { asked, samples } = server('offline', { status: 200 });
    expect(await samples.load('voice/crash-0')).toBeNull();
    expect(samples.missing('voice/crash-0')).toBe(false);
    expect(await samples.load('voice/crash-0')).not.toBeNull();
    expect(await samples.load('voice/crash-0')).not.toBeNull();
    expect(asked).toHaveLength(2);
  });

  it('服务器一时出错(503、限流)不算没有录音', async () => {
    for (const status of [503, 429]) {
      const { asked, samples } = server({ status }, { status: 200 });
      expect(await samples.load('voice/crash-0')).toBeNull();
      expect(samples.missing('voice/crash-0')).toBe(false);
      expect(await samples.load('voice/crash-0')).not.toBeNull();
      expect(asked).toHaveLength(2);
    }
  });

  it('服务器说没有才算没有,也不再问第二遍', async () => {
    for (const answer of [{ status: 404 }, { status: 200, type: 'text/html; charset=utf-8' }]) {
      const { asked, samples } = server(answer);
      expect(await samples.load('voice/crash-0')).toBeNull();
      expect(samples.missing('voice/crash-0')).toBe(true);
      expect(await samples.load('voice/crash-0')).toBeNull();
      expect(asked).toHaveLength(1);
    }
  });

  it('网断着,解说没声音,字幕照出、留够看的时间;确知没录的那句连字幕一起撤', async () => {
    for (const [answer, shown] of [['offline', true], [{ status: 404 }, false]] as const) {
      const { context, samples } = server(answer);
      const voice = new RecordedVoice(context as unknown as AudioContext, {} as AudioNode, samples, new Map());
      const box = new Commentator(voice, new Rng(1), false);
      box.hear({ kind: 'lap', lap: 2, last: false });
      await settle();
      box.update(4, true, 1 / 60);
      context.currentTime = RACE_CALL.guessSeconds - 0.1;
      box.update(4, true, 1 / 60);
      expect(box.caption !== null).toBe(shown);
      context.currentTime = RACE_CALL.guessSeconds + 0.1;
      box.update(4, true, 1 / 60);
      expect(box.caption).toBeNull();
    }
  });
});
