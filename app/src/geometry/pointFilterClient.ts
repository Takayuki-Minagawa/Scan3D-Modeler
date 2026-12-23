import { POINT_FILTER_ERRORS, type PointFilterOptions, type PointFilterStats } from './pointFilter';

export interface PointFilterWorkerRequest {
  blob: Blob;
  options: PointFilterOptions;
}

export interface PointFilterResult {
  /** 検査済みの内部点群形式(Float32 xyz列)。 */
  buffer: ArrayBuffer;
  stats: PointFilterStats;
}

/** 保存データは読むだけ。中止・時間切れ・失敗のいずれでもワーカーを必ず終了する。 */
export function filterPointCloudBlob(
  blob: Blob, options: PointFilterOptions, signal?: AbortSignal,
): Promise<PointFilterResult> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pointFilter.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const abort = () => fail(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => fail(new Error(POINT_FILTER_ERRORS.timeout)), 60_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<{ result?: PointFilterResult; error?: string }>) => {
      if (event.data.error) { fail(new Error(event.data.error)); return; }
      if (!event.data.result) { fail(new Error(POINT_FILTER_ERRORS.result)); return; }
      cleanup();
      resolve(event.data.result);
    };
    worker.onerror = () => fail(new Error(POINT_FILTER_ERRORS.worker));
    worker.onmessageerror = () => fail(new Error(POINT_FILTER_ERRORS.result));
    const request: PointFilterWorkerRequest = { blob, options };
    try { worker.postMessage(request); } catch (cause) {
      fail(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}
