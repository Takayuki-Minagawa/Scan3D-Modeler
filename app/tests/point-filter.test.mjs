import assert from 'node:assert/strict';
import test from 'node:test';
import { filterPoints, POINT_FILTER_MAX_POINTS } from '../.test-build/pointFilter.mjs';
import { filterPointCloudBlob } from '../.test-build/pointFilterClient.mjs';
import { buildFilteredRecords } from '../.test-build/filteredStage.mjs';
import { geometryHistoryLabel } from '../.test-build/labels.mjs';

const OFF = { neighbors: 0, sigma: 0, cellSize: 0 };

function lattice(side, spacing = 1) {
  const points = [];
  for (let z = 0; z < side; z++) for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    points.push(x * spacing, y * spacing, z * spacing);
  }
  return points;
}

/** 再現可能な乱数(mulberry32)。 */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

test('distant outliers are removed from a lattice without moving or mutating points', () => {
  const grid = lattice(6);
  const points = Float32Array.from([500, 0, 0, ...grid, 0, -400, 300]);
  const copy = points.slice();
  const options = { ...OFF, neighbors: 8, sigma: 2 };
  const result = filterPoints(points, options);
  assert.deepEqual(result.stats, { inputPoints: 218, outputPoints: 216, removedOutliers: 2, thinnedPoints: 0 });
  assert.deepEqual([...result.positions], grid);
  assert.deepEqual(points, copy);
  assert.deepEqual(filterPoints(points, options), result);
});

test('outlier decisions match a brute-force k-nearest-neighbor reference', () => {
  const next = random(7);
  const values = [];
  for (let i = 0; i < 700; i++) {
    const spread = i % 10 === 0 ? 40 : i % 3 === 0 ? 0.5 : 5; // 密度差
    values.push((next() - 0.5) * spread, (next() - 0.5) * spread, Math.round(next() * 4));
  }
  values.push(...values.slice(0, 90)); // 重複点
  const points = Float32Array.from(values);
  const count = points.length / 3;
  for (const neighbors of [1, 5, 20]) {
    const mean = Array.from({ length: count }, (_, i) => {
      const distances = [];
      for (let j = 0; j < count; j++) {
        if (i !== j) distances.push(Math.hypot(...[0, 1, 2].map((axis) => points[i * 3 + axis] - points[j * 3 + axis])));
      }
      return distances.sort((a, b) => a - b).slice(0, neighbors).reduce((sum, d) => sum + d, 0) / neighbors;
    });
    const average = mean.reduce((sum, d) => sum + d, 0) / count;
    const deviation = Math.sqrt(mean.reduce((sum, d) => sum + (d - average) ** 2, 0) / count);
    const expected = mean.flatMap((d, i) => (d <= average + deviation ? [...points.slice(i * 3, i * 3 + 3)] : []));
    assert.ok(expected.length < points.length);
    assert.deepEqual([...filterPoints(points, { ...OFF, neighbors, sigma: 1 }).positions], expected);
  }
});

test('voxel thinning keeps the first original point of each cell in input order', () => {
  const points = Float32Array.from(lattice(8));
  const options = { ...OFF, cellSize: 2 };
  const result = filterPoints(points, options);
  assert.deepEqual(result.stats, { inputPoints: 512, outputPoints: 64, removedOutliers: 0, thinnedPoints: 448 });
  assert.deepEqual([...result.positions], lattice(4, 2));
  assert.deepEqual(filterPoints(points, options), result);
  assert.deepEqual([...filterPoints(Float32Array.from([-0.5, 0, 0, -1, 0, 0, 1, 0, 0]), { ...OFF, cellSize: 1 }).positions],
    [-0.5, 0, 0, 1, 0, 0]);
  assert.equal(filterPoints(points, { ...OFF, cellSize: 1e6 }).stats.outputPoints, 1);
  // 何も減らない場合も入力配列を共有しない。
  const same = filterPoints(points, { ...OFF, cellSize: 0.5 });
  assert.equal(same.stats.outputPoints, 512);
  assert.notEqual(same.positions.buffer, points.buffer);
});

test('outliers are removed before thinning', () => {
  const points = Float32Array.from([...lattice(8), 1000, 1000, 1000]);
  const { stats } = filterPoints(points, { neighbors: 6, sigma: 3, cellSize: 2 });
  assert.deepEqual(stats, { inputPoints: 513, outputPoints: 64, removedOutliers: 1, thinnedPoints: 448 });
});

test('identical points and evenly spaced points are not treated as outliers', () => {
  assert.equal(filterPoints(new Float32Array(3000).fill(2), { ...OFF, neighbors: 8 }).stats.removedOutliers, 0);
  const ring = Float32Array.from({ length: 3000 }, (_, i) => {
    const angle = Math.floor(i / 3) * 2 * Math.PI / 1000;
    return [Math.cos(angle), Math.sin(angle), 0][i % 3] * 1000;
  });
  assert.equal(filterPoints(ring, { ...OFF, neighbors: 2, sigma: 6 }).stats.removedOutliers, 0);
});

test('neighbor search stays subquadratic with an outlier a million times farther away', () => {
  const next = random(3);
  const count = 100_000;
  const points = Float32Array.from({ length: count * 3 }, next);
  points.set([1e6, 1e6, 1e6], 0);
  const start = performance.now();
  const { stats } = filterPoints(points, { ...OFF, neighbors: 16, sigma: 2 });
  assert.equal(stats.removedOutliers, 1);
  // 総当たりなら10^10回の距離計算が必要になる。遅い環境でも通る余裕を持たせる。
  assert.ok(performance.now() - start < 20_000);
});

test('empty, non-finite, oversized and invalid requests fail explicitly', () => {
  const points = Float32Array.from(lattice(2));
  const valid = { ...OFF, cellSize: 1 };
  assert.throws(() => filterPoints(new Float32Array(), valid), /空でない/);
  assert.throws(() => filterPoints(Float32Array.from([0, NaN, 0]), valid), /無効な値/);
  assert.throws(() => filterPoints(new Float32Array((POINT_FILTER_MAX_POINTS + 1) * 3), valid), /上限/);
  for (const neighbors of [8, 9]) assert.throws(() => filterPoints(points, { ...OFF, neighbors }), /近傍点数/);
  assert.equal(filterPoints(points, { ...OFF, neighbors: 7 }).stats.outputPoints, 8);
  for (const options of [
    OFF, { ...OFF, neighbors: 1.5 }, { ...OFF, neighbors: 65 }, { ...OFF, neighbors: -1 }, { ...valid, sigma: -1 },
    { ...valid, sigma: NaN }, { ...OFF, cellSize: -1 }, { ...OFF, cellSize: Infinity },
  ]) assert.throws(() => filterPoints(points, options), /設定値が不正/);
  assert.throws(() => filterPoints(points, { ...OFF, cellSize: 1e-300 }), /小さすぎます/);
});

test('saved records append a dense stage and keep demo or external provenance', () => {
  const settings = { neighbors: 8, sigma: 2, cellSize: 0.5, cellSizeInProjectUnit: 1, scaleFactor: 2 };
  const stats = { inputPoints: 10, outputPoints: 6, removedOutliers: 1, thinnedPoints: 3 };
  const build = (stage, name = 'scan.ply') => buildFilteredRecords(
    { id: 'p', unit: 'mm' }, { asset: { id: 'a', name, kind: 'pointcloud', stageId: stage?.id ?? null }, stage },
    { buffer: new ArrayBuffer(72), stats }, settings, { stageId: 'f', assetId: 'fa', seq: 4, createdAt: 5 },
  );
  const external = build({ id: 's', kind: 'dense', origin: 'external', inputUnit: 'cm', sourceFileName: 'scan.ply' });
  assert.deepEqual(external.stage, {
    id: 'f', projectId: 'p', kind: 'dense', seq: 4, status: 'ready', demo: undefined, origin: 'external',
    inputUnit: 'cm', sourceFileName: 'scan.ply', sourceStageId: 's',
    params: { ...settings, operation: 'pointFilter', unit: 'mm' },
    stats: { 点数: 6, 処理前の点数: 10, 除去した外れ値数: 1, 間引いた点数: 3 }, createdAt: 5,
  });
  assert.equal(external.asset.name, 'scan_filtered.f32');
  assert.equal(external.asset.kind, 'pointcloud');
  assert.equal(external.asset.stageId, 'f');
  assert.equal(external.asset.size, 72);
  assert.equal(external.asset.sourceAssetId, undefined);
  const demo = build({ id: 's', kind: 'dense', demo: true }, 'demo_filtered.f32');
  assert.equal(demo.stage.demo, true);
  assert.equal(demo.asset.name, 'demo_filtered.f32');
  assert.match(geometryHistoryLabel(demo, (ja) => ja, 'ja'), /^デモ · フィルタ済み点群 #4/);
  assert.equal(build(undefined).stage.sourceStageId, null);
});

test('point filter worker is terminated on success, cancel and failure', async (t) => {
  const original = globalThis.Worker;
  const workers = [];
  globalThis.Worker = class {
    terminated = 0;
    constructor() { workers.push(this); }
    postMessage(request) { this.request = request; }
    terminate() { this.terminated++; }
  };
  t.after(() => { globalThis.Worker = original; });
  const result = { buffer: new ArrayBuffer(12), stats: {} };
  const success = filterPointCloudBlob(new Blob(), OFF);
  assert.deepEqual(workers[0].request.options, OFF);
  workers[0].onmessage({ data: { result } });
  assert.equal(await success, result);
  const controller = new AbortController();
  const canceled = filterPointCloudBlob(new Blob(), OFF, controller.signal);
  controller.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  await assert.rejects(filterPointCloudBlob(new Blob(), OFF, controller.signal), { name: 'AbortError' });
  assert.equal(workers.length, 2);
  for (const fail of [
    (worker) => worker.onerror(), (worker) => worker.onmessageerror(),
    (worker) => worker.onmessage({ data: {} }), (worker) => worker.onmessage({ data: { error: 'x' } }),
  ]) {
    const promise = filterPointCloudBlob(new Blob(), OFF);
    fail(workers.at(-1));
    await assert.rejects(promise);
  }
  assert.ok(workers.every((worker) => worker.terminated === 1));
});
