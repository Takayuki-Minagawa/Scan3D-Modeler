import { db, now, uid } from '../db/db';
import type { AssetMeta, Project, Stage } from '../types';
import { PLANE_CUT_OPERATION } from './coordinateFrame';
import { PLANE_CUT_ERRORS, type CutPlane, type KeepSide, type PlaneAxis } from './planeCut';
import type { PlaneCutResult } from './planeCutClient';
import type { GeometryAsset } from './repository';

export interface PlaneCutSettings {
  axis: PlaneAxis;
  keepSide: KeepSide;
  /** 保存座標での平面の位置。 */
  position: number;
  /** 利用者が指定した、校正後のプロジェクト単位での位置。 */
  positionInProjectUnit: number;
  /** 指定時に適用されていた校正倍率(未校正は1)。 */
  scaleFactor: number;
  /** 保存座標での平面 n・p ≥ d。 */
  plane: CutPlane;
}

const stageKindOf = (source: GeometryAsset) => source.asset.kind === 'mesh' ? 'cleaned' : 'dense';

/** 元段階の由来・デモ表示を引き継いだ、追記用の段階とアセットを作る(保存はしない)。 */
export function buildPlaneCutRecords(
  project: Pick<Project, 'id' | 'unit'>,
  source: GeometryAsset,
  result: PlaneCutResult,
  settings: PlaneCutSettings,
  identity: { stageId: string; assetId: string; seq: number; createdAt: number },
): { stage: Stage; asset: AssetMeta } {
  const { stats } = result;
  const { plane, ...rest } = settings;
  const stage: Stage = {
    id: identity.stageId,
    projectId: project.id,
    kind: stageKindOf(source),
    seq: identity.seq,
    status: 'ready',
    demo: source.stage?.demo,
    origin: source.stage?.origin,
    // 外部取込由来の段階は、入力単位と元ファイル名も揃っている必要がある(ZIP検証)。
    inputUnit: source.stage?.inputUnit,
    sourceFileName: source.stage?.sourceFileName,
    sourceStageId: source.stage?.id ?? null,
    // operation は、点群の座標系列を元の点群へたどる目印でもある。
    params: {
      ...rest,
      planeNormal: [...plane.normal],
      planeOffset: plane.offset,
      operation: PLANE_CUT_OPERATION,
      unit: project.unit,
    },
    stats: stats.kind === 'mesh' ? {
      頂点数: stats.outputVertices,
      三角形数: stats.outputTriangles,
      処理前の頂点数: stats.inputVertices,
      処理前の三角形数: stats.inputTriangles,
      切断した面数: stats.cutTriangles,
      削除した面数: stats.removedTriangles,
      切り口に追加した頂点数: stats.addedVertices,
      削除した頂点数: stats.removedVertices,
    } : {
      点数: stats.outputPoints,
      処理前の点数: stats.inputPoints,
      削除した点数: stats.removedPoints,
    },
    createdAt: identity.createdAt,
  };
  const asset: AssetMeta = {
    id: identity.assetId,
    projectId: project.id,
    stageId: stage.id,
    kind: source.asset.kind,
    name: `${source.asset.name.replace(/(?:_cut)?\.[^.]+$/, '')}_cut.${stats.kind === 'mesh' ? 'mesh' : 'f32'}`,
    mime: 'application/octet-stream',
    size: result.buffer.byteLength,
    meta: stats.kind === 'mesh'
      ? { vertices: stats.outputVertices, triangles: stats.outputTriangles, coordinateUnit: project.unit }
      : { count: stats.outputPoints, coordinateUnit: project.unit },
    createdAt: identity.createdAt,
  };
  return { stage, asset };
}

/** 段階・アセット・Blobを単一transactionで追記する。元の段階とアセットは変更しない。 */
export async function savePlaneCut(
  project: Project,
  source: GeometryAsset,
  result: PlaneCutResult,
  settings: PlaneCutSettings,
): Promise<Stage> {
  if (result.stats.kind !== source.asset.kind) throw new Error(PLANE_CUT_ERRORS.result);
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
    throw new Error(PLANE_CUT_ERRORS.source);
  }
  const kind = stageKindOf(source);
  const last = await stages.index('byProjectKindSeq').openCursor(
    IDBKeyRange.bound([project.id, kind, -Infinity], [project.id, kind, Infinity]),
    'prev',
  );
  const { stage, asset } = buildPlaneCutRecords(project, source, result, settings, {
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
