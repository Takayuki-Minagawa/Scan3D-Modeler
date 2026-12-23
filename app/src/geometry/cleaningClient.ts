import { CLEANING_ERRORS, type CleaningOptions, type CleaningStats } from './cleaning';

export interface CleaningWorkerRequest {
  blob: Blob;
  options: CleaningOptions;
}

export interface CleaningResult {
  /** 検査済みの内部メッシュ形式。 */
  buffer: ArrayBuffer;
  stats: CleaningStats;
}

/** 保存データは読むだけ。中止・時間切れ・失敗のいずれでもワーカーを必ず終了する。 */
export function cleanGeometryBlob(
  blob: Blob, options: CleaningOptions, signal?: AbortSignal,
): Promise<CleaningResult> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./clean.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const abort = () => fail(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => fail(new Error(CLEANING_ERRORS.timeout)), 60_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<{ result?: CleaningResult; error?: string }>) => {
      if (event.data.error) { fail(new Error(event.data.error)); return; }
      if (!event.data.result) { fail(new Error(CLEANING_ERRORS.result)); return; }
      cleanup();
      resolve(event.data.result);
    };
    worker.onerror = () => fail(new Error(CLEANING_ERRORS.worker));
    worker.onmessageerror = () => fail(new Error(CLEANING_ERRORS.result));
    const request: CleaningWorkerRequest = { blob, options };
    try { worker.postMessage(request); } catch (cause) {
      fail(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}
