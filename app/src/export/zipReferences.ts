import { remapProjectRecords, type RemappedRecords } from '../db/remapProjectRecords';
import { coordinateStageId } from '../geometry/coordinateFrame';
import type { AssetMeta, Project, Stage } from '../types';
import {
  expectFiniteNumber,
  expectOnlyKeys,
  expectRecord,
  normalizeImportedStageSequences,
  validateAsset,
  validateProject,
  validateStage,
} from './zipSchema';

/**
 * project.json の組み立てと、段階・アセット・校正の相互参照検証、取込レコードの作成。
 * DBやBlobに依存しない純関数だけを置く(本体データの検証は zip.ts)。
 */
export interface Manifest {
  format: 'scan2fem-project';
  version: 1 | 2;
  exportedAt: number;
  project: Project;
  stages: Stage[];
  assets: AssetMeta[];
}

/**
 * 実行中の段階とその成果物を除いてマニフェストを組み立てる。
 * 実行状態(checkpoint)はZIPに含めず、取り込み先で再開できないため。
 */
export function buildManifest(
  project: Project,
  allStages: Stage[],
  allAssets: AssetMeta[],
  exportedAt: number,
): Manifest {
  const stages = allStages.filter((s) => s.status !== 'running');
  const stageIds = new Set(stages.map((s) => s.id));
  const assets = allAssets.filter((a) => a.stageId === null || stageIds.has(a.stageId));
  return { format: 'scan2fem-project', version: 2, exportedAt, project, stages, assets };
}

/** JSONとして読んだ値のスキーマを検証し、既知の項目だけのマニフェストにする。 */
export function parseManifest(parsed: unknown): Manifest {
  const manifestRecord = expectRecord(parsed, 'ルート');
  expectOnlyKeys(
    manifestRecord,
    ['format', 'version', 'exportedAt', 'project', 'stages', 'assets'],
    'ルート',
  );
  if (manifestRecord.format !== 'scan2fem-project') {
    throw new Error('対応していない形式です');
  }
  if (manifestRecord.version !== 1 && manifestRecord.version !== 2) {
    throw new Error('このZIPは新しい形式です。アプリを更新してから再度インポートしてください');
  }
  expectFiniteNumber(manifestRecord.exportedAt, 'exportedAt', { min: 0 });
  if (!Array.isArray(manifestRecord.stages) || !Array.isArray(manifestRecord.assets)) {
    throw new Error('project.json のプロジェクト・段階・アセット構造が不正です');
  }
  validateProject(manifestRecord.project);
  manifestRecord.stages.forEach((stage, index) => validateStage(stage, index));
  manifestRecord.assets.forEach((asset, index) => validateAsset(asset, index));
  return {
    format: 'scan2fem-project',
    version: manifestRecord.version,
    exportedAt: manifestRecord.exportedAt as number,
    project: manifestRecord.project,
    stages: manifestRecord.stages,
    assets: manifestRecord.assets,
  };
}

/**
 * マニフェスト内の相互参照を検証する。entryNames はZIP内の全項目名。
 * 検証済みのアセットをIDで引ける一覧を返す。
 */
export function validateManifestReferences(
  manifest: Manifest,
  entryNames: readonly string[],
): Map<string, AssetMeta> {
  const stageIds = new Set<string>();
  const stageById = new Map<string, Stage>();
  for (const stage of manifest.stages) {
    if (stage.projectId !== manifest.project.id) {
      throw new Error(`段階「${stage.id}」のプロジェクト参照が不正です`);
    }
    if (stageIds.has(stage.id)) {
      throw new Error('project.json に不正または重複した段階IDがあります');
    }
    stageIds.add(stage.id);
    stageById.set(stage.id, stage);
  }
  for (const stage of manifest.stages) {
    if (stage.sourceStageId === stage.id) {
      throw new Error(`段階「${stage.id}」が自分自身を参照しています`);
    }
    if (
      stage.sourceStageId !== undefined &&
      stage.sourceStageId !== null &&
      !stageIds.has(stage.sourceStageId)
    ) {
      throw new Error(`段階「${stage.id}」の参照元がZIP内にありません`);
    }
  }
  for (const stage of manifest.stages) {
    const seen = new Set([stage.id]);
    let current: Stage | undefined = stage;
    while (current?.sourceStageId) {
      if (seen.has(current.sourceStageId)) {
        throw new Error(`段階「${stage.id}」の参照関係が循環しています`);
      }
      seen.add(current.sourceStageId);
      current = stageById.get(current.sourceStageId);
    }
  }

  const assetById = new Map<string, AssetMeta>();
  for (const asset of manifest.assets) {
    if (asset.projectId !== manifest.project.id) {
      throw new Error(`アセット「${asset.name}」のプロジェクト参照が不正です`);
    }
    if (assetById.has(asset.id)) {
      throw new Error('project.json に不正または重複したアセットIDがあります');
    }
    if (asset.stageId !== null && !stageIds.has(asset.stageId)) {
      throw new Error(`アセット「${asset.name}」の段階参照がZIP内にありません`);
    }
    assetById.set(asset.id, asset);
  }
  if (entryNames.length !== manifest.assets.length + 1 ||
      entryNames.some((name) => name !== 'project.json' &&
        !assetById.has(name.slice('assets/'.length)))) {
    throw new Error('ZIPにマニフェストから参照されない項目があります');
  }

  // スキーマ上、校正の参照元は未設定のほか null もあり得るため、文字列かどうかで判定する。
  const calibration = manifest.project.scaleCalibration;
  if (calibration) {
    const hasSourceStage = typeof calibration.sourceStageId === 'string';
    const hasSourceAsset = typeof calibration.sourceAssetId === 'string';
    if (hasSourceStage !== hasSourceAsset) {
      throw new Error('2点校正の参照元は段階とアセットの両方が必要です');
    }
    if (hasSourceStage && !stageIds.has(calibration.sourceStageId as string)) {
      throw new Error('2点校正の参照元段階がZIP内にありません');
    }
    if (hasSourceAsset && !assetById.has(calibration.sourceAssetId as string)) {
      throw new Error('2点校正の参照元アセットがZIP内にありません');
    }
    if (hasSourceStage && hasSourceAsset) {
      const sourceAsset = assetById.get(calibration.sourceAssetId as string)!;
      const assetStage = sourceAsset.stageId ? stageById.get(sourceAsset.stageId) : undefined;
      if (
        !['pointcloud', 'mesh'].includes(sourceAsset.kind) ||
        coordinateStageId(sourceAsset, assetStage, stageById) !== calibration.sourceStageId
      ) {
        throw new Error('2点校正の参照元と座標系列が一致しません');
      }
    }
  }
  for (const asset of manifest.assets) {
    if (asset.thumbnailAssetId) {
      const thumbnail = assetById.get(asset.thumbnailAssetId);
      if (
        !['image', 'frame'].includes(asset.kind) ||
        thumbnail?.kind !== 'thumbnail' ||
        thumbnail.sourceAssetId !== asset.id ||
        thumbnail.stageId !== asset.stageId
      ) {
        throw new Error(`アセット「${asset.name}」のサムネイル参照が不正です`);
      }
    }
    if (asset.kind === 'thumbnail') {
      const source = asset.sourceAssetId ? assetById.get(asset.sourceAssetId) : undefined;
      if (
        !source ||
        !['image', 'frame'].includes(source.kind) ||
        source.thumbnailAssetId !== asset.id ||
        source.stageId !== asset.stageId
      ) {
        throw new Error(`サムネイル「${asset.name}」の原画参照が不正です`);
      }
    } else if (asset.kind === 'frame' && asset.sourceAssetId) {
      // frame → 抽出元video。動画だけ削除済みの参照切れは復元時に外す(buildImportRecords)。
      const source = assetById.get(asset.sourceAssetId);
      if (source && source.kind !== 'video') {
        throw new Error(`フレーム「${asset.name}」の抽出元参照が不正です`);
      }
    } else if (asset.sourceAssetId) {
      throw new Error(`アセット「${asset.name}」に不正な原画参照があります`);
    }
  }
  return assetById;
}

/**
 * 旧形式ZIPに実行中stageが含まれる場合、ジョブ実行状態(checkpoint)は
 * 引き継げないため失敗扱いに変換する(永久に実行中のまま残るのを防ぐ)。
 */
export function closeRunningStage(stage: Stage): Stage {
  if (stage.status !== 'running') return stage;
  return {
    ...stage,
    status: 'failed',
    note: [stage.note, '実行途中に出力されたZIPのため中断扱い'].filter(Boolean).join(' / '),
  };
}

/** 検証済みマニフェストから、全IDを振り直した取込レコードを作る(保存はしない)。 */
export function buildImportRecords(
  manifest: Manifest,
  options: { createId: () => string; timestamp: number },
): RemappedRecords {
  const { project, stages, assets } = remapProjectRecords(
    { ...manifest, stages: manifest.stages.map(closeRunningStage) },
    options.createId,
  );
  // 旧v1実装が出力したZIPには同一(kind, seq)の段階が含まれ得る。そのまま
  // 書き込むとv2の一意index(byProjectKindSeq)に違反してトランザクション
  // 全体がabortし、バックアップを復元できなくなるため、ローカルDB移行
  // (db.ts)と同じ規則でkindごとに再採番する(sortは安定なので同値は
  // マニフェスト記載順を保つ)
  normalizeImportedStageSequences(stages);
  return {
    project: { ...project, name: `${project.name}(インポート)`, updatedAt: options.timestamp },
    stages,
    assets,
  };
}
