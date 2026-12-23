import { db, now, uid } from '../db/db';
import type { AssetMeta, Project, Stage } from '../types';
import { POINT_FILTER_OPERATION } from './coordinateFrame';
import { POINT_FILTER_ERRORS, type PointFilterOptions } from './pointFilter';
import type { PointFilterResult } from './pointFilterClient';
import type { GeometryAsset } from './repository';

export interface PointFilterSettings extends PointFilterOptions {
  /** 利用者が指定した、校正後のプロジェクト単位でのセル幅。 */
  cellSizeInProjectUnit: number;
  /** 指定時に適用されていた校正倍率(未校正は1)。 */
  scaleFactor: number;
}

/** 元段階の由来・デモ表示を引き継いだ、追記用の段階とアセットを作る(保存はしない)。 */
export function buildFilteredRecords(
  project: Pick<Project, 'id' | 'unit'>,
  source: GeometryAsset,
  result: PointFilterResult,
  settings: PointFilterSettings,
  identity: { stageId: string; assetId: string; seq: number; createdAt: number },
): { stage: Stage; asset: AssetMeta } {
  const { stats } = result;
  const stage: Stage = {
    id: identity.stageId,
    projectId: project.id,
    kind: 'dense',
    seq: identity.seq,
    status: 'ready',
    demo: source.stage?.demo,
    origin: source.stage?.origin,
    // 外部取込由来の段階は、入力単位と元ファイル名も揃っている必要がある(ZIP検証)。
    inputUnit: source.stage?.inputUnit,
    sourceFileName: source.stage?.sourceFileName,
    sourceStageId: source.stage?.id ?? null,
    // operation は、座標系列を元の点群へたどる目印でもある。
    params: { ...settings, operation: POINT_FILTER_OPERATION, unit: project.unit },
    stats: {
      点数: stats.outputPoints,
      処理前の点数: stats.inputPoints,
      除去した外れ値数: stats.removedOutliers,
      間引いた点数: stats.thinnedPoints,
    },
    createdAt: identity.createdAt,
  };
  const asset: AssetMeta = {
    id: identity.assetId,
    projectId: project.id,
    stageId: stage.id,
    kind: 'pointcloud',
    name: `${source.asset.name.replace(/(?:_filtered)?\.[^.]+$/, '')}_filtered.f32`,
    mime: 'application/octet-stream',
    size: result.buffer.byteLength,
    meta: { count: stats.outputPoints, coordinateUnit: project.unit },
    createdAt: identity.createdAt,
  };
  return { stage, asset };
}

/** 段階・アセット・Blobを単一transactionで追記する。元の段階とアセットは変更しない。 */
export async function saveFilteredPointCloud(
  project: Project,
  source: GeometryAsset,
  result: PointFilterResult,
  settings: PointFilterSettings,
): Promise<Stage> {
  const blob = new Blob([result.buffer], { type: 'application/octet-stream' });
  const tx = (await db()).transaction(['projects', 'stages', 'assets', 'blobs'], 'readwrite');
  const stages = tx.objectStore('stages');
  const [savedProject, savedAsset, savedStage] = await Promise.all([
    tx.objectStore('projects').get(project.id),
    tx.objectStore('assets').get(source.asset.id),
    source.stage ? stages.get(source.stage.id) : undefined,
  ]);
  if (!savedProject || savedProject.unit !== project.unit || savedAsset?.projectId !== project.id ||
      (source.stage && savedStage?.status !== 'ready')) {
    tx.abort();
    await tx.done.catch(() => undefined);
    throw new Error(POINT_FILTER_ERRORS.source);
  }
  const last = await stages.index('byProjectKindSeq').openCursor(
    IDBKeyRange.bound([project.id, 'dense', -Infinity], [project.id, 'dense', Infinity]),
    'prev',
  );
  const { stage, asset } = buildFilteredRecords(project, source, result, settings, {
    stageId: uid(), assetId: uid(), seq: (last?.value.seq ?? 0) + 1, createdAt: now(),
  });
  await Promise.all([
    stages.put(stage),
    tx.objectStore('assets').put(asset),
    tx.objectStore('blobs').put({ assetId: asset.id, blob }),
    tx.done,
  ]);
  return stage;
}
