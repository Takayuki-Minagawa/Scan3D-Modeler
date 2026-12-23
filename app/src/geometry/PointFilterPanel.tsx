import { useEffect, useRef, useState } from 'react';
import { localizeError, type LocalizedError } from '../errorText';
import { useI18n } from '../i18n';
import type { Project } from '../types';
import { Section } from '../ui/common';
import { saveFilteredPointCloud } from './filteredStage';
import { geometryHistoryLabel, geometryOriginLabel } from './labels';
import { parseNumber } from './numberInput';
import {
  isValidPointFilterOptions, POINT_FILTER_ERRORS, POINT_FILTER_MAX_NEIGHBORS, type PointFilterStats,
} from './pointFilter';
import { filterPointCloudBlob } from './pointFilterClient';
import { diagnosticScale } from './report';
import { geometryBlob, type GeometryAsset } from './repository';

const ERROR_EN: Record<string, string> = {
  [POINT_FILTER_ERRORS.options]: 'The point filter settings are invalid.',
  [POINT_FILTER_ERRORS.limit]: 'The point cloud exceeds the filter limit (1,000,000 points).',
  [POINT_FILTER_ERRORS.neighbors]: 'The neighbor count must be smaller than the number of points.',
  [POINT_FILTER_ERRORS.cell]: 'The cell size is too small for the size of this point cloud.',
  [POINT_FILTER_ERRORS.timeout]: 'Point filtering timed out. Try fewer neighbors or a smaller point cloud.',
  [POINT_FILTER_ERRORS.result]: 'The point filter result is invalid.',
  [POINT_FILTER_ERRORS.worker]: 'The point filter worker stopped.',
  [POINT_FILTER_ERRORS.source]: 'The source point cloud was not found, or its unit has changed.',
};

function localizeFilterError(cause: unknown): LocalizedError {
  const ja = cause instanceof Error ? cause.message : String(cause);
  return ERROR_EN[ja] ? { ja, en: ERROR_EN[ja] } : localizeError(cause);
}

export function PointFilterPanel(props: {
  project: Project;
  entries: GeometryAsset[];
  loading: boolean;
  onSaved: () => Promise<void>;
}) {
  const { language, tr } = useI18n();
  const [selectedId, setSelectedId] = useState('');
  const [neighbors, setNeighbors] = useState('16');
  const [sigma, setSigma] = useState('2');
  const [cellSize, setCellSize] = useState('0');
  const [phase, setPhase] = useState<'idle' | 'filtering' | 'saving'>('idle');
  const [error, setError] = useState<LocalizedError | null>(null);
  const [canceled, setCanceled] = useState(false);
  const [saved, setSaved] = useState<{ seq: number; source: GeometryAsset; stats: PointFilterStats } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  // 画面を離れたら計算を止める。保存transactionは開始後に中断しない。
  useEffect(() => () => { controllerRef.current?.abort(); }, []);

  const clouds = props.entries.filter((entry) => entry.asset.kind === 'pointcloud');
  const selected = clouds.find((entry) => entry.asset.id === selectedId) ?? clouds.at(-1);
  const scale = selected ? diagnosticScale(props.project, selected) : undefined;
  const cellValue = parseNumber(cellSize);
  const settings = {
    neighbors: parseNumber(neighbors),
    sigma: parseNumber(sigma),
    // 間引きは保存座標で行うため、校正後の単位で指定された値を戻す。
    cellSize: cellValue / (scale?.factor ?? 1),
    cellSizeInProjectUnit: cellValue,
    scaleFactor: scale?.factor ?? 1,
  };
  const valid = isValidPointFilterOptions(settings);
  const busy = phase !== 'idle';

  async function run() {
    if (!selected || !valid || busy || props.loading) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setSelectedId(selected.asset.id); // 保存後に選択が新しい履歴へ移らないよう固定する
    setPhase('filtering');
    setError(null);
    setSaved(null);
    setCanceled(false);
    try {
      const result = await filterPointCloudBlob(await geometryBlob(selected), settings, controller.signal);
      if (controller.signal.aborted) return;
      setPhase('saving');
      const stage = await saveFilteredPointCloud(props.project, selected, result, settings);
      setSaved({ seq: stage.seq, source: selected, stats: result.stats });
      await props.onSaved();
    } catch (cause) {
      if (!controller.signal.aborted) setError(localizeFilterError(cause));
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setPhase('idle');
      }
    }
  }

  function cancel() {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setPhase('idle');
    setCanceled(true);
  }

  const count = (value: number) => value.toLocaleString();

  return (
    <Section title={tr('点群のフィルタ', 'Point cloud filter')}>
      <p className="hint">{tr(
        '元の点群は変更せず、結果を新しい履歴として保存します。周囲から離れた点(外れ値)を除いた後、セルごとに最初の1点だけを残して間引きます。残った点の座標は動かさないため、元の点群の校正をそのまま使えます。',
        'The original point cloud stays unchanged; the result is saved as new history. Points far from their neighbors (outliers) are removed, then only the first point in each cell is kept. Remaining points do not move, so the original calibration still applies.',
      )}</p>
      <div className="row wrap diagnostics-controls cleaning-controls">
        <label>
          {tr('対象点群（保存履歴）', 'Point cloud to filter (history)')}
          <select value={selected?.asset.id ?? ''} disabled={busy || props.loading || clouds.length === 0} onChange={(event) => { setSelectedId(event.target.value); setError(null); setCanceled(false); }}>
            {clouds.length === 0 && <option value="">{props.loading ? tr('読み込み中…', 'Loading…') : tr('点群なし', 'No point cloud')}</option>}
            {[...clouds].reverse().map((entry) => (
              <option key={entry.asset.id} value={entry.asset.id}>{geometryHistoryLabel(entry, tr, language)}</option>
            ))}
          </select>
        </label>
        <label>
          {tr(`外れ値: 近傍点数 k (1〜${POINT_FILTER_MAX_NEIGHBORS}、0=無効)`, `Outliers: neighbors k (1–${POINT_FILTER_MAX_NEIGHBORS}, 0 = off)`)}
          <input type="number" min="0" max={POINT_FILTER_MAX_NEIGHBORS} step="1" value={neighbors} disabled={busy} onChange={(event) => setNeighbors(event.target.value)} />
        </label>
        <label>
          {tr('外れ値: σ倍率 (小さいほど多く除去)', 'Outliers: σ multiplier (smaller removes more)')}
          <input type="number" min="0" step="any" value={sigma} disabled={busy} onChange={(event) => setSigma(event.target.value)} />
        </label>
        <label>
          {tr(`間引き: セル幅 (${props.project.unit}、0=無効)`, `Thinning: cell size (${props.project.unit}, 0 = off)`)}
          <input type="number" min="0" step="any" value={cellSize} disabled={busy} onChange={(event) => setCellSize(event.target.value)} />
        </label>
        <button className="primary" disabled={!selected || !valid || busy || props.loading} onClick={() => void run()}>
          {phase === 'filtering' ? tr('処理中…', 'Filtering…') : phase === 'saving' ? tr('保存中…', 'Saving…') : tr('フィルタして保存', 'Filter and save')}
        </button>
        {phase === 'filtering' && <button onClick={cancel}>{tr('中止', 'Cancel')}</button>}
      </div>
      {selected && scale && <p className="hint">{tr(
        `対象: ${selected.asset.name} / ${geometryOriginLabel(selected, tr)} / セル幅は倍率 ×${Number(scale.factor.toPrecision(7))} を適用した寸法で指定します。`,
        `Target: ${selected.asset.name} / ${geometryOriginLabel(selected, tr)} / the cell size refers to dimensions at scale ×${Number(scale.factor.toPrecision(7))}.`,
      )}</p>}
      <p className="hint">{tr(
        '外れ値は、k近傍への平均距離が「全体平均+σ倍率×標準偏差」を超える点です。まとまった不要物は残り、細い部分や疎に撮れた部分は除かれることがあります。',
        'Outliers are points whose mean distance to their k neighbors exceeds the overall mean plus σ multiplier × standard deviation. Dense clumps of unwanted points remain, and thin or sparsely captured parts may be removed.',
      )}</p>
      {!valid && <p role="alert" className="warn-box">{tr(
        `近傍点数は0〜${POINT_FILTER_MAX_NEIGHBORS}の整数、σ倍率とセル幅は0以上で入力し、外れ値除去か間引きの少なくとも一方を有効にしてください。`,
        `Enter a whole neighbor count from 0 to ${POINT_FILTER_MAX_NEIGHBORS}, and a σ multiplier and cell size of 0 or more. Enable outlier removal, thinning, or both.`,
      )}</p>}
      {error && <p role="alert" className="warn-box">{tr(error.ja, error.en)}</p>}
      <div role="status" aria-busy={busy}>
        {canceled && <p className="hint">{tr('点群フィルタを中止しました。何も保存していません。', 'Point filtering canceled. Nothing was saved.')}</p>}
        {saved && <>
          <h3>{tr(`フィルタ済み点群 #${saved.seq} として保存しました`, `Saved as filtered point cloud #${saved.seq}`)}</h3>
          <p className="hint">{tr(
            `元の点群: ${saved.source.asset.name} / ${geometryOriginLabel(saved.source, tr)}`,
            `Source: ${saved.source.asset.name} / ${geometryOriginLabel(saved.source, tr)}`,
          )}</p>
          <dl className="diagnostics-grid">
            <div><dt>{tr('点数', 'Points')}</dt><dd>{count(saved.stats.inputPoints)} → {count(saved.stats.outputPoints)}</dd></div>
            <div><dt>{tr('除去した外れ値', 'Removed outliers')}</dt><dd>{count(saved.stats.removedOutliers)}</dd></div>
            <div><dt>{tr('間引いた点', 'Thinned points')}</dt><dd>{count(saved.stats.thinnedPoints)}</dd></div>
          </dl>
        </>}
      </div>
    </Section>
  );
}
