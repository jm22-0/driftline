import { Globe, type GlobeCommand, type GlobeOptions, type GlobeReport } from './globe';

/** 后台线程的入口:第一条消息带着画布,之后都是命令。 */
export type GlobeWorkerMessage = GlobeCommand | { readonly type: 'start'; readonly canvas: OffscreenCanvas; readonly options: GlobeOptions };

let globe: Globe | null = null;
const report = (message: GlobeReport): void => self.postMessage(message);

self.addEventListener('message', ({ data }: MessageEvent<GlobeWorkerMessage>) => {
  try {
    if (data.type === 'start') globe = new Globe(data.canvas, data.options, report);
    else globe?.command(data);
  } catch (error) {
    report({ type: 'failed', reason: String(error) });
  }
});
