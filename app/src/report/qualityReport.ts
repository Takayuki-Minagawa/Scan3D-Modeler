import {
  isFilteredPointCloudStage, isPlaneCutStage, PLANE_CUT_OPERATION, POINT_FILTER_OPERATION,
} from '../geometry/coordinateFrame';
import type { diagnoseImageSet } from '../capture/diagnosis';
import type { GeometryReport } from '../geometry/report';
import type { Language } from '../i18n';
import { formatStageStats } from '../jobs/text';
import type { CaptureMethod, Project, ScaleMethod, Stage, StageKind } from '../types';
import { fmtDateTime } from '../ui/misc';
import { approxSizeMismatchRatio } from '../ui/projectValidation';

export interface StageChain {
  /** 古い段階から、対象形状の段階までの順。 */
  stages: Stage[];
  /** 参照先の欠落や循環で、最初の段階までたどれなかった場合はfalse。 */
  complete: boolean;
}

export interface QualityReportInput {
  project: Project;
  /** 作成日時(generatedAt)と、適用済み倍率もここから取る。 */
  report: GeometryReport;
  chain: StageChain;
  /** プロジェクトの画像プール全体の要約。形状の生成元とは限らない。 */
  images: ReturnType<typeof diagnoseImageSet>;
  language: Language;
  build: { commit: string; builtAt: string };
}

/** 対象形状の段階から sourceStageId をさかのぼる。 */
export function stageChain(stage: Stage | undefined, stages: readonly Stage[]): StageChain {
  const byId = new Map(stages.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const chain: Stage[] = [];
  let current = stage;
  while (current) {
    seen.add(current.id);
    chain.unshift(current);
    const parentId: string | null | undefined = current.sourceStageId;
    if (!parentId) return { stages: chain, complete: true };
    current = seen.has(parentId) ? undefined : byId.get(parentId);
  }
  return { stages: chain, complete: false };
}

const safeFilePart = (value: string, fallback: string): string =>
  Array.from(value.replace(/[/\\<>:"|?*\u0000-\u001f\u007f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, ''))
    .slice(0, 60).join('') || fallback;

export function qualityReportFileName(projectName: string, assetName: string, assetId: string): string {
  return `${safeFilePart(projectName, 'project')}_${safeFilePart(assetName.replace(/\.[^.]+$/, ''), 'geometry')}_${
    safeFilePart(assetId.slice(0, 8), 'id')}_quality-report.html`;
}

/** 組み立て済みHTML。これ以外の差し込み値は html タグ関数がすべてエスケープする。 */
class Markup {
  constructor(readonly value: string) {}
}
type Content = string | number | Markup | readonly Content[];

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function render(content: Content): string {
  if (content instanceof Markup) return content.value;
  if (typeof content === 'object') return content.map(render).join('');
  return String(content).replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

function html(parts: TemplateStringsArray, ...values: Content[]): Markup {
  return new Markup(parts.reduce((out, part, i) => out + render(values[i - 1]) + part));
}

const STAGE_NAMES: Record<StageKind, [string, string]> = {
  frames: ['キーフレーム', 'Key frames'],
  sparse: ['カメラ位置推定(SfM)', 'Camera poses (SfM)'],
  dense: ['密点群', 'Dense point cloud'],
  surface: ['サーフェス', 'Surface'],
  cleaned: ['クリーニング済みサーフェス', 'Cleaned surface'],
  femShape: ['FEM用形状', 'FEM shape'],
  mesh: ['四面体メッシュ', 'Tetrahedral mesh'],
};
const CAPTURE_NAMES: Record<CaptureMethod, [string, string]> = {
  video: ['動画', 'Video'],
  photos: ['静止画', 'Photos'],
  mixed: ['動画+静止画', 'Video + photos'],
};
const SCALE_NAMES: Record<ScaleMethod, [string, string]> = {
  marker: ['寸法既知マーカー', 'Marker of known size'],
  knownDimension: ['対象物上の既知寸法', 'Known dimension on the object'],
  twoPoint: ['2点間の実測寸法を後で入力', 'Two-point measurement entered later'],
  later: ['後で設定', 'Set later'],
};
const PARAM_NAMES: Record<string, [string, string]> = {
  weldTolerance: ['溶接許容誤差(保存座標)', 'Weld tolerance (stored coordinates)'],
  weldToleranceInProjectUnit: ['溶接許容誤差(指定値)', 'Weld tolerance (as entered)'],
  scaleFactor: ['処理時の校正倍率', 'Scale factor at processing time'],
  minComponentPercent: ['浮遊成分の下限(最大成分比%)', 'Minimum component size (% of largest)'],
  minComponentTriangles: ['浮遊成分の下限(面数)', 'Minimum component size (faces)'],
  orient: ['面の向きの統一', 'Unify face orientation'],
  maxHoleEdges: ['穴埋めの最大辺数(0=無効)', 'Hole filling: maximum loop edges (0 = off)'],
  operation: ['処理', 'Operation'],
  chunks: ['デモ生成の分割数', 'Demo generation chunks'],
  pointsPerChunk: ['分割あたりの点数', 'Points per chunk'],
  seed: ['デモ生成の乱数シード', 'Demo random seed'],
  neighbors: ['外れ値: 近傍点数 k(0=無効)', 'Outliers: neighbours k (0 = off)'],
  sigma: ['外れ値: σ倍率', 'Outliers: sigma multiplier'],
  cellSize: ['間引きセル幅(保存座標、0=無効)', 'Thinning cell size (stored coordinates, 0 = off)'],
  cellSizeInProjectUnit: ['間引きセル幅(指定値)', 'Thinning cell size (as entered)'],
  axis: ['切断平面の軸', 'Cutting plane axis'],
  keepSide: ['残した側', 'Kept side'],
  position: ['切断位置(保存座標)', 'Cut position (stored coordinates)'],
  positionInProjectUnit: ['切断位置(指定値)', 'Cut position (as entered)'],
  planeNormal: ['切断平面の法線 n(n・p ≥ d を残す)', 'Cutting plane normal n (keeps n·p ≥ d)'],
  planeOffset: ['切断平面の距離 d(保存座標)', 'Cutting plane offset d (stored coordinates)'],
  unit: ['単位', 'Unit'],
};
const PARAM_VALUES: Record<string, [string, string]> = {
  [POINT_FILTER_OPERATION]: ['点群フィルタ', 'Point-cloud filter'],
  [PLANE_CUT_OPERATION]: ['切断平面による削除', 'Plane cut'],
  greater: ['位置以上', 'At or above the position'],
  less: ['位置以下', 'At or below the position'],
};
const UNCHECKED_NAMES: Record<string, [string, string]> = {
  'self-intersections': ['自己交差', 'Self-intersections'],
  'vertex manifoldness': ['頂点多様体性', 'Vertex manifoldness'],
  'outward orientation': ['面が外側を向いているか', 'Outward orientation of faces'],
  'near-coincident vertices': ['近接しているが一致しない頂点', 'Near-coincident vertices'],
  'thin triangle quality': ['細長い三角形の品質', 'Thin triangle quality'],
  'physical accuracy': ['実形状に対する精度', 'Accuracy against the physical object'],
  'FEM suitability': ['FEM適合性', 'FEM suitability'],
};

// 印刷では背景色が落ちるため、注意表示は枠線と太字だけで判別できるようにする。
const STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { max-width: 180mm; margin: 0 auto; padding: 8mm 4mm; background: #fff; color: #1a1a1a; font: 10.5pt/1.6 system-ui, "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif; overflow-wrap: anywhere; }
h1 { margin: 0 0 2mm; font-size: 18pt; line-height: 1.3; }
h2 { margin: 8mm 0 2mm; padding-bottom: 1mm; border-bottom: 1.5pt solid #1a1a1a; font-size: 13pt; break-after: avoid; }
p { margin: 2mm 0; }
.meta { color: #444; font-size: 9pt; }
.demo, .warn { padding: 2mm 3mm; border: 1pt solid #9a5b00; break-inside: avoid; }
.demo { border: 3pt double #b00020; color: #b00020; font-size: 13pt; font-weight: 700; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { padding: 1.2mm 2mm; border: .5pt solid #888; text-align: left; vertical-align: top; }
th { background: #f0f0f0; font-weight: 600; }
.pairs th { width: 38%; }
.history { font-size: 8.5pt; }
.text { white-space: pre-wrap; }
.flag { font-weight: 700; }
ul { margin: 2mm 0; padding-left: 6mm; }
@page { size: A4; margin: 15mm; }
@media print {
  body { max-width: none; padding: 0; }
  thead { display: table-header-group; }
  tr, li { break-inside: avoid; }
}
`;

/**
 * 外部リソースを参照しない、印刷可能な1ファイルのHTMLを返す。
 * 入力はZIP復元に由来し得るため、段階のstats/paramsや列挙値も信頼せずエスケープする。
 */
export function createQualityReportHtml(input: QualityReportInput): string {
  const { project, report, chain, images, language } = input;
  const { diagnostics, scale } = report;
  const { topology } = diagnostics;
  const calibration = project.scaleCalibration;
  const unit = project.unit;
  const locale = language === 'ja' ? 'ja-JP' : 'en-GB';
  const tr = (ja: string, en: string) => language === 'ja' ? ja : en;
  const name = (names: Record<string, [string, string]>, key: string) =>
    Object.hasOwn(names, key) ? tr(...names[key]) : key;
  const number = (value: number) =>
    Number(value.toPrecision(7)).toLocaleString(locale, { maximumSignificantDigits: 7 });
  const count = (value: number) => value.toLocaleString(locale);
  const triple = (values: readonly number[]) => `${values.map(number).join(' / ')} ${unit}`;
  const when = (time: number) => Number.isNaN(new Date(time).getTime()) ? '—' : fmtDateTime(time, language);
  const none = tr('なし', 'None');

  const pairs = (rows: readonly (readonly [string, Content])[]) => html`<table class="pairs"><tbody>${
    rows.map(([label, value]) => html`<tr><th scope="row">${label}</th><td>${value}</td></tr>`)
  }</tbody></table>`;
  const warn = (text: string) => html`<p class="warn">${text}</p>`;
  const list = (items: readonly string[]) => html`<ul>${items.map((item) => html`<li>${item}</li>`)}</ul>`;

  const isDemo = report.source.origin === 'demo' ||
    chain.stages.some((stage) => stage.demo || stage.origin === 'demo');
  const origin = (value: string | undefined, demo?: boolean) =>
    demo || value === 'demo' ? tr('デモ(合成データ)', 'Demo (synthetic data)')
      : value === 'external' ? tr('外部取込', 'External import')
        : value === 'capture' ? tr('撮影データ', 'Captured data')
          : tr('保存データ(由来の記録なし)', 'Stored data (origin not recorded)');

  const target = chain.stages.at(-1);
  const stageName = (stage: Stage) => isFilteredPointCloudStage(stage)
    ? tr('フィルタ済み点群', 'Filtered point cloud')
    : isPlaneCutStage(stage)
      ? stage.kind === 'dense' ? tr('切断済み点群', 'Cut point cloud') : tr('切断済みサーフェス', 'Cut surface')
      : name(STAGE_NAMES, stage.kind);
  const kindLabel = target ? `${stageName(target)} #${target.seq}`
    : report.source.kind === 'mesh' ? tr('サーフェス', 'Surface') : tr('点群', 'Point cloud');
  const title = tr('品質確認レポート', 'Quality check report');

  const scaleStatus = scale.status === 'calibrated' ? tr('適用済み', 'Applied')
    : scale.status === 'different-source'
      ? tr('未適用(保存済み校正は別系列の形状が対象)', 'Not applied (the saved calibration belongs to another geometry)')
      : tr('未校正', 'Not calibrated');
  const scaleRows: [string, Content][] = [
    [tr('校正の状態', 'Calibration status'), html`<span class="flag">${scaleStatus}</span>`],
    [tr('この形状に適用した倍率', 'Scale applied to this geometry'), `×${number(scale.factor)}`],
  ];
  if (calibration) scaleRows.push(
    [tr('保存済み校正の倍率', 'Saved calibration factor'), `×${number(calibration.factor)}`],
    [tr('校正点 A(校正前の座標)', 'Point A (uncalibrated coordinates)'), calibration.pointA.map(number).join(' / ')],
    [tr('校正点 B(校正前の座標)', 'Point B (uncalibrated coordinates)'), calibration.pointB.map(number).join(' / ')],
    [tr('校正前の2点間距離', 'Uncalibrated distance'), number(calibration.modelDistance)],
    [tr('実測距離', 'Measured distance'), `${number(calibration.measuredDistance)} ${calibration.unit}`],
    [tr('校正日時', 'Calibrated at'), when(calibration.updatedAt)],
  );

  const isMesh = report.source.kind === 'mesh';
  const notApplicable = tr('対象外(点群には面がありません)', 'Not applicable (point clouds have no faces)');
  const notChecked = tr('未実施(検査上限超過)', 'Not performed (over the inspection limit)');
  const finding = (value: number | null | undefined): Content => {
    if (!isMesh) return notApplicable;
    if (value === null || value === undefined) return notChecked;
    return value > 0
      ? html`<span class="flag">${tr(`${count(value)} 件(要確認)`, `${count(value)} (needs review)`)}</span>`
      : tr('0 件(検出なし)', '0 (none found)');
  };
  const limitText = tr(
    `頂点 ${count(report.methods.topologyVertexLimit)}・三角形 ${count(report.methods.topologyTriangleLimit)}`,
    `${count(report.methods.topologyVertexLimit)} vertices or ${count(report.methods.topologyTriangleLimit)} triangles`,
  );
  const overLimit = diagnostics.topologySkipReason === 'limit';
  const mismatch = approxSizeMismatchRatio(project.approxSize, diagnostics.bounds.size);

  const counts = (values: ReadonlyMap<string, number>) =>
    [...values].map(([label, n]) => `${label}: ${count(n)}`).join(' / ') || tr('記録なし', 'Not recorded');
  const paramText = (value: unknown): string => typeof value === 'number' ? number(value)
    : typeof value === 'boolean' ? (value ? tr('する', 'Yes') : tr('しない', 'No'))
      : typeof value === 'string' ? name(PARAM_VALUES, value) : JSON.stringify(value) ?? '';

  const historyRow = (stage: Stage) => html`<tr>
<td>${stageName(stage)} #${stage.seq}</td>
<td>${origin(stage.origin, stage.demo)}${stage.sourceFileName ? html`<br>${stage.sourceFileName}` : ''}${
  stage.inputUnit ? html`<br>${tr('入力単位', 'Input unit')}: ${stage.inputUnit}` : ''}</td>
<td>${when(stage.createdAt)}</td>
<td>${Object.entries(stage.params ?? {}).map(([key, value]) =>
  html`<div>${name(PARAM_NAMES, key)}: ${paramText(value)}</div>`)}</td>
<td>${stage.stats ? formatStageStats(stage.stats, language) : '—'}</td>
</tr>`;

  const unchecked = report.unchecked.map((item) => name(UNCHECKED_NAMES, item));
  if (overLimit) unchecked.unshift(tr(
    '境界辺・非多様体辺・向き不整合・重複面(検査上限超過のため未実施)',
    'Boundary edges, non-manifold edges, winding and duplicate faces (over the inspection limit)',
  ));
  unchecked.push(tr('四面体メッシュの品質(メッシュ生成が未実装)', 'Tetrahedral mesh quality (meshing is not implemented)'));

  const demoBanner = html`<p class="demo">${tr(
    'デモ(合成データ) — 実際の対象物を撮影・計測した結果ではありません。',
    'DEMO (synthetic data) — not a capture or measurement of a real object.',
  )}</p>`;

  return html`<!DOCTYPE html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${isDemo ? tr('[デモ] ', '[Demo] ') : ''}${title} - ${project.name}</title>
<style>${new Markup(STYLE)}</style>
</head>
<body>
<header>
<h1>${title}</h1>
<p class="meta">${tr('作成日時', 'Generated')}: ${when(Date.parse(report.generatedAt))} (${report.generatedAt})<br>
Scan2FEM ${tr('版', 'build')}: ${input.build.commit}${input.build.builtAt ? ` (${input.build.builtAt})` : ''}</p>
${isDemo ? demoBanner : ''}
</header>
<main>
<h2>${tr('プロジェクト', 'Project')}</h2>
${pairs([
  [tr('プロジェクト名', 'Project name'), project.name],
  [tr('対象物', 'Object'), project.objectName],
  [tr('単位', 'Unit'), unit],
  [tr('概算寸法(幅 / 高さ / 奥行)', 'Approximate size (W / H / D)'),
    triple([project.approxSize.w, project.approxSize.h, project.approxSize.d])],
  [tr('撮影方法', 'Capture method'), name(CAPTURE_NAMES, project.captureMethod)],
  [tr('スケール設定方法', 'Scale method'), name(SCALE_NAMES, project.scaleMethod)],
  [tr('メモ', 'Notes'), project.note ? html`<div class="text">${project.note}</div>` : none],
])}
<h2>${tr('対象形状と由来', 'Geometry and origin')}</h2>
${pairs([
  [tr('対象形状', 'Geometry'), kindLabel],
  [tr('由来', 'Origin'), origin(report.source.origin, isDemo)],
  [tr('ファイル名', 'File name'), report.source.fileName],
  [tr('入力単位', 'Input unit'), report.source.inputUnit ?? tr('記録なし', 'Not recorded')],
  [tr('形状ID', 'Geometry ID'), report.source.assetId],
])}
<h2>${tr('スケール校正', 'Scale calibration')}</h2>
${pairs(scaleRows)}
${scale.status === 'calibrated' ? '' : warn(tr(
  'この形状には校正を適用していません。以下の寸法と面積は保存座標のままの値です。入力単位と実測寸法を確認してください。',
  'No calibration was applied to this geometry. Dimensions and area below use stored coordinates; check the input unit and measured dimensions.',
))}
<h2>${tr('寸法と規模', 'Dimensions and size')}</h2>
${pairs([
  [tr('外接箱 X / Y / Z 寸法', 'Bounding box X / Y / Z size'), triple(diagnostics.bounds.size)],
  [tr('最小 X / Y / Z', 'Minimum X / Y / Z'), triple(diagnostics.bounds.min)],
  [tr('最大 X / Y / Z', 'Maximum X / Y / Z'), triple(diagnostics.bounds.max)],
  [tr('三角形面積の合計', 'Sum of triangle areas'),
    diagnostics.surfaceArea === null ? notApplicable : `${number(diagnostics.surfaceArea)} ${unit}²`],
  [tr('頂点数', 'Vertices'), count(diagnostics.vertexCount)],
  [tr('三角形数', 'Triangles'), isMesh ? count(diagnostics.triangleCount) : notApplicable],
])}
${mismatch === null ? '' : warn(tr(
  `外接箱の最大寸法は、概算寸法の最大値の約${number(mismatch)}倍です。入力単位・スケール校正・概算寸法を確認してください。`,
  `The largest bounding-box dimension is about ${number(mismatch)}× the largest approximate dimension. Check the input unit, calibration and approximate size.`,
))}
<h2>${tr('水密性の指標', 'Watertightness indicators')}</h2>
${pairs([
  [tr('境界辺(1面だけが使う辺)', 'Boundary edges (one incident face)'), finding(topology?.boundaryEdges)],
  [tr('非多様体辺(3面以上が共有)', 'Non-manifold edges (3+ faces)'), finding(topology?.nonManifoldEdges)],
  [tr('共有辺の向き不整合', 'Inconsistent edge winding'), finding(topology?.inconsistentWindingEdges)],
  [tr('退化面(面積0)', 'Degenerate faces (zero area)'), finding(diagnostics.degenerateTriangles)],
  [tr('重複面', 'Duplicate faces'), finding(topology?.duplicateTriangles)],
])}
${overLimit ? warn(tr(
  `検査上限(${limitText})を超えるため、辺と重複面の検査は未実施です。`,
  `Edge and duplicate-face checks were not performed because the geometry exceeds ${limitText}.`,
)) : ''}
<p>${tr(
  '検出が0件でも、水密性やFEM適合性を保証するものではありません。',
  'Zero findings do not certify watertightness or FEM suitability.',
)}</p>
<h2>${tr('処理履歴', 'Processing history')}</h2>
${chain.stages.length > 0 ? html`<table class="history"><thead><tr>${[
  tr('段階', 'Stage'), tr('由来', 'Origin'), tr('作成日時', 'Created'), tr('処理条件', 'Settings'), tr('結果', 'Results'),
].map((label) => html`<th scope="col">${label}</th>`)}</tr></thead><tbody>${chain.stages.map(historyRow)}</tbody></table>` : ''}
${chain.complete ? '' : warn(tr(
  '元の段階の記録が見つからないため、履歴を最初までたどれませんでした。',
  'The history could not be traced to its first stage because an earlier record is missing.',
))}
<h2>${tr('画像セット(プロジェクト全体)', 'Image set (whole project)')}</h2>
${pairs([
  [tr('採用 / 除外', 'Included / excluded'), `${count(images.kept)} / ${count(images.excluded)}`],
  [tr('採用画像のうちブレ判定あり', 'Included images flagged as blurry'), count(images.blurryIds.length)],
  [tr('採用画像のうち焦点距離(px)なし', 'Included images without focal length (px)'), count(images.missingFocalIds.length)],
  [tr('解像度', 'Resolution'), counts(images.resolutionCounts)],
  [tr('カメラ', 'Camera'), counts(images.cameraCounts)],
])}
${report.source.origin === 'capture' ? '' : html`<p>${tr(
  '画像からの形状再構成は未実装のため、対象形状はこれらの画像から作られたものではありません。',
  'Reconstruction from images is not implemented, so the geometry was not made from these images.',
)}</p>`}
<h2>${tr('検査条件', 'Inspection methods')}</h2>
${list([
  tr('寸法は座標軸に沿った外接箱で、保存されている全頂点を対象とします。', 'Dimensions use an axis-aligned bounding box over all stored vertices.'),
  tr('座標は、由来が一致する校正だけを適用したFloat32値で、形状ファイル出力と同じです。', 'Coordinates are Float32 values with only a source-matched calibration applied, as in geometry file export.'),
  tr('面積は全三角形の合計で、重複や重なりも含みます。', 'Area is the sum of all triangles, including duplicates and overlaps.'),
  tr('退化面は面積が正確に0の面だけを数えます。', 'Degenerate faces are counted only when their area is exactly zero.'),
  tr('辺は、完全に同じ座標の頂点を検査時だけ統合し、面積0の面を除いて集計します。', 'Edge counts weld only exactly equal coordinates for inspection and exclude zero-area faces.'),
  tr('重複面は面の向きを無視し、2枚目以降を数えます。', 'Duplicate faces ignore winding and count the second and later copies.'),
  tr(`辺と重複面の検査上限は、${limitText}です。`, `Edge and duplicate-face checks are skipped above ${limitText}.`),
])}
<h2>${tr('未検査項目', 'Unchecked items')}</h2>
${list(unchecked)}
<h2>${tr('免責', 'Disclaimer')}</h2>
${list([
  tr('本レポートや、この形状を使った解析結果だけで、設計・製造・安全性の判断をしないでください。', 'Do not make design, manufacturing or safety decisions based solely on this report or on analysis results obtained with this geometry.'),
  tr('表面形状だけを扱うため、内部構造・空洞・板厚は不明です。', 'Only the outer surface is covered; internal structure, cavities and wall thickness are unknown.'),
  tr('スケール校正は座標の倍率を合わせるもので、形状の精度を保証しません。', 'Scale calibration adjusts the coordinate scale; it does not guarantee geometric accuracy.'),
])}
${isDemo ? demoBanner : ''}
</main>
</body>
</html>
`.value;
}
