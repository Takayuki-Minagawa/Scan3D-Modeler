import type { GeometryKind } from './data';
import { PLANE_CUT_ERRORS, type CutPlane, type PlaneCutStats } from './planeCut';

export interface PlaneCutWorkerRequest {
  blob: Blob;
  kind: GeometryKind;
  /** 保存座標(校正前)での平面。 */
  plane: CutPlane;
}

export interface PlaneCutResult {
  /** 検査済みの内部形式。サーフェスはメッシュ形式、点群はFloat32 xyz列。 */
  buffer: ArrayBuffer;
  stats: PlaneCutStats;
}

/** 保存データは読むだけ。中止・時間切れ・失敗のいずれでもワーカーを必ず終了する。 */
export function cutGeometryBlob(
  blob: Blob, kind: GeometryKind, plane: CutPlane, signal?: AbortSignal,
): Promise<PlaneCutResult> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./planeCut.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const abort = () => fail(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => fail(new Error(PLANE_CUT_ERRORS.timeout)), 60_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<{ result?: PlaneCutResult; error?: string }>) => {
      if (event.data.error) { fail(new Error(event.data.error)); return; }
      if (!event.data.result) { fail(new Error(PLANE_CUT_ERRORS.result)); return; }
      cleanup();
      resolve(event.data.result);
    };
    worker.onerror = () => fail(new Error(PLANE_CUT_ERRORS.worker));
    worker.onmessageerror = () => fail(new Error(PLANE_CUT_ERRORS.result));
    const request: PlaneCutWorkerRequest = { blob, kind, plane };
    try { worker.postMessage(request); } catch (cause) {
      fail(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}
