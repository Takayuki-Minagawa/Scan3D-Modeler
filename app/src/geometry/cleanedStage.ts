import { db, now, uid } from '../db/db';
import type { AssetMeta, Project, Stage } from '../types';
import { CLEANING_ERRORS, type CleaningOptions } from './cleaning';
import type { CleaningResult } from './cleaningClient';
import type { GeometryAsset } from './repository';

export interface CleaningSettings extends CleaningOptions {
  /** 利用者が指定した、校正後のプロジェクト単位での許容誤差。 */
  weldToleranceInProjectUnit: number;
  /** 指定時に適用されていた校正倍率(未校正は1)。 */
  scaleFactor: number;
}

/** 元段階の由来・デモ表示を引き継いだ、追記用の段階とアセットを作る(保存はしない)。 */
export function buildCleanedRecords(
  project: Pick<Project, 'id' | 'unit'>,
  source: GeometryAsset,
  result: CleaningResult,
  settings: CleaningSettings,
  identity: { stageId: string; assetId: string; seq: number; createdAt: number },
): { stage: Stage; asset: AssetMeta } {
  const { stats } = result;
  const stage: Stage = {
    id: identity.stageId,
    projectId: project.id,
    kind: 'cleaned',
    seq: identity.seq,
    status: 'ready',
    demo: source.stage?.demo,
    origin: source.stage?.origin,
    // 外部取込由来の段階は、入力単位と元ファイル名も揃っている必要がある(ZIP検証)。
    inputUnit: source.stage?.inputUnit,
    sourceFileName: source.stage?.sourceFileName,
    sourceStageId: source.stage?.id ?? null,
    params: { ...settings, unit: project.unit },
    stats: {
      頂点数: stats.outputVertices,
      三角形数: stats.outputTriangles,
      処理前の頂点数: stats.inputVertices,
      処理前の三角形数: stats.inputTriangles,
      溶接した頂点数: stats.weldedVertices,
      除去した退化面数: stats.degenerateTriangles,
      除去した重複面数: stats.duplicateTriangles,
      除去した浮遊成分数: stats.removedComponents,
      除去した浮遊成分の面数: stats.removedComponentTriangles,
      反転した面数: stats.flippedTriangles,
      ...(settings.maxHoleEdges > 0 ? {
        埋めた穴数: stats.filledHoles,
        穴埋めで追加した面数: stats.filledTriangles,
        埋めなかった境界ループ数: stats.unfilledLoops,
        '未処理(非多様体辺に接する)': stats.unfilledNonManifold,
        '未処理(分岐)': stats.unfilledBranched,
        '未処理(向き不整合)': stats.unfilledInconsistentWinding,
        '未処理(辺数超過)': stats.unfilledTooLarge,
        '未処理(三角形化不可)': stats.unfilledNoTriangulation,
      } : null),
      境界辺数: stats.boundaryEdges,
      非多様体辺数: stats.nonManifoldEdges,
      向き不整合辺数: stats.inconsistentWindingEdges,
    },
    createdAt: identity.createdAt,
  };
  const asset: AssetMeta = {
    id: identity.assetId,
    projectId: project.id,
    stageId: stage.id,
    kind: 'mesh',
    name: `${source.asset.name.replace(/(?:_cleaned)?\.[^.]+$/, '')}_cleaned.mesh`,
    mime: 'application/octet-stream',
    size: result.buffer.byteLength,
    meta: { vertices: stats.outputVertices, triangles: stats.outputTriangles, coordinateUnit: project.unit },
    createdAt: identity.createdAt,
  };
  return { stage, asset };
}

/** 段階・アセット・Blobを単一transactionで追記する。元の段階とアセットは変更しない。 */
export async function saveCleanedGeometry(
  project: Project,
  source: GeometryAsset,
  result: CleaningResult,
  settings: CleaningSettings,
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
    throw new Error(CLEANING_ERRORS.source);
  }
  const last = await stages.index('byProjectKindSeq').openCursor(
    IDBKeyRange.bound([project.id, 'cleaned', -Infinity], [project.id, 'cleaned', Infinity]),
    'prev',
  );
  const { stage, asset } = buildCleanedRecords(project, source, result, settings, {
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
