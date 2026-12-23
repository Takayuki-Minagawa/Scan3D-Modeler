import { encodeMeshBinary } from '../export/formats';
import { decodeStoredGeometry } from './data';
import { cutGeometry } from './planeCut';
import type { PlaneCutWorkerRequest } from './planeCutClient';

self.onmessage = async (event: MessageEvent<PlaneCutWorkerRequest>) => {
  try {
    const { blob, kind, plane } = event.data;
    const { positions, indices } = decodeStoredGeometry(kind, await blob.arrayBuffer());
    const cut = cutGeometry(kind, positions, indices, plane);
    const buffer = cut.indices
      ? encodeMeshBinary(cut.positions, cut.indices)
      : cut.positions.buffer as ArrayBuffer;
    self.postMessage({ result: { buffer, stats: cut.stats } }, { transfer: [buffer] });
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
  }
};
