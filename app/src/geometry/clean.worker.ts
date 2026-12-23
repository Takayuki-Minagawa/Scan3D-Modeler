import { encodeMeshBinary } from '../export/formats';
import { cleanMesh, CLEANING_ERRORS } from './cleaning';
import type { CleaningWorkerRequest } from './cleaningClient';
import { decodeStoredGeometry } from './data';

self.onmessage = async (event: MessageEvent<CleaningWorkerRequest>) => {
  try {
    const { blob, options } = event.data;
    const { positions, indices } = decodeStoredGeometry('mesh', await blob.arrayBuffer());
    if (!indices) throw new Error(CLEANING_ERRORS.result);
    const cleaned = cleanMesh(positions, indices, options);
    const buffer = encodeMeshBinary(cleaned.positions, cleaned.indices);
    self.postMessage({ result: { buffer, stats: cleaned.stats } }, { transfer: [buffer] });
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
  }
};
