import { scaleSourceForEntry } from '../geometry/coordinateFrame';
import { useEffect, useRef, useState } from 'react';
import { BUILD_INFO } from '../buildInfo';
import { diagnoseImageSet } from '../capture/diagnosis';
import { listAssets } from '../db/assets';
import { listStages } from '../db/stages';
import { exportGeometryBlob, type GeometryExportMode, type SurfaceExportMode } from '../export/geometryWorkerClient';
import { exportProjectZip, saveProjectZipDirectly } from '../export/zip';
import { localizeError, type LocalizedError } from '../errorText';
import { geometryHistoryLabel, geometryOriginLabel } from '../geometry/labels';
import { createGeometryReport, diagnosticScale } from '../geometry/report';
import { geometryBlob, listGeometryAssets, type GeometryAsset } from '../geometry/repository';
import { inspectGeometryBlob } from '../geometry/workerClient';
import { useI18n } from '../i18n';
import { createQualityReportHtml, qualityReportFileName, stageChain } from '../report/qualityReport';
import type { Project } from '../types';
import { calibrationMatchesSource } from '../viewer/scale';
import { Section } from './common';
import { downloadBlob, fmtBytes } from './misc';

const SOLVER_MODES: readonly SurfaceExportMode[] = ['msh', 'vtk', 'inp', 'obj'];

export function ExportPanel(props: { project: Project; refreshKey: number }) {
  const { language, tr } = useI18n();
  const [entries, setEntries] = useState<GeometryAsset[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [operation, setOperation] = useState<'geometry' | 'report' | 'zip' | null>(null);
  const [status, setStatus] = useState<LocalizedError | null>(null);
  const [error, setError] = useState<LocalizedError | null>(null);
  const active = useRef<{ controller?: AbortController } | null>(null);
  const mounted = useRef(false);
  const selected = entries.find((entry) => entry.asset.id === selectedId);
  const calibration = props.project.scaleCalibration;
  const scaleApplies = !calibration || Boolean(selected && calibrationMatchesSource(
    calibration, scaleSourceForEntry(selected),
  ));
  const contextKey = JSON.stringify([
    props.project.id, props.project.unit, props.refreshKey, selectedId, calibration,
  ]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.controller?.abort();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setEntries([]);
    void listGeometryAssets(props.project.id).then((next) => {
      if (!alive) return;
      setEntries(next);
      setSelectedId((id) => next.some((entry) => entry.asset.id === id) ? id : next.at(-1)?.asset.id ?? '');
    }).catch((cause) => { if (alive) setError(localizeError(cause)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [props.project.id, props.refreshKey]);

  useEffect(() => {
    if (active.current?.controller) {
      active.current.controller.abort();
      active.current = null;
      setOperation(null);
    }
    setStatus(null);
  }, [contextKey]);

  async function exportZip(direct: boolean) {
    if (active.current) return;
    const token = {};
    active.current = token;
    setOperation('zip');
    setError(null);
    setStatus({ ja: 'ZIP作成中…', en: 'Creating ZIP…' });
    try {
      let excludedRunningStages: number;
      let sizeText = '';
      if (direct) {
        ({ excludedRunningStages } = await saveProjectZipDirectly(props.project.id, `${props.project.name}.zip`));
      } else {
        const result = await exportProjectZip(props.project.id);
        excludedRunningStages = result.excludedRunningStages;
        sizeText = ` (${fmtBytes(result.blob.size)})`;
        downloadBlob(result.blob, `${props.project.name}.zip`);
      }
      if (mounted.current) setStatus({
        ja: `ZIP出力完了${sizeText}` + (excludedRunningStages > 0
          ? ` — 実行途中の段階${excludedRunningStages}件は再開情報を持ち出せないため含めていません` : ''),
        en: `ZIP export complete${sizeText}` + (excludedRunningStages > 0
          ? ` — ${excludedRunningStages} in-progress stage(s) were omitted because their resume state cannot be exported` : ''),
      });
    } catch (cause) {
      if (mounted.current) {
        setStatus(null);
        if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError(localizeError(cause));
      }
    } finally {
      if (active.current === token) {
        active.current = null;
        if (mounted.current) setOperation(null);
      }
    }
  }

  async function exportGeometry(mode: GeometryExportMode) {
    if (!selected || !scaleApplies || loading || active.current) return;
    const controller = new AbortController();
    const token = { controller };
    active.current = token;
    setOperation('geometry');
    setError(null);
    setStatus({ ja: '形状を出力中…', en: 'Exporting geometry…' });
    try {
      const source = await geometryBlob(selected);
      const blob = await exportGeometryBlob(source, selected.asset.kind, mode, calibration?.factor ?? 1, controller.signal);
      if (controller.signal.aborted || !mounted.current) return;
      const name = selected.asset.name.replace(/\.[^.]+$/, '').replace(/[/\\<>:"|?*\u0000-\u001f]/g, '_');
      downloadBlob(blob, `${props.project.name}_${name}_${selected.asset.id.slice(0, 8)}.${mode}`);
      setStatus({ ja: `${mode.toUpperCase()}出力完了 (${fmtBytes(blob.size)})`, en: `${mode.toUpperCase()} export complete (${fmtBytes(blob.size)})` });
    } catch (cause) {
      if (!controller.signal.aborted && mounted.current) {
        setStatus(null);
        setError(localizeError(cause));
      }
    } finally {
      if (active.current === token) {
        active.current = null;
        if (mounted.current) setOperation(null);
      }
    }
  }

  /** 校正が別系列でも出力できる。その場合は保存座標で診断し、未適用と明記する。 */
  async function exportReport() {
    if (!selected || loading || active.current) return;
    const { project } = props;
    const controller = new AbortController();
    const token = { controller };
    active.current = token;
    setOperation('report');
    setError(null);
    setStatus({ ja: '形状を診断してレポートを作成中…', en: 'Inspecting geometry and creating the report…' });
    try {
      const [source, stages, images] = await Promise.all([
        geometryBlob(selected),
        listStages(project.id),
        listAssets(project.id, ['image', 'frame']),
      ]);
      const diagnostics = await inspectGeometryBlob(
        source, selected.asset.kind, diagnosticScale(project, selected).factor, controller.signal,
      );
      if (controller.signal.aborted || !mounted.current) return;
      const blob = new Blob([createQualityReportHtml({
        project,
        report: createGeometryReport(project, selected, diagnostics),
        chain: stageChain(selected.stage, stages),
        images: diagnoseImageSet(images),
        language,
        build: BUILD_INFO,
      })], { type: 'text/html;charset=utf-8' });
      downloadBlob(blob, qualityReportFileName(project.name, selected.asset.name, selected.asset.id));
      setStatus({
        ja: `品質確認レポートの出力完了 (${fmtBytes(blob.size)})`,
        en: `Quality check report export complete (${fmtBytes(blob.size)})`,
      });
    } catch (cause) {
      if (!controller.signal.aborted && mounted.current) {
        setStatus(null);
        setError(localizeError(cause));
      }
    } finally {
      if (active.current === token) {
        active.current = null;
        if (mounted.current) setOperation(null);
      }
    }
  }

  function cancelOperation(message: LocalizedError) {
    active.current?.controller?.abort();
    active.current = null;
    setOperation(null);
    setStatus(message);
  }

  const originLabel = (entry: GeometryAsset) => geometryOriginLabel(entry, tr);

  return (
    <Section title={tr('データ出力', 'Data export')}>
      <div className="export-grid">
        <div>
          <h3>{tr('プロジェクト一式(ZIP)', 'Complete project (ZIP)')}</h3>
          <p className="hint">{tr(
            '撮影画像と完了済み段階データを含むバックアップ/端末間移動用です。別端末の本アプリへインポートできますが、実行中・一時停止中ジョブの再開状態は引き継がれません。',
            'For backing up or moving captures and completed stage data between devices. In-progress and paused job resume state is not transferred.',
          )}</p>
          <p className="hint">{tr(
            '復元上限: 1ファイル256MiB、展開データとZIP本体は各1GiB、最大9,999アセット、管理情報8MiB。上限を超える場合は出力前にお知らせします。',
            'Restore limits: 256 MiB per file, 1 GiB each for expanded data and the ZIP, 9,999 assets, and 8 MiB of metadata. Exceeding a limit prevents export.',
          )}</p>
          <div className="row wrap">
            <button className="primary" disabled={operation !== null} onClick={() => void exportZip(false)}>
              {tr('プロジェクトZIPを出力', 'Export project ZIP')}
            </button>
            {'showSaveFilePicker' in window && <button disabled={operation !== null} onClick={() => void exportZip(true)}>
              {tr('大容量ZIPを直接保存', 'Save large ZIP directly')}
            </button>}
          </div>
        </div>
        <div className="geometry-export">
          <h3>{tr('形状(PLY / STL / MSH / VTK / INP / OBJ)', 'Geometry (PLY / STL / MSH / VTK / INP / OBJ)')}</h3>
          <label>
            {tr('出力対象（保存履歴）', 'Geometry to export (history)')}
            <select value={selectedId} disabled={loading || entries.length === 0 || operation !== null}
              onChange={(event) => { setSelectedId(event.target.value); setError(null); }}>
              {entries.length === 0 && <option value="">{loading ? tr('読み込み中…', 'Loading…') : tr('形状データなし', 'No geometry')}</option>}
              {[...entries].reverse().map((entry) => <option key={entry.asset.id} value={entry.asset.id}>
                {geometryHistoryLabel(entry, tr, language)}
              </option>)}
            </select>
          </label>
          {selected && <p className="hint">{tr(
            `対象: ${selected.asset.name} / ${originLabel(selected)} / 単位: ${props.project.unit} / ${fmtBytes(selected.asset.size)}`,
            `Target: ${selected.asset.name} / ${originLabel(selected)} / unit: ${props.project.unit} / ${fmtBytes(selected.asset.size)}`,
          )}</p>}
          {selected && !scaleApplies && <p className="warn-box">{tr(
            '保存済みスケールはこの形状の座標系と一致しません。校正と一致する履歴を選ぶか、3Dビューアで再校正してください。',
            'The saved scale does not match this geometry. Choose matching history or recalibrate in the 3D viewer.',
          )}</p>}
          {selected && scaleApplies && <p className="hint">{calibration ? tr(
            `保存済みスケール ×${calibration.factor.toPrecision(6)} を適用します。元の保存座標は変更しません。`,
            `The saved scale ×${calibration.factor.toPrecision(6)} will be applied. Stored coordinates stay unchanged.`,
          ) : tr(
            '未校正の保存座標を出力します。入力単位と実測寸法を確認してください。',
            'Exports uncalibrated stored coordinates. Check the input unit and measured dimensions.',
          )}</p>}
          <div className="row wrap">
            <button disabled={!selected || !scaleApplies || loading || operation !== null} onClick={() => void exportGeometry('ply')}>
              {tr('PLYを出力', 'Export PLY')}
            </button>
            <button disabled={selected?.asset.kind !== 'mesh' || !scaleApplies || loading || operation !== null} onClick={() => void exportGeometry('stl')}>
              {tr('STLを出力', 'Export STL')}
            </button>
            {SOLVER_MODES.map((mode) => <button key={mode}
              disabled={selected?.asset.kind !== 'mesh' || !scaleApplies || loading || operation !== null}
              onClick={() => void exportGeometry(mode)}>
              {tr(`${mode.toUpperCase()}を出力`, `Export ${mode.toUpperCase()}`)}
            </button>)}
            {operation === 'geometry' && <button onClick={() => cancelOperation({ ja: '形状の出力を中止しました', en: 'Geometry export canceled' })}>{tr('中止', 'Cancel')}</button>}
          </div>
          <p className="hint">{tr(
            'PLYは点群またはサーフェスの頂点と面索引を保持します。STL / MSH / VTK / INP / OBJはサーフェス専用です。いずれも数値座標をプロジェクト単位として出力するため、読込先で同じ単位を指定してください。',
            'PLY preserves points or surface vertices and face indices. STL, MSH, VTK, INP and OBJ support surfaces only. Coordinates use the project unit; select the same unit in the receiving application.',
          )}</p>
          <p className="hint">{tr(
            'MSH(Gmsh 2.2)/ VTK / INP(Abaqus・CalculiX)/ OBJは表面の三角形メッシュ(シェル)です。四面体のソリッドFEMメッシュではありません。INPは形状(節点とS3要素)のみのため、解析前に厚さ・材料・シェル断面を定義してください。退化面などは修正せずに出力します。',
            'MSH (Gmsh 2.2), VTK, INP (Abaqus/CalculiX) and OBJ contain a triangular surface (shell) mesh, not a tetrahedral solid FEM mesh. INP contains geometry only (nodes and S3 elements); define thickness, material and shell section before analysis. Degenerate faces and other defects are exported unrepaired.',
          )}</p>
        </div>
        <div>
          <h3>{tr('品質確認レポート(HTML)', 'Quality check report (HTML)')}</h3>
          <p className="hint">{tr(
            '「出力対象（保存履歴）」で選んだ形状を診断し、寸法・面積・水密性の指標・スケール校正・処理履歴・未検査項目を1つのHTMLファイルにまとめます。表示中の言語で作成します。',
            'Inspects the geometry chosen in “Geometry to export (history)” and puts its dimensions, area, watertightness indicators, scale calibration, history and unchecked items in one HTML file, in the current display language.',
          )}</p>
          {selected && <p className="hint">{tr('対象: ', 'Target: ')}{geometryHistoryLabel(selected, tr, language)}</p>}
          {selected && !scaleApplies && <p className="warn-box">{tr(
            '保存済みスケールはこの形状の座標系と一致しないため、レポートには適用せず、保存座標の寸法と「未適用」を記載します。',
            'The saved scale does not match this geometry. The report uses stored coordinates and states that the scale was not applied.',
          )}</p>}
          <div className="row wrap">
            <button disabled={!selected || loading || operation !== null} onClick={() => void exportReport()}>
              {tr('品質確認レポートを出力', 'Export quality check report')}
            </button>
            {operation === 'report' && <button onClick={() => cancelOperation({
              ja: 'レポートの作成を中止しました', en: 'Report creation canceled',
            })}>{tr('中止', 'Cancel')}</button>}
          </div>
          <p className="hint">{tr(
            '保存したHTMLを開き、ブラウザの印刷からPDF保存できます。四面体メッシュの品質は未実装のため含みません。',
            'Open the saved HTML and use the browser’s print function to save it as a PDF. Tetrahedral mesh quality is not implemented and not included.',
          )}</p>
        </div>
      </div>
      {error && <p role="alert" className="warn-box">{tr(error.ja, error.en)}</p>}
      <p className="hint" role="status" aria-live="polite" aria-busy={operation !== null}>{status && tr(status.ja, status.en)}</p>
      <p className="hint">{tr(
        '四面体ソリッドメッシュのMSH / VTU / INP(面セット付き)は、四面体メッシュ生成の実装後に対応します。FEM解析は外部ソルバで実施してください。',
        'Tetrahedral solid MSH / VTU / INP (with face sets) will be available after tetrahedral meshing is implemented. Run FEM analysis in an external solver.',
      )}</p>
    </Section>
  );
}
