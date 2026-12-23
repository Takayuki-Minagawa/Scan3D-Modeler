import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMesh } from '../.test-build/cleaning.mjs';
import { coordinateStageId } from '../.test-build/coordinateFrame.mjs';
import { analyzeGeometry } from '../.test-build/diagnostics.mjs';
import { geometryHistoryLabel } from '../.test-build/labels.mjs';
import {
  axisPlane, cutGeometry, cutMesh, cutPoints, isUnchangedCut, PLANE_CUT_ERRORS,
} from '../.test-build/planeCut.mjs';
import { cutGeometryBlob } from '../.test-build/planeCutClient.mjs';
import { buildPlaneCutRecords } from '../.test-build/planeCutStage.mjs';

/** 外向きの立方体 [0,1]^3。 */
const CUBE = {
  positions: Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1, (i >> 1) & 1, (i >> 2) & 1])),
  indices: Uint32Array.from([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
    2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]),
};
const mesh = (positions, indices) => ({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
const cut = ({ positions, indices }, plane) => cutMesh(positions, indices, plane);
const soup = ({ positions, indices }) => mesh(
  [...indices].flatMap((vertex) => [...positions.slice(vertex * 3, vertex * 3 + 3)]), indices.map((_, i) => i),
);
const FILL = { weldTolerance: 0, minComponentPercent: 0, minComponentTriangles: 0, orient: false, maxHoleEdges: 200 };

function random(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function volume({ positions, indices }) {
  let total = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => positions.slice(indices[i + k] * 3, indices[i + k] * 3 + 3));
    total += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return total / 6;
}

/** 境界の半辺をたどった閉ループの長さ。単純でなければ失敗する。 */
function boundaryLoops({ indices }) {
  const directed = new Set();
  for (let i = 0; i < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) directed.add(`${indices[i + k]},${indices[i + ((k + 1) % 3)]}`);
  }
  const next = new Map();
  for (const edge of directed) {
    const [a, b] = edge.split(',');
    if (directed.has(`${b},${a}`)) continue;
    assert.equal(next.has(a), false, 'branched boundary');
    next.set(a, b);
  }
  const loops = [];
  while (next.size > 0) {
    const [start] = next.keys();
    let size = 0;
    for (let vertex = start; next.has(vertex); size++) {
      const following = next.get(vertex);
      next.delete(vertex);
      vertex = following;
      if (!next.has(vertex)) assert.equal(vertex, start, 'open boundary');
    }
    loops.push(size);
  }
  return loops;
}

function assertSound(result, welded = 0) {
  const { topology, degenerateTriangles } = analyzeGeometry(result.positions, result.indices);
  assert.equal(degenerateTriangles, 0);
  assert.equal(topology.nonManifoldEdges, 0);
  assert.equal(topology.inconsistentWindingEdges, 0);
  assert.equal(topology.duplicateTriangles, 0);
  if (welded !== null) assert.equal(topology.weldedVertexCount, welded);
  assert.equal(new Set(result.indices).size, result.positions.length / 3, 'unused vertices');
  assert.equal(result.stats.outputVertices, result.positions.length / 3);
  assert.equal(result.stats.outputTriangles, result.indices.length / 3);
  return topology;
}

/** 閉じた入力では、境界は切り口だけにできる。平面から離れた境界頂点は隙間を意味する。 */
function assertBoundaryOnPlane({ positions, indices }, { normal, offset }, magnitude) {
  const count = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const key = [indices[i + k], indices[i + ((k + 1) % 3)]].sort((a, b) => a - b).join();
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  for (const [key, faces] of count) {
    if (faces !== 1) continue;
    for (const vertex of key.split(',').map(Number)) {
      const height = normal.reduce((sum, value, axis) => sum + value * positions[vertex * 3 + axis], -offset);
      assert.ok(Math.abs(height) / Math.hypot(...normal) <= magnitude * 2 ** -20, `crack at ${key}`);
    }
  }
}

test('a cube cut through the middle leaves one simple loop that hole filling closes to half the volume', () => {
  for (const axis of ['x', 'y', 'z']) {
    for (const keep of ['greater', 'less']) {
      const result = cut(CUBE, axisPlane(axis, 0.5, keep));
      assertSound(result);
      // 側面の4辺と、側面4枚の対角線4本に切り口の頂点ができる。
      assert.deepEqual(result.stats, {
        kind: 'mesh', inputVertices: 8, inputTriangles: 12, outputVertices: 12, outputTriangles: 14,
        cutTriangles: 8, removedTriangles: 2, addedVertices: 8, removedVertices: 4,
      });
      assert.deepEqual(boundaryLoops(result), [8]);
      const closed = cleanMesh(result.positions, result.indices, FILL);
      assert.equal(closed.stats.filledHoles, 1);
      assert.equal(closed.stats.boundaryEdges, 0);
      assert.ok(Math.abs(volume(closed) - 0.5) < 1e-6);
    }
  }
});

test('independent triangle corners (STL) share cut vertices and stay closed after welding', () => {
  const result = cut(soup(CUBE), axisPlane('z', 0.3, 'greater'));
  assert.equal(result.stats.addedVertices, 8);
  const topology = assertSound(result, null);
  assert.equal(topology.boundaryEdges, 8);
  assert.equal(topology.uniqueVertexCount, 12);
  const closed = cleanMesh(result.positions, result.indices, FILL);
  assert.equal(closed.stats.boundaryEdges, 0);
  assert.ok(Math.abs(volume(closed) - 0.7) < 1e-6);
});

test('planes exactly through vertices, edges and faces create neither slivers nor duplicate vertices', () => {
  // 対角の辺2本と、面の対角線を通る平面。
  const diagonal = cut(CUBE, { normal: [1, -1, 0], offset: 0 });
  assertSound(diagonal);
  assert.ok(Math.abs(volume(cleanMesh(diagonal.positions, diagonal.indices, FILL)) - 0.5) < 1e-6);
  // 1頂点だけに触れる平面では何も変わらない。反対側を残すと何も残らない。
  const corner = { normal: [1, 1, 1], offset: 0 };
  assert.ok(isUnchangedCut(cut(CUBE, corner).stats));
  assert.throws(() => cut(CUBE, { normal: [-1, -1, -1], offset: 0 }), { message: PLANE_CUT_ERRORS.empty });
  // 3頂点を通る平面(角を1つ落とす)。
  const three = cut(CUBE, { normal: [1, 1, 1], offset: 1 });
  assertSound(three);
  assert.ok(Math.abs(volume(cleanMesh(three.positions, three.indices, FILL)) - 5 / 6) < 1e-6);
  // 面に一致する平面: 残す側なら不変、反対側なら底面も残さない。
  const bottom = cut(CUBE, axisPlane('z', 0, 'greater'));
  assert.ok(isUnchangedCut(bottom.stats));
  assert.deepEqual(bottom.positions, CUBE.positions);
  assert.deepEqual(bottom.indices, CUBE.indices);
  assert.throws(() => cut(CUBE, axisPlane('z', 0, 'less')), { message: PLANE_CUT_ERRORS.empty });
});

test('a table top in the cutting plane is removed, while the object standing on it is kept', () => {
  // z=0の机面(上向き)に、底のない立方体が立つ。
  const { positions, indices } = CUBE;
  const table = [-1, -1, 0, 2, -1, 0, 2, 2, 0, -1, 2, 0];
  const faces = [...indices.slice(6), 8, 9, 0, 9, 1, 0, 9, 10, 1, 10, 3, 1, 10, 11, 3, 11, 2, 3, 11, 8, 2, 8, 0, 2];
  const scene = mesh([...positions, ...table], faces);
  assertSound({ ...scene, stats: { outputVertices: 12, outputTriangles: 18 } });
  const result = cut(scene, axisPlane('z', 0, 'greater'));
  assert.equal(result.stats.removedTriangles, 8);
  assert.equal(result.stats.outputTriangles, 10);
  assert.deepEqual(boundaryLoops(result), [4]);
});

test('positions typed in decimal match Float32 coordinates, and cutting twice changes nothing', () => {
  const scaled = mesh(CUBE.positions.map((value) => value * 0.3), CUBE.indices);
  assert.ok(isUnchangedCut(cut(scaled, axisPlane('x', 0.3, 'less')).stats));
  assert.equal(cutPoints(scaled.positions, axisPlane('x', 0.3, 'greater')).stats.outputPoints, 4);
  for (const plane of [axisPlane('y', 0.1, 'greater'), axisPlane('y', 0.1, 'less'), { normal: [1, 2, 3], offset: 0.7 }]) {
    const once = cut(scaled, plane);
    assertSound(once);
    assert.ok(isUnchangedCut(cut(once, plane).stats));
  }
});

test('points on the kept side stay in input order without moving', () => {
  const points = Float32Array.from([0, 0, 3, 5, 5, 1, 0, 0, 2, 7, 7, 0, 1, 1, 9]);
  const above = cutPoints(points, axisPlane('z', 2, 'greater'));
  assert.deepEqual([...above.positions], [0, 0, 3, 0, 0, 2, 1, 1, 9]);
  assert.deepEqual(above.stats, { kind: 'pointcloud', inputPoints: 5, outputPoints: 3, removedPoints: 2 });
  assert.deepEqual([...cutPoints(points, axisPlane('z', 2, 'less')).positions], [5, 5, 1, 0, 0, 2, 7, 7, 0]);
  const all = cutPoints(points, axisPlane('z', -1, 'greater'));
  assert.ok(isUnchangedCut(all.stats));
  assert.deepEqual(all.positions, points);
  assert.throws(() => cutPoints(points, axisPlane('z', 10, 'greater')), { message: PLANE_CUT_ERRORS.empty });
});

/** 変形を加えた閉曲面(球またはトーラス)。 */
function closedSurface(next, torus) {
  const [n, m] = [6 + Math.floor(next() * 14), 5 + Math.floor(next() * 10)];
  const positions = [];
  const indices = [];
  const wobble = () => 1 + (next() - 0.5) * 0.1;
  const offset = [0, 1, 2].map(() => (next() - 0.5) * 20);
  const push = (x, y, z) => positions.push(x + offset[0], y + offset[1], z + offset[2]);
  if (torus) {
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
      const [u, v, r] = [(i / n) * 2 * Math.PI, (j / m) * 2 * Math.PI, wobble()];
      push((3 + r * Math.cos(v)) * Math.cos(u), (3 + r * Math.cos(v)) * Math.sin(u), r * Math.sin(v));
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
      const [a, b] = [i * m + j, ((i + 1) % n) * m + j];
      const [c, d] = [((i + 1) % n) * m + ((j + 1) % m), i * m + ((j + 1) % m)];
      indices.push(a, b, c, a, c, d);
    }
    return mesh(positions, indices);
  }
  push(0, 0, 3);
  for (let j = 1; j < m; j++) for (let i = 0; i < n; i++) {
    const [u, v, r] = [(i / n) * 2 * Math.PI, (j / m) * Math.PI, 3 * wobble()];
    push(r * Math.sin(v) * Math.cos(u), r * Math.sin(v) * Math.sin(u), r * Math.cos(v));
  }
  push(0, 0, -3);
  const at = (j, i) => 1 + (j - 1) * n + (i % n);
  for (let i = 0; i < n; i++) {
    indices.push(0, at(1, i), at(1, i + 1), at(m - 1, i), 1 + (m - 1) * n, at(m - 1, i + 1));
    for (let j = 1; j < m - 1; j++) {
      indices.push(at(j, i), at(j + 1, i), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j, i + 1));
    }
  }
  return mesh(positions, indices);
}

test('random planes through random closed surfaces keep every invariant', () => {
  const next = random(20261224);
  for (let round = 0; round < 600; round++) {
    const source = closedSurface(next, round % 2 === 1);
    const before = analyzeGeometry(source.positions, source.indices);
    const { min, max } = before.bounds;
    let normal = [next() - 0.5, next() - 0.5, next() - 0.5];
    if (round % 3 === 0) normal = [0, 1, 2].map((axis) => (axis === round % 9 / 3 ? 1 : 0));
    // 4回に1回は頂点をちょうど(またはごくわずかにずらして)通る平面にする。
    const vertex = Math.floor(next() * source.positions.length / 3) * 3;
    const through = round % 4 === 0
      ? [0, 1, 2].map((axis) => source.positions[vertex + axis] + (round % 8 ? (next() - 0.5) * 1e-5 : 0))
      : [0, 1, 2].map((axis) => min[axis] + (max[axis] - min[axis]) * (0.2 + 0.6 * next()));
    const offset = normal.reduce((sum, value, axis) => sum + value * through[axis], 0);
    const inputs = [source.positions.slice(), source.indices.slice()];
    const sides = [];
    for (const sign of [1, -1]) {
      const plane = { normal: normal.map((value) => value * sign), offset: offset * sign };
      let result;
      try {
        result = cut(source, plane);
      } catch (error) {
        assert.equal(error.message, PLANE_CUT_ERRORS.empty);
        assert.equal(round % 4, 0);
        continue;
      }
      assertSound(result);
      assert.deepEqual(cut(source, plane), result);
      const length = Math.hypot(...normal);
      const magnitude = Math.max(...source.positions.map(Math.abs));
      for (let i = 0; i < result.positions.length; i += 3) {
        const height = plane.normal.reduce((sum, value, axis) => sum + value * result.positions[i + axis], 0);
        assert.ok((height - plane.offset) / length >= -magnitude * 2 ** -20);
      }
      assertBoundaryOnPlane(result, plane, magnitude);
      const area = analyzeGeometry(result.positions, result.indices).surfaceArea;
      if (!isUnchangedCut(result.stats)) assert.ok(area < before.surfaceArea * (1 + 1e-6));
      sides.push(area);
      if (round % 4 !== 0) boundaryLoops(result);
    }
    assert.deepEqual([source.positions, source.indices], inputs);
    if (sides.length === 2) {
      assert.ok(Math.abs(sides[0] + sides[1] - before.surfaceArea) < before.surfaceArea * 1e-4);
    }
  }
});

test('needle triangles whose cut collapses in Float32 leave no cracks or zero-area faces', () => {
  const next = random(7);
  let checked = 0;
  for (let round = 0; round < 1000; round++) {
    // 原点から離れた、極端に細い双角錐。太さはFloat32で表せる限界の近く(十数ulp)まで細くする。
    const sides = 3 + Math.floor(next() * 30);
    const radius = 10 ** (-3.9 + 3 * next());
    const positions = [100, 100, 101, 100, 100, 99];
    const indices = [];
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * 2 * Math.PI;
      positions.push(100 + radius * Math.cos(angle), 100 + radius * Math.sin(angle), 100 + (next() - 0.5) * 0.5);
      indices.push(0, 2 + i, 2 + ((i + 1) % sides), 1, 2 + ((i + 1) % sides), 2 + i);
    }
    const source = mesh(positions, indices);
    const input = analyzeGeometry(source.positions, source.indices);
    // 入力の時点でつぶれている形状は対象外。
    if (input.degenerateTriangles || input.topology.weldedVertexCount || input.topology.boundaryEdges ||
        input.topology.nonManifoldEdges) continue;
    const plane = axisPlane('z', 99.6 + 0.8 * next(), 'greater');
    const { positions: out, indices: faces } = cut(source, plane);
    const { degenerateTriangles, topology } = analyzeGeometry(out, faces);
    assert.equal(degenerateTriangles, 0);
    assert.equal(topology.nonManifoldEdges, 0);
    assert.equal(topology.inconsistentWindingEdges, 0);
    assertBoundaryOnPlane({ positions: out, indices: faces }, plane, 101);
    boundaryLoops({ indices: faces });
    checked++;
  }
  assert.ok(checked > 500, `${checked}`);
});

test('empty, non-finite, oversized and invalid requests fail explicitly', () => {
  const plane = axisPlane('x', 0.5, 'greater');
  assert.throws(() => cutPoints(new Float32Array(), plane), /空でない/);
  assert.throws(() => cutPoints(Float32Array.from([0, NaN, 0]), plane), /無効な値/);
  assert.throws(() => cutPoints(new Float32Array(3_000_003), plane), { message: PLANE_CUT_ERRORS.pointLimit });
  assert.throws(() => cutMesh(CUBE.positions, Uint32Array.from([0, 1, 9]), plane), /頂点参照/);
  assert.throws(() => cutMesh(CUBE.positions, new Uint32Array(600_003), plane), { message: PLANE_CUT_ERRORS.meshLimit });
  assert.throws(() => cutGeometry('mesh', CUBE.positions, undefined, plane), { message: PLANE_CUT_ERRORS.result });
  for (const invalid of [
    { normal: [0, 0, 0], offset: 0 }, { normal: [NaN, 0, 1], offset: 0 }, { normal: [1, 0, 0], offset: Infinity },
    axisPlane('x', NaN, 'less'),
  ]) {
    assert.throws(() => cut(CUBE, invalid), { message: PLANE_CUT_ERRORS.options });
    assert.throws(() => cutPoints(CUBE.positions, invalid), { message: PLANE_CUT_ERRORS.options });
  }
  // 2頂点が残る面は2分割されるため、入力が上限以下でも出力が超えることがある。
  const many = new Uint32Array(600_000);
  for (let i = 0; i < many.length; i += 3) many.set([0, 1, 2], i);
  assert.throws(() => cutMesh(Float32Array.from([1, 0, 0, 1, 1, 0, 0, 0, 0]), many, plane),
    { message: PLANE_CUT_ERRORS.outputLimit });
});

test('saved records append a derived stage that keeps provenance and the coordinate frame', () => {
  const settings = {
    axis: 'z', keepSide: 'less', position: 2, positionInProjectUnit: 5, scaleFactor: 2.5, plane: axisPlane('z', 2, 'less'),
  };
  const params = {
    axis: 'z', keepSide: 'less', position: 2, positionInProjectUnit: 5, scaleFactor: 2.5,
    planeNormal: [0, 0, -1], planeOffset: -2, operation: 'planeCut', unit: 'mm',
  };
  const build = (kind, stage, stats, name) => buildPlaneCutRecords(
    { id: 'p', unit: 'mm' }, { asset: { id: 'a', name, kind, stageId: stage?.id ?? null }, stage },
    { buffer: new ArrayBuffer(24), stats }, settings, { stageId: 'c', assetId: 'ca', seq: 4, createdAt: 5 },
  );
  const pointStats = { kind: 'pointcloud', inputPoints: 9, outputPoints: 2, removedPoints: 7 };
  const dense = { id: 'd', kind: 'dense', demo: true, origin: 'demo' };
  const cloud = build('pointcloud', dense, pointStats, 'demo_cut.f32');
  assert.deepEqual(cloud.stage, {
    id: 'c', projectId: 'p', kind: 'dense', seq: 4, status: 'ready', demo: true, origin: 'demo',
    inputUnit: undefined, sourceFileName: undefined, sourceStageId: 'd', params,
    stats: { 点数: 2, 処理前の点数: 9, 削除した点数: 7 }, createdAt: 5,
  });
  assert.equal(cloud.asset.name, 'demo_cut.f32');
  assert.deepEqual(cloud.asset.meta, { count: 2, coordinateUnit: 'mm' });
  assert.match(geometryHistoryLabel(cloud, (ja) => ja, 'ja'), /^デモ · 切断済み点群 #4/);
  const byId = new Map([dense, cloud.stage].map((stage) => [stage.id, stage]));
  assert.equal(coordinateStageId(cloud.asset, cloud.stage, byId), 'd');

  const external = { id: 's', kind: 'surface', origin: 'external', inputUnit: 'cm', sourceFileName: 'part.stl' };
  const surface = build('mesh', external, cut(CUBE, axisPlane('z', 0.5, 'less')).stats, 'part.mesh');
  assert.equal(surface.stage.kind, 'cleaned');
  assert.deepEqual([surface.stage.origin, surface.stage.inputUnit, surface.stage.sourceFileName, surface.stage.sourceStageId],
    ['external', 'cm', 'part.stl', 's']);
  assert.equal(surface.asset.name, 'part_cut.mesh');
  assert.equal(surface.asset.size, 24);
  assert.match(geometryHistoryLabel(surface, (ja) => ja, 'ja'), /^外部取込 · 切断済みサーフェス #4/);
  assert.equal(build('mesh', undefined, surface.stage.stats, 'a.mesh').stage.sourceStageId, null);
});

test('plane cut worker is terminated on success, cancel and failure', async (t) => {
  const original = globalThis.Worker;
  const workers = [];
  globalThis.Worker = class {
    terminated = 0;
    constructor() { workers.push(this); }
    postMessage(request) { this.request = request; }
    terminate() { this.terminated++; }
  };
  t.after(() => { globalThis.Worker = original; });
  const plane = axisPlane('x', 1, 'greater');
  const start = (signal) => cutGeometryBlob(new Blob(), 'mesh', plane, signal);
  const result = { buffer: new ArrayBuffer(8), stats: {} };
  const success = start();
  assert.deepEqual([workers[0].request.kind, workers[0].request.plane], ['mesh', plane]);
  workers[0].onmessage({ data: { result } });
  assert.equal(await success, result);
  const controller = new AbortController();
  const canceled = start(controller.signal);
  controller.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  await assert.rejects(start(controller.signal), { name: 'AbortError' });
  assert.equal(workers.length, 2);
  for (const fail of [
    (worker) => worker.onerror(), (worker) => worker.onmessageerror(),
    (worker) => worker.onmessage({ data: {} }), (worker) => worker.onmessage({ data: { error: 'x' } }),
  ]) {
    const promise = start();
    fail(workers.at(-1));
    await assert.rejects(promise);
  }
  assert.ok(workers.every((worker) => worker.terminated === 1));
});
