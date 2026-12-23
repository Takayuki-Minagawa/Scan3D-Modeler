import type { AssetMeta, Project, Stage } from '../types';
import { readBrowserStorage } from '../storage/browserStorage';
import { normalizeByteSize } from '../storage/metrics';
import { db, now, uid } from './db';

export const DUPLICATE_ERRORS = {
  running: '実行中のジョブがあります。一時停止または完了させてから複製してください',
  notFound: 'プロジェクトが見つかりません(削除された可能性があります)',
  quota:
    '空き容量が不足しているため複製できません。不要なプロジェクトを削除してから再度お試しください(複製は保存されていません)',
  brokenAsset:
    '本体データが見つからないか保存サイズと一致しないアセットがあるため、複製を中止しました(複製は保存されていません)',
} as const;

export interface ProjectRecords {
  project: Project;
  stages: readonly Stage[];
  assets: readonly AssetMeta[];
}

export interface DuplicatedRecords {
  project: Project;
  stages: Stage[];
  /** 本体(Blob)は originalId のものを meta.id へ複写する。 */
  assets: Array<{ originalId: string; meta: AssetMeta }>;
  /** 実行中(未完了)のため除外した段階数 */
  excludedRunningStages: number;
  /** 参照元が複製対象に含まれず、2点校正を引き継げなかった */
  droppedCalibration: boolean;
}

/** 「<元名> (コピー)」。既存名と重なる場合は「(コピー 2)」以降の連番にする。 */
export function duplicateProjectName(name: string, existingNames: Iterable<string>): string {
  const used = new Set(existingNames);
  let candidate = `${name} (コピー)`;
  for (let n = 2; used.has(candidate); n++) candidate = `${name} (コピー ${n})`;
  return candidate;
}

/**
 * ZIPエクスポートと同じく、再開状態を引き継げない実行中の段階とその成果物を除く。
 * 一時停止中ジョブの段階も running なので、ここで除外される。
 */
function selectDuplicable(
  stages: readonly Stage[],
  assets: readonly AssetMeta[],
): { stages: Stage[]; assets: AssetMeta[] } {
  const kept = stages.filter((stage) => stage.status !== 'running');
  const stageIds = new Set(kept.map((stage) => stage.id));
  return {
    stages: kept,
    assets: assets.filter((asset) => asset.stageId === null || stageIds.has(asset.stageId)),
  };
}

/**
 * 全IDを新規に採番し、プロジェクト内の参照を付け替えた複製レコードを作る(保存はしない)。
 * 複製対象に含まれないレコードへの参照は、参照切れを残さないよう外す。
 * seq と段階・アセットの createdAt は履歴順を保つため維持し、元レコードは変更しない。
 */
export function buildDuplicateRecords(
  source: ProjectRecords,
  options: { existingNames: Iterable<string>; createId: () => string; timestamp: number },
): DuplicatedRecords {
  const { project } = source;
  const { stages, assets } = selectDuplicable(source.stages, source.assets);
  const stageIds = new Map(stages.map((stage) => [stage.id, options.createId()]));
  const assetIds = new Map(assets.map((asset) => [asset.id, options.createId()]));
  const projectId = options.createId();

  const { scaleCalibration: calibration, ...details } = project;
  const copy: Project = {
    ...details,
    id: projectId,
    name: duplicateProjectName(project.name, options.existingNames),
    createdAt: options.timestamp,
    updatedAt: options.timestamp,
  };
  // 参照元のない校正はどの形状にも適用されず、ZIP取込でも拒否されうるため、由来を保てなければ引き継がない。
  const droppedCalibration = Boolean(
    calibration &&
      ((calibration.sourceStageId && !stageIds.has(calibration.sourceStageId)) ||
        (calibration.sourceAssetId && !assetIds.has(calibration.sourceAssetId))),
  );
  if (calibration && !droppedCalibration) {
    copy.scaleCalibration = {
      ...calibration,
      ...(calibration.sourceStageId
        ? { sourceStageId: stageIds.get(calibration.sourceStageId) }
        : null),
      ...(calibration.sourceAssetId
        ? { sourceAssetId: assetIds.get(calibration.sourceAssetId) }
        : null),
    };
  } else if (droppedCalibration) {
    copy.scaleMethod = 'later';
  }

  return {
    project: copy,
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
        stageId: asset.stageId === null ? null : stageIds.get(asset.stageId)!,
      };
      const thumbnail = thumbnailAssetId && assetIds.get(thumbnailAssetId);
      const original = sourceAssetId && assetIds.get(sourceAssetId);
      if (thumbnail) meta.thumbnailAssetId = thumbnail;
      if (original) meta.sourceAssetId = original;
      return { originalId: asset.id, meta };
    }),
    excludedRunningStages: source.stages.length - stages.length,
    droppedCalibration,
  };
}

/** 書き込み前の容量確認。見積もりが取れない環境では省略する(容量不足は書き込み時にも検出する)。 */
async function assertCapacity(projectId: string): Promise<void> {
  const d = await db();
  const [stages, assets, storage] = await Promise.all([
    d.getAllFromIndex('stages', 'byProject', projectId),
    d.getAllFromIndex('assets', 'byProject', projectId),
    readBrowserStorage(),
  ]);
  if (storage.usage === null || storage.quota === null) return;
  const required = selectDuplicable(stages, assets).assets.reduce(
    (sum, asset) => sum + normalizeByteSize(asset.size),
    0,
  );
  if (required > storage.quota - storage.usage) throw new Error(DUPLICATE_ERRORS.quota);
}

export type DuplicateProjectResult = Pick<
  DuplicatedRecords,
  'project' | 'excludedRunningStages' | 'droppedCalibration'
>;

/**
 * プロジェクトを複製する。ジョブレコードは複製しない。
 * 読み出しから書き込みまでを単一transactionで行うため、途中の失敗やタブ終了では
 * 全体が取り消され、半端な複製は残らない。Blobは1件ずつ参照のまま get→put し、
 * 中身をJSのメモリへ展開しない。
 * 注意: transaction内でIndexedDB以外のawaitを挟まないこと(自動コミットされる)。
 */
export async function duplicateProject(projectId: string): Promise<DuplicateProjectResult> {
  await assertCapacity(projectId);
  const d = await db();
  const tx = d.transaction(['projects', 'stages', 'assets', 'blobs', 'jobs'], 'readwrite');
  // 途中でabortしても未処理rejectionにならないよう、先にhandlerを付けておく。
  tx.done.catch(() => undefined);
  try {
    const jobs = await tx.objectStore('jobs').index('byProject').getAll(projectId);
    if (jobs.some((job) => job.status === 'running')) throw new Error(DUPLICATE_ERRORS.running);
    const projects = await tx.objectStore('projects').getAll();
    const project = projects.find((candidate) => candidate.id === projectId);
    if (!project) throw new Error(DUPLICATE_ERRORS.notFound);
    const copy = buildDuplicateRecords(
      {
        project,
        stages: await tx.objectStore('stages').index('byProject').getAll(projectId),
        assets: await tx.objectStore('assets').index('byProject').getAll(projectId),
      },
      { existingNames: projects.map((p) => p.name), createId: uid, timestamp: now() },
    );

    await tx.objectStore('projects').put(copy.project);
    for (const stage of copy.stages) await tx.objectStore('stages').put(stage);
    const blobs = tx.objectStore('blobs');
    for (const { originalId, meta } of copy.assets) {
      const record = await blobs.get(originalId);
      if (!record || record.blob.size !== meta.size) throw new Error(DUPLICATE_ERRORS.brokenAsset);
      await tx.objectStore('assets').put(meta);
      await blobs.put({ assetId: meta.id, blob: record.blob });
    }
    await tx.done;
    return {
      project: copy.project,
      excludedRunningStages: copy.excludedRunningStages,
      droppedCalibration: copy.droppedCalibration,
    };
  } catch (error) {
    // JS側の例外だけではtransactionは取り消されず、書き込み済み分が確定してしまう。
    try {
      tx.abort();
    } catch {
      // すでにabort済み
    }
    await tx.done.catch(() => undefined);
    // 容量不足によるabortでは、個々のrequestがAbortErrorになりtx.errorにだけ理由が残ることがある。
    if ([error, tx.error].some((e) => (e as Error | null)?.name === 'QuotaExceededError')) {
      throw new Error(DUPLICATE_ERRORS.quota);
    }
    throw error;
  }
}
