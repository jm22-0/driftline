import { exportSave, importSave, type ImportResult, SAVE_SIZE_LIMIT } from './saveFile';

/**
 * 离线存档码:整份进度压成一段能复制粘贴的文字,不经过任何服务器。
 *
 * 开头的 `DL1.` 让人认得出这是什么,也留了以后换写法的余地。
 */
const MARK = 'DL1.';

export async function packCode(storage: Storage): Promise<string> {
  const bytes = await through(new TextEncoder().encode(exportSave(storage, true)), new CompressionStream('deflate-raw'));
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return MARK + btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function unpackCode(code: string, storage: Storage): Promise<ImportResult> {
  // 聊天软件会往长文字里插换行。
  const text = code.replace(/\s+/g, '');
  if (!text.startsWith(MARK)) return { ok: false, reason: 'not-driftline' };
  let save: string;
  try {
    const raw = atob(text.slice(MARK.length).replaceAll('-', '+').replaceAll('_', '/'));
    save = new TextDecoder().decode(await through(Uint8Array.from(raw, (c) => c.charCodeAt(0)), new DecompressionStream('deflate-raw')));
  } catch (error) {
    return { ok: false, reason: error instanceof RangeError ? 'too-big' : 'not-json' };
  }
  return importSave(save, storage);
}

/** 一小段文字能解出几个 GB 来,所以边解边数,超了就停。 */
async function through(input: Uint8Array<ArrayBuffer>, step: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const reader = new Blob([input]).stream().pipeThrough(step).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > SAVE_SIZE_LIMIT) {
      await reader.cancel();
      throw new RangeError('存档太大');
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
