import { validatePositions } from './validation';

/** 外部取込の頂点上限と同じ。 */
export const POINT_FILTER_MAX_POINTS = 1_000_000;
export const POINT_FILTER_MAX_NEIGHBORS = 64;

/** これより細かい格子では倍精度のセル番号の丸めで区分を保証できない。 */
const MAX_CELLS_PER_AXIS = 2 ** 40;
/** 等間隔の点群で、Float32の丸め差だけを外れ値とみなさないための相対余裕。 */
const THRESHOLD_MARGIN = 1 + 1e-6;
const LEAF_SIZE = 8;

export interface PointFilterOptions {
  /** 外れ値判定に使う近傍点数(1〜POINT_FILTER_MAX_NEIGHBORS)。0は外れ値除去なし。 */
  neighbors: number;
  /** 近傍平均距離が「全体平均+この倍率×標準偏差」を超える点を除く。 */
  sigma: number;
  /** 保存座標の単位での間引きセル幅。0は間引きなし。 */
  cellSize: number;
}

export interface PointFilterStats {
  inputPoints: number;
  outputPoints: number;
  removedOutliers: number;
  thinnedPoints: number;
}

export const POINT_FILTER_ERRORS = {
  options: '点群フィルタの設定値が不正です',
  limit: '点群フィルタの上限(100万点)を超えています',
  neighbors: '近傍点数は点群の点数より小さくしてください',
  cell: 'セル幅が点群の大きさに対して小さすぎます',
  timeout: '点群フィルタが時間切れになりました',
  result: '点群フィルタの結果が不正です',
  worker: '点群フィルタワーカーが停止しました',
  source: 'フィルタ元の点群が見つからないか、単位が変更されています',
} as const;

export function isValidPointFilterOptions({ neighbors, sigma, cellSize }: PointFilterOptions): boolean {
  return Number.isInteger(neighbors) && neighbors >= 0 && neighbors <= POINT_FILTER_MAX_NEIGHBORS &&
    Number.isFinite(sigma) && sigma >= 0 && Number.isFinite(cellSize) && cellSize >= 0 &&
    (neighbors > 0 || cellSize > 0);
}

/**
 * 外れ値除去→ボクセル間引きの順に行う(先に間引くと密度差が失われ、外れ値を判定しにくい)。
 * 入力は変更しない。残す点は元の点そのもので、座標の移動や並べ替えはしない。
 * 近傍平均距離の最小値は平均を超えないため、結果が空になることはない。
 */
export function filterPoints(
  positions: Float32Array, options: PointFilterOptions,
): { positions: Float32Array; stats: PointFilterStats } {
  if (!isValidPointFilterOptions(options)) throw new Error(POINT_FILTER_ERRORS.options);
  if (positions.length / 3 > POINT_FILTER_MAX_POINTS) throw new Error(POINT_FILTER_ERRORS.limit);
  validatePositions(positions);
  const inputPoints = positions.length / 3;
  if (options.neighbors >= inputPoints) throw new Error(POINT_FILTER_ERRORS.neighbors);

  const inliers = options.neighbors > 0
    ? removeOutliers(positions, options.neighbors, options.sigma)
    : positions;
  const thinned = options.cellSize > 0 ? thinByVoxel(inliers, options.cellSize) : inliers;
  return {
    positions: thinned === positions ? positions.slice() : thinned,
    stats: {
      inputPoints,
      outputPoints: thinned.length / 3,
      removedOutliers: inputPoints - inliers.length / 3,
      thinnedPoints: (inliers.length - thinned.length) / 3,
    },
  };
}

function removeOutliers(positions: Float32Array, neighbors: number, sigma: number): Float32Array {
  const distances = meanNeighborDistances(positions, neighbors);
  let mean = 0;
  for (const distance of distances) mean += distance / distances.length;
  let variance = 0;
  for (const distance of distances) variance += (distance - mean) ** 2 / distances.length;
  const threshold = (mean + sigma * Math.sqrt(variance)) * THRESHOLD_MARGIN;
  return keepPoints(positions, (point) => distances[point] <= threshold);
}

/** セルごとに、入力順で最初の点を残す。 */
function thinByVoxel(positions: Float32Array, cellSize: number): Float32Array {
  const min = [Infinity, Infinity, Infinity];
  let extent = 0;
  for (let i = 0; i < positions.length; i++) min[i % 3] = Math.min(min[i % 3], positions[i]);
  for (let i = 0; i < positions.length; i++) extent = Math.max(extent, positions[i] - min[i % 3]);
  if (extent / cellSize > MAX_CELLS_PER_AXIS) throw new Error(POINT_FILTER_ERRORS.cell);
  const occupied = new Set<string>();
  return keepPoints(positions, (point) => {
    const [x, y, z] = [0, 1, 2].map((axis) => Math.floor((positions[point * 3 + axis] - min[axis]) / cellSize));
    const before = occupied.size;
    return occupied.add(`${x},${y},${z}`).size > before;
  });
}

function keepPoints(positions: Float32Array, keep: (point: number) => boolean): Float32Array {
  const result = new Float32Array(positions.length);
  let size = 0;
  for (let point = 0; point * 3 < positions.length; point++) {
    if (!keep(point)) continue;
    result[size++] = positions[point * 3];
    result[size++] = positions[point * 3 + 1];
    result[size++] = positions[point * 3 + 2];
  }
  return result.slice(0, size);
}

/**
 * 自分自身を除くk近傍への平均距離。等間隔の格子は、遠方の外れ値や密度差があると
 * 1セルへ点が集中してO(n²)に近づくため、点数の中央で分割するk-d木を使う。
 */
function meanNeighborDistances(positions: Float32Array, k: number): Float64Array {
  const count = positions.length / 3;
  const order = Uint32Array.from({ length: count }, (_, i) => i);
  const axes = new Uint8Array(count); // 分割点の位置(mid)ごとの分割軸
  const build: Array<[number, number]> = [[0, count]];
  while (build.length > 0) {
    const [low, high] = build.pop()!;
    if (high - low <= LEAF_SIZE) continue;
    const mid = (low + high) >> 1;
    const axis = widestAxis(positions, order, low, high);
    axes[mid] = axis;
    selectMedian(positions, order, low, high - 1, mid, axis);
    build.push([low, mid], [mid + 1, high]);
  }

  const best = new Float64Array(k); // 距離の2乗の昇順
  let [px, py, pz, self] = [0, 0, 0, 0];
  const visit = (point: number) => {
    if (point === self) return;
    const i = point * 3;
    const distance = (positions[i] - px) ** 2 + (positions[i + 1] - py) ** 2 + (positions[i + 2] - pz) ** 2;
    if (distance >= best[k - 1]) return;
    let slot = k - 1;
    while (slot > 0 && best[slot - 1] > distance) {
      best[slot] = best[slot - 1];
      slot--;
    }
    best[slot] = distance;
  };
  const search = (low: number, high: number) => {
    if (high - low <= LEAF_SIZE) {
      for (let i = low; i < high; i++) visit(order[i]);
      return;
    }
    const mid = (low + high) >> 1;
    const axis = axes[mid];
    const offset = (axis === 0 ? px : axis === 1 ? py : pz) - positions[order[mid] * 3 + axis];
    if (offset < 0) search(low, mid);
    else search(mid + 1, high);
    visit(order[mid]);
    if (offset * offset >= best[k - 1]) return;
    if (offset < 0) search(mid + 1, high);
    else search(low, mid);
  };
  const result = new Float64Array(count);
  for (self = 0; self < count; self++) {
    px = positions[self * 3];
    py = positions[self * 3 + 1];
    pz = positions[self * 3 + 2];
    best.fill(Infinity);
    search(0, count);
    let sum = 0;
    for (const distance of best) sum += Math.sqrt(distance);
    result[self] = sum / k;
  }
  return result;
}

function widestAxis(positions: Float32Array, order: Uint32Array, low: number, high: number): number {
  let widest = 0;
  let widestExtent = -1;
  for (let axis = 0; axis < 3; axis++) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = low; i < high; i++) {
      const value = positions[order[i] * 3 + axis];
      if (value < min) min = value;
      if (value > max) max = value;
    }
    if (max - min > widestExtent) {
      widest = axis;
      widestExtent = max - min;
    }
  }
  return widest;
}

/** 位置targetに中央値が来るよう、その前後を以下・以上へ分ける(quickselect)。 */
function selectMedian(
  positions: Float32Array, order: Uint32Array, low: number, high: number, target: number, axis: number,
): void {
  const value = (i: number) => positions[order[i] * 3 + axis];
  while (low < high) {
    // 整列済み・同値の多い入力でも偏らないよう、3点の中央を基準にする。
    const [a, b, c] = [value(low), value((low + high) >> 1), value(high)];
    const pivot = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
    let i = low;
    let j = high;
    while (i <= j) {
      while (value(i) < pivot) i++;
      while (value(j) > pivot) j--;
      if (i <= j) {
        const swap = order[i];
        order[i++] = order[j];
        order[j--] = swap;
      }
    }
    if (target <= j) high = j;
    else if (target >= i) low = i;
    else return;
  }
}
