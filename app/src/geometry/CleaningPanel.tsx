import { useEffect, useRef, useState } from 'react';
import { localizeError, type LocalizedError } from '../errorText';
import { useI18n } from '../i18n';
import type { Project } from '../types';
import { Badge, Section } from '../ui/common';
import { saveCleanedGeometry } from './cleanedStage';
import { CLEANING_ERRORS, isValidMaxHoleEdges, type CleaningStats } from './cleaning';
import { cleanGeometryBlob } from './cleaningClient';
import { HOLE_MAX_EDGES } from './holeFilling';
import { geometryHistoryLabel, geometryOriginLabel } from './labels';
import { diagnosticScale } from './report';
import { geometryBlob, type GeometryAsset } from './repository';

const ERROR_EN: Record<string, string> = {
  [CLEANING_ERRORS.options]: 'The cleaning settings are invalid.',
  [CLEANING_ERRORS.limit]: 'The surface exceeds the cleaning limit (200,000 triangles, 600,000 vertices).',
  [CLEANING_ERRORS.filledLimit]: 'Filling holes would exceed 200,000 triangles. Reduce the maximum hole edge count.',
  [CLEANING_ERRORS.tolerance]: 'The tolerance is too small for the size of this geometry. Use 0 (exact match).',
  [CLEANING_ERRORS.empty]: 'No triangles would remain. Reduce the tolerance or the floating-component thresholds.',
  [CLEANING_ERRORS.timeout]: 'Surface cleaning timed out. Try a smaller geometry.',
  [CLEANING_ERRORS.result]: 'The surface cleaning result is invalid.',
  [CLEANING_ERRORS.worker]: 'The surface cleaning worker stopped.',
  [CLEANING_ERRORS.source]: 'The source geometry was not found, or its unit has changed.',
};

function localizeCleaningError(cause: unknown): LocalizedError {
  const ja = cause instanceof Error ? cause.message : String(cause);
  return ERROR_EN[ja] ? { ja, en: ERROR_EN[ja] } : localizeError(cause);
}

/** 空欄は0とみなさず、不正な入力として扱う。 */
function parseNumber(text: string): number {
  return text.trim() ? Number(text) : NaN;
}

export function CleaningPanel(props: {
  project: Project;
  entries: GeometryAsset[];
  loading: boolean;
  onSaved: () => Promise<void>;
}) {
  const { language, tr } = useI18n();
  const [selectedId, setSelectedId] = useState('');
  const [tolerance, setTolerance] = useState('0');
  const [percent, setPercent] = useState('0');
  const [minTriangles, setMinTriangles] = useState('0');
  const [orient, setOrient] = useState(true);
  const [maxHoleEdges, setMaxHoleEdges] = useState('0');
  const [phase, setPhase] = useState<'idle' | 'cleaning' | 'saving'>('idle');
  const [error, setError] = useState<LocalizedError | null>(null);
  const [canceled, setCanceled] = useState(false);
  const [saved, setSaved] = useState<{ seq: number; source: string; stats: CleaningStats; filledHoles: boolean } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  // 画面を離れたら計算を止める。保存transactionは開始後に中断しない。
  useEffect(() => () => { controllerRef.current?.abort(); }, []);

  const meshes = props.entries.filter((entry) => entry.asset.kind === 'mesh');
  const selected = meshes.find((entry) => entry.asset.id === selectedId) ?? meshes.at(-1);
  const scale = selected ? diagnosticScale(props.project, selected) : undefined;
  const toleranceValue = parseNumber(tolerance);
  const percentValue = parseNumber(percent);
  const trianglesValue = parseNumber(minTriangles);
  const holeEdgesValue = parseNumber(maxHoleEdges);
  const valid = Number.isFinite(toleranceValue) && toleranceValue >= 0 &&
    Number.isFinite(percentValue) && percentValue >= 0 && percentValue <= 100 &&
    Number.isSafeInteger(trianglesValue) && trianglesValue >= 0 && isValidMaxHoleEdges(holeEdgesValue);
  const busy = phase !== 'idle';

  async function run() {
    if (!selected || !scale || !valid || busy || props.loading) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const settings = {
      // 溶接は保存座標で行うため、校正後の単位で指定された値を戻す。
      weldTolerance: toleranceValue / scale.factor,
      weldToleranceInProjectUnit: toleranceValue,
      scaleFactor: scale.factor,
      minComponentPercent: percentValue,
      minComponentTriangles: trianglesValue,
      orient,
      maxHoleEdges: holeEdgesValue,
    };
    setSelectedId(selected.asset.id); // 保存後に選択が新しい履歴へ移らないよう固定する
    setPhase('cleaning');
    setError(null);
    setSaved(null);
    setCanceled(false);
    try {
      const result = await cleanGeometryBlob(await geometryBlob(selected), settings, controller.signal);
      if (controller.signal.aborted) return;
      setPhase('saving');
      const stage = await saveCleanedGeometry(props.project, selected, result, settings);
      setSaved({ seq: stage.seq, source: selected.asset.name, stats: result.stats, filledHoles: holeEdgesValue > 0 });
      await props.onSaved();
    } catch (cause) {
      if (!controller.signal.aborted) setError(localizeCleaningError(cause));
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
  const stats = saved?.stats;
  const openEdges = stats ? stats.boundaryEdges + stats.nonManifoldEdges + stats.inconsistentWindingEdges : 0;

  const unfilledReasons = stats ? ([
    [stats.unfilledTooLarge, tr('辺数超過', 'over edge limit')],
    [stats.unfilledBranched, tr('分岐', 'branched')],
    [stats.unfilledNonManifold, tr('非多様体辺に接する', 'touches non-manifold edge')],
    [stats.unfilledInconsistentWinding, tr('向き不整合', 'inconsistent winding')],
    [stats.unfilledNoTriangulation, tr('三角形化不可', 'no usable triangulation')],
  ] as const).filter(([value]) => value > 0).map(([value, label]) => `${label} ${count(value)}`).join(' / ') : '';

  return (
    <Section title={tr('サーフェスのクリーニング', 'Surface cleaning')}>
      <p className="hint">{tr(
        '元の形状は変更せず、結果を新しい履歴として保存します。完全一致または許容誤差内の頂点を溶接し、退化面(面積0)と重複面を除きます。小さな穴の穴埋めは任意です(既定は無効)。自己交差の解消は行いません。',
        'The original geometry stays unchanged; the result is saved as new history. Vertices that match exactly or within the tolerance are welded, and degenerate (zero-area) and duplicate faces are removed. Filling small holes is optional (off by default). Self-intersections are not resolved.',
      )}</p>
      <div className="row wrap diagnostics-controls cleaning-controls">
        <label>
          {tr('対象サーフェス（保存履歴）', 'Surface to clean (history)')}
          <select value={selected?.asset.id ?? ''} disabled={busy || props.loading || meshes.length === 0} onChange={(event) => setSelectedId(event.target.value)}>
            {meshes.length === 0 && <option value="">{props.loading ? tr('読み込み中…', 'Loading…') : tr('サーフェスなし', 'No surface')}</option>}
            {[...meshes].reverse().map((entry) => (
              <option key={entry.asset.id} value={entry.asset.id}>{geometryHistoryLabel(entry, tr, language)}</option>
            ))}
          </select>
        </label>
        <label>
          {tr(`溶接の許容誤差 (${props.project.unit}、0=完全一致)`, `Weld tolerance (${props.project.unit}, 0 = exact)`)}
          <input type="number" min="0" step="any" value={tolerance} disabled={busy} onChange={(event) => setTolerance(event.target.value)} />
        </label>
        <label>
          {tr('浮遊成分: 最大成分比 (%未満を除去、0=無効)', 'Floating parts: remove below % of largest (0 = off)')}
          <input type="number" min="0" max="100" step="any" value={percent} disabled={busy} onChange={(event) => setPercent(event.target.value)} />
        </label>
        <label>
          {tr('浮遊成分: 面数 (未満を除去、0=無効)', 'Floating parts: remove below face count (0 = off)')}
          <input type="number" min="0" step="1" value={minTriangles} disabled={busy} onChange={(event) => setMinTriangles(event.target.value)} />
        </label>
        <label>
          {tr(`穴埋め: 最大辺数 (3〜${HOLE_MAX_EDGES}、0=無効)`, `Fill holes: maximum edges (3–${HOLE_MAX_EDGES}, 0 = off)`)}
          <input type="number" min="0" max={HOLE_MAX_EDGES} step="1" value={maxHoleEdges} disabled={busy} onChange={(event) => setMaxHoleEdges(event.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={orient} disabled={busy} onChange={(event) => setOrient(event.target.checked)} />
          {tr('面の向きを統一', 'Unify face orientation')}
        </label>
        <button className="primary" disabled={!selected || !valid || busy || props.loading} onClick={() => void run()}>
          {phase === 'cleaning' ? tr('処理中…', 'Cleaning…') : phase === 'saving' ? tr('保存中…', 'Saving…') : tr('クリーニングして保存', 'Clean and save')}
        </button>
        {phase === 'cleaning' && <button onClick={cancel}>{tr('中止', 'Cancel')}</button>}
      </div>
      {selected && scale && <p className="hint">{tr(
        `対象: ${selected.asset.name} / ${geometryOriginLabel(selected, tr)} / 許容誤差は倍率 ×${Number(scale.factor.toPrecision(7))} を適用した寸法で指定します。`,
        `Target: ${selected.asset.name} / ${geometryOriginLabel(selected, tr)} / the tolerance refers to dimensions at scale ×${Number(scale.factor.toPrecision(7))}.`,
      )}</p>}
      {orient && <p className="hint">{tr(
        '向きの統一では閉じた殻を外向きにします。面どうしが重なって接する殻(重複面の除去で開く殻)や非多様体辺を挟む部分は対象外です。内部の空洞を内向きの殻で表した形状では、OFFにしてください。',
        'Unifying orientation turns closed shells outward. Shells that touch along coincident faces (opened by duplicate-face removal) and parts across non-manifold edges are not covered. Turn it off if inward shells represent internal cavities.',
      )}</p>}
      {holeEdgesValue !== 0 && <p className="hint">{tr(
        '穴埋めは平坦に近い小さな穴向けです。大きな欠損や曲面の復元には使えません。頂点を追加せずに、分岐のない境界の輪だけを埋めます。本来の開口や板状の形状の外周も、辺数が上限以下なら埋めることがあります。自己交差は検査しません。',
        'Hole filling suits small, nearly flat holes. It cannot restore large missing areas or curved surfaces. Only unbranched boundary loops are filled, without adding vertices. Intended openings and the outer rim of an open sheet may also be filled if they are within the edge limit. Self-intersections are not checked.',
      )}</p>}
      {!valid && <p role="alert" className="warn-box">{tr(
        `許容誤差は0以上、割合は0〜100、面数は0以上の整数、穴の最大辺数は0または3〜${HOLE_MAX_EDGES}の整数で入力してください。`,
        `Enter a tolerance of 0 or more, a percentage from 0 to 100, a whole face count of 0 or more, and a maximum hole edge count of 0 or a whole number from 3 to ${HOLE_MAX_EDGES}.`,
      )}</p>}
      {error && <p role="alert" className="warn-box">{tr(error.ja, error.en)}</p>}
      <div role="status" aria-busy={busy}>
        {canceled && <p className="hint">{tr('クリーニングを中止しました。何も保存していません。', 'Cleaning canceled. Nothing was saved.')}</p>}
        {saved && stats && <>
          <div className="row wrap">
            <h3>{tr(`クリーニング済み #${saved.seq} として保存しました`, `Saved as cleaned surface #${saved.seq}`)}</h3>
            {openEdges > 0 && <Badge tone="warn">{tr('確認が必要な辺あり', 'Edges need review')}</Badge>}
          </div>
          <p className="hint">{tr(`元の形状: ${saved.source}`, `Source: ${saved.source}`)}</p>
          <dl className="diagnostics-grid">
            <div><dt>{tr('頂点数', 'Vertices')}</dt><dd>{count(stats.inputVertices)} → {count(stats.outputVertices)}</dd></div>
            <div><dt>{tr('三角形数', 'Triangles')}</dt><dd>{count(stats.inputTriangles)} → {count(stats.outputTriangles)}</dd></div>
            <div><dt>{tr('溶接した頂点', 'Welded vertices')}</dt><dd>{count(stats.weldedVertices)}</dd></div>
            <div><dt>{tr('除去した退化面 / 重複面', 'Removed degenerate / duplicate faces')}</dt><dd>{count(stats.degenerateTriangles)} / {count(stats.duplicateTriangles)}</dd></div>
            <div><dt>{tr('除去した浮遊成分（面数）', 'Removed floating parts (faces)')}</dt><dd>{count(stats.removedComponents)} ({count(stats.removedComponentTriangles)})</dd></div>
            <div><dt>{tr('残った成分', 'Remaining parts')}</dt><dd>{count(stats.remainingComponents)}</dd></div>
            <div><dt>{tr('反転した面', 'Flipped faces')}</dt><dd>{count(stats.flippedTriangles)}</dd></div>
            {saved.filledHoles && <>
              <div><dt>{tr('埋めた穴（追加した面）', 'Filled holes (added faces)')}</dt><dd>{count(stats.filledHoles)} ({count(stats.filledTriangles)})</dd></div>
              <div><dt>{tr('埋めなかった境界ループ', 'Boundary loops not filled')}</dt><dd>{count(stats.unfilledLoops)}{unfilledReasons && ` (${unfilledReasons})`}</dd></div>
            </>}
            <div><dt>{tr('処理後の境界辺', 'Boundary edges after cleaning')}</dt><dd>{count(stats.boundaryEdges)}</dd></div>
            <div><dt>{tr('処理後の非多様体辺', 'Non-manifold edges after cleaning')}</dt><dd>{count(stats.nonManifoldEdges)}</dd></div>
            <div><dt>{tr('向きが矛盾する辺', 'Edges with inconsistent winding')}</dt><dd>{count(stats.inconsistentWindingEdges)}</dd></div>
          </dl>
          <p className="hint">{tr(
            'これらの件数は校正倍率を掛ける前の保存座標で判定しています。倍率適用後の丸めにより、「形状診断」や出力での件数とわずかに異なる場合があります。境界辺・非多様体辺が0件でも、自己交差などは未検査のため水密性やFEM適合性は保証しません。',
            'These counts use the stored coordinates before the calibration factor. Rounding after scaling can make counts in Diagnostics or exports differ slightly. Zero boundary and non-manifold edges do not certify watertightness or FEM suitability; self-intersections are unchecked.',
          )}</p>
        </>}
      </div>
    </Section>
  );
}
