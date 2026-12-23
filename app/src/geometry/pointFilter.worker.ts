import { decodeStoredGeometry } from './data';
import { filterPoints } from './pointFilter';
import type { PointFilterWorkerRequest } from './pointFilterClient';

self.onmessage = async (event: MessageEvent<PointFilterWorkerRequest>) => {
  try {
    const { blob, options } = event.data;
    const { positions } = decodeStoredGeometry('pointcloud', await blob.arrayBuffer());
    const filtered = filterPoints(positions, options);
    const buffer = filtered.positions.buffer as ArrayBuffer;
    self.postMessage({ result: { buffer, stats: filtered.stats } }, { transfer: [buffer] });
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
  }
};
