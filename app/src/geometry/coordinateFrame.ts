import type { AssetMeta, Stage } from '../types';

/** 点群フィルタが追記した段階の params.operation。 */
export const POINT_FILTER_OPERATION = 'pointFilter';
/** 切断平面による削除が追記した段階の params.operation(点群・サーフェス共通)。 */
export const PLANE_CUT_OPERATION = 'planeCut';

/** フィルタ済み点群は種類が元と同じ dense なので、params の目印で判別する。 */
export function isFilteredPointCloudStage(stage: Stage | undefined): boolean {
  return stage?.kind === 'dense' && stage.params?.operation === POINT_FILTER_OPERATION;
}

export function isPlaneCutStage(stage: Stage | undefined): boolean {
  return (stage?.kind === 'dense' || stage?.kind === 'cleaned') && stage.params?.operation === PLANE_CUT_OPERATION;
}

/** 元の点群から座標を動かさずに派生した点群か。目印のない dense は独立した系列として扱う。 */
function isDerivedPointCloudStage(stage: Stage | undefined): boolean {
  return stage?.kind === 'dense' && (isFilteredPointCloudStage(stage) || isPlaneCutStage(stage));
}

/**
 * 形状が使う座標系列の段階ID。サーフェスは生成元の点群の座標系を引き継ぎ、
 * クリーニング・点群フィルタ・平面切断は残す座標を動かさないので、
 * cleaned→…→surface→フィルタ・切断済み点群→…→点群 と連鎖をたどる。
 * 参照先が見つからない・循環している場合は、たどれた最後のIDを返す。
 */
export function coordinateStageId(
  asset: Pick<AssetMeta, 'kind' | 'stageId'>,
  stage: Stage | undefined,
  stageById: ReadonlyMap<string, Stage>,
): string | undefined {
  if (!stage) return asset.stageId ?? undefined;
  if (asset.kind !== 'mesh' && !isDerivedPointCloudStage(stage)) return stage.id;
  const seen = new Set([stage.id]);
  let id = stage.sourceStageId ?? stage.id;
  while (!seen.has(id)) {
    seen.add(id);
    const parent = stageById.get(id);
    const inherits = parent?.kind === 'surface' || parent?.kind === 'cleaned' || isDerivedPointCloudStage(parent);
    if (!inherits || !parent?.sourceStageId) break;
    id = parent.sourceStageId;
  }
  return id;
}

/**
 * 校正の由来照合に使う座標系列。listGeometryAssets の要素を渡す。
 * 系列が未解決の要素では、従来どおり1段だけたどる。
 */
export function scaleSourceForEntry(entry: {
  asset: AssetMeta; stage?: Stage; coordinateStageId?: string;
}): { stageId?: string; assetId: string } {
  return {
    stageId: entry.coordinateStageId ?? coordinateStageId(entry.asset, entry.stage, new Map()),
    assetId: entry.asset.id,
  };
}
