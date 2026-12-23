import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCleanedRecords } from '../.test-build/cleanedStage.mjs';
import { axisPlane } from '../.test-build/planeCut.mjs';
import { buildPlaneCutRecords } from '../.test-build/planeCutStage.mjs';
import { normalizeImportedStageSequences } from '../.test-build/zipSchema.mjs';
import {
  buildManifest,
  closeRunningStage,
  parseManifest,
  validateManifestReferences,
} from '../.test-build/zipReferences.mjs';

// 任意項目を undefined のまま持つ、DB保存時と同じ形のレコードを作る。
const project = (extra = {}) => ({
  id: 'p', name: 'テスト', objectName: '部品', unit: 'mm', approxSize: { w: 1, h: 2, d: 3 },
  captureMethod: 'video', scaleMethod: 'later', note: undefined, createdAt: 1, updatedAt: 2, ...extra,
});
const stage = (id, kind, sourceStageId = null, extra = {}) => ({
  id, projectId: 'p', kind, seq: 1, status: 'ready', demo: undefined, origin: undefined,
  inputUnit: undefined, sourceFileName: undefined, params: undefined, sourceStageId,
  note: undefined, createdAt: 1, ...extra,
});
const asset = (id, kind, stageId = null, extra = {}) => ({
  id, projectId: 'p', stageId, kind, name: id, mime: 'application/octet-stream', size: 4,
  excluded: undefined, quality: undefined, thumbnailAssetId: undefined, sourceAssetId: undefined,
  image: undefined, meta: undefined, createdAt: 1, ...extra,
});
const calibrated = (sourceStageId, sourceAssetId) => project({
  scaleMethod: 'twoPoint',
  scaleCalibration: {
    factor: 2, modelDistance: 5, measuredDistance: 10, unit: 'mm',
    pointA: [0, 0, 0], pointB: [3, 4, 0], sourceStageId, sourceAssetId, updatedAt: 1,
  },
});

const namesOf = (manifest) => ['project.json', ...manifest.assets.map((a) => `assets/${a.id}`)];
/** エクスポートの組み立て → JSON → インポートの検証、を通す。 */
function roundTrip(proj, stages, assets) {
  const manifest = parseManifest(JSON.parse(JSON.stringify(buildManifest(proj, stages, assets, 10))));
  const assetById = validateManifestReferences(manifest, namesOf(manifest));
  return { manifest, assetById };
}
const rejects = (proj, stages, assets, message) =>
  assert.throws(() => roundTrip(proj, stages, assets), message);

const demoStages = () => [
  stage('dense', 'dense', null, { demo: true, origin: 'demo' }),
  stage('surface', 'surface', 'dense', { demo: true, origin: 'demo' }),
  stage('cleaned1', 'cleaned', 'surface', { demo: true, origin: 'demo' }),
  stage('cleaned2', 'cleaned', 'cleaned1', { demo: true, origin: 'demo', seq: 2 }),
];
const demoAssets = () => [
  asset('cloud', 'pointcloud', 'dense'),
  asset('surfaceMesh', 'mesh', 'surface'),
  asset('cleanedMesh1', 'mesh', 'cleaned1'),
  asset('cleanedMesh2', 'mesh', 'cleaned2'),
];

test('a calibration on any geometry of the demo chain must name the root of its coordinate frame', () => {
  for (const { id } of demoAssets()) {
    roundTrip(calibrated('dense', id), demoStages(), demoAssets());
    for (const wrong of ['surface', 'cleaned1', 'cleaned2']) {
      rejects(calibrated(wrong, id), demoStages(), demoAssets(), /座標系列が一致しません/);
    }
  }
});

test('the legacy dense and surface layout is accepted with version 1 and without optional keys', () => {
  const manifest = {
    format: 'scan2fem-project', version: 1, exportedAt: 10, project: calibrated('dense', 'surfaceMesh'),
    stages: demoStages().slice(0, 2), assets: demoAssets().slice(0, 2),
  };
  const parsed = parseManifest(JSON.parse(JSON.stringify(manifest)));
  assert.equal(parsed.version, 1);
  assert.equal(validateManifestReferences(parsed, namesOf(parsed)).size, 2);
  rejects(calibrated('surface', 'surfaceMesh'), demoStages().slice(0, 2), demoAssets().slice(0, 2),
    /座標系列が一致しません/);
});

test('a cleaned copy of an external mesh keeps the imported stage as its coordinate frame', () => {
  const external = stage('ext', 'surface', null, {
    origin: 'external', inputUnit: 'cm', sourceFileName: 'part.stl',
  });
  const mesh = asset('extMesh', 'mesh', 'ext', { name: 'part.mesh' });
  const stats = Object.fromEntries([
    'outputVertices', 'outputTriangles', 'inputVertices', 'inputTriangles', 'weldedVertices',
    'degenerateTriangles', 'duplicateTriangles', 'removedComponents', 'removedComponentTriangles',
    'flippedTriangles', 'boundaryEdges', 'nonManifoldEdges', 'inconsistentWindingEdges',
  ].map((key) => [key, 0]));
  const cleaned = buildCleanedRecords(
    project(), { asset: mesh, stage: external }, { stats, buffer: new ArrayBuffer(4) },
    { weldToleranceInProjectUnit: 0, scaleFactor: 1 },
    { stageId: 'c', assetId: 'cMesh', seq: 1, createdAt: 2 },
  );
  const stages = [external, cleaned.stage];
  const assets = [mesh, cleaned.asset];
  roundTrip(calibrated('ext', 'cMesh'), stages, assets);
  roundTrip(calibrated('ext', 'extMesh'), stages, assets);
  rejects(calibrated('c', 'cMesh'), stages, assets, /座標系列が一致しません/);
});

test('plane-cut points and surfaces survive the round trip in the frame of the original points', () => {
  const settings = {
    axis: 'z', keepSide: 'less', position: 2, positionInProjectUnit: 4, scaleFactor: 2, plane: axisPlane('z', 2, 'less'),
  };
  const cut = (source, sourceStage, id, stats) => buildPlaneCutRecords(
    project(), { asset: source, stage: sourceStage }, { stats, buffer: new ArrayBuffer(12) }, settings,
    { stageId: id, assetId: `${id}Asset`, seq: 9, createdAt: 2 },
  );
  const [dense] = demoStages();
  const [cloud] = demoAssets();
  const cutCloud = cut(cloud, dense, 'cutCloud', { kind: 'pointcloud', inputPoints: 3, outputPoints: 1, removedPoints: 2 });
  const surface = stage('surface2', 'surface', 'cutCloud', { demo: true, origin: 'demo' });
  const surfaceMesh = asset('surfaceMesh2', 'mesh', 'surface2');
  const cutMesh = cut(surfaceMesh, surface, 'cutMesh', {
    kind: 'mesh', inputVertices: 8, inputTriangles: 12, outputVertices: 8, outputTriangles: 10,
    cutTriangles: 8, removedTriangles: 2, addedVertices: 4, removedVertices: 4,
  });
  const cleaned = stage('cleaned3', 'cleaned', 'cutMesh', { demo: true, origin: 'demo' });
  const stages = [dense, cutCloud.stage, surface, cutMesh.stage, cleaned];
  const assets = [cloud, cutCloud.asset, surfaceMesh, cutMesh.asset, asset('cleanedMesh3', 'mesh', 'cleaned3')];
  for (const { id } of assets) {
    const { manifest } = roundTrip(calibrated('dense', id), stages, assets);
    assert.deepEqual(manifest.stages[1].params, cutCloud.stage.params);
    for (const wrong of ['cutCloud', 'surface2', 'cutMesh']) {
      rejects(calibrated(wrong, id), stages, assets, /座標系列が一致しません/);
    }
  }
});

test('calibration references must be complete, present and point at geometry', () => {
  const run = (proj) => () => roundTrip(proj, demoStages(), [...demoAssets(), asset('note', 'json', 'dense')]);
  assert.doesNotThrow(run(calibrated(undefined, undefined)));
  assert.doesNotThrow(run(calibrated(null, null)));
  assert.throws(run(calibrated('dense', undefined)), /段階とアセットの両方が必要/);
  assert.throws(run(calibrated(null, 'cloud')), /段階とアセットの両方が必要/);
  assert.throws(run(calibrated('gone', 'cloud')), /参照元段階がZIP内にありません/);
  assert.throws(run(calibrated('dense', 'gone')), /参照元アセットがZIP内にありません/);
  assert.throws(run(calibrated('dense', 'note')), /座標系列が一致しません/);
});

test('dangling, self-referencing, cyclic, duplicate and foreign stages are rejected', () => {
  rejects(project(), [stage('a', 'surface', 'gone')], [], /段階「a」の参照元がZIP内にありません/);
  rejects(project(), [stage('a', 'cleaned', 'a')], [], /自分自身を参照/);
  rejects(project(), [stage('a', 'cleaned', 'b'), stage('b', 'cleaned', 'a')], [], /循環しています/);
  rejects(project(), [stage('a', 'dense'), stage('a', 'dense')], [], /重複した段階ID/);
  rejects(project(), [stage('a', 'dense', null, { projectId: 'q' })], [], /段階「a」のプロジェクト参照/);
});

test('assets must be unique, belong to the project and match the ZIP entries exactly', () => {
  const check = (assets, names) => () => {
    // 参照切れの段階を持つアセットは buildManifest が除くため、直接組み立てる。
    const manifest = parseManifest(JSON.parse(JSON.stringify({
      ...buildManifest(project(), [], [], 1), assets,
    })));
    return validateManifestReferences(manifest, names ?? namesOf(manifest));
  };
  const image = asset('i', 'image');
  assert.equal(check([image])().get('i').name, 'i');
  assert.throws(check([image, image]), /重複したアセットID/);
  assert.throws(check([asset('i', 'image', null, { projectId: 'q' })]), /アセット「i」のプロジェクト参照/);
  assert.throws(check([asset('i', 'mesh', 'gone')]), /段階参照がZIP内にありません/);
  assert.throws(check([image], ['project.json']), /参照されない項目/);
  assert.throws(check([image], ['project.json', 'assets/other']), /参照されない項目/);
  assert.throws(check([image], ['project.json', 'assets/i', 'assets/x']), /参照されない項目/);
});

test('validation order is stable: ZIP entries are checked before calibration and thumbnails', () => {
  const manifest = buildManifest(
    calibrated('gone', 'gone'), [], [asset('i', 'image', null, { thumbnailAssetId: 'gone' })], 1,
  );
  assert.throws(() => validateManifestReferences(manifest, ['project.json']), /参照されない項目/);
  assert.throws(() => validateManifestReferences(manifest, namesOf(manifest)), /参照元段階/);
  manifest.project = project();
  assert.throws(() => validateManifestReferences(manifest, namesOf(manifest)), /サムネイル参照/);
});

test('thumbnails and originals must reference each other within the same stage', () => {
  const frames = [stage('f', 'frames')];
  const original = (extra) => asset('i', 'frame', 'f', { thumbnailAssetId: 't', ...extra });
  const thumb = (extra) => asset('t', 'thumbnail', 'f', { sourceAssetId: 'i', ...extra });
  assert.equal(roundTrip(project(), frames, [original(), thumb()]).assetById.size, 2);
  rejects(project(), frames, [original()], /「i」のサムネイル参照が不正/);
  rejects(project(), frames, [original(), thumb({ kind: 'image' })], /「i」のサムネイル参照が不正/);
  rejects(project(), frames, [original(), thumb({ stageId: null })], /「i」のサムネイル参照が不正/);
  rejects(project(), frames, [original(), thumb({ sourceAssetId: 'x' })], /「i」のサムネイル参照が不正/);
  rejects(project(), frames, [original({ kind: 'json' }), thumb()], /「i」のサムネイル参照が不正/);
  rejects(project(), frames, [original({ thumbnailAssetId: undefined }), thumb()], /「t」の原画参照が不正/);
  rejects(project(), frames, [thumb({ sourceAssetId: undefined })], /「t」の原画参照が不正/);
});

test('a frame may lose its video, but may not point at anything else', () => {
  const frame = asset('f', 'frame', null, { sourceAssetId: 'v' });
  roundTrip(project(), [], [asset('v', 'video'), frame]);
  roundTrip(project(), [], [frame]);
  rejects(project(), [], [asset('v', 'image'), frame], /抽出元参照が不正/);
  rejects(project(), [], [asset('v', 'video'), asset('i', 'image', null, { sourceAssetId: 'v' })],
    /不正な原画参照/);
});

test('running stages are left out of exports and closed as failed when an old ZIP contains one', () => {
  const stages = [stage('r', 'frames', null, { status: 'running', note: 'メモ' }), stage('d', 'dense')];
  const assets = [asset('partial', 'frame', 'r'), asset('cloud', 'pointcloud', 'd'), asset('v', 'video')];
  const { manifest } = roundTrip(project(), stages, assets);
  assert.deepEqual(manifest.stages.map((s) => s.id), ['d']);
  assert.deepEqual(manifest.assets.map((a) => a.id), ['cloud', 'v']);

  const legacy = parseManifest(JSON.parse(JSON.stringify({ ...manifest, version: 1, stages, assets })));
  validateManifestReferences(legacy, namesOf(legacy));
  const [closed, ready] = legacy.stages.map(closeRunningStage);
  assert.equal(closed.status, 'failed');
  assert.equal(closed.note, 'メモ / 実行途中に出力されたZIPのため中断扱い');
  assert.equal(legacy.stages[0].status, 'running');
  assert.equal(ready, legacy.stages[1]);
});

test('the schema rejects unknown keys, unknown enum values and non-finite numbers', () => {
  const valid = () => JSON.parse(JSON.stringify(
    buildManifest(calibrated('dense', 'cloud'), demoStages(), demoAssets(), 10),
  ));
  const cases = [
    [(m) => { m.extra = 1; }, /「ルート\.extra」/],
    [(m) => { m.format = 'other'; }, /対応していない形式/],
    [(m) => { m.version = 3; }, /新しい形式/],
    [(m) => { m.exportedAt = -1; }, /「exportedAt」/],
    [(m) => { m.stages = {}; }, /構造が不正/],
    [(m) => { m.project.extra = 1; }, /「project\.extra」/],
    [(m) => { m.project.unit = 'inch'; }, /「project\.unit」/],
    [(m) => { m.project.approxSize.w = Infinity; }, /「project\.approxSize\.w」/],
    [(m) => { m.project.scaleCalibration.factor = 3; }, /「project\.scaleCalibration\.factor」/],
    [(m) => { m.project.scaleCalibration.pointB[0] = 30; }, /「project\.scaleCalibration\.modelDistance」/],
    [(m) => { m.stages[1].kind = 'other'; }, /「stages\[1\]\.kind」/],
    [(m) => { m.stages[0].status = 'paused'; }, /「stages\[0\]\.status」/],
    [(m) => { m.stages[0].seq = 0; }, /「stages\[0\]\.seq」/],
    [(m) => { m.stages[0].origin = 'external'; }, /「stages\[0\]」/],
    [(m) => { m.stages[0].params = { a: [{ b: Infinity }] }; }, /「stages\[0\]\.params\.a\[0\]\.b」/],
    [(m) => { m.stages[0].stats = { 点数: NaN }; }, /「stages\[0\]\.stats\.点数」/],
    [(m) => { m.assets[0].extra = 1; }, /「assets\[0\]\.extra」/],
    [(m) => { m.assets[0].kind = 'other'; }, /「assets\[0\]\.kind」/],
    [(m) => { m.assets[0].size = 1.5; }, /「assets\[0\]\.size」/],
  ];
  assert.doesNotThrow(() => parseManifest(valid()));
  for (const [mutate, message] of cases) {
    const manifest = valid();
    mutate(manifest);
    assert.throws(() => parseManifest(manifest), message);
  }
  assert.throws(() => parseManifest(null), /「ルート」/);
});

test('normalizeImportedStageSequences removes duplicates per kind and keeps the existing order', () => {
  const stages = [
    stage('d3', 'dense', null, { seq: 2, createdAt: 3 }),
    stage('d1', 'dense', null, { seq: 1, createdAt: 1 }),
    stage('d2', 'dense', null, { seq: 1, createdAt: 2 }),
    stage('s1', 'surface', null, { seq: 3 }),
    stage('s2', 'surface', null, { seq: 3 }),
    stage('c1', 'cleaned', null, { seq: 1 }),
    stage('c5', 'cleaned', null, { seq: 5 }),
  ];
  normalizeImportedStageSequences(stages);
  assert.deepEqual(Object.fromEntries(stages.map((s) => [s.id, s.seq])),
    { d1: 1, d2: 2, d3: 3, s1: 3, s2: 4, c1: 1, c5: 5 });
  assert.equal(stages[0].id, 'd3');
});
