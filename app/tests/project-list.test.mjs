import assert from 'node:assert/strict';
import test from 'node:test';
import { filterProjects, parseProjectSort, sortProjects } from '../.test-build/projectListFilter.mjs';
import {
  buildDuplicateRecords, duplicateProjectName,
} from '../.test-build/duplicateProject.mjs';
import { coordinateStageId } from '../.test-build/coordinateFrame.mjs';

const project = (id, extra = {}) => ({
  id, name: id, objectName: '', unit: 'mm', approxSize: { w: 1, h: 1, d: 1 },
  captureMethod: 'video', scaleMethod: 'later', createdAt: 0, updatedAt: 0, ...extra,
});
const ids = (projects) => projects.map((p) => p.id);

test('filterProjects matches name, object name and note, ignoring case and outer spaces', () => {
  const list = [
    project('a', { name: 'Bracket_01' }),
    project('b', { name: 'x', objectName: 'L型ブラケット' }),
    project('c', { name: 'y', note: '再撮影 BRACKET' }),
    project('d', { name: 'z' }),
  ];
  assert.deepEqual(ids(filterProjects(list, '  bracket ')), ['a', 'c']);
  assert.deepEqual(ids(filterProjects(list, 'ブラケ')), ['b']);
  assert.deepEqual(ids(filterProjects(list, '   ')), ['a', 'b', 'c', 'd']);
  assert.deepEqual(filterProjects(list, 'none'), []);
});

test('sortProjects is deterministic for every order and does not mutate its input', () => {
  const list = Object.freeze([
    project('a', { name: '部品10', createdAt: 3, updatedAt: 1 }),
    project('b', { name: 'いす', createdAt: 1, updatedAt: 3 }),
    project('c', { name: '部品2', createdAt: 2, updatedAt: 2 }),
    project('d', { name: 'あし', createdAt: 2, updatedAt: 2 }),
  ]);
  assert.deepEqual(ids(sortProjects(list, 'updated')), ['b', 'c', 'd', 'a']);
  assert.deepEqual(ids(sortProjects(list, 'created')), ['a', 'c', 'd', 'b']);
  assert.deepEqual(ids(sortProjects(list, 'name')), ['d', 'b', 'c', 'a']);
  const reversed = [...list].reverse();
  for (const sort of ['updated', 'created', 'name']) {
    assert.deepEqual(sortProjects(reversed, sort), sortProjects(list, sort));
  }
  const sameName = [project('z', { name: 'n', updatedAt: 1 }), project('y', { name: 'n', updatedAt: 2 })];
  assert.deepEqual(ids(sortProjects(sameName, 'name')), ['y', 'z']);
});

test('parseProjectSort falls back to the default for unknown stored values', () => {
  assert.equal(parseProjectSort('name'), 'name');
  assert.equal(parseProjectSort(null), 'updated');
  assert.equal(parseProjectSort('bogus'), 'updated');
});

test('duplicateProjectName numbers copies only when the name is taken', () => {
  assert.equal(duplicateProjectName('A', ['A']), 'A (コピー)');
  assert.equal(duplicateProjectName('A', ['A', 'A (コピー)']), 'A (コピー 2)');
  assert.equal(duplicateProjectName('A', ['A', 'A (コピー)', 'A (コピー 2)']), 'A (コピー 3)');
});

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
  return deepFreeze({
    project: project('p', {
      name: 'P', note: 'memo', createdAt: 1, updatedAt: 2, scaleMethod: 'twoPoint',
      scaleCalibration: {
        factor: 2, modelDistance: 1, measuredDistance: 2, unit: 'mm',
        pointA: [0, 0, 0], pointB: [1, 0, 0],
        sourceStageId: 'dense', sourceAssetId: 'cleanedMesh', updatedAt: 5,
      },
    }),
    stages: [
      stage('frames', 'frames'),
      stage('dense', 'dense', { seq: 3 }),
      stage('surface', 'surface', { sourceStageId: 'dense', status: 'failed' }),
      stage('cleaned', 'cleaned', { sourceStageId: 'surface', createdAt: 11 }),
      stage('busy', 'surface', { seq: 2, status: 'running', sourceStageId: 'dense' }),
      stage('child', 'cleaned', { seq: 2, sourceStageId: 'busy' }),
    ],
    assets: [
      asset('video', 'video', null),
      asset('image', 'image', null, { thumbnailAssetId: 'imageThumb', excluded: true }),
      asset('imageThumb', 'thumbnail', null, { sourceAssetId: 'image' }),
      asset('frame', 'frame', 'frames', { sourceAssetId: 'video', thumbnailAssetId: 'frameThumb' }),
      asset('frameThumb', 'thumbnail', 'frames', { sourceAssetId: 'frame' }),
      asset('orphanFrame', 'frame', 'frames', { sourceAssetId: 'deletedVideo' }),
      asset('points', 'pointcloud', 'dense'),
      asset('cleanedMesh', 'mesh', 'cleaned'),
      asset('busyMesh', 'mesh', 'busy'),
      asset('childMesh', 'mesh', 'child'),
    ],
  });
}

function duplicate(source, existingNames = [source.project.name]) {
  let n = 0;
  const copy = buildDuplicateRecords(source, {
    existingNames, createId: () => `new-${++n}`, timestamp: 100,
  });
  const byOriginal = new Map(copy.assets.map(({ originalId, meta }) => [originalId, meta]));
  const stageOf = (kind, seq = 1) => copy.stages.find((s) => s.kind === kind && s.seq === seq);
  return { copy, byOriginal, stageOf };
}

test('buildDuplicateRecords assigns unique new IDs everywhere and leaves the source untouched', () => {
  const source = fixture();
  const before = structuredClone(source);
  const { copy } = duplicate(source);
  const newIds = [copy.project.id, ...copy.stages.map((s) => s.id), ...copy.assets.map((a) => a.meta.id)];
  assert.equal(new Set(newIds).size, newIds.length);
  assert.ok(newIds.every((id) => /^new-\d+$/.test(id)));
  assert.ok([...copy.stages, ...copy.assets.map((a) => a.meta)].every((r) => r.projectId === copy.project.id));
  assert.deepEqual(source, before);

  // No old ID survives anywhere in the new records, including nested references.
  const values = [];
  const oldIds = new Set([source.project.id, ...source.stages.map((s) => s.id), ...source.assets.map((a) => a.id)]);
  JSON.stringify([copy.project, copy.stages, copy.assets.map((a) => a.meta)], (key, value) => {
    if (/id$/i.test(key) && typeof value === 'string') values.push(value);
    return value;
  });
  assert.ok(values.length > newIds.length);
  assert.ok(values.every((id) => !oldIds.has(id)));
});

test('buildDuplicateRecords keeps history order and refreshes only the project timestamps', () => {
  const { copy, byOriginal, stageOf } = duplicate(fixture(), ['P', 'P (コピー)']);
  assert.equal(copy.project.name, 'P (コピー 2)');
  assert.equal(copy.project.note, 'memo');
  assert.equal(copy.project.createdAt, 100);
  assert.equal(copy.project.updatedAt, 100);
  assert.equal(stageOf('dense', 3).createdAt, 10);
  assert.equal(stageOf('cleaned').createdAt, 11);
  assert.equal(stageOf('surface').status, 'failed');
  assert.equal(byOriginal.get('image').createdAt, 20);
  assert.equal(byOriginal.get('image').excluded, true);
});

test('buildDuplicateRecords remaps stage chains, thumbnails, video sources and calibration', () => {
  const { copy, byOriginal, stageOf } = duplicate(fixture());
  assert.equal(stageOf('dense', 3).sourceStageId, null);
  assert.equal(stageOf('surface').sourceStageId, stageOf('dense', 3).id);
  assert.equal(stageOf('cleaned').sourceStageId, stageOf('surface').id);

  for (const [original, thumbnail] of [['image', 'imageThumb'], ['frame', 'frameThumb']]) {
    assert.equal(byOriginal.get(original).thumbnailAssetId, byOriginal.get(thumbnail).id);
    assert.equal(byOriginal.get(thumbnail).sourceAssetId, byOriginal.get(original).id);
  }
  assert.equal(byOriginal.get('image').stageId, null);
  assert.equal(byOriginal.get('frame').stageId, stageOf('frames').id);
  assert.equal(byOriginal.get('frame').sourceAssetId, byOriginal.get('video').id);
  assert.equal('sourceAssetId' in byOriginal.get('orphanFrame'), false);

  const calibration = copy.project.scaleCalibration;
  assert.equal(copy.droppedCalibration, false);
  assert.equal(calibration.factor, 2);
  assert.equal(calibration.sourceAssetId, byOriginal.get('cleanedMesh').id);
  // The calibration must still resolve to the copied mesh's own coordinate frame.
  const stages = new Map(copy.stages.map((s) => [s.id, s]));
  assert.equal(
    coordinateStageId(byOriginal.get('cleanedMesh'), stageOf('cleaned'), stages),
    calibration.sourceStageId,
  );
});

test('buildDuplicateRecords excludes running stages with their assets and detaches their children', () => {
  const { copy, byOriginal, stageOf } = duplicate(fixture());
  assert.equal(copy.excludedRunningStages, 1);
  assert.equal(stageOf('surface', 2), undefined);
  assert.equal(byOriginal.has('busyMesh'), false);
  assert.equal(stageOf('cleaned', 2).sourceStageId, null);
  assert.equal(byOriginal.get('childMesh').stageId, stageOf('cleaned', 2).id);
});

test('buildDuplicateRecords drops a calibration whose source is not copied and keeps a legacy one', () => {
  const source = fixture();
  const withCalibration = (extra) => ({
    ...source,
    project: { ...source.project, scaleCalibration: { ...source.project.scaleCalibration, ...extra } },
  });
  const dropped = duplicate(withCalibration({ sourceStageId: 'busy', sourceAssetId: 'busyMesh' })).copy;
  assert.equal(dropped.droppedCalibration, true);
  assert.equal('scaleCalibration' in dropped.project, false);
  assert.equal(dropped.project.scaleMethod, 'later');

  const legacy = duplicate(withCalibration({ sourceStageId: undefined, sourceAssetId: undefined })).copy;
  assert.equal(legacy.droppedCalibration, false);
  assert.equal(legacy.project.scaleCalibration.factor, 2);
  assert.equal(legacy.project.scaleCalibration.sourceStageId, undefined);
});
