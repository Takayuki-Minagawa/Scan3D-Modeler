import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildImportRecords, parseManifest, validateManifestReferences,
} from '../.test-build/zipReferences.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(deepFreeze);
  return value;
}
const stage = (id, kind, extra = {}) => ({
  id, projectId: 'p', kind, seq: 1, status: 'ready', sourceStageId: null, createdAt: 10, ...extra,
});
const asset = (id, kind, stageId, extra = {}) => ({
  id, projectId: 'p', stageId, kind, name: id, mime: 'x', size: 1, createdAt: 20, ...extra,
});

function fixture() {
  const manifest = parseManifest({
    format: 'scan2fem-project', version: 1, exportedAt: 1,
    project: {
      id: 'p', name: 'P', objectName: '', unit: 'mm', approxSize: { w: 1, h: 1, d: 1 },
      captureMethod: 'video', scaleMethod: 'twoPoint', note: 'memo', createdAt: 1, updatedAt: 2,
      scaleCalibration: {
        factor: 2, modelDistance: 1, measuredDistance: 2, unit: 'mm',
        pointA: [0, 0, 0], pointB: [1, 0, 0],
        sourceStageId: 'dense', sourceAssetId: 'mesh', updatedAt: 5,
      },
    },
    stages: [
      stage('frames', 'frames', { status: 'running' }),
      stage('dense', 'dense'),
      stage('dense2', 'dense', { createdAt: 11 }), // 旧v1の重複seq
      stage('surface', 'surface', { sourceStageId: 'dense' }),
    ],
    assets: [
      asset('video', 'video', null),
      asset('frame', 'frame', 'frames', { sourceAssetId: 'video', thumbnailAssetId: 'thumb' }),
      asset('thumb', 'thumbnail', 'frames', { sourceAssetId: 'frame' }),
      asset('orphan', 'frame', 'frames', { sourceAssetId: 'deletedVideo' }),
      asset('mesh', 'mesh', 'surface'),
    ],
  });
  validateManifestReferences(manifest, ['project.json', ...manifest.assets.map((a) => `assets/${a.id}`)]);
  return deepFreeze(manifest);
}

/** 新しいIDを元のIDへ読み替えて比較できるよう、採番結果との対応を返す。 */
function importRecords(manifest) {
  let n = 0;
  const created = [];
  const records = buildImportRecords(manifest, {
    createId: () => { created.push(`new-${++n}`); return created.at(-1); }, timestamp: 100,
  });
  const newId = Object.fromEntries([
    [manifest.project.id, records.project.id],
    ...manifest.stages.map((s, i) => [s.id, records.stages[i].id]),
    ...records.assets.map((a) => [a.originalId, a.meta.id]),
  ]);
  return { records, newId, created };
}

test('buildImportRecords assigns a unique new ID to every record without touching the manifest', () => {
  const manifest = fixture(); // deepFreeze 済みのため、書き換えれば例外になる
  const before = structuredClone(manifest);
  const { records, newId, created } = importRecords(manifest);
  const all = [records.project.id, ...records.stages.map((s) => s.id), ...records.assets.map((a) => a.meta.id)];
  assert.equal(all.length, 1 + manifest.stages.length + manifest.assets.length);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([...all].sort(), [...created].sort());
  assert.deepEqual(records.assets.map((a) => a.originalId), manifest.assets.map((a) => a.id));
  assert.equal(Object.keys(newId).length, all.length);
  assert.deepEqual(manifest, before);
});

test('buildImportRecords remaps every reference and changes nothing but the documented fields', () => {
  const manifest = fixture();
  const { records, newId: id } = importRecords(manifest);
  const { project } = manifest;
  assert.deepEqual(records.project, {
    ...project, id: id.p, name: 'P(インポート)', updatedAt: 100,
    scaleCalibration: { ...project.scaleCalibration, sourceStageId: id.dense, sourceAssetId: id.mesh },
  });

  const base = { projectId: id.p };
  const [frames, dense, dense2, surface] = manifest.stages;
  assert.deepEqual(records.stages, [
    { ...frames, ...base, id: id.frames, status: 'failed', note: '実行途中に出力されたZIPのため中断扱い' },
    { ...dense, ...base, id: id.dense },
    { ...dense2, ...base, id: id.dense2, seq: 2 },
    { ...surface, ...base, id: id.surface, sourceStageId: id.dense },
  ]);

  const [video, frame, thumb, orphan, mesh] = manifest.assets;
  const { sourceAssetId: _deletedVideo, ...orphanRest } = orphan;
  assert.deepEqual(records.assets.map((a) => a.meta), [
    { ...video, ...base, id: id.video },
    { ...frame, ...base, id: id.frame, stageId: id.frames, sourceAssetId: id.video, thumbnailAssetId: id.thumb },
    { ...thumb, ...base, id: id.thumb, stageId: id.frames, sourceAssetId: id.frame },
    { ...orphanRest, ...base, id: id.orphan, stageId: id.frames },
    { ...mesh, ...base, id: id.mesh, stageId: id.surface },
  ]);
});

test('buildImportRecords keeps a legacy calibration that has no source references', () => {
  const manifest = structuredClone(fixture());
  delete manifest.project.scaleCalibration.sourceStageId;
  delete manifest.project.scaleCalibration.sourceAssetId;
  const { records } = importRecords(deepFreeze(manifest));
  assert.deepEqual(records.project.scaleCalibration, manifest.project.scaleCalibration);
  assert.equal(records.project.scaleMethod, 'twoPoint');
});
