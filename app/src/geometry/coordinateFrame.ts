import type { AssetMeta, Stage } from '../types';

/**
 * 形状が使う座標系列の段階ID。サーフェスは生成元の点群の座標系を引き継ぎ、
 * クリーニングは座標を動かさないので、cleaned→…→surface→点群 と連鎖をたどる。
 * 参照先が見つからない・循環している場合は、たどれた最後のIDを返す。
 */
export function coordinateStageId(
  asset: Pick<AssetMeta, 'kind' | 'stageId'>,
  stage: Stage | undefined,
  stageById: ReadonlyMap<string, Stage>,
): string | undefined {
  if (!stage) return asset.stageId ?? undefined;
  if (asset.kind !== 'mesh') return stage.id;
  const seen = new Set([stage.id]);
  let id = stage.sourceStageId ?? stage.id;
  while (!seen.has(id)) {
    seen.add(id);
    const parent = stageById.get(id);
    if ((parent?.kind !== 'surface' && parent?.kind !== 'cleaned') || !parent.sourceStageId) break;
    id = parent.sourceStageId;
  }
  return id;
}

/**
 * viewer/scale.ts の scaleSourceForAsset(asset, stage) の置き換え。listGeometryAssets の要素を渡す。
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
