import { exceedsEdgeOverlayLimit, type EdgeOverlay } from './edgeOverlay';

export interface EdgeOverlayRequest {
  positions: Float32Array;
  indices: Uint32Array;
  factor: number;
}

export type EdgeOverlayResponse = { overlay: EdgeOverlay | null } | { error: string };

/** 辺分類をWorkerで行う。配列は表示中のため転送せず複製する。nullは上限超過で未実施。 */
export function computeEdgeOverlay(
  request: EdgeOverlayRequest,
  signal: AbortSignal,
): Promise<EdgeOverlay | null> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  if (exceedsEdgeOverlayLimit(request.positions, request.indices)) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./edgeOverlay.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.terminate();
    };
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    const abort = () => fail(new DOMException('Aborted', 'AbortError'));
    // エラー文は errorText.ts に英訳がある形状診断のものを共用する。
    const timer = setTimeout(() => fail(new Error('形状診断が時間切れになりました')), 30_000);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<EdgeOverlayResponse>) => {
      if ('error' in event.data) {
        fail(new Error(event.data.error));
        return;
      }
      cleanup();
      resolve(event.data.overlay);
    };
    worker.onerror = () => fail(new Error('形状診断ワーカーが停止しました'));
    worker.onmessageerror = () => fail(new Error('形状診断の結果が不正です'));
    try {
      worker.postMessage(request);
    } catch (cause) {
      fail(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}
