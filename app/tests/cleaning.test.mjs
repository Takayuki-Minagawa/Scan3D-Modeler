import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMesh, CLEANING_MAX_TRIANGLES, CLEANING_MAX_VERTICES } from '../.test-build/cleaning.mjs';
import { cleanGeometryBlob } from '../.test-build/cleaningClient.mjs';
import { buildCleanedRecords } from '../.test-build/cleanedStage.mjs';
import { coordinateStageId, scaleSourceForEntry } from '../.test-build/coordinateFrame.mjs';
import { analyzeGeometry } from '../.test-build/diagnostics.mjs';

const OPTIONS = { weldTolerance: 0, minComponentPercent: 0, minComponentTriangles: 0, orient: false, maxHoleEdges: 0 };
const clean = (positions, indices, options = {}) => cleanMesh(
  Float32Array.from(positions), Uint32Array.from(indices), { ...OPTIONS, ...options },
);

/** 外向きの立方体。originからsizeの大きさ。 */
function cube(origin = [0, 0, 0], size = 1) {
  const positions = [];
  for (let i = 0; i < 8; i++) {
    positions.push(...[i & 1, (i >> 1) & 1, (i >> 2) & 1].map((bit, axis) => origin[axis] + bit * size));
  }
  return {
    positions,
    indices: [
      0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
      2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
    ],
  };
}

function soup({ positions, indices }) {
  return {
    positions: indices.flatMap((vertex) => positions.slice(vertex * 3, vertex * 3 + 3)),
    indices: indices.map((_, index) => index),
  };
}

function merge(...meshes) {
  const positions = [];
  const indices = [];
  for (const mesh of meshes) {
    const offset = positions.length / 3;
    positions.push(...mesh.positions);
    indices.push(...mesh.indices.map((vertex) => vertex + offset));
  }
  return { positions, indices };
}

function flipFaces(mesh, faces) {
  const indices = [...mesh.indices];
  for (const face of faces) {
    [indices[face * 3 + 1], indices[face * 3 + 2]] = [indices[face * 3 + 2], indices[face * 3 + 1]];
  }
  return { ...mesh, indices };
}

function volume(positions, indices) {
  let total = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => positions.slice(indices[i + k] * 3, indices[i + k] * 3 + 3));
    total += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]));
  }
  return total / 6;
}

function agreesWithDiagnostics(result) {
  const { topology, degenerateTriangles } = analyzeGeometry(result.positions, result.indices);
  assert.equal(degenerateTriangles, 0);
  assert.equal(topology.duplicateTriangles, 0);
  assert.equal(topology.weldedVertexCount, 0);
  assert.equal(topology.boundaryEdges, result.stats.boundaryEdges);
  assert.equal(topology.nonManifoldEdges, result.stats.nonManifoldEdges);
  assert.equal(topology.inconsistentWindingEdges, result.stats.inconsistentWindingEdges);
}

test('36 independent cube corners weld to 8 without moving, mutating input or losing faces', () => {
  const { positions, indices } = soup(cube());
  const inputPositions = Float32Array.from(positions);
  const inputIndices = Uint32Array.from(indices);
  const options = { ...OPTIONS, weldTolerance: 0.01, minComponentPercent: 10, orient: true };
  for (const result of [
    cleanMesh(inputPositions, inputIndices, { ...OPTIONS, orient: true }),
    cleanMesh(inputPositions, inputIndices, options),
  ]) {
    assert.equal(result.stats.inputVertices, 36);
    assert.equal(result.stats.outputVertices, 8);
    assert.equal(result.stats.weldedVertices, 28);
    assert.equal(result.stats.outputTriangles, 12);
    assert.equal(result.stats.boundaryEdges, 0);
    assert.equal(result.stats.nonManifoldEdges, 0);
    assert.equal(result.stats.flippedTriangles, 0);
    assert.equal(volume(result.positions, result.indices), 1);
    agreesWithDiagnostics(result);
  }
  assert.deepEqual([...inputPositions], positions);
  assert.deepEqual([...inputIndices], indices);
  assert.deepEqual(cleanMesh(inputPositions, inputIndices, options), cleanMesh(inputPositions, inputIndices, options));
});

test('nearby vertices weld across every cell boundary, up to and including the tolerance', () => {
  // 2^-3 は Float32 で正確に表せるため、境界値の判定に丸めが混ざらない。
  const tolerance = 0.125;
  // 3軸それぞれ(符号の正負とも)で、セル境界をまたぐ近接頂点を取りこぼさないこと。
  for (const axis of [0, 1, 2]) {
    for (const sign of [1, -1]) {
      for (let step = 0; step < 64; step++) {
        const x = step / 32;
        const at = (value) => [0, 1, 2].map((k) => (k === axis ? sign * value : 0));
        const mesh = [
          ...at(0), ...at(10), ...[0, 1, 2].map((k) => (k === (axis + 1) % 3 ? 10 : 0)),
          ...at(x + 20), ...at(x + 20 + tolerance),
          ...[0, 1, 2].map((k) => (k === axis ? sign * 20 : k === (axis + 1) % 3 ? 10 : 5)),
        ];
        const indices = [0, 1, 2, 3, 1, 5, 4, 2, 5];
        const result = clean(mesh, indices, { weldTolerance: tolerance });
        assert.equal(result.stats.weldedVertices, 1, `axis ${axis} sign ${sign} step ${step}`);
        assert.ok([...result.positions].includes(sign * (x + 20)), 'the earliest vertex represents the pair');
        assert.equal(clean(mesh, indices, { weldTolerance: tolerance * 0.99 }).stats.weldedVertices, 0);
      }
    }
  }
});

test('welding does not chain beyond the tolerance and treats signed zero as equal', () => {
  const chain = clean([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 9, 0, 0, 0, 9], [0, 3, 4, 1, 3, 4, 2, 3, 4], { weldTolerance: 1 });
  assert.equal(chain.stats.weldedVertices, 1);
  assert.equal(chain.stats.duplicateTriangles, 1);
  assert.equal(clean([0, 0, 0, 1, 0, 0, 0, 1, 0, -0, 0, 0, 0, 0, 1], [0, 1, 2, 3, 1, 4]).stats.weldedVertices, 1);
});

test('degenerate and duplicate faces and unused vertices are removed', () => {
  const positions = [9, 9, 9, 0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 0, 0, 0];
  const result = clean(positions, [
    1, 2, 3, // 残る
    3, 1, 2, 2, 1, 3, // 回転・逆向きの重複
    1, 2, 2, 1, 2, 4, 1, 5, 3, // 索引の重なり・一直線・溶接後の重なり
  ]);
  assert.equal(result.stats.duplicateTriangles, 2);
  assert.equal(result.stats.degenerateTriangles, 3);
  assert.equal(result.stats.outputTriangles, 1);
  assert.equal(result.stats.outputVertices, 3);
  assert.equal(result.stats.unusedVertices, 2);
  assert.deepEqual([...result.positions], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual([...result.indices], [0, 1, 2]);
});

test('floating components are removed strictly below either threshold', () => {
  const triangle = { positions: [5, 5, 5, 6, 5, 5, 5, 6, 5], indices: [0, 1, 2] };
  const mesh = merge(triangle, cube(), cube([9, 0, 0]));
  const run = (options) => clean(mesh.positions, mesh.indices, options).stats;
  assert.equal(run({}).remainingComponents, 3);
  for (const options of [{ minComponentPercent: 10 }, { minComponentTriangles: 2 }, { minComponentTriangles: 12 }]) {
    const stats = run(options);
    assert.equal(stats.removedComponents, 1);
    assert.equal(stats.removedComponentTriangles, 1);
    assert.equal(stats.outputTriangles, 24);
    assert.equal(stats.boundaryEdges, 0);
  }
  assert.equal(run({ minComponentTriangles: 1 }).removedComponents, 0);
  assert.equal(run({ minComponentPercent: 100 }).removedComponents, 1);
});

test('mixed and inverted closed surfaces become consistently outward', () => {
  for (const faces of [[1, 5, 8], [0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]]) {
    const mesh = flipFaces(cube([100, 100, 100]), faces);
    const result = clean(mesh.positions, mesh.indices, { orient: true });
    assert.equal(result.stats.flippedTriangles, faces.length);
    assert.equal(result.stats.inconsistentWindingEdges, 0);
    assert.ok(Math.abs(volume(result.positions, result.indices) - 1) < 1e-6);
    agreesWithDiagnostics(result);
  }
  const untouched = flipFaces(cube(), [1, 5]);
  const off = clean(untouched.positions, untouched.indices);
  assert.equal(off.stats.flippedTriangles, 0);
  assert.ok(off.stats.inconsistentWindingEdges > 0);
  assert.deepEqual([...off.indices], untouched.indices);
});

test('closed shells sharing only a vertex or an edge are oriented independently', () => {
  for (const [origin, nonManifoldEdges] of [[[1, 1, 1], 0], [[1, 1, 0], 1]]) {
    const inverted = flipFaces(cube(origin), Array.from({ length: 12 }, (_, i) => i));
    const mesh = merge(cube(), inverted);
    const result = clean(mesh.positions, mesh.indices, { orient: true });
    assert.equal(result.stats.remainingComponents, 1);
    assert.equal(result.stats.nonManifoldEdges, nonManifoldEdges);
    assert.equal(result.stats.flippedTriangles, 12);
    assert.equal(volume(result.positions, result.indices), 2);
    agreesWithDiagnostics(result);
  }
});

test('open patches keep the majority orientation', () => {
  const lid = cube();
  const open = flipFaces({ ...lid, indices: lid.indices.slice(6) }, [0]);
  const result = clean(open.positions, open.indices, { orient: true });
  assert.equal(result.stats.flippedTriangles, 1);
  assert.equal(result.stats.boundaryEdges, 4);
  assert.equal(result.stats.inconsistentWindingEdges, 0);
});

test('a Möbius strip reports edges whose winding cannot be unified', () => {
  const count = 8;
  const positions = [];
  for (let i = 0; i < count; i++) {
    const angle = (2 * Math.PI * i) / count;
    for (const side of [-0.3, 0.3]) {
      const radius = 1 + side * Math.cos(angle / 2);
      positions.push(radius * Math.cos(angle), radius * Math.sin(angle), side * Math.sin(angle / 2));
    }
  }
  const indices = [];
  for (let i = 0; i < count; i++) {
    const [a, b] = [i * 2, i * 2 + 1];
    const [c, d] = i === count - 1 ? [1, 0] : [a + 2, b + 2];
    indices.push(a, c, b, b, c, d);
  }
  const result = clean(positions, indices, { orient: true });
  assert.ok(result.stats.inconsistentWindingEdges >= 1);
  assert.equal(result.stats.nonManifoldEdges, 0);
  assert.equal(result.stats.boundaryEdges, count * 2);
  agreesWithDiagnostics(result);
});

test('non-manifold edges are counted and never propagate orientation', () => {
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0];
  const indices = [0, 1, 2, 0, 1, 3, 1, 0, 4];
  const result = clean(positions, indices, { orient: true });
  assert.equal(result.stats.nonManifoldEdges, 1);
  assert.equal(result.stats.boundaryEdges, 6);
  assert.equal(result.stats.flippedTriangles, 0);
  assert.deepEqual([...result.indices], indices);
  agreesWithDiagnostics(result);
});

test('empty results, invalid settings and oversized input fail explicitly', () => {
  const { positions, indices } = cube();
  assert.throws(() => clean(positions, indices, { weldTolerance: 10 }), /三角形が残りません/);
  assert.throws(() => clean(positions, indices, { minComponentTriangles: 13 }), /三角形が残りません/);
  assert.throws(() => clean([0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2]), /三角形が残りません/);
  for (const options of [
    { weldTolerance: -1 }, { weldTolerance: NaN }, { weldTolerance: Infinity },
    { minComponentPercent: 101 }, { minComponentTriangles: 1.5 },
    { maxHoleEdges: 2 }, { maxHoleEdges: 3.5 }, { maxHoleEdges: 201 }, { maxHoleEdges: -1 }, { maxHoleEdges: undefined },
  ]) assert.throws(() => clean(positions, indices, options), /設定値が不正/);
  assert.throws(() => clean(positions, indices, { weldTolerance: 1e-300 }), /小さすぎます/);
  assert.throws(() => cleanMesh(new Float32Array(9), new Uint32Array((CLEANING_MAX_TRIANGLES + 1) * 3), OPTIONS), /上限/);
  assert.throws(() => cleanMesh(new Float32Array((CLEANING_MAX_VERTICES + 1) * 3), new Uint32Array(3), OPTIONS), /上限/);
});

test('an unwelded mesh at the triangle limit is accepted', () => {
  const side = Math.sqrt(CLEANING_MAX_TRIANGLES / 2) | 0;
  const positions = new Float32Array(side * side * 18);
  let offset = 0;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]]) {
        positions[offset++] = x + dx;
        positions[offset++] = y + dy;
        offset++;
      }
    }
  }
  const indices = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  for (const weldTolerance of [0, 0.01]) {
    const { stats } = cleanMesh(positions, indices, { ...OPTIONS, weldTolerance, orient: true });
    assert.equal(stats.outputVertices, (side + 1) ** 2);
    assert.equal(stats.boundaryEdges, side * 4);
    assert.equal(stats.remainingComponents, 1);
  }
});

/** 多角形の側壁(外周と底は開いた帯)。上端を閉じる面が無い筒。 */
function tube(outline, height = 1, top = () => height) {
  const n = outline.length;
  const positions = [
    ...outline.flatMap(([x, y]) => [x, y, 0]), ...outline.flatMap(([x, y], i) => [x, y, top(i)]),
  ];
  const indices = outline.flatMap((_, i) => {
    const j = (i + 1) % n;
    return [i, j, n + j, i, n + j, n + i];
  });
  return { positions, indices };
}

function assertClosedFill(result, holes, faces) {
  assert.equal(result.stats.filledHoles, holes);
  assert.equal(result.stats.filledTriangles, faces);
  assert.equal(result.stats.unfilledLoops, 0);
  assert.equal(result.stats.boundaryEdges, 0);
  assert.equal(result.stats.nonManifoldEdges, 0);
  assert.equal(result.stats.inconsistentWindingEdges, 0);
  agreesWithDiagnostics(result);
}

test('a cube missing one face closes outward without moving or adding vertices', () => {
  const full = cube([100, 100, 100]);
  for (let side = 0; side < 6; side++) {
    const mesh = { ...full, indices: full.indices.filter((_, i) => Math.floor(i / 6) !== side) };
    const untouched = clean(mesh.positions, mesh.indices);
    assert.equal(untouched.stats.boundaryEdges, 4);
    assert.equal(untouched.stats.filledHoles, 0);
    for (const orient of [false, true]) {
      const inputPositions = Float32Array.from(mesh.positions);
      const inputIndices = Uint32Array.from(mesh.indices);
      const options = { ...OPTIONS, maxHoleEdges: 4, orient };
      const result = cleanMesh(inputPositions, inputIndices, options);
      assertClosedFill(result, 1, 2);
      assert.equal(result.stats.outputVertices, 8);
      assert.equal(result.stats.flippedTriangles, 0);
      assert.ok(Math.abs(volume(result.positions, result.indices) - 1) < 1e-6);
      assert.deepEqual([...result.indices].slice(0, 30), [...untouched.indices]);
      assert.deepEqual([...inputPositions], mesh.positions);
      assert.deepEqual([...inputIndices], mesh.indices);
      assert.deepEqual(cleanMesh(inputPositions, inputIndices, options), result);
    }
  }
  // 閉じて初めて内向きと分かる殻も、向き統一ONなら外向きになる。
  const inverted = flipFaces({ ...full, indices: full.indices.slice(6) }, Array.from({ length: 10 }, (_, i) => i));
  const result = clean(inverted.positions, inverted.indices, { maxHoleEdges: 4, orient: true });
  assertClosedFill(result, 1, 2);
  assert.equal(result.stats.flippedTriangles, 10);
  assert.ok(volume(result.positions, result.indices) > 0);
});

test('hexagonal and concave holes are filled exactly inside their outline', () => {
  const hexagon = Array.from({ length: 6 }, (_, i) => [Math.cos(i * Math.PI / 3), Math.sin(i * Math.PI / 3)]);
  const outlines = [
    [hexagon, 1.5 * Math.sqrt(3)],
    [[[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]], 5], // L字
    [[[0, 0], [5, 0], [5, 3], [4, 3], [4, 1], [1, 1], [1, 3], [0, 3]], 9], // コの字
    [[[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [1, 2], [0, 2]], 6], // 一直線に並ぶ頂点を含む
  ];
  for (const [outline, area] of outlines) {
    const mesh = tube(outline);
    const result = clean(mesh.positions, mesh.indices, { maxHoleEdges: outline.length });
    assertClosedFill(result, 2, 2 * (outline.length - 2));
    assert.ok(Math.abs(volume(result.positions, result.indices) - area) < 1e-5);
    // 蓋がはみ出したり折り重なったりすれば、面積の合計が増える。
    const perimeter = outline.reduce((sum, [x, y], i) => {
      const [u, v] = outline[(i + 1) % outline.length];
      return sum + Math.hypot(u - x, v - y);
    }, 0);
    const { surfaceArea } = analyzeGeometry(result.positions, result.indices);
    assert.ok(Math.abs(surfaceArea - (perimeter + 2 * area)) < 1e-5);
  }
});

test('a concave hole inside a flat sheet is filled in the sheet plane', () => {
  // 5x5格子から、L字に並ぶ5セルを除く。
  const missing = new Set(['1,1', '2,1', '3,1', '1,2', '1,3']);
  const positions = [];
  const indices = [];
  for (let y = 0; y <= 5; y++) for (let x = 0; x <= 5; x++) positions.push(x, y, 0);
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      if (missing.has(`${x},${y}`)) continue;
      const a = y * 6 + x;
      indices.push(a, a + 1, a + 7, a, a + 7, a + 6);
    }
  }
  const result = clean(positions, indices, { maxHoleEdges: 12 });
  assert.equal(result.stats.filledHoles, 1);
  assert.equal(result.stats.filledTriangles, 10);
  assert.equal(result.stats.unfilledTooLarge, 1); // 外周20辺
  assert.equal(result.stats.boundaryEdges, 20);
  assert.equal(analyzeGeometry(result.positions, result.indices).surfaceArea, 25);
  agreesWithDiagnostics(result);
  // 上限以下でも、平らな板の外周は既存の面へ折り重なるため埋めない。
  const rim = clean(positions, indices, { maxHoleEdges: 20 });
  assert.equal(rim.stats.filledHoles, 1);
  assert.equal(rim.stats.unfilledNoTriangulation, 1);
  assert.equal(clean([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], { maxHoleEdges: 3 }).stats.unfilledNoTriangulation, 1);
});

test('a non-planar loop closes consistently', () => {
  const outline = Array.from({ length: 12 }, (_, i) => [2 * Math.cos(i * Math.PI / 6), 2 * Math.sin(i * Math.PI / 6)]);
  const mesh = tube(outline, 2, (i) => 2 + 0.5 * Math.sin(i * Math.PI / 3));
  const result = clean(mesh.positions, mesh.indices, { maxHoleEdges: 12, orient: true });
  assertClosedFill(result, 2, 20);
  assert.ok(volume(result.positions, result.indices) > 20);
});

test('loops over the limit are reported and separate holes are handled independently', () => {
  const square = tube([[0, 0], [1, 0], [1, 1], [0, 1]]);
  const hexagon = tube(Array.from({ length: 6 }, (_, i) => [9 + Math.cos(i * Math.PI / 3), Math.sin(i * Math.PI / 3)]));
  const mesh = merge(square, hexagon);
  const { stats } = clean(mesh.positions, mesh.indices, { maxHoleEdges: 5 });
  assert.equal(stats.filledHoles, 2);
  assert.equal(stats.filledTriangles, 4);
  assert.equal(stats.unfilledLoops, 2);
  assert.equal(stats.unfilledTooLarge, 2);
  assert.equal(stats.boundaryEdges, 12);
  const none = clean(mesh.positions, mesh.indices, { maxHoleEdges: 3 });
  assert.equal(none.stats.unfilledTooLarge, 4);
  assert.deepEqual([...none.indices], mesh.indices);
});

test('branched, non-manifold and inconsistently wound boundaries are left untouched', () => {
  const full = cube();
  // 頂点1だけを共有する2面を除くと、境界の輪が頂点1で分岐する。
  const branched = clean(full.positions, full.indices.filter((_, i) => ![0, 5].includes(Math.floor(i / 3))), { maxHoleEdges: 200 });
  assert.equal(branched.stats.unfilledBranched, 1);
  assert.equal(branched.stats.filledTriangles, 0);
  const fin = clean([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0], [0, 1, 2, 0, 1, 3, 1, 0, 4], { maxHoleEdges: 200 });
  assert.equal(fin.stats.unfilledNonManifold, 1);
  assert.equal(fin.stats.unfilledLoops, 1);
  assert.equal(fin.stats.outputTriangles, 3);
  const open = flipFaces({ ...full, indices: full.indices.slice(6) }, [2]);
  const mixed = clean(open.positions, open.indices, { maxHoleEdges: 200 });
  assert.equal(mixed.stats.unfilledInconsistentWinding, 1);
  assert.equal(clean(open.positions, open.indices, { maxHoleEdges: 200, orient: true }).stats.filledHoles, 1);
});

test('a loop at the edge limit is triangulated, and filling cannot exceed the triangle limit', () => {
  const outline = Array.from({ length: 200 }, (_, i) => [Math.cos(i * Math.PI / 100), Math.sin(i * Math.PI / 100)]);
  const mesh = tube(outline);
  assertClosedFill(clean(mesh.positions, mesh.indices, { maxHoleEdges: 200 }), 2, 396);
  const count = CLEANING_MAX_TRIANGLES / 8;
  const tubes = new Float32Array(count * 24);
  const indices = new Uint32Array(count * 24);
  const square = tube([[0, 0], [1, 0], [1, 1], [0, 1]]);
  for (let t = 0; t < count; t++) {
    for (let i = 0; i < 24; i++) {
      tubes[t * 24 + i] = square.positions[i] + (i % 3 === 0 ? t * 2 : 0);
      indices[t * 24 + i] = square.indices[i] + t * 8;
    }
  }
  assert.throws(() => cleanMesh(tubes, indices, { ...OPTIONS, maxHoleEdges: 4 }), /穴埋め後/);
});

test('filling random holes in coarse tori never adds non-manifold, misoriented or degenerate faces', () => {
  // 粗いトーラスでは、穴の対角線が既存の辺と重なりやすい(対角線ガードの回帰検査)。
  let seed = 20261224;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  let filledHoles = 0;
  for (let trial = 0; trial < 3000; trial++) {
    const major = 3 + Math.floor(random() * 6);
    const minor = 3 + Math.floor(random() * 6);
    const positions = [];
    for (let i = 0; i < major; i++) {
      for (let j = 0; j < minor; j++) {
        const u = (i / major) * 2 * Math.PI;
        const v = (j / minor) * 2 * Math.PI;
        positions.push((3 + Math.cos(v)) * Math.cos(u), (3 + Math.cos(v)) * Math.sin(u), Math.sin(v));
      }
    }
    const indices = [];
    const at = (i, j) => (i % major) * minor + (j % minor);
    for (let i = 0; i < major; i++) {
      for (let j = 0; j < minor; j++) {
        indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
      }
    }
    const removeRate = 0.05 + random() * 0.3;
    const kept = [];
    for (let face = 0; face < indices.length / 3; face++) {
      if (random() >= removeRate) kept.push(...indices.slice(face * 3, face * 3 + 3));
    }
    if (kept.length === 0) continue;
    const before = clean(positions, kept);
    const after = clean(positions, kept, { maxHoleEdges: 200 });
    const diagnostics = analyzeGeometry(after.positions, after.indices);
    assert.ok(after.stats.nonManifoldEdges <= before.stats.nonManifoldEdges, `trial ${trial}`);
    assert.ok(after.stats.inconsistentWindingEdges <= before.stats.inconsistentWindingEdges, `trial ${trial}`);
    assert.equal(diagnostics.topology.nonManifoldEdges, after.stats.nonManifoldEdges, `trial ${trial}`);
    assert.equal(diagnostics.degenerateTriangles, 0, `trial ${trial}`);
    assert.equal(diagnostics.topology.duplicateTriangles ?? 0, 0, `trial ${trial}`);
    filledHoles += after.stats.filledHoles;
  }
  assert.ok(filledHoles > 100, 'the sweep must actually fill holes');
});

const settings = { ...OPTIONS, weldToleranceInProjectUnit: 0, scaleFactor: 1 };
const identity = { stageId: 'c1', assetId: 'ca', seq: 3, createdAt: 5 };
function recordsFor(stage) {
  const { stats } = clean(cube().positions, cube().indices);
  return buildCleanedRecords(
    { id: 'p', unit: 'mm' },
    { asset: { id: 'a', name: 'part.stl', kind: 'mesh', stageId: stage?.id ?? null }, stage },
    { buffer: new ArrayBuffer(8), stats }, settings, identity,
  );
}

test('saved records append a cleaned stage and inherit demo or external provenance', () => {
  const external = recordsFor({ id: 's', kind: 'surface', origin: 'external', inputUnit: 'cm', sourceFileName: 'part.stl' });
  assert.equal(external.stage.kind, 'cleaned');
  assert.equal(external.stage.status, 'ready');
  assert.equal(external.stage.seq, 3);
  assert.equal(external.stage.sourceStageId, 's');
  assert.equal(external.stage.origin, 'external');
  assert.equal(external.stage.inputUnit, 'cm');
  assert.equal(external.stage.sourceFileName, 'part.stl');
  assert.equal(external.stage.demo, undefined);
  assert.equal(external.stage.stats.頂点数, 8);
  assert.equal(external.asset.stageId, 'c1');
  assert.equal(external.asset.name, 'part_cleaned.mesh');
  assert.equal(external.asset.size, 8);
  assert.equal(external.asset.sourceAssetId, undefined);
  const demo = recordsFor({ id: 's', kind: 'surface', origin: 'demo', demo: true });
  assert.equal(demo.stage.demo, true);
  assert.equal(demo.stage.origin, 'demo');
  assert.equal(recordsFor(undefined).stage.sourceStageId, null);
});

test('hole filling settings and counts are stored only as flat statistics when enabled', () => {
  const mesh = cube();
  const { stats } = clean(mesh.positions, mesh.indices.slice(6), { maxHoleEdges: 4 });
  const build = (maxHoleEdges) => buildCleanedRecords(
    { id: 'p', unit: 'mm' }, { asset: { id: 'a', name: 'a.mesh', kind: 'mesh', stageId: null } },
    { buffer: new ArrayBuffer(8), stats }, { ...settings, maxHoleEdges }, identity,
  ).stage;
  const stage = build(4);
  assert.equal(stage.params.maxHoleEdges, 4);
  assert.equal(stage.stats.埋めた穴数, 1);
  assert.equal(stage.stats.穴埋めで追加した面数, 2);
  assert.equal(stage.stats.埋めなかった境界ループ数, 0);
  assert.ok(Object.values(stage.stats).every(Number.isFinite));
  assert.equal('埋めた穴数' in build(0).stats, false);
});

test('cleaned surfaces resolve to the coordinate frame of their original series', () => {
  const stages = [
    { id: 'dense', kind: 'dense', sourceStageId: 'sparse' }, { id: 'sparse', kind: 'sparse' },
    { id: 'demo', kind: 'surface', sourceStageId: 'dense' }, { id: 'stl', kind: 'surface', sourceStageId: null },
    { id: 'demo-c1', kind: 'cleaned', sourceStageId: 'demo' }, { id: 'demo-c2', kind: 'cleaned', sourceStageId: 'demo-c1' },
    { id: 'stl-c1', kind: 'cleaned', sourceStageId: 'stl' }, { id: 'stl-c2', kind: 'cleaned', sourceStageId: 'stl-c1' },
    { id: 'orphan', kind: 'cleaned', sourceStageId: 'missing' },
    { id: 'loop-a', kind: 'cleaned', sourceStageId: 'loop-b' }, { id: 'loop-b', kind: 'cleaned', sourceStageId: 'loop-a' },
  ];
  const byId = new Map(stages.map((stage) => [stage.id, stage]));
  const frame = (id, kind = 'mesh') => coordinateStageId({ kind, stageId: id }, byId.get(id), byId);
  assert.equal(frame('dense', 'pointcloud'), 'dense');
  for (const id of ['demo', 'demo-c1', 'demo-c2']) assert.equal(frame(id), 'dense');
  for (const id of ['stl', 'stl-c1', 'stl-c2']) assert.equal(frame(id), 'stl');
  assert.equal(frame('orphan'), 'missing');
  assert.ok(frame('loop-a'));
  // フィルタ済み点群は元の点群の系列。目印のない dense はたどらない。
  const params = { operation: 'pointFilter' };
  for (const stage of [
    { id: 'f1', kind: 'dense', sourceStageId: 'dense', params }, { id: 'f2', kind: 'dense', sourceStageId: 'f1', params },
    { id: 'f2-surface', kind: 'surface', sourceStageId: 'f2' }, { id: 'f2-c', kind: 'cleaned', sourceStageId: 'f2-surface' },
    { id: 'f-root', kind: 'dense', sourceStageId: null, params },
    { id: 'f-loop', kind: 'dense', sourceStageId: 'f-loop2', params }, { id: 'f-loop2', kind: 'dense', sourceStageId: 'f-loop', params },
    { id: 'unmarked', kind: 'dense', sourceStageId: 'dense', params: { cellSize: 1 } },
  ]) byId.set(stage.id, stage);
  assert.equal(frame('f1', 'pointcloud'), 'dense');
  assert.equal(frame('f2', 'pointcloud'), 'dense');
  assert.equal(frame('f2-surface'), 'dense');
  assert.equal(frame('f2-c'), 'dense');
  assert.equal(frame('f-root', 'pointcloud'), 'f-root');
  assert.ok(frame('f-loop', 'pointcloud'));
  assert.equal(frame('unmarked', 'pointcloud'), 'unmarked');
  assert.equal(scaleSourceForEntry({ asset: { id: 'a', kind: 'pointcloud' }, stage: byId.get('f1') }).stageId, 'dense');
  assert.deepEqual(
    scaleSourceForEntry({ asset: { id: 'a', kind: 'mesh', stageId: 'demo-c1' }, stage: byId.get('demo-c1'), coordinateStageId: 'dense' }),
    { stageId: 'dense', assetId: 'a' },
  );
  assert.equal(scaleSourceForEntry({ asset: { id: 'a', kind: 'mesh' }, stage: byId.get('demo') }).stageId, 'dense');
});

test('cleaning worker is terminated on success, cancel and failure', async (t) => {
  const original = globalThis.Worker;
  const workers = [];
  globalThis.Worker = class {
    terminated = 0;
    constructor() { workers.push(this); }
    postMessage(request) { this.request = request; }
    terminate() { this.terminated++; }
  };
  t.after(() => { globalThis.Worker = original; });
  const result = { buffer: new ArrayBuffer(8), stats: {} };
  const success = cleanGeometryBlob(new Blob(), OPTIONS);
  assert.deepEqual(workers[0].request.options, OPTIONS);
  workers[0].onmessage({ data: { result } });
  assert.equal(await success, result);
  const controller = new AbortController();
  const canceled = cleanGeometryBlob(new Blob(), OPTIONS, controller.signal);
  controller.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  await assert.rejects(cleanGeometryBlob(new Blob(), OPTIONS, controller.signal), { name: 'AbortError' });
  assert.equal(workers.length, 2);
  for (const fail of [
    (worker) => worker.onerror(), (worker) => worker.onmessageerror(),
    (worker) => worker.onmessage({ data: {} }), (worker) => worker.onmessage({ data: { error: 'x' } }),
  ]) {
    const promise = cleanGeometryBlob(new Blob(), OPTIONS);
    fail(workers.at(-1));
    await assert.rejects(promise);
  }
  assert.ok(workers.every((worker) => worker.terminated === 1));
});
