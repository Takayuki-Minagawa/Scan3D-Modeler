/** 1つの穴の三角形化は辺数の3乗に比例するため、設定値もこれ以下に限る。 */
export const HOLE_MAX_EDGES = 200;

/** 新しい面が隣の面へほぼ180°折り返す(既存の面に重なる)とみなす 1-cosθ の下限。約177.4°。 */
const FOLD_LIMIT = 1.999;
/** 折れ角の比較で丸め誤差による優劣を付けないための刻み。 */
const FOLD_STEP = 1e-6;
/** 高さ/最長辺がこれ以下の三角形は、校正倍率の適用後に面積0となり得るため作らない。 */
const MIN_HEIGHT_RATIO = 1e-6;
/** 座標の絶対値に対する Float32 の丸め幅(数ulp)。 */
const COORDINATE_ROUNDING = 2 ** -21;

/** 境界辺が頂点を介してつながった1まとまりを、1件のループとして数える。 */
export interface HoleFillStats {
  filledHoles: number;
  filledTriangles: number;
  unfilledLoops: number;
  /** 以下は埋めなかった理由。複数該当する場合は、この並びで先のものだけに数える。 */
  unfilledNonManifold: number;
  unfilledBranched: number;
  unfilledInconsistentWinding: number;
  unfilledTooLarge: number;
  unfilledNoTriangulation: number;
}

export function emptyHoleFillStats(): HoleFillStats {
  return {
    filledHoles: 0, filledTriangles: 0, unfilledLoops: 0, unfilledNonManifold: 0, unfilledBranched: 0,
    unfilledInconsistentWinding: 0, unfilledTooLarge: 0, unfilledNoTriangulation: 0,
  };
}

/** 同じ辺の半辺(面番号*3+角番号)を連続させた並びと、各辺の開始位置。 */
export interface EdgeGroups { halfEdges: Uint32Array; starts: Uint32Array }

export function nextCorner(halfEdge: number): number {
  return halfEdge % 3 === 2 ? halfEdge - 2 : halfEdge + 1;
}

/**
 * 単純な境界ループを、頂点を追加せずに三角形化する。入力は変更しない。
 * 追加面は元の面の後ろへ並べ、周囲の面と向きが整合する(境界の半辺を逆向きにたどる)。
 * 自己交差は検査しない。
 */
export function fillHoles(
  positions: Float32Array, faces: Uint32Array, edges: EdgeGroups, maxEdges: number,
  limit?: { maxTriangles: number; message: string },
): { faces: Uint32Array; stats: HoleFillStats } {
  const stats = emptyHoleFillStats();
  const { halfEdges, starts } = edges;
  const vertexCount = positions.length / 3;

  // 境界辺でつながる頂点を1まとまりにする。
  const parent = new Int32Array(vertexCount).fill(-1);
  const find = (vertex: number): number => {
    while (parent[vertex] !== vertex) {
      parent[vertex] = parent[parent[vertex]];
      vertex = parent[vertex];
    }
    return vertex;
  };
  const degree = new Uint32Array(vertexCount);
  const nonManifold = new Uint8Array(vertexCount);
  // 埋める面は、境界の半辺 a→b を b→a とたどる。
  const next = new Int32Array(vertexCount).fill(-1);
  const boundaryAt = new Int32Array(vertexCount).fill(-1);
  const inconsistent = new Uint8Array(vertexCount);
  for (let e = 0; e + 1 < starts.length; e++) {
    const h = halfEdges[starts[e]];
    const a = faces[h];
    const b = faces[nextCorner(h)];
    const incidence = starts[e + 1] - starts[e];
    if (incidence > 2) nonManifold[a] = nonManifold[b] = 1;
    if (incidence !== 1) continue;
    for (const vertex of [a, b]) {
      if (parent[vertex] < 0) parent[vertex] = vertex;
      degree[vertex]++;
    }
    const [ra, rb] = [find(a), find(b)];
    parent[Math.max(ra, rb)] = Math.min(ra, rb);
    if (next[b] >= 0) inconsistent[b] = 1;
    next[b] = a;
    boundaryAt[b] = h;
  }

  // 根は成分内の最小の頂点番号なので、昇順に見れば結果は決定的になる。
  interface Loop { size: number; nonManifold: boolean; branched: boolean; inconsistent: boolean }
  const loops = new Map<number, Loop>();
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    if (parent[vertex] < 0) continue;
    const root = find(vertex);
    let loop = loops.get(root);
    if (!loop) {
      loop = { size: 0, nonManifold: false, branched: false, inconsistent: false };
      loops.set(root, loop);
    }
    loop.size++;
    if (nonManifold[vertex]) loop.nonManifold = true;
    if (degree[vertex] !== 2) loop.branched = true;
    if (inconsistent[vertex]) loop.inconsistent = true;
  }

  const candidates = new Map<number, Set<number>>();
  for (const [root, loop] of loops) {
    if (loop.nonManifold) stats.unfilledNonManifold++;
    else if (loop.branched) stats.unfilledBranched++;
    else if (loop.inconsistent) stats.unfilledInconsistentWinding++;
    else if (loop.size > maxEdges) stats.unfilledTooLarge++;
    else candidates.set(root, new Set());
  }
  // 既存の辺を対角線に使うと、3面以上が接する辺や重複面ができる。
  const edgeKey = (a: number, b: number) => Math.min(a, b) * vertexCount + Math.max(a, b);
  for (let e = 0; e + 1 < starts.length; e++) {
    if (starts[e + 1] - starts[e] === 1) continue;
    const h = halfEdges[starts[e]];
    const a = faces[h];
    const b = faces[nextCorner(h)];
    if (parent[a] < 0 || parent[b] < 0) continue;
    const root = find(a);
    if (root === find(b)) candidates.get(root)?.add(edgeKey(a, b));
  }

  // n辺のループは n-2 面で埋まる。重い三角形化の前に、上限を超えることが確実な場合だけ止める
  // (三角形化できない穴も数えるため、やや厳しめの判定になる)。
  if (limit) {
    let total = faces.length / 3;
    for (const root of candidates.keys()) total += loops.get(root)!.size - 2;
    if (total > limit.maxTriangles) throw new Error(limit.message);
  }

  const added: number[] = [];
  for (const [root, existing] of candidates) {
    const loop: number[] = [];
    const normals: number[][] = [];
    let vertex = root;
    do {
      loop.push(vertex);
      // vertex→next に接する既存の面の法線。
      const face = boundaryAt[vertex] - (boundaryAt[vertex] % 3);
      normals.push(triangleShape(positions, faces[face], faces[face + 1], faces[face + 2]).normal);
      vertex = next[vertex];
    } while (vertex !== root);
    const triangles = triangulateLoop(positions, loop, normals, (a, b) => existing.has(edgeKey(a, b)));
    if (!triangles) {
      stats.unfilledNoTriangulation++;
      continue;
    }
    stats.filledHoles++;
    for (const index of triangles) added.push(index);
  }
  stats.filledTriangles = added.length / 3;
  stats.unfilledLoops = loops.size - stats.filledHoles;
  const result = new Uint32Array(faces.length + added.length);
  result.set(faces);
  result.set(added, faces.length);
  return { faces: result, stats };
}

/**
 * 部分多角形ごとの動的計画法。周囲の面を含む折れ角の最大値を最小にし、
 * 同程度なら対角線の2乗和が小さい(細長い面になりにくい)分割を選ぶ。
 */
function triangulateLoop(
  positions: Float32Array, loop: number[], outerNormals: number[][], isExistingEdge: (a: number, b: number) => boolean,
): number[] | null {
  const n = loop.length;
  const at = (i: number, k: number) => i * n + k;
  const fold = new Float64Array(n * n).fill(Infinity);
  const cost = new Float64Array(n * n).fill(Infinity);
  const choice = new Int32Array(n * n).fill(-1);
  const normals: Array<number[] | undefined> = new Array(n * n);
  for (let i = 0; i + 1 < n; i++) {
    fold[at(i, i + 1)] = 0;
    cost[at(i, i + 1)] = 0;
    normals[at(i, i + 1)] = outerNormals[i];
  }
  for (let span = 2; span < n; span++) {
    for (let i = 0; i + span < n; i++) {
      const k = i + span;
      const closing = span === n - 1;
      if (!closing && isExistingEdge(loop[i], loop[k])) continue;
      const cell = at(i, k);
      const diagonal = closing ? 0 : squaredDistance(positions, loop[i], loop[k]);
      for (let m = i + 1; m < k; m++) {
        const left = at(i, m);
        const right = at(m, k);
        const total = cost[left] + cost[right] + diagonal;
        if (total === Infinity) continue;
        const { normal, usable } = triangleShape(positions, loop[i], loop[m], loop[k]);
        if (!usable) continue;
        let worst = Math.max(fold[left], fold[right], foldBetween(normal, normals[left]!), foldBetween(normal, normals[right]!));
        if (closing) worst = Math.max(worst, foldBetween(normal, outerNormals[n - 1]));
        if (worst < fold[cell] || (worst === fold[cell] && total < cost[cell])) {
          fold[cell] = worst;
          cost[cell] = total;
          choice[cell] = m;
          normals[cell] = normal;
        }
      }
    }
  }
  const root = at(0, n - 1);
  if (choice[root] < 0 || fold[root] > FOLD_LIMIT) return null;
  const triangles: number[] = [];
  const pending: Array<[number, number]> = [[0, n - 1]];
  while (pending.length > 0) {
    const [i, k] = pending.pop()!;
    if (k - i < 2) continue;
    const m = choice[at(i, k)];
    triangles.push(loop[i], loop[m], loop[k]);
    pending.push([m, k], [i, m]);
  }
  return triangles;
}

/** 1-cosθ(同一平面で0、完全な折り返しで2)。 */
function foldBetween(a: number[], b: number[]): number {
  const cosine = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return Math.round((1 - cosine) / FOLD_STEP) * FOLD_STEP;
}

function squaredDistance(positions: Float32Array, a: number, b: number): number {
  let sum = 0;
  for (let axis = 0; axis < 3; axis++) sum += (positions[a * 3 + axis] - positions[b * 3 + axis]) ** 2;
  return sum;
}

function triangleShape(positions: Float32Array, va: number, vb: number, vc: number): { normal: number[]; usable: boolean } {
  const [a, b, c] = [va * 3, vb * 3, vc * 3];
  const ux = positions[b] - positions[a];
  const uy = positions[b + 1] - positions[a + 1];
  const uz = positions[b + 2] - positions[a + 2];
  const vx = positions[c] - positions[a];
  const vy = positions[c + 1] - positions[a + 1];
  const vz = positions[c + 2] - positions[a + 2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  const longest = Math.sqrt(Math.max(
    squaredDistance(positions, va, vb), squaredDistance(positions, vb, vc), squaredDistance(positions, vc, va),
  ));
  let magnitude = 0;
  for (const start of [a, b, c]) {
    for (let axis = 0; axis < 3; axis++) magnitude = Math.max(magnitude, Math.abs(positions[start + axis]));
  }
  const minHeight = Math.max(longest * MIN_HEIGHT_RATIO, magnitude * COORDINATE_ROUNDING);
  return {
    normal: length > 0 ? [nx / length, ny / length, nz / length] : [0, 0, 0],
    usable: length > longest * minHeight,
  };
}
