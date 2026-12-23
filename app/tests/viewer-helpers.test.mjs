import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeGeometry, TOPOLOGY_MAX_TRIANGLES, TOPOLOGY_MAX_VERTICES } from '../.test-build/diagnostics.mjs';
import { classifyEdges, edgeCount } from '../.test-build/edgeOverlay.mjs';
import { scaledPositions } from '../.test-build/scale.mjs';
import { chooseScaleBar, scaleBarLabel } from '../.test-build/scaleBar.mjs';
import { snapshotFileName } from '../.test-build/snapshot.mjs';

const mesh = (positions, indices) => [new Float32Array(positions), new Uint32Array(indices)];

/** 件数が期待値かつ形状診断と一致することを確認し、分類結果を返す。 */
function assertEdges([positions, indices], boundary, nonManifold, factor = 1) {
  const overlay = classifyEdges(positions, indices, factor);
  const { topology } = analyzeGeometry(scaledPositions(positions, factor), indices);
  assert.equal(edgeCount(overlay.boundary), boundary);
  assert.equal(edgeCount(overlay.nonManifold), nonManifold);
  assert.equal(topology.boundaryEdges, boundary);
  assert.equal(topology.nonManifoldEdges, nonManifold);
  return overlay;
}

test('scale bar picks the longest 1-2-5 length that fits', () => {
  for (const [unitsPerPixel, length] of [
    [1, 100], [0.5, 50], [0.2, 20], [0.1, 10], [0.0417, 5], [0.0025, 0.2],
    [1e-7, 1e-5], [12345, 1e6],
  ]) {
    const bar = chooseScaleBar(unitsPerPixel, 120);
    assert.equal(bar.length, length, `unitsPerPixel=${unitsPerPixel}`);
    assert.ok(Math.abs(bar.widthPx * unitsPerPixel - length) <= length * 1e-12);
  }
});

test('scale bar always stays within the limit and above 2/5 of it', () => {
  for (let e = -9; e <= 9; e += 0.037) {
    const bar = chooseScaleBar(10 ** e, 120);
    assert.ok(bar.widthPx <= 120 * (1 + 1e-8) && bar.widthPx >= 48 * (1 - 1e-8), `e=${e}: ${bar.widthPx}`);
    assert.match(bar.length.toExponential(), /^[125]e/);
  }
  assert.equal(chooseScaleBar(0.01, 100).length, 1);
  assert.equal(chooseScaleBar(0.001, 100).length, 0.1);
});

test('scale bar is absent for unusable pixel scales', () => {
  for (const value of [0, -1, NaN, Infinity]) assert.equal(chooseScaleBar(value), null);
  assert.equal(chooseScaleBar(1, 0), null);
});

test('scale bar label states the unit and calibration basis', () => {
  assert.equal(scaleBarLabel(0.2, 'mm', 'calibrated', 'ja'), '0.2 mm');
  assert.equal(scaleBarLabel(5, 'cm', 'calibrated', 'en'), '5 cm');
  assert.equal(scaleBarLabel(5, 'm', 'uncalibrated', 'ja'), '5 m（未校正）');
  assert.equal(scaleBarLabel(5, 'mm', 'model', 'ja'), '5 モデル単位（校正未適用）');
  assert.equal(scaleBarLabel(5, 'mm', 'model', 'en'), '5 model units (calibration not applied)');
});

test('closed tetrahedron has no highlighted edges', () => {
  assertEdges(mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]), 0, 0);
});

test('open square highlights its outline but not the diagonal', () => {
  const { boundary } = assertEdges(mesh([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 1, 2, 0, 2, 3]), 4, 0);
  for (let i = 0; i < boundary.length; i += 6) {
    const [ax, ay, , bx, by] = boundary.subarray(i, i + 6);
    assert.equal(Math.abs(ax - bx) + Math.abs(ay - by), 1);
  }
});

test('an edge shared by three faces is non-manifold and located correctly', () => {
  const { nonManifold } = assertEdges(
    mesh([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, -1, -1, 0], [0, 1, 2, 0, 1, 3, 0, 1, 4]), 6, 1,
  );
  assert.deepEqual([...nonManifold], [0, 0, 0, 0, 0, 1]);
});

test('duplicate coordinates and signed zero are welded; degenerate faces are ignored', () => {
  assertEdges(mesh(
    [0, 0, 0, 1, 0, 0, 1, 1, 0, -0, 0, -0, 1, 1, 0, 0, 1, 0, 2, 0, 0],
    [0, 1, 2, 3, 4, 5, 0, 1, 6, 1, 1, 2],
  ), 4, 0);
});

test('classification uses calibrated Float32 coordinates while segments keep model coordinates', () => {
  const base = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
  const { boundary } = assertEdges(base, 3, 0, 25.4);
  assert.equal(Math.max(...boundary), 1);
  // 縮小でアンダーフローして面積0になる面は、診断と同様に除外される。
  assertEdges(mesh([0, 0, 0, 1e-38, 0, 0, 0, 1e-38, 0], [0, 1, 2]), 0, 0, 1e-9);
});

test('edge check is skipped above the diagnostics limits and runs at the limit', () => {
  const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  const tooManyVertices = new Float32Array((TOPOLOGY_MAX_VERTICES + 1) * 3);
  tooManyVertices.set(triangle);
  assert.equal(classifyEdges(tooManyVertices, new Uint32Array([0, 1, 2])), null);
  const faces = (count) => Uint32Array.from({ length: count * 3 }, (_, i) => i % 3);
  assert.equal(classifyEdges(new Float32Array(triangle), faces(TOPOLOGY_MAX_TRIANGLES + 1)), null);
  assertEdges([new Float32Array(triangle), faces(TOPOLOGY_MAX_TRIANGLES)], 0, 3);
});

test('snapshot file names are safe and never empty', () => {
  assert.equal(snapshotFileName('部品 A/B:1', '20260101_120000'), '部品 A_B_1_view_20260101_120000.png');
  assert.equal(snapshotFileName(' .. ', 'T'), 'scan2fem_view_T.png');
  assert.equal(snapshotFileName('あ'.repeat(200), 'T'), `${'あ'.repeat(60)}_view_T.png`);
});
