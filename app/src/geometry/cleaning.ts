import { emptyHoleFillStats, fillHoles, HOLE_MAX_EDGES, nextCorner, type EdgeGroups, type HoleFillStats } from './holeFilling';
import { validateMesh } from './validation';

/**
 * 面数の上限は形状診断と同じ20万(溶接後も20万頂点を超える形状は、診断側で辺の検査が省略される)。
 * STL取込は1面につき独立3頂点を保存するため、溶接前の頂点数はその3倍まで許す。
 */
export const CLEANING_MAX_TRIANGLES = 200_000;
export const CLEANING_MAX_VERTICES = CLEANING_MAX_TRIANGLES * 3;

/** これより細かい格子では倍精度のセル番号の丸めで近傍判定を保証できない。 */
const MAX_CELLS_PER_AXIS = 2 ** 40;
/** 許容誤差ちょうどの2点が、丸めで2セル離れないための余裕。 */
const CELL_MARGIN = 1.001;

export interface CleaningOptions {
  /** 保存座標の単位での溶接許容誤差。0は完全一致のみ。 */
  weldTolerance: number;
  /** 最大成分の面数に対する割合(%)。これ未満の成分を除去する。0は無効。 */
  minComponentPercent: number;
  /** この面数未満の成分を除去する。0は無効。 */
  minComponentTriangles: number;
  orient: boolean;
  /** この辺数以下の単純な境界ループを埋める(3〜HOLE_MAX_EDGES)。0は無効。 */
  maxHoleEdges: number;
}

export interface CleaningStats extends HoleFillStats {
  inputVertices: number;
  inputTriangles: number;
  outputVertices: number;
  outputTriangles: number;
  /** 代表頂点へ統合した頂点数。 */
  weldedVertices: number;
  /** どの面からも参照されず除いた頂点数(溶接後)。 */
  unusedVertices: number;
  degenerateTriangles: number;
  duplicateTriangles: number;
  removedComponents: number;
  removedComponentTriangles: number;
  remainingComponents: number;
  /** 入力から向きが変わった面数(穴埋めで追加した面は含まない)。 */
  flippedTriangles: number;
  /** 処理後に1面だけが接する辺。 */
  boundaryEdges: number;
  /** 処理後に3面以上が接する辺。 */
  nonManifoldEdges: number;
  /** 処理後も隣接2面の向きが矛盾する辺(向き統一ONなら統一できなかった辺)。 */
  inconsistentWindingEdges: number;
}

export interface CleanedMesh {
  positions: Float32Array;
  indices: Uint32Array;
  stats: CleaningStats;
}

export const CLEANING_ERRORS = {
  options: 'クリーニングの設定値が不正です',
  limit: 'クリーニングの上限(三角形20万・頂点60万)を超えています',
  filledLimit: '穴埋め後の三角形数が上限(20万)を超えます。穴の最大辺数を小さくしてください',
  tolerance: '許容誤差が形状の大きさに対して小さすぎます。0(完全一致)を指定してください',
  empty: 'クリーニング後に三角形が残りません。許容誤差または浮遊成分のしきい値を小さくしてください',
  timeout: '形状クリーニングが時間切れになりました',
  result: '形状クリーニングの結果が不正です',
  worker: '形状クリーニングワーカーが停止しました',
  source: 'クリーニング元の形状が見つからないか、単位が変更されています',
} as const;

export function isValidMaxHoleEdges(value: number): boolean {
  return value === 0 || (Number.isInteger(value) && value >= 3 && value <= HOLE_MAX_EDGES);
}

/** 入力配列は変更しない。座標は移動せず、溶接した頂点は代表頂点の座標をそのまま使う。 */
export function cleanMesh(
  positions: Float32Array,
  indices: Uint32Array,
  options: CleaningOptions,
): CleanedMesh {
  const { weldTolerance, minComponentPercent, minComponentTriangles, orient, maxHoleEdges } = options;
  if (!Number.isFinite(weldTolerance) || weldTolerance < 0 ||
      !Number.isFinite(minComponentPercent) || minComponentPercent < 0 || minComponentPercent > 100 ||
      !Number.isSafeInteger(minComponentTriangles) || minComponentTriangles < 0 ||
      !isValidMaxHoleEdges(maxHoleEdges)) {
    throw new Error(CLEANING_ERRORS.options);
  }
  if (positions.length / 3 > CLEANING_MAX_VERTICES || indices.length / 3 > CLEANING_MAX_TRIANGLES) {
    throw new Error(CLEANING_ERRORS.limit);
  }
  validateMesh(positions, indices);

  const { representative, count: weldedCount } = weldTolerance === 0
    ? weldExact(positions)
    : weldNear(positions, weldTolerance);
  const inputTriangles = indices.length / 3;

  // 退化面(索引の重なり・面積0)と、向きを問わず同じ頂点集合の面を除く。
  const work = new Uint32Array(indices.length);
  const seenFaces = new Set<string>();
  let size = 0;
  let degenerateTriangles = 0;
  let duplicateTriangles = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = representative[indices[i]];
    const b = representative[indices[i + 1]];
    const c = representative[indices[i + 2]];
    if (a === b || b === c || c === a || hasZeroArea(positions, a, b, c)) {
      degenerateTriangles++;
      continue;
    }
    const low = Math.min(a, b, c);
    const high = Math.max(a, b, c);
    const key = `${low},${a + b + c - low - high},${high}`;
    if (seenFaces.has(key)) {
      duplicateTriangles++;
      continue;
    }
    seenFaces.add(key);
    work[size++] = a;
    work[size++] = b;
    work[size++] = c;
  }
  if (size === 0) throw new Error(CLEANING_ERRORS.empty);

  const components = removeSmallComponents(
    work.subarray(0, size), positions.length / 3, minComponentPercent, minComponentTriangles,
  );
  let faces = components.faces;
  if (faces.length === 0) throw new Error(CLEANING_ERRORS.empty);

  const original = orient ? faces.slice() : faces;
  if (orient) orientFaces(positions, faces);
  let holes = emptyHoleFillStats();
  if (maxHoleEdges > 0) {
    const filled = fillHoles(
      positions, faces, groupEdges(faces, positions.length / 3), maxHoleEdges,
      { maxTriangles: CLEANING_MAX_TRIANGLES, message: CLEANING_ERRORS.filledLimit },
    );
    faces = filled.faces;
    holes = filled.stats;
    if (faces.length / 3 > CLEANING_MAX_TRIANGLES) throw new Error(CLEANING_ERRORS.filledLimit);
    // 穴埋めで閉じた殻は体積の符号が定まるため、外向きかどうかを判定し直す。
    if (orient && holes.filledHoles > 0) orientFaces(positions, faces);
  }
  let flippedTriangles = 0;
  for (let i = 1; i < original.length; i += 3) if (faces[i] !== original[i]) flippedTriangles++;
  const quality = edgeQuality(faces, positions.length / 3);

  // 代表頂点の入力順を保って詰める。
  const used = new Uint8Array(positions.length / 3);
  for (const vertex of faces) used[vertex] = 1;
  const remap = new Uint32Array(used.length);
  let outputVertices = 0;
  for (let vertex = 0; vertex < used.length; vertex++) {
    if (used[vertex]) remap[vertex] = outputVertices++;
  }
  const outputPositions = new Float32Array(outputVertices * 3);
  for (let vertex = 0; vertex < used.length; vertex++) {
    if (used[vertex]) {
      outputPositions.set(positions.subarray(vertex * 3, vertex * 3 + 3), remap[vertex] * 3);
    }
  }
  return {
    positions: outputPositions,
    indices: faces.map((vertex) => remap[vertex]),
    stats: {
      inputVertices: positions.length / 3,
      inputTriangles,
      outputVertices,
      outputTriangles: faces.length / 3,
      weldedVertices: positions.length / 3 - weldedCount,
      unusedVertices: weldedCount - outputVertices,
      degenerateTriangles,
      duplicateTriangles,
      removedComponents: components.removed,
      removedComponentTriangles: components.removedTriangles,
      remainingComponents: components.remaining,
      flippedTriangles,
      ...holes,
      ...quality,
    },
  };
}

export function weldExact(positions: Float32Array): { representative: Uint32Array; count: number } {
  const representative = new Uint32Array(positions.length / 3);
  const first = new Map<string, number>();
  for (let vertex = 0; vertex < representative.length; vertex++) {
    const i = vertex * 3;
    // 文字列化により +0 と -0 は同じ座標になる(診断と同じ規則)。
    const key = `${positions[i]},${positions[i + 1]},${positions[i + 2]}`;
    const found = first.get(key);
    if (found === undefined) first.set(key, vertex);
    representative[vertex] = found ?? vertex;
  }
  return { representative, count: first.size };
}

/**
 * 入力順に見て、許容誤差以内の最も近い代表(同距離なら先の頂点)へ統合する。
 * 代表とだけ比較するため、近接点の連鎖で許容誤差を超えて統合されることはない。
 */
function weldNear(positions: Float32Array, tolerance: number): { representative: Uint32Array; count: number } {
  const min = [Infinity, Infinity, Infinity];
  let extent = 0;
  for (let i = 0; i < positions.length; i++) min[i % 3] = Math.min(min[i % 3], positions[i]);
  for (let i = 0; i < positions.length; i++) extent = Math.max(extent, positions[i] - min[i % 3]);
  if (extent / tolerance > MAX_CELLS_PER_AXIS) throw new Error(CLEANING_ERRORS.tolerance);
  const cell = tolerance * CELL_MARGIN;

  const representative = new Uint32Array(positions.length / 3);
  const cells = new Map<string, number[]>();
  let count = 0;
  for (let vertex = 0; vertex < representative.length; vertex++) {
    const i = vertex * 3;
    const cx = Math.floor((positions[i] - min[0]) / cell);
    const cy = Math.floor((positions[i + 1] - min[1]) / cell);
    const cz = Math.floor((positions[i + 2] - min[2]) / cell);
    let nearest = -1;
    let nearestDistance = Infinity;
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let z = cz - 1; z <= cz + 1; z++) {
          for (const candidate of cells.get(`${x},${y},${z}`) ?? []) {
            const j = candidate * 3;
            const distance = Math.hypot(
              positions[i] - positions[j],
              positions[i + 1] - positions[j + 1],
              positions[i + 2] - positions[j + 2],
            );
            if (distance <= tolerance && (distance < nearestDistance ||
                (distance === nearestDistance && candidate < nearest))) {
              nearest = candidate;
              nearestDistance = distance;
            }
          }
        }
      }
    }
    if (nearest >= 0) {
      representative[vertex] = nearest;
      continue;
    }
    representative[vertex] = vertex;
    count++;
    const key = `${cx},${cy},${cz}`;
    const bucket = cells.get(key);
    if (bucket) bucket.push(vertex);
    else cells.set(key, [vertex]);
  }
  return { representative, count };
}

/** 診断と同じ式。閾値を設けず、面積が厳密に0の面だけを退化とする。 */
export function hasZeroArea(positions: Float32Array, va: number, vb: number, vc: number): boolean {
  const a = va * 3;
  const b = vb * 3;
  const c = vc * 3;
  const ux = positions[b] - positions[a];
  const uy = positions[b + 1] - positions[a + 1];
  const uz = positions[b + 2] - positions[a + 2];
  const vx = positions[c] - positions[a];
  const vy = positions[c + 1] - positions[a + 1];
  const vz = positions[c + 2] - positions[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2 === 0;
}

/** 頂点を共有する面を1成分とし、しきい値未満の成分を除く。 */
function removeSmallComponents(
  faces: Uint32Array, vertexCount: number, minPercent: number, minTriangles: number,
): { faces: Uint32Array; removed: number; removedTriangles: number; remaining: number } {
  const parent = new Uint32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;
  const find = (vertex: number): number => {
    while (parent[vertex] !== vertex) {
      parent[vertex] = parent[parent[vertex]];
      vertex = parent[vertex];
    }
    return vertex;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (let i = 0; i < faces.length; i += 3) {
    union(faces[i], faces[i + 1]);
    union(faces[i], faces[i + 2]);
  }
  const counts = new Map<number, number>();
  for (let i = 0; i < faces.length; i += 3) {
    const root = find(faces[i]);
    counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  let largest = 0;
  for (const count of counts.values()) largest = Math.max(largest, count);
  const small = new Set<number>();
  let removedTriangles = 0;
  for (const [root, count] of counts) {
    if (count * 100 < largest * minPercent || count < minTriangles) {
      small.add(root);
      removedTriangles += count;
    }
  }
  const kept = new Uint32Array(faces.length - removedTriangles * 3);
  let size = 0;
  for (let i = 0; i < faces.length; i += 3) {
    if (small.has(find(faces[i]))) continue;
    kept.set(faces.subarray(i, i + 3), size);
    size += 3;
  }
  return { faces: kept, removed: small.size, removedTriangles, remaining: counts.size - small.size };
}

function groupEdges(faces: Uint32Array, vertexCount: number): EdgeGroups {
  const keys = new Float64Array(faces.length);
  const halfEdges = new Uint32Array(faces.length);
  for (let h = 0; h < faces.length; h++) {
    const a = faces[h];
    const b = faces[nextCorner(h)];
    keys[h] = Math.min(a, b) * vertexCount + Math.max(a, b);
    halfEdges[h] = h;
  }
  halfEdges.sort((a, b) => keys[a] - keys[b] || a - b);
  const starts: number[] = [];
  for (let i = 0; i < halfEdges.length; i++) {
    if (i === 0 || keys[halfEdges[i]] !== keys[halfEdges[i - 1]]) starts.push(i);
  }
  starts.push(halfEdges.length);
  return { halfEdges, starts: Uint32Array.from(starts) };
}

function isForward(faces: Uint32Array, halfEdge: number): boolean {
  return faces[halfEdge] < faces[nextCorner(halfEdge)];
}

/** facesの並びをその場で反転する。 */
function orientFaces(positions: Float32Array, faces: Uint32Array): void {
  const { halfEdges, starts } = groupEdges(faces, positions.length / 3);
  const faceCount = faces.length / 3;
  // 多様体辺(ちょうど2面)だけを、隣接と伝播に使う。
  const opposite = new Int32Array(faces.length).fill(-1);
  for (let e = 0; e + 1 < starts.length; e++) {
    if (starts[e + 1] - starts[e] !== 2) continue;
    const first = halfEdges[starts[e]];
    const second = halfEdges[starts[e] + 1];
    opposite[first] = second;
    opposite[second] = first;
  }
  const patchOf = new Int32Array(faceCount).fill(-1);
  const flip = new Uint8Array(faceCount);
  const queue = new Uint32Array(faceCount);
  const patches: Array<{ size: number; flips: number; volume: number; closed: boolean; origin: number }> = [];
  for (let seed = 0; seed < faceCount; seed++) {
    if (patchOf[seed] >= 0) continue;
    const patch = patches.length;
    const summary = { size: 0, flips: 0, volume: 0, closed: true, origin: faces[seed * 3] * 3 };
    patches.push(summary);
    let head = 0;
    let tail = 0;
    queue[tail++] = seed;
    patchOf[seed] = patch;
    while (head < tail) {
      const face = queue[head++];
      summary.size++;
      summary.flips += flip[face];
      summary.volume += (flip[face] ? -1 : 1) * tetraVolume(positions, faces, face * 3, summary.origin);
      for (let h = face * 3; h < face * 3 + 3; h++) {
        const other = opposite[h];
        if (other < 0) continue;
        const neighbor = Math.floor(other / 3);
        if (patchOf[neighbor] >= 0) continue;
        patchOf[neighbor] = patch;
        flip[neighbor] = flip[face] ^ (isForward(faces, h) === isForward(faces, other) ? 1 : 0);
        queue[tail++] = neighbor;
      }
    }
  }

  // 全ての辺で向きが打ち消し合う(境界がない)成分だけ、符号付き体積が意味を持つ。
  for (let e = 0; e + 1 < starts.length; e++) {
    const balance = new Map<number, number>();
    for (let i = starts[e]; i < starts[e + 1]; i++) {
      const h = halfEdges[i];
      const face = Math.floor(h / 3);
      const direction = isForward(faces, h) !== Boolean(flip[face]) ? 1 : -1;
      balance.set(patchOf[face], (balance.get(patchOf[face]) ?? 0) + direction);
    }
    for (const [patch, sum] of balance) if (sum !== 0) patches[patch].closed = false;
  }
  // 閉じた成分は外向き、それ以外は元の向きの多数側(同数なら先頭の面)を採用する。
  const invert = patches.map(({ size, flips, volume, closed }) =>
    closed && volume !== 0 ? volume < 0 : flips * 2 > size);
  for (let face = 0; face < faceCount; face++) {
    if (Boolean(flip[face]) === invert[patchOf[face]]) continue;
    const i = face * 3;
    [faces[i + 1], faces[i + 2]] = [faces[i + 2], faces[i + 1]];
  }
}

/** 桁落ちを抑えるため、成分内の1頂点を原点とした符号付き四面体体積。 */
function tetraVolume(positions: Float32Array, faces: Uint32Array, face: number, origin: number): number {
  const p = (corner: number, axis: number) =>
    positions[faces[face + corner] * 3 + axis] - positions[origin + axis];
  const [ax, ay, az] = [p(0, 0), p(0, 1), p(0, 2)];
  const [bx, by, bz] = [p(1, 0), p(1, 1), p(1, 2)];
  const [cx, cy, cz] = [p(2, 0), p(2, 1), p(2, 2)];
  return (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
}

/** 面の反転で半辺番号が変わるため、向き統一後のfacesから数え直す。 */
function edgeQuality(faces: Uint32Array, vertexCount: number):
  Pick<CleaningStats, 'boundaryEdges' | 'nonManifoldEdges' | 'inconsistentWindingEdges'> {
  const { halfEdges, starts } = groupEdges(faces, vertexCount);
  const result = { boundaryEdges: 0, nonManifoldEdges: 0, inconsistentWindingEdges: 0 };
  for (let e = 0; e + 1 < starts.length; e++) {
    const incidence = starts[e + 1] - starts[e];
    if (incidence === 1) result.boundaryEdges++;
    else if (incidence > 2) result.nonManifoldEdges++;
    else if (isForward(faces, halfEdges[starts[e]]) === isForward(faces, halfEdges[starts[e] + 1])) {
      result.inconsistentWindingEdges++;
    }
  }
  return result;
}
