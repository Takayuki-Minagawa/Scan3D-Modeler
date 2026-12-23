import { CLEANING_MAX_TRIANGLES, CLEANING_MAX_VERTICES, hasZeroArea, weldExact } from './cleaning';
import type { GeometryKind } from './data';
import { POINT_FILTER_MAX_POINTS } from './pointFilter';
import { validateMesh, validatePositions } from './validation';

/** 座標の絶対値の最大に対する、平面上とみなす距離(Float32の数ulp)。丸めによる極小の面を防ぐ。 */
const ON_PLANE_RATIO = 2 ** -21;

export const PLANE_AXES = ['x', 'y', 'z'] as const;
export type PlaneAxis = (typeof PLANE_AXES)[number];
/** 軸の座標が位置以上(greater)、または位置以下(less)の側を残す。 */
export type KeepSide = 'greater' | 'less';

/** 法線nと距離d。n・p ≥ d の側を残す。法線の長さは1でなくてよい。 */
export interface CutPlane {
  normal: readonly [number, number, number];
  offset: number;
}

export interface MeshCutStats {
  kind: 'mesh';
  inputVertices: number;
  inputTriangles: number;
  outputVertices: number;
  outputTriangles: number;
  /** 平面をまたいでいたため分割した面数。 */
  cutTriangles: number;
  /** 丸ごと削除した面数。 */
  removedTriangles: number;
  /** 切り口に作った頂点数。 */
  addedVertices: number;
  /** 結果に残らなかった元の頂点数(元から未使用の頂点を含む)。 */
  removedVertices: number;
}

export interface PointCutStats {
  kind: 'pointcloud';
  inputPoints: number;
  outputPoints: number;
  removedPoints: number;
}

export type PlaneCutStats = MeshCutStats | PointCutStats;

export interface PlaneCutGeometry<Stats extends PlaneCutStats = PlaneCutStats> {
  positions: Float32Array;
  indices?: Uint32Array;
  stats: Stats;
}

export const PLANE_CUT_ERRORS = {
  options: '切断平面の設定値が不正です',
  meshLimit: '平面切断の上限(三角形20万・頂点60万)を超えています',
  outputLimit: '切断後の三角形数または頂点数が上限(三角形20万・頂点60万)を超えます',
  pointLimit: '平面切断の上限(100万点)を超えています',
  empty: '残す側に形状がありません。平面の位置または残す側を変更してください',
  timeout: '平面切断が時間切れになりました',
  result: '平面切断の結果が不正です',
  worker: '平面切断ワーカーが停止しました',
  source: '切断元の形状が見つからないか、単位が変更されています',
} as const;

export function axisPlane(axis: PlaneAxis, position: number, keep: KeepSide): CutPlane {
  const sign = keep === 'greater' ? 1 : -1;
  const component = (name: PlaneAxis) => (name === axis ? sign : 0);
  return {
    normal: [component('x'), component('y'), component('z')],
    offset: position === 0 ? 0 : sign * position,
  };
}

/** 何も削除されず、保存する意味のない結果か。 */
export function isUnchangedCut(stats: PlaneCutStats): boolean {
  return stats.kind === 'mesh'
    ? stats.cutTriangles === 0 && stats.removedTriangles === 0
    : stats.removedPoints === 0;
}

export function cutGeometry(
  kind: GeometryKind, positions: Float32Array, indices: Uint32Array | undefined, plane: CutPlane,
): PlaneCutGeometry {
  if (kind === 'pointcloud') return cutPoints(positions, plane);
  if (!indices) throw new Error(PLANE_CUT_ERRORS.result);
  return cutMesh(positions, indices, plane);
}

/** 残す側(平面上を含む)の点を、座標も順序も変えずに残す。入力は変更しない。 */
export function cutPoints(positions: Float32Array, plane: CutPlane): PlaneCutGeometry<PointCutStats> {
  const unit = normalizePlane(plane);
  if (positions.length / 3 > POINT_FILTER_MAX_POINTS) throw new Error(PLANE_CUT_ERRORS.pointLimit);
  validatePositions(positions);
  const { side } = classify(positions, unit);
  const kept = new Float32Array(positions.length);
  let size = 0;
  for (let point = 0; point < side.length; point++) {
    if (side[point] < 0) continue;
    kept.set(positions.subarray(point * 3, point * 3 + 3), size);
    size += 3;
  }
  if (size === 0) throw new Error(PLANE_CUT_ERRORS.empty);
  return {
    positions: kept.slice(0, size),
    stats: {
      kind: 'pointcloud',
      inputPoints: side.length,
      outputPoints: size / 3,
      removedPoints: side.length - size / 3,
    },
  };
}

/**
 * 平面をまたぐ面を分割し、残す側だけを返す。切り口は開いたまま。入力は変更しない。
 * 残る頂点は座標も順序も変えず、切り口の頂点をその後ろへ並べる。面の向きも保つ。
 * 平面に全体が載る面は、外向き法線の形状を平面で切ったときと同じになるよう、
 * 法線が残す側を向く面(中身が削除側にある面)だけを削除する。
 * 太さが最大座標の数ulp(十数ulp未満)しかない部分では、丸めで切り口どうしが触れ、非多様体辺ができることがある。
 */
export function cutMesh(
  positions: Float32Array, indices: Uint32Array, plane: CutPlane,
): PlaneCutGeometry<MeshCutStats> {
  const unit = normalizePlane(plane);
  if (positions.length / 3 > CLEANING_MAX_VERTICES || indices.length / 3 > CLEANING_MAX_TRIANGLES) {
    throw new Error(PLANE_CUT_ERRORS.meshLimit);
  }
  validateMesh(positions, indices);
  const vertexCount = positions.length / 3;
  const { side, distance, tolerance } = classify(positions, unit);

  // 面ごとに頂点が独立した形状(STL)でも同じ辺の交点を共有できるよう、座標の一致する頂点で辺を識別する。
  const { representative } = weldExact(positions);
  const cutVertexOf = new Map<number, number>();
  const cutPositions: number[] = [];
  const cutVertex = (from: number, to: number): number => {
    const a = Math.min(representative[from], representative[to]);
    const b = Math.max(representative[from], representative[to]);
    const key = a * vertexCount + b;
    let vertex = cutVertexOf.get(key);
    if (vertex === undefined) {
      vertex = vertexCount + cutPositions.length / 3;
      cutVertexOf.set(key, vertex);
      const t = distance[a] / (distance[a] - distance[b]);
      for (let axis = 0; axis < 3; axis++) {
        const start = positions[a * 3 + axis];
        // 軸に垂直な平面では、切り口の座標を平面の位置へ正確にそろえる。
        cutPositions.push(Math.abs(unit.normal[axis]) === 1
          ? unit.offset * unit.normal[axis] + 0 // -0を避ける
          : start + (positions[b * 3 + axis] - start) * t);
      }
    }
    return vertex;
  };

  /** 平面をまたぐ面。baseは単独で片側にある頂点で、残り2頂点を元の並び順で続ける。 */
  interface Crossing { base: number; next: number; last: number; p: number; q: number }
  const crossings = new Map<number, Crossing>();
  for (let i = 0; i < indices.length; i += 3) {
    const sides = [side[indices[i]], side[indices[i + 1]], side[indices[i + 2]]];
    if (!sides.includes(1) || !sides.includes(-1)) continue;
    // 平面上の頂点があれば、残す側の頂点をbaseにする。
    const corner = sides.includes(0)
      ? sides.indexOf(1)
      : sides.findIndex((value, k) => value !== sides[(k + 1) % 3] && value !== sides[(k + 2) % 3]);
    const base = indices[i + corner];
    const next = indices[i + ((corner + 1) % 3)];
    const last = indices[i + ((corner + 2) % 3)];
    crossings.set(i, {
      base, next, last,
      p: side[next] === 0 ? next : cutVertex(base, next),
      q: side[last] === 0 ? last : cutVertex(base, last),
    });
  }

  const points = new Float32Array(positions.length + cutPositions.length);
  points.set(positions);
  points.set(cutPositions, positions.length);
  const merged = mergeCollapsedCuts(points, vertexCount, tolerance / 4, [...crossings.values()]);

  let faces: number[] = [];
  const canonical = (vertex: number) => vertex < vertexCount ? representative[vertex] : vertex;
  const pieceAt = new Map<string, number>();
  let folded = false;
  /**
   * 面の断片を追加する。退化した断片は捨てる(またぐ面自体が退化していた場合だけ残り得る)。
   * 切り口の頂点をまとめた結果、厚さ0で背中合わせになった2面は、両方とも取り除く。
   */
  const emit = (a: number, b: number, c: number) => {
    if (a === b || b === c || c === a || hasZeroArea(points, a, b, c)) return;
    if (merged.count > 0) {
      const ids = [canonical(a), canonical(b), canonical(c)];
      const first = ids.indexOf(Math.min(...ids));
      const [low, x, y] = [ids[first], ids[(first + 1) % 3], ids[(first + 2) % 3]];
      const opposite = `${low},${y},${x}`;
      const back = pieceAt.get(opposite);
      if (back !== undefined) {
        faces[back] = -1;
        pieceAt.delete(opposite);
        folded = true;
        return;
      }
      pieceAt.set(`${low},${x},${y}`, faces.length);
    }
    faces.push(a, b, c);
  };
  let removedTriangles = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
    const crossing = crossings.get(i);
    if (!crossing) {
      const low = Math.min(side[a], side[b], side[c]);
      const high = Math.max(side[a], side[b], side[c]);
      if (low < 0 || (high === 0 && facesKeptSide(positions, a, b, c, unit))) removedTriangles++;
      else faces.push(a, b, c);
      continue;
    }
    const { base, next, last } = crossing;
    const p = merged.find(crossing.p);
    const q = merged.find(crossing.q);
    if (side[base] > 0) emit(base, p, q);
    else if (smallerArea(points, p, next, last, q) >= smallerArea(points, next, last, q, p)) {
      // 四角形 p→next→last→q を、小さい方の面積が大きくなる対角線で分ける。
      emit(p, next, last);
      emit(p, last, q);
    } else {
      emit(next, last, q);
      emit(next, q, p);
    }
  }
  if (folded) faces = faces.filter((_, i) => faces[i - (i % 3)] >= 0);
  if (faces.length === 0) throw new Error(PLANE_CUT_ERRORS.empty);

  const used = new Uint8Array(points.length / 3);
  for (const vertex of faces) used[vertex] = 1;
  const remap = new Uint32Array(used.length);
  const output = new Float32Array(points.length);
  let outputVertices = 0;
  let keptVertices = 0;
  for (let vertex = 0; vertex < used.length; vertex++) {
    if (!used[vertex]) continue;
    output.set(points.subarray(vertex * 3, vertex * 3 + 3), outputVertices * 3);
    remap[vertex] = outputVertices++;
    if (vertex < vertexCount) keptVertices++;
  }
  if (faces.length / 3 > CLEANING_MAX_TRIANGLES || outputVertices > CLEANING_MAX_VERTICES) {
    throw new Error(PLANE_CUT_ERRORS.outputLimit);
  }
  return {
    positions: output.slice(0, outputVertices * 3),
    indices: Uint32Array.from(faces, (vertex) => remap[vertex]),
    stats: {
      kind: 'mesh',
      inputVertices: vertexCount,
      inputTriangles: indices.length / 3,
      outputVertices,
      outputTriangles: faces.length / 3,
      cutTriangles: crossings.size,
      removedTriangles,
      addedVertices: outputVertices - keptVertices,
      removedVertices: vertexCount - keptVertices,
    },
  };
}

function normalizePlane({ normal, offset }: CutPlane): CutPlane {
  const length = Math.hypot(...normal);
  if (normal.length !== 3 || !Number.isFinite(length) || length === 0 || !Number.isFinite(offset)) {
    throw new Error(PLANE_CUT_ERRORS.options);
  }
  return { normal: [normal[0] / length, normal[1] / length, normal[2] / length], offset: offset / length };
}

/** 各点が残す側(1)・平面上(0)・削除側(-1)のどれか。 */
function classify(positions: Float32Array, { normal, offset }: CutPlane) {
  let magnitude = 0;
  for (const value of positions) magnitude = Math.max(magnitude, Math.abs(value));
  const tolerance = magnitude * ON_PLANE_RATIO;
  const side = new Int8Array(positions.length / 3);
  const distance = new Float64Array(side.length);
  for (let vertex = 0; vertex < side.length; vertex++) {
    const i = vertex * 3;
    const value = normal[0] * positions[i] + normal[1] * positions[i + 1] + normal[2] * positions[i + 2] - offset;
    distance[vertex] = value;
    side[vertex] = value > tolerance ? 1 : value < -tolerance ? -1 : 0;
  }
  return { side, distance, tolerance };
}

/**
 * 細長い面では、切り口の辺の両端がFloat32の丸めでほぼ同じ点になる。
 * 面だけを捨てると隣の面との間に隙間ができるため、両端を1頂点へまとめる。
 * 距離をFloat32の丸め幅程度に限るのは、近くを通る別の切り口まで1点に寄せないため。
 * まとめるのは切り口に作った頂点だけで、元の頂点は動かさない。
 */
function mergeCollapsedCuts(
  points: Float32Array, vertexCount: number, mergeDistance: number,
  crossings: ReadonlyArray<{ base: number; p: number; q: number }>,
): { find: (vertex: number) => number; count: number } {
  const parent = Uint32Array.from({ length: points.length / 3 }, (_, vertex) => vertex);
  const find = (vertex: number): number => {
    while (parent[vertex] !== vertex) {
      parent[vertex] = parent[parent[vertex]];
      vertex = parent[vertex];
    }
    return vertex;
  };
  let count = 0;
  // まとめた頂点の位置が変わると別の面が退化し得るため、変化がなくなるまで見直す。
  for (let changed = true; changed;) {
    changed = false;
    for (const { base, p, q } of crossings) {
      const low = Math.min(find(p), find(q));
      const high = Math.max(find(p), find(q));
      if (low === high || high < vertexCount) continue;
      const gap = Math.hypot(
        points[low * 3] - points[high * 3],
        points[low * 3 + 1] - points[high * 3 + 1],
        points[low * 3 + 2] - points[high * 3 + 2],
      );
      if (gap > mergeDistance && !hasZeroArea(points, base, low, high)) continue;
      parent[high] = low;
      changed = true;
      count++;
    }
  }
  return { find, count };
}

function cross(positions: Float32Array, va: number, vb: number, vc: number): [number, number, number] {
  const [a, b, c] = [va * 3, vb * 3, vc * 3];
  const ux = positions[b] - positions[a];
  const uy = positions[b + 1] - positions[a + 1];
  const uz = positions[b + 2] - positions[a + 2];
  const vx = positions[c] - positions[a];
  const vy = positions[c + 1] - positions[a + 1];
  const vz = positions[c + 2] - positions[a + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

function facesKeptSide(positions: Float32Array, a: number, b: number, c: number, { normal }: CutPlane): boolean {
  const [x, y, z] = cross(positions, a, b, c);
  return x * normal[0] + y * normal[1] + z * normal[2] > 0;
}

/** 四角形abcdを対角線acで分けたときの、小さい方の面積の指標。 */
function smallerArea(positions: Float32Array, a: number, b: number, c: number, d: number): number {
  return Math.min(Math.hypot(...cross(positions, a, b, c)), Math.hypot(...cross(positions, a, c, d)));
}
