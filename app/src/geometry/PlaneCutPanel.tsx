import { useEffect, useRef, useState } from 'react';
import { localizeError, type LocalizedError } from '../errorText';
import { useI18n } from '../i18n';
import type { Project } from '../types';
import { Section } from '../ui/common';
import { geometryHistoryLabel, geometryOriginLabel } from './labels';
import { parseNumber } from './numberInput';
import { axisPlane, isUnchangedCut, PLANE_CUT_ERRORS, type PlaneCutStats } from './planeCut';
import { cutGeometryBlob } from './planeCutClient';
import { savePlaneCut } from './planeCutStage';
import { DEFAULT_PLANE_INPUT, PlaneFields, planePositionText, type PlaneBounds, type PlaneInput } from './PlaneFields';
import { diagnosticScale } from './report';
import { geometryBlob, type GeometryAsset } from './repository';
import { inspectGeometryBlob } from './workerClient';

const ERROR_EN: Record<string, string> = {
  [PLANE_CUT_ERRORS.options]: 'The cutting plane settings are invalid.',
  [PLANE_CUT_ERRORS.meshLimit]: 'The surface exceeds the cutting limit (200,000 triangles, 600,000 vertices).',
  [PLANE_CUT_ERRORS.outputLimit]: 'The cut surface would exceed the limit (200,000 triangles, 600,000 vertices).',
  [PLANE_CUT_ERRORS.pointLimit]: 'The point cloud exceeds the cutting limit (1,000,000 points).',
  [PLANE_CUT_ERRORS.empty]: 'Nothing lies on the side to keep. Change the plane position or the side to keep.',
  [PLANE_CUT_ERRORS.timeout]: 'Plane cutting timed out. Try a smaller geometry.',
  [PLANE_CUT_ERRORS.result]: 'The plane cut result is invalid.',
  [PLANE_CUT_ERRORS.worker]: 'The plane cut worker stopped.',
  [PLANE_CUT_ERRORS.source]: 'The source geometry was not found, or its unit has changed.',
};

function localizeCutError(cause: unknown): LocalizedError {
  const ja = cause instanceof Error ? cause.message : String(cause);
  return ERROR_EN[ja] ? { ja, en: ERROR_EN[ja] } : localizeError(cause);
}

export function PlaneCutPanel(props: {
  project: Project;
  entries: GeometryAsset[];
  loading: boolean;
  onSaved: () => Promise<void>;
}) {
  const { language, tr } = useI18n();
  const [selectedId, setSelectedId] = useState('');
  const [input, setInput] = useState<PlaneInput>(DEFAULT_PLANE_INPUT);
  const [measured, setMeasured] = useState<{ key: string; bounds?: PlaneBounds; error?: LocalizedError } | null>(null);
  const [phase, setPhase] = useState<'idle' | 'cutting' | 'saving'>('idle');
  const [error, setError] = useState<LocalizedError | null>(null);
  const [notice, setNotice] = useState<'canceled' | 'unchanged' | null>(null);
  const [saved, setSaved] = useState<{ seq: number; source: GeometryAsset; stats: PlaneCutStats } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  // 画面を離れたら計算を止める。保存transactionは開始後に中断しない。
  useEffect(() => () => { controllerRef.current?.abort(); }, []);

  const selected = props.entries.find((entry) => entry.asset.id === selectedId) ?? props.entries.at(-1);
  const factor = selected ? diagnosticScale(props.project, selected).factor : 1;
  const boundsKey = selected ? `${selected.asset.id}:${factor}` : '';
  const current = measured?.key === boundsKey ? measured : null;
  const bounds = current?.bounds ?? null;

  // 外接箱は保存メタにないため、形状診断と同じワーカーで求める。
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void (async () => {
      const blob = await geometryBlob(selected);
      const result = await inspectGeometryBlob(blob, selected.asset.kind, factor, controller.signal);
      if (!controller.signal.aborted) setMeasured({ key: boundsKey, bounds: result.bounds });
    })().catch((cause) => {
      if (!controller.signal.aborted) setMeasured({ key: boundsKey, error: localizeCutError(cause) });
    });
    return () => controller.abort();
    // selected は一覧の再読込で別オブジェクトになるため、内容を表す boundsKey だけに依存させる。
  }, [boundsKey]);

  const position = parseNumber(planePositionText(input, bounds));
  const valid = Number.isFinite(position);
  const busy = phase !== 'idle';

  function clearMessages() {
    setError(null);
    setNotice(null);
  }

  async function run() {
    if (!selected || !valid || busy || props.loading) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    // 切断は保存座標で行うため、校正後の単位で指定された値を戻す。
    const storedPosition = position / factor;
    const settings = {
      axis: input.axis,
      keepSide: input.keepSide,
      position: storedPosition,
      positionInProjectUnit: position,
      scaleFactor: factor,
      plane: axisPlane(input.axis, storedPosition, input.keepSide),
    };
    setSelectedId(selected.asset.id); // 保存後に選択が新しい履歴へ移らないよう固定する
    setPhase('cutting');
    clearMessages();
    setSaved(null);
    try {
      const result = await cutGeometryBlob(
        await geometryBlob(selected), selected.asset.kind, settings.plane, controller.signal,
      );
      if (controller.signal.aborted) return;
      if (isUnchangedCut(result.stats)) {
        setNotice('unchanged');
        return;
      }
      setPhase('saving');
      const stage = await savePlaneCut(props.project, selected, result, settings);
      setSaved({ seq: stage.seq, source: selected, stats: result.stats });
      await props.onSaved();
    } catch (cause) {
      if (!controller.signal.aborted) setError(localizeCutError(cause));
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
    setNotice('canceled');
  }

  const count = (value: number) => value.toLocaleString();
  const stats = saved?.stats;

  return (
    <Section title={tr('切断平面で削除', 'Delete by cutting plane')}>
      <p className="hint">{tr(
        '机面や背景など、平面の片側にある部分を削除します。元の形状は変更せず、結果を新しい履歴として保存します。残る点や頂点は動かさないため、元の校正をそのまま使えます。',
        'Removes everything on one side of a plane, such as a table top or background. The original geometry stays unchanged; the result is saved as new history. Remaining points and vertices do not move, so the original calibration still applies.',
      )}</p>
      <div className="row wrap diagnostics-controls cleaning-controls">
        <label>
          {tr('対象の点群・サーフェス（保存履歴）', 'Point cloud or surface to cut (history)')}
          <select
            value={selected?.asset.id ?? ''} disabled={busy || props.loading || props.entries.length === 0}
            onChange={(event) => { setSelectedId(event.target.value); setInput({ ...input, position: null }); clearMessages(); }}
          >
            {props.entries.length === 0 && <option value="">{props.loading ? tr('読み込み中…', 'Loading…') : tr('形状データなし', 'No geometry')}</option>}
            {[...props.entries].reverse().map((entry) => (
              <option key={entry.asset.id} value={entry.asset.id}>{geometryHistoryLabel(entry, tr, language)}</option>
            ))}
          </select>
        </label>
        <PlaneFields
          value={input} bounds={bounds} unit={props.project.unit} disabled={busy || !selected}
          onChange={(next) => { setInput(next); clearMessages(); }}
        />
        <button className="primary" disabled={!selected || !valid || busy || props.loading} onClick={() => void run()}>
          {phase === 'cutting' ? tr('処理中…', 'Cutting…') : phase === 'saving' ? tr('保存中…', 'Saving…') : tr('切断して保存', 'Cut and save')}
        </button>
        {phase === 'cutting' && <button onClick={cancel}>{tr('中止', 'Cancel')}</button>}
      </div>
      {selected && <p className="hint">{tr(
        `対象: ${selected.asset.name} / ${geometryOriginLabel(selected, tr)} / 位置は倍率 ×${Number(factor.toPrecision(7))} を適用した寸法で指定します。位置の初期値は外接箱の中央です。`,
        `Target: ${selected.asset.name} / ${geometryOriginLabel(selected, tr)} / the position refers to dimensions at scale ×${Number(factor.toPrecision(7))} and starts at the center of the bounding box.`,
      )}</p>}
      {selected && !current && <p className="hint">{tr('対象の範囲を計算中…', 'Measuring the target…')}</p>}
      {selected?.asset.kind === 'mesh' && <p className="hint">{tr(
        '平面をまたぐ面は平面の位置で切り分けます。切り口は開いたままです。ふさぐ場合は「サーフェスのクリーニング」の穴埋めを使ってください(切り口の辺数が上限以下の場合に限ります)。',
        'Faces that cross the plane are split at the plane. The cut stays open. To close it, use hole filling in Surface cleaning, provided the cut has no more edges than its limit.',
      )}</p>}
      {current?.error && <p role="alert" className="warn-box">{tr(
        `対象の範囲を計算できません: ${current.error.ja}`, `Could not measure the target: ${current.error.en}`,
      )}</p>}
      {selected && current && !valid && <p role="alert" className="warn-box">{tr('平面の位置を数値で入力してください。', 'Enter the plane position as a number.')}</p>}
      {error && <p role="alert" className="warn-box">{tr(error.ja, error.en)}</p>}
      <div role="status" aria-busy={busy}>
        {notice === 'canceled' && <p className="hint">{tr('切断を中止しました。何も保存していません。', 'Cutting canceled. Nothing was saved.')}</p>}
        {notice === 'unchanged' && <p className="hint">{tr(
          '削除する側に形状がないため、変更はありません。何も保存していません。',
          'Nothing lies on the side to delete, so there is no change. Nothing was saved.',
        )}</p>}
        {saved && stats && <>
          <h3>{stats.kind === 'mesh'
            ? tr(`切断済みサーフェス #${saved.seq} として保存しました`, `Saved as cut surface #${saved.seq}`)
            : tr(`切断済み点群 #${saved.seq} として保存しました`, `Saved as cut point cloud #${saved.seq}`)}</h3>
          <p className="hint">{tr(
            `元の形状: ${saved.source.asset.name} / ${geometryOriginLabel(saved.source, tr)}`,
            `Source: ${saved.source.asset.name} / ${geometryOriginLabel(saved.source, tr)}`,
          )}</p>
          <dl className="diagnostics-grid">
            {stats.kind === 'mesh' ? <>
              <div><dt>{tr('頂点数', 'Vertices')}</dt><dd>{count(stats.inputVertices)} → {count(stats.outputVertices)}</dd></div>
              <div><dt>{tr('三角形数', 'Triangles')}</dt><dd>{count(stats.inputTriangles)} → {count(stats.outputTriangles)}</dd></div>
              <div><dt>{tr('切断した面', 'Faces cut')}</dt><dd>{count(stats.cutTriangles)}</dd></div>
              <div><dt>{tr('削除した面', 'Faces removed')}</dt><dd>{count(stats.removedTriangles)}</dd></div>
              <div><dt>{tr('切り口に追加した頂点', 'Vertices added at the cut')}</dt><dd>{count(stats.addedVertices)}</dd></div>
              <div><dt>{tr('削除した頂点', 'Vertices removed')}</dt><dd>{count(stats.removedVertices)}</dd></div>
            </> : <>
              <div><dt>{tr('点数', 'Points')}</dt><dd>{count(stats.inputPoints)} → {count(stats.outputPoints)}</dd></div>
              <div><dt>{tr('削除した点', 'Points removed')}</dt><dd>{count(stats.removedPoints)}</dd></div>
            </>}
          </dl>
        </>}
      </div>
    </Section>
  );
}
