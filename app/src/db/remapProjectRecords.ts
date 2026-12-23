import type { AssetMeta, Project, ScaleCalibration, Stage } from '../types';

export interface ProjectRecords {
  project: Project;
  stages: readonly Stage[];
  assets: readonly AssetMeta[];
}

export interface RemappedRecords {
  project: Project;
  stages: Stage[];
  /** 本体(Blob)は originalId のものを meta.id で保存する。 */
  assets: Array<{ originalId: string; meta: AssetMeta }>;
}

/**
 * プロジェクト一式へ新しいIDを採番し、レコード間の参照を付け替える(ZIP取込と複製で共用)。
 * 渡されたレコードに含まれない相手への参照は、参照切れを残さないよう外す。
 * 参照元を失う2点校正はどの形状にも適用できないため、校正ごと外す(参照元の記録がない旧形式は残す)。
 * 名称・日時・状態などIDと参照以外の値は変えず、元レコードも変更しない。
 */
export function remapProjectRecords(
  { project, stages, assets }: ProjectRecords,
  createId: () => string,
): RemappedRecords {
  const stageIds = new Map(stages.map((stage) => [stage.id, createId()]));
  const assetIds = new Map(assets.map((asset) => [asset.id, createId()]));
  const projectId = createId();

  const { scaleCalibration, ...details } = project;
  const calibration = scaleCalibration && remapCalibration(scaleCalibration, stageIds, assetIds);
  return {
    project: {
      ...details,
      id: projectId,
      ...(calibration ? { scaleCalibration: calibration } : null),
    },
    stages: stages.map((stage) => ({
      ...stage,
      id: stageIds.get(stage.id)!,
      projectId,
      sourceStageId: (stage.sourceStageId && stageIds.get(stage.sourceStageId)) || null,
    })),
    assets: assets.map((asset) => {
      const { thumbnailAssetId, sourceAssetId, ...rest } = asset;
      const meta: AssetMeta = {
        ...rest,
        id: assetIds.get(asset.id)!,
        projectId,
        stageId: (asset.stageId && stageIds.get(asset.stageId)) || null,
      };
      const thumbnail = thumbnailAssetId && assetIds.get(thumbnailAssetId);
      const original = sourceAssetId && assetIds.get(sourceAssetId);
      if (thumbnail) meta.thumbnailAssetId = thumbnail;
      if (original) meta.sourceAssetId = original;
      return { originalId: asset.id, meta };
    }),
  };
}

function remapCalibration(
  calibration: ScaleCalibration,
  stageIds: ReadonlyMap<string, string>,
  assetIds: ReadonlyMap<string, string>,
): ScaleCalibration | undefined {
  const { sourceStageId, sourceAssetId, ...rest } = calibration;
  const stageId = sourceStageId && stageIds.get(sourceStageId);
  const assetId = sourceAssetId && assetIds.get(sourceAssetId);
  if ((sourceStageId && !stageId) || (sourceAssetId && !assetId)) return undefined;
  return {
    ...rest,
    ...(stageId ? { sourceStageId: stageId } : null),
    ...(assetId ? { sourceAssetId: assetId } : null),
  };
}
