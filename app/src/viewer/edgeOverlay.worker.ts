import { classifyEdges } from './edgeOverlay';
import type { EdgeOverlayRequest, EdgeOverlayResponse } from './edgeOverlayClient';

self.onmessage = (event: MessageEvent<EdgeOverlayRequest>) => {
  let response: EdgeOverlayResponse;
  try {
    const { positions, indices, factor } = event.data;
    response = { overlay: classifyEdges(positions, indices, factor) };
  } catch (cause) {
    response = { error: cause instanceof Error ? cause.message : String(cause) };
  }
  self.postMessage(response);
};
