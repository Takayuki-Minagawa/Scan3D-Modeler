import { TOPOLOGY_MAX_TRIANGLES, TOPOLOGY_MAX_VERTICES } from '../geometry/diagnostics';
import { validateMesh } from '../geometry/validation';
import { scaledPositions } from './scale';

/** 各辺を2端点のXYZ(6値)で並べた、LineSegments用の未校正モデル座標。 */
export interface EdgeOverlay {
  boundary: Float32Array;
  nonManifold: Float32Array;
}

export const EDGE_OVERLAY_COLORS = {
  dark: { boundary: '#ff4d4d', nonManifold: '#e04dff' },
  light: { boundary: '#c8102e', nonManifold: '#8a00c8' },
} as const;

export function edgeCount(segments: Float32Array): number {
  return segments.length / 6;
}

export function exceedsEdgeOverlayLimit(positions: Float32Array, indices: Uint32Array): boolean {
  return (
    positions.length / 3 > TOPOLOGY_MAX_VERTICES || indices.length / 3 > TOPOLOGY_MAX_TRIANGLES
  );
}

/**
 * 境界辺(1面)と非多様体辺(3面以上)の位置を返す。定義は geometry/diagnostics.ts の
 * analyzeGeometry と同じ: 完全一致座標だけを統合し、面積0の面を除く。
 * 形状診断は校正倍率を適用したFloat32座標で判定するため、factorにも同じ倍率を渡す。
 * 上限を超える形状はnull(未実施)。
 */
export function classifyEdges(
  positions: Float32Array,
  indices: Uint32Array,
  factor = 1,
): EdgeOverlay | null {
  validateMesh(positions, indices);
  if (exceedsEdgeOverlayLimit(positions, indices)) return null;

  const scaled = scaledPositions(positions, factor);
  const vertexCount = positions.length / 3;
  // 統合先を連番ではなく最初の頂点番号にし、辺から元座標を直接引けるようにする。
  const canonical = new Uint32Array(vertexCount);
  const coordinates = new Map<string, number>();
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const i = vertex * 3;
    const key = `${scaled[i]},${scaled[i + 1]},${scaled[i + 2]}`;
    const first = coordinates.get(key);
    if (first === undefined) coordinates.set(key, vertex);
    canonical[vertex] = first ?? vertex;
  }

  const edges = new Float64Array(indices.length);
  let used = 0;
  for (let i = 0; i < indices.length; i += 3) {
    if (isDegenerate(scaled, indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3)) continue;
    const a = canonical[indices[i]];
    const b = canonical[indices[i + 1]];
    const c = canonical[indices[i + 2]];
    edges[used++] = packEdge(a, b, vertexCount);
    edges[used++] = packEdge(b, c, vertexCount);
    edges[used++] = packEdge(c, a, vertexCount);
  }

  const sorted = edges.subarray(0, used).sort();
  const boundary: number[] = [];
  const nonManifold: number[] = [];
  for (let start = 0; start < sorted.length; ) {
    let end = start + 1;
    while (end < sorted.length && sorted[end] === sorted[start]) end++;
    if (end - start === 1) boundary.push(sorted[start]);
    else if (end - start > 2) nonManifold.push(sorted[start]);
    start = end;
  }
  return {
    boundary: edgeSegments(boundary, positions, vertexCount),
    nonManifold: edgeSegments(nonManifold, positions, vertexCount),
  };
}

/** diagnostics.ts と同じ式。丸めまで一致させるため変形しない。 */
function isDegenerate(p: Float32Array, a: number, b: number, c: number): boolean {
  const ux = p[b] - p[a];
  const uy = p[b + 1] - p[a + 1];
  const uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a];
  const vy = p[c + 1] - p[a + 1];
  const vz = p[c + 2] - p[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2 === 0;
}

function packEdge(a: number, b: number, stride: number): number {
  return Math.min(a, b) * stride + Math.max(a, b);
}

function edgeSegments(edges: number[], positions: Float32Array, stride: number): Float32Array {
  const segments = new Float32Array(edges.length * 6);
  edges.forEach((edge, i) => {
    const a = Math.floor(edge / stride) * 3;
    const b = (edge % stride) * 3;
    for (let axis = 0; axis < 3; axis++) {
      segments[i * 6 + axis] = positions[a + axis];
      segments[i * 6 + 3 + axis] = positions[b + axis];
    }
  });
  return segments;
}
