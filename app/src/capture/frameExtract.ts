import { addAsset, getAsset, getAssetBlob, listAssets, updateAsset } from '../db/assets';
import { uid } from '../db/db';
import { createStage, getStage, setStageStatus } from '../db/stages';
import { scoreImageData, thumbDiff, DEFAULT_BLUR_THRESHOLD } from '../jobs/blurClient';
import { throwIfStopped, type JobContext } from '../jobs/runner';
import { JobTextError, jobText } from '../jobs/text';
import type { AssetMeta } from '../types';
import {
  blobToImageData,
  bitmapToImageData,
  canvasToBlob,
  createThumbnailFromSource,
} from './imageUtil';

/**
 * 動画からのキーフレーム抽出エンジン(作業計画 1B-3)。
 * - 一定間隔でシークしながらフレームを取得
 * - ブレ判定(Workerでラプラシアン分散)
 * - 直前採用フレームとの重複判定(縮小グレー画像の平均絶対差)
 * - 1フレーム処理ごとにチェックポイント保存 → 中断後は続きから再開
 *   (保存直後・チェックポイント前に落ちたフレームは、再開時に照合して再利用する)
 */
export interface ExtractParams {
  videoAssetId: string;
  stepMs: number;
  blurThreshold: number;
  [key: string]: unknown;
}

export interface ExtractCheckpoint {
  stageId: string;
  nextMs: number;
  kept: number;
  scanned: number;
  /** 直前に採用した鮮明フレームの縮小画(採用系の重複判定基準) */
  lastThumb: Float32Array | null;
  /** 直前に保存したブレフレームの縮小画(ブレ画像同士の重複判定基準) */
  lastBlurThumb?: Float32Array | null;
}

const DEDUP_DIFF_THRESHOLD = 2.0;

/** 段階に保存済みで、チェックポイントには未反映のフレーム。キーは動画内時刻(ms)。 */
export function unrecordedFrames(
  cp: Pick<ExtractCheckpoint, 'stageId' | 'nextMs'>,
  assets: AssetMeta[],
): Map<number, AssetMeta> {
  const frames = new Map<number, AssetMeta>();
  for (const asset of assets) {
    const timeMs = asset.meta?.timeMs;
    if (
      asset.kind === 'frame' &&
      asset.stageId === cp.stageId &&
      typeof timeMs === 'number' &&
      timeMs >= Math.round(cp.nextMs)
    ) {
      frames.set(timeMs, asset);
    }
  }
  return frames;
}

/**
 * 1コマ分の採否を決め、必要なら save() で保存してからチェックポイントを進める。
 * saved(前回保存済みの同じコマ)があれば保存せず、保存時と同じ状態遷移だけを行う。
 *
 * 重複判定は2系統の基準で行う:
 * - 採用の基準(lastThumb)は「直前に採用した鮮明フレーム」のみ。
 *   ブレ除外フレームを基準にすると、同じ構図でピントの合った次の
 *   フレームまで重複扱いになって良品を失うため
 * - ブレフレーム同士は直前に保存したブレフレーム(lastBlurThumb)とも
 *   比較する。これがないと全編ブレの動画で毎コマ全解像度JPEGを
 *   保存し続け、端末の保存容量を使い切ってしまうため
 */
export async function advanceFrame(
  cp: ExtractCheckpoint,
  frame: { t: number; stepMs: number; sharp: boolean; thumb: Float32Array },
  saved: Pick<AssetMeta, 'quality'> | undefined,
  save: () => Promise<void>,
): Promise<void> {
  const { thumb } = frame;
  // 保存済みなら、一覧に残っている判定結果と採用数を一致させる
  const sharp = saved?.quality?.sharp ?? frame.sharp;
  const dupOfSharp =
    cp.lastThumb !== null && thumbDiff(cp.lastThumb, thumb) < DEDUP_DIFF_THRESHOLD;
  const dupOfBlur =
    !sharp &&
    cp.lastBlurThumb != null &&
    thumbDiff(cp.lastBlurThumb, thumb) < DEDUP_DIFF_THRESHOLD;
  if (saved || (!dupOfSharp && !dupOfBlur)) {
    if (!saved) await save();
    if (sharp) {
      cp.kept++;
      cp.lastThumb = thumb;
      cp.lastBlurThumb = null; // 構図が進んだためブレ側の基準はリセット
    } else {
      // ブレフレームは参考用に除外印付きで保存するだけで、
      // 採用数にも採用側の重複基準にも含めない
      cp.lastBlurThumb = thumb;
    }
  }
  cp.scanned++;
  cp.nextMs = frame.t + frame.stepMs;
}

/**
 * 出力先のframes段階を用意する。初回は新規作成、再開時は既存の段階を使う。
 * 段階IDの記録(checkpoint・ジョブ)を作成より先に済ませ、どこで落ちても
 * 再開時は同じ段階を使い、中止・失敗時はrunnerがrunningの段階を閉じられるようにする。
 * 段階にはフレームが追記されていくため、残っている段階は消さずに使い続ける。
 */
export async function openFramesStage(
  ctx: Pick<
    JobContext<ExtractParams, ExtractCheckpoint>,
    'job' | 'checkpoint' | 'saveCheckpoint' | 'bindStage'
  >,
  stage: { params: Record<string, unknown>; note: string },
  store: { getStage: typeof getStage; createStage: typeof createStage } = { getStage, createStage },
): Promise<ExtractCheckpoint> {
  let cp = ctx.checkpoint;
  if (!cp) {
    cp = {
      stageId: uid(),
      nextMs: 0,
      kept: 0,
      scanned: 0,
      lastThumb: null,
      lastBlurThumb: null,
    };
    await ctx.saveCheckpoint(cp);
  }
  await ctx.bindStage(cp.stageId); // 冪等
  if (!(await store.getStage(cp.stageId))) {
    await store.createStage(ctx.job.projectId, 'frames', { ...stage, id: cp.stageId });
  }
  return cp;
}

/** 抽出ループが使う動画・保存先。DOMとDBをここに閉じ込め、ループをNodeでも検査できるようにする。 */
export interface FrameIo {
  durationMs: number;
  /** 保存済みフレームの一覧(再開時の照合用) */
  listFrames: () => Promise<AssetMeta[]>;
  /** 時刻t(ms)のコマを取り出して採点する。続く save() はこのコマを保存する */
  grab: (t: number) => Promise<{ score: number; thumb: Float32Array }>;
  save: (frame: FrameRecord) => Promise<void>;
}

/** 保存するフレームのうち、再開時の照合(unrecordedFrames)と採否に関わる項目。 */
export interface FrameRecord {
  stageId: string;
  kind: 'frame';
  name: string;
  excluded: boolean;
  quality: { blur: number; sharp: boolean };
  meta: { timeMs: number };
}

/** cp の続きから動画の末尾まで抽出し、cp を進める。 */
export async function extractFrames(
  ctx: Pick<
    JobContext<ExtractParams, ExtractCheckpoint>,
    'params' | 'checkpoint' | 'signal' | 'saveCheckpoint' | 'report'
  >,
  cp: ExtractCheckpoint,
  io: FrameIo,
): Promise<void> {
  const { stepMs, blurThreshold } = ctx.params;
  const { durationMs } = io;
  // フレーム保存とチェックポイント保存は別transactionのため、その間に落ちると
  // 「保存済みだが未記録」のフレームが残る。再開時に照合して二重保存を防ぐ
  const savedFrames = ctx.checkpoint
    ? unrecordedFrames(cp, await io.listFrames())
    : new Map<number, AssetMeta>();

  for (let t = cp.nextMs; t <= durationMs; t += stepMs) {
    throwIfStopped(ctx.signal);
    const { score, thumb } = await io.grab(t);
    const sharp = score >= blurThreshold;
    await advanceFrame(cp, { t, stepMs, sharp, thumb }, savedFrames.get(Math.round(t)), () =>
      io.save({
        stageId: cp.stageId,
        kind: 'frame',
        name: `frame_${String(Math.round(t)).padStart(7, '0')}ms.jpg`,
        excluded: !sharp,
        quality: { blur: Math.round(score), sharp },
        meta: { timeMs: Math.round(t) },
      }),
    );
    await ctx.saveCheckpoint(cp);
    ctx.report(
      Math.min(0.999, t / durationMs),
      jobText('message.frameProgress', { kept: cp.kept, scanned: cp.scanned }),
    );
  }
  // 停止契約: 最終フレーム保存中に届いた停止要求もready確定前に観測する
  // (checkpointは全コマ処理済みのため、再開時はループを飛ばして確定だけ行う)
  throwIfStopped(ctx.signal);
}

export async function extractFramesEngine(
  ctx: JobContext<ExtractParams, ExtractCheckpoint>,
): Promise<void> {
  const { videoAssetId, stepMs, blurThreshold } = ctx.params;
  const videoAsset = await getAsset(videoAssetId);
  const blob = await getAssetBlob(videoAssetId);
  if (!videoAsset || !blob) throw new JobTextError(jobText('error.videoNotFound'));

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(blob);
  try {
    video.src = url;
    await waitEvent(video, 'loadedmetadata', 15000);
    const durationMs = (await realDurationSec(video)) * 1000;
    if (!(durationMs > 0)) throw new JobTextError(jobText('error.videoDurationUnavailable'));

    const cp = await openFramesStage(ctx, {
      params: { stepMs, blurThreshold, video: videoAsset.name },
      note: `動画「${videoAsset.name}」から抽出`,
    });

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const c2d = canvas.getContext('2d');
    if (!c2d) throw new JobTextError(jobText('error.canvasUnavailable'));

    await extractFrames(ctx, cp, {
      durationMs,
      listFrames: () => listAssets(ctx.job.projectId, ['frame']),
      grab: async (t) => {
        await seek(video, t / 1000);
        c2d.drawImage(video, 0, 0);
        return scoreImageData(bitmapToImageData(video));
      },
      save: async (frame) => {
        const [frameBlob, thumbnail] = await Promise.all([
          canvasToBlob(canvas, 'image/jpeg', 0.85),
          createThumbnailFromSource(canvas),
        ]);
        await addAsset({
          ...frame,
          projectId: ctx.job.projectId,
          sourceAssetId: videoAssetId,
          blob: frameBlob,
          thumbnail,
          image: { widthPx: canvas.width, heightPx: canvas.height },
          meta: {
            ...frame.meta,
            video: videoAsset.name,
            width: canvas.width,
            height: canvas.height,
          },
        });
      },
    });
    await setStageStatus(cp.stageId, 'ready', { 採用枚数: cp.kept, 検査コマ数: cp.scanned });
    ctx.notifyDataChanged();
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * 取込済み画像の一括ブレ判定エンジン(quality未設定のものだけ処理)。
 * 「未処理のものを探して処理する」構造のため、checkpointなしで自然に再開できる。
 */
export async function scoreImagesEngine(ctx: JobContext): Promise<void> {
  const images = (await listAssets(ctx.job.projectId, ['image', 'frame'])).filter(
    (a) => a.quality?.blur === undefined && a.meta?.scoreSkipped === undefined,
  );
  let done = 0;
  for (const asset of images) {
    throwIfStopped(ctx.signal);
    const blob = await getAssetBlob(asset.id);
    let img: ImageData | null = null;
    if (blob) {
      try {
        img = await blobToImageData(blob);
      } catch {
        // HEIC等、ブラウザがデコードできない原画は保持したまま採点だけをスキップする。
      }
    }
    if (img) {
      const { score } = await scoreImageData(img);
      await updateAsset(asset.id, {
        quality: { blur: Math.round(score), sharp: score >= DEFAULT_BLUR_THRESHOLD },
      });
    } else {
      // 1件の未知形式/欠損で後続JPEGまでfailedにしない。理由は言語非依存で永続化する。
      await updateAsset(asset.id, {
        meta: { ...asset.meta, scoreSkipped: blob ? 'decode-failed' : 'missing-blob' },
      });
    }
    done++;
    ctx.report(done / images.length, jobText('message.scoreProgress', { done, total: images.length }));
  }
}

function waitEvent(el: HTMLMediaElement, name: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new JobTextError(jobText('error.videoLoadTimeout', { event: name })));
    }, timeoutMs);
    const ok = () => {
      cleanup();
      resolve();
    };
    const err = () => {
      cleanup();
      reject(new JobTextError(jobText('error.videoUnsupported')));
    };
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(name, ok);
      el.removeEventListener('error', err);
    };
    el.addEventListener(name, ok);
    el.addEventListener('error', err);
  });
}

/**
 * MediaRecorder製webmは duration が Infinity になることがある(既知のChrome挙動)。
 * 末尾へ大きくシークすると実時間が確定する。
 */
async function realDurationSec(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  video.currentTime = 1e7;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 3000);
    const on = () => {
      if (Number.isFinite(video.duration)) {
        clearTimeout(timer);
        video.removeEventListener('durationchange', on);
        resolve();
      }
    };
    video.addEventListener('durationchange', on);
  });
  const d = Number.isFinite(video.duration) ? video.duration : 0;
  await seek(video, 0);
  return d;
}

function seek(video: HTMLVideoElement, sec: number): Promise<void> {
  return new Promise((resolve) => {
    // 同一位置へのシークでは seeked が発火しないことがあるためタイムアウトで保険
    const timer = setTimeout(done, 2000);
    function done() {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      resolve();
    }
    video.addEventListener('seeked', done);
    video.currentTime = sec;
  });
}
