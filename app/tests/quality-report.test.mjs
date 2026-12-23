import test from 'node:test';
import assert from 'node:assert/strict';
import { createQualityReportHtml, qualityReportFileName, stageChain } from '../.test-build/qualityReport.mjs';
import { createGeometryReport, diagnosticScale } from '../.test-build/report.mjs';
import { analyzeGeometry } from '../.test-build/diagnostics.mjs';
import { scaledPositions } from '../.test-build/scale.mjs';

const AT = '2026-12-24T03:04:05.000Z';
const T = Date.parse('2026-12-01T00:00:00Z');
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const indices = new Uint32Array([0, 1, 2]);
const calibration = {
  factor: 2.5, modelDistance: 4, measuredDistance: 10, unit: 'mm',
  pointA: [0, 0, 0], pointB: [4, 0, 0], sourceStageId: 'dense-1', sourceAssetId: 'cloud-1', updatedAt: T,
};
const baseProject = {
  id: 'p1', name: 'ブラケット', objectName: '金具', unit: 'mm', approxSize: { w: 3, h: 2, d: 1 },
  captureMethod: 'photos', scaleMethod: 'twoPoint', note: '1行目\n2行目', createdAt: T, updatedAt: T,
};
const dense = { id: 'dense-1', projectId: 'p1', kind: 'dense', seq: 1, status: 'ready', stats: { 点数: 30 }, sourceStageId: null, createdAt: T };
const surface = { id: 'surface-1', projectId: 'p1', kind: 'surface', seq: 2, status: 'ready', stats: { 頂点数: 9, 三角形数: 3 }, sourceStageId: 'dense-1', createdAt: T };
const cleaned = {
  id: 'cleaned-1', projectId: 'p1', kind: 'cleaned', seq: 3, status: 'ready', sourceStageId: 'surface-1', createdAt: T,
  params: { weldTolerance: 0.01, orient: true }, stats: { 溶接した頂点数: 6 },
};
const images = {
  kept: 12, excluded: 3, resolutionCounts: new Map([['4000×3000', 12]]), cameraCounts: new Map([['ACME X1', 12]]),
  blurryIds: ['a'], missingFocalIds: ['a', 'b'], missingDimensionsIds: [],
};

function build(options = {}) {
  const stages = options.stages ?? [dense, surface, cleaned];
  const stage = stages.at(-1);
  const project = { ...baseProject, ...options.project };
  const entry = {
    asset: { id: 'asset-123456', stageId: stage.id, name: options.assetName ?? 'part_cleaned.mesh', kind: options.kind ?? 'mesh' },
    stage, coordinateStageId: 'dense-1',
  };
  const diagnostics = options.diagnostics ?? analyzeGeometry(
    scaledPositions(positions, diagnosticScale(project, entry).factor), options.kind === 'pointcloud' ? undefined : indices,
  );
  return createQualityReportHtml({
    project, report: createGeometryReport(project, entry, diagnostics, AT), chain: stageChain(stage, stages),
    images: options.images ?? images, language: options.language ?? 'ja', build: { commit: 'abc1234', builtAt: AT },
  });
}
/** 見出しセルに対応する値セルの中身。 */
const cell = (html, label) => {
  const start = html.indexOf(`<th scope="row">${label}</th><td>`);
  assert.notEqual(start, -1, label);
  return html.slice(html.indexOf('<td>', start) + 4, html.indexOf('</td>', start));
};

test('report is a self-contained, deterministic document without external references', () => {
  for (const language of ['ja', 'en']) {
    const html = build({ language });
    assert.equal(build({ language }), html);
    assert.doesNotMatch(html, /http|src=|href=|url\(|@import|<script|<link|<img/i);
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.indexOf('<meta charset="utf-8">') < html.indexOf('<title>'));
    assert.ok(html.includes('@media print') && html.includes('size: A4'));
    assert.ok(html.includes(AT) && html.includes('abc1234'));
    assert.doesNotMatch(html, /undefined|NaN|\[object/);
  }
});

test('every untrusted field is escaped', () => {
  const evil = `</title><script>alert(1)</script><img src=x onerror="alert('x')">&`;
  const html = build({
    project: { name: evil, objectName: evil, note: evil, unit: evil, captureMethod: evil, scaleMethod: evil,
      scaleCalibration: { ...calibration, unit: evil } },
    assetName: evil,
    stages: [{ ...cleaned, sourceStageId: null, kind: evil, seq: evil, origin: 'external', inputUnit: evil, sourceFileName: evil,
      params: { [evil]: evil, nested: { [evil]: [evil] } }, stats: { [evil]: evil } }],
    images: { ...images, resolutionCounts: new Map([[evil, 1]]), cameraCounts: new Map([[evil, 1]]) },
  });
  assert.doesNotMatch(html, /<script|<img/i);
  assert.equal(html.match(/<\/title>/g).length, 1);
  assert.ok(html.includes('&lt;/title&gt;&lt;script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;'));
  // 値を持つタグはテンプレート由来の属性だけになる。
  const tags = html.slice(html.indexOf('</style>')).match(/<[a-z][^>]*>/g);
  assert.ok(tags.every((tag) => /^<[a-z0-9]+( (class|scope)="[a-z]+")?>$/.test(tag)), 'only template tags');
});

test('demo provenance is prominent when any stage in the chain is synthetic', () => {
  assert.doesNotMatch(build(), /デモ/);
  const html = build({ stages: [{ ...dense, demo: true }, surface, cleaned] });
  assert.ok(html.includes('<p class="demo">デモ(合成データ)'));
  assert.ok(html.includes('<title>[デモ] '));
  assert.ok(build({ stages: [{ ...dense, origin: 'demo' }], language: 'en' }).includes('<p class="demo">DEMO (synthetic data)'));
});

test('three calibration states are distinguished and only a matching scale is applied', () => {
  const applied = build({ project: { scaleCalibration: calibration } });
  assert.match(cell(applied, '校正の状態'), /適用済み/);
  assert.equal(cell(applied, 'この形状に適用した倍率'), '×2.5');
  assert.equal(cell(applied, '実測距離'), '10 mm');
  assert.equal(cell(applied, '外接箱 X / Y / Z 寸法'), '2.5 / 2.5 / 0 mm');
  assert.equal(cell(applied, '三角形面積の合計'), '3.125 mm²');

  const other = build({ project: { scaleCalibration: { ...calibration, sourceStageId: 'dense-9' } } });
  assert.match(cell(other, '校正の状態'), /未適用.*別系列/);
  assert.equal(cell(other, 'この形状に適用した倍率'), '×1');
  assert.equal(cell(other, '保存済み校正の倍率'), '×2.5');
  assert.equal(cell(other, '外接箱 X / Y / Z 寸法'), '1 / 1 / 0 mm');

  const none = build();
  assert.match(cell(none, '校正の状態'), /未校正/);
  assert.doesNotMatch(none, /保存済み校正の倍率/);
});

test('findings, skipped checks and point clouds are never confused with a clean result', () => {
  const open = build();
  assert.match(cell(open, '境界辺(1面だけが使う辺)'), /3 件\(要確認\)/);
  assert.equal(cell(open, '重複面'), '0 件(検出なし)');
  assert.match(open, /検出が0件でも、水密性やFEM適合性を保証するものではありません/);

  const diagnostics = {
    ...analyzeGeometry(positions, indices), topologyStatus: 'skipped', topologySkipReason: 'limit', topology: null,
  };
  const limited = build({ diagnostics });
  assert.equal(cell(limited, '境界辺(1面だけが使う辺)'), '未実施(検査上限超過)');
  assert.equal(cell(limited, '退化面(面積0)'), '0 件(検出なし)');
  assert.match(limited, /検査上限\(頂点 200,000・三角形 200,000\)を超えるため/);
  assert.match(limited, /<li>境界辺・非多様体辺・向き不整合・重複面/);
  assert.match(build({ diagnostics, language: 'en' }), /Not performed \(over the inspection limit\)/);

  const cloud = build({ kind: 'pointcloud', stages: [dense] });
  assert.match(cell(cloud, '境界辺(1面だけが使う辺)'), /対象外/);
  assert.match(cell(cloud, '三角形面積の合計'), /対象外/);
});

test('language, unchecked items and disclaimers are present in both languages', () => {
  const ja = build();
  assert.ok(ja.includes('<html lang="ja">'));
  for (const text of ['自己交差', '頂点多様体性', '実形状に対する精度', 'FEM適合性', '四面体メッシュの品質(メッシュ生成が未実装)',
    '安全性の判断をしないでください', '内部構造・空洞・板厚は不明']) assert.ok(ja.includes(text), text);
  const en = build({ language: 'en' });
  assert.ok(en.includes('<html lang="en">'));
  for (const text of ['Self-intersections', 'Vertex manifoldness', 'Accuracy against the physical object', 'FEM suitability',
    'meshing is not implemented', 'safety decisions', 'wall thickness are unknown']) assert.ok(en.includes(text), text);
  assert.doesNotMatch(build({ language: 'en', project: { name: 'Part', objectName: 'Bracket', note: '' } })
    .replace(/<style>[\s\S]*<\/style>/, ''), /[\u3040-\u30ff\u3400-\u9fff]/);
});

test('history lists the chain from oldest to newest and reports missing or cyclic ancestors', () => {
  const html = build();
  const order = ['密点群 #1', 'サーフェス #2', 'クリーニング済みサーフェス #3'].map((text) => html.indexOf(`<td>${text}</td>\n`));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2]);
  assert.match(html, /溶接許容誤差\(保存座標\): 0\.01/);
  assert.match(html, /溶接した頂点数: 6/);
  assert.deepEqual(stageChain(cleaned, [cleaned, dense, surface]), { stages: [dense, surface, cleaned], complete: true });
  assert.deepEqual(stageChain(cleaned, [cleaned, surface]), { stages: [surface, cleaned], complete: false });
  const loop = { ...surface, sourceStageId: 'cleaned-1' };
  assert.deepEqual(stageChain(cleaned, [cleaned, loop]), { stages: [loop, cleaned], complete: false });
  assert.deepEqual(stageChain(undefined, []), { stages: [], complete: false });
  assert.match(build({ stages: [surface, cleaned] }), /履歴を最初までたどれませんでした/);
  // 不正な日時でも生成は失敗しない。
  assert.ok(build({ stages: [{ ...dense, createdAt: 1e300 }] }).includes('<td>—</td>'));
});

test('download name is normalized', () => {
  assert.equal(qualityReportFileName('試作 A', 'demo_surface.mesh', '12345678-aaaa'), '試作 A_demo_surface_12345678_quality-report.html');
  assert.equal(qualityReportFileName('../a\\b:c', '<x>|?*".stl', 'id'), '_a_b_c__x______id_quality-report.html');
  assert.equal(qualityReportFileName('..', '.stl', 'id'), 'project_geometry_id_quality-report.html');
  assert.ok(qualityReportFileName('長'.repeat(500), 'a', 'id').length < 100);
});
