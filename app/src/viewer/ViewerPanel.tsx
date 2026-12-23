import { scaleSourceForEntry } from '../geometry/coordinateFrame';
import { useEffect, useRef, useState } from 'react';
import { updateProjectScaleCalibration } from '../db/projects';
import { localizeError } from '../errorText';
import { geometryHistoryLabel } from '../geometry/labels';
import { parseNumber } from '../geometry/numberInput';
import { axisPlane } from '../geometry/planeCut';
import { DEFAULT_PLANE_INPUT, PlaneFields, planePositionText, type PlaneBounds } from '../geometry/PlaneFields';
import { diagnosticScale } from '../geometry/report';
import { listGeometryAssets, loadGeometry, type GeometryAsset } from '../geometry/repository';
import { useI18n } from '../i18n';
import type { Project } from '../types';
import { Badge, Section } from '../ui/common';
import { downloadBlob, timestampName } from '../ui/misc';
import { useTheme } from '../ui/theme';
import { ThreeView, type MeasurementPoint, type ViewPreset } from './threeView';
import { EDGE_OVERLAY_COLORS, edgeCount } from './edgeOverlay';
import { computeEdgeOverlay } from './edgeOverlayClient';
import { chooseScaleBar, scaleBarLabel, type ScaleBarBasis } from './scaleBar';
import { ScaleBarOverlay } from './ScaleBarOverlay';
import { drawSnapshotAnnotations, snapshotFileName } from './snapshot';
import {
  calibrationMatchesSource,
  makeScaleCalibration,
  modelDistance,
  scaleSourcesMatch,
  type ScaleCalibrationSource,
} from './scale';

type Loaded = GeometryAsset;

type EdgeStatus =
  | { state: 'busy' | 'skipped' }
  | { state: 'done'; boundary: number; nonManifold: number }
  | { state: 'error'; error: { ja: string; en: string } };

const VIEW_PRESETS: { id: ViewPreset; ja: string; en: string; labelJa: string; labelEn: string }[] = [
  { id: 'front', ja: '正面', en: 'Front', labelJa: '正面から表示', labelEn: 'Front view' },
  { id: 'back', ja: '背面', en: 'Back', labelJa: '背面から表示', labelEn: 'Back view' },
  { id: 'left', ja: '左', en: 'Left', labelJa: '左から表示', labelEn: 'Left view' },
  { id: 'right', ja: '右', en: 'Right', labelJa: '右から表示', labelEn: 'Right view' },
  { id: 'top', ja: '上', en: 'Top', labelJa: '上から表示', labelEn: 'Top view' },
  { id: 'bottom', ja: '下', en: 'Bottom', labelJa: '下から表示', labelEn: 'Bottom view' },
  { id: 'isometric', ja: '等角', en: 'Isometric', labelJa: '等角で表示', labelEn: 'Isometric view' },
];

const isDemoEntry = (entry: GeometryAsset | null) =>
  entry?.stage?.demo === true || entry?.stage?.origin === 'demo';

const EMPTY_COORDINATES = ['', '', '', '', '', ''] as const;

/** 3Dビューア(1D)。保存履歴から選んだ点群・サーフェスを表示する(既定は最新) */
export function ViewerPanel(props: {
  project: Project;
  refreshKey: number;
  onProjectChange: (project: Project) => void;
}) {
  const { language, tr } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<ThreeView | null>(null);
  const [view, setView] = useState<ThreeView | null>(null);
  const { resolvedTheme } = useTheme();
  const [entries, setEntries] = useState<GeometryAsset[]>([]);
  const [cloudId, setCloudId] = useState('');
  const [meshId, setMeshId] = useState('');
  const [cloud, setCloud] = useState<Loaded | null>(null);
  const [mesh, setMesh] = useState<Loaded | null>(null);
  const [showPoints, setShowPoints] = useState(true);
  const [showMesh, setShowMesh] = useState(true);
  const [meshData, setMeshData] = useState<{ positions: Float32Array; indices: Uint32Array } | null>(null);
  const [orthographic, setOrthographic] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [showEdges, setShowEdges] = useState(false);
  const [edgeStatus, setEdgeStatus] = useState<EdgeStatus | null>(null);
  const [clipPreview, setClipPreview] = useState(false);
  const [clipInput, setClipInput] = useState(DEFAULT_PLANE_INPUT);
  const [clipBounds, setClipBounds] = useState<PlaneBounds | null>(null);
  const [savingImage, setSavingImage] = useState(false);
  const [imageError, setImageError] = useState<{ ja: string; en: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ ja: string; en: string } | null>(null);
  const [measurementMode, setMeasurementMode] = useState(false);
  const [measurementPoints, setMeasurementPoints] = useState<MeasurementPoint[]>([]);
  const [measurementSource, setMeasurementSource] = useState<ScaleCalibrationSource | null>(null);
  const [coordinateInputs, setCoordinateInputs] = useState<string[]>([...EMPTY_COORDINATES]);
  const [knownDistance, setKnownDistance] = useState('');
  const [scaleStatus, setScaleStatus] = useState<{ ja: string; en: string } | null>(null);
  const visibleSources: ScaleCalibrationSource[] = [];
  if (showPoints && cloud) visibleSources.push(scaleSourceForEntry(cloud));
  if (showMesh && mesh) visibleSources.push(scaleSourceForEntry(mesh));
  const framesMatch =
    visibleSources.length > 0 &&
    visibleSources.every((source) => scaleSourcesMatch(source, visibleSources[0]));
  const coordinateSource = framesMatch ? visibleSources[0] : undefined;
  const calibrationApplies =
    visibleSources.length > 0 &&
    visibleSources.every((source) =>
      calibrationMatchesSource(props.project.scaleCalibration, source),
    );
  const factor = calibrationApplies ? (props.project.scaleCalibration?.factor ?? 1) : 1;
  // 表示倍率が変わると同じ数値でも切る位置が変わるため、入力済みの位置は既定(外接箱の中央)へ戻す。
  useEffect(() => {
    setClipInput((current) => (current.position === null ? current : { ...current, position: null }));
  }, [factor]);
  const scaleBasis: ScaleBarBasis = calibrationApplies
    ? 'calibrated'
    : props.project.scaleCalibration
      ? 'model'
      : 'uncalibrated';
  // 件数を形状診断と一致させるため、表示全体ではなくこのサーフェス単独の倍率で判定する。
  const meshFactor = mesh ? diagnosticScale(props.project, mesh).factor : 1;
  // 再読込(refreshKey更新)でgeometryを作り直した直後に現在の表示ON/OFFを
  // 再適用するための参照(新規作成されたPoints/Meshは既定でvisibleのため)
  const visRef = useRef({ points: true, mesh: true });

  useEffect(() => {
    if (!containerRef.current) return;
    const view = new ThreeView(containerRef.current);
    view.setScale(1);
    view.setMeasurementEnabled(false, syncMeasurementPoints);
    viewRef.current = view;
    setView(view);
    return () => {
      view.dispose();
      viewRef.current = null;
      setView(null);
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    view?.setScale(factor);
    const calibration = props.project.scaleCalibration;
    if (calibration && calibrationApplies) {
      const savedPoints: MeasurementPoint[] = [calibration.pointA, calibration.pointB];
      syncMeasurementPoints(savedPoints);
      if (coordinateSource) setMeasurementSource(coordinateSource);
      view?.setMeasurementPoints(savedPoints);
    } else if (calibration && coordinateSource) {
      setMeasurementPoints([]);
      setCoordinateInputs([...EMPTY_COORDINATES]);
      view?.clearMeasurement();
    }
  }, [factor, calibrationApplies, props.project.scaleCalibration, coordinateSource?.assetId]);

  useEffect(() => {
    if (
      !measurementSource ||
      measurementPoints.length === 0 ||
      (coordinateSource && scaleSourcesMatch(measurementSource, coordinateSource))
    ) {
      return;
    }
    setMeasurementMode(false);
    setMeasurementSource(null);
    setMeasurementPoints([]);
    setCoordinateInputs([...EMPTY_COORDINATES]);
    setKnownDistance('');
    viewRef.current?.setMeasurementEnabled(false);
    viewRef.current?.clearMeasurement();
    setScaleStatus({
      ja: '表示する再構成系列が変わったため、未保存の選択点をクリアしました',
      en: 'Unsaved points were cleared because the visible reconstruction series changed.',
    });
  }, [
    coordinateSource?.assetId,
    coordinateSource?.stageId,
    measurementPoints.length,
    measurementSource,
  ]);

  useEffect(() => {
    if (measurementPoints.length !== 2) {
      setKnownDistance('');
      return;
    }
    const distance = modelDistance(measurementPoints[0], measurementPoints[1]) * factor;
    setKnownDistance(String(Number(distance.toPrecision(8))));
  }, [factor, measurementPoints]);

  // 履歴一覧は再読込(refreshKey)ごとに取り直す。選択中の履歴が残っていれば維持し、
  // なければ各種類の最新を既定にする(以前の「最新固定」と同じ振る舞い)。
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    listGeometryAssets(props.project.id)
      .then((next) => {
        if (!alive) return;
        const latest = (kind: 'pointcloud' | 'mesh') =>
          next.filter((entry) => entry.asset.kind === kind).at(-1)?.asset.id ?? '';
        setEntries(next);
        setCloudId((id) => (next.some((entry) => entry.asset.id === id) ? id : latest('pointcloud')));
        setMeshId((id) => (next.some((entry) => entry.asset.id === id) ? id : latest('mesh')));
      })
      .catch((e) => {
        if (!alive) return;
        setEntries([]);
        setError(localizeError(e));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [props.project.id, props.refreshKey]);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setError(null);
      const view = viewRef.current;
      if (!view) return;
      try {
        // I/Oとdecodeはすべてlocalへ準備し、最後のalive確認後に一括commitする。
        // cleanup済みeffectがThreeViewへ途中結果を書き、新effectを上書きするのを防ぐ。
        const cloudEntry = entries.find((entry) => entry.asset.id === cloudId && entry.asset.kind === 'pointcloud');
        let nextCloud: { loaded: Loaded; points: Float32Array } | null = null;
        if (cloudEntry) {
          const geometry = await loadGeometry(cloudEntry);
          nextCloud = { loaded: cloudEntry, points: geometry.positions };
        }

        const meshEntry = entries.find((entry) => entry.asset.id === meshId && entry.asset.kind === 'mesh');
        let nextMesh:
          | { loaded: Loaded; positions: Float32Array; indices: Uint32Array }
          | null = null;
        if (meshEntry) {
          const decoded = await loadGeometry(meshEntry);
          nextMesh = { loaded: meshEntry, positions: decoded.positions, indices: decoded.indices! };
        }

        if (!alive) return;
        // geometry作成とvisibility再適用の間にawaitを挟まず、OFF状態で一度も
        // stale geometryを表示しない。Blob欠損時はcatchで旧geometryも消す。
        view.setPointCloud(nextCloud?.points ?? null);
        view.setVisibility('points', visRef.current.points);
        view.setMesh(nextMesh?.positions ?? null, nextMesh?.indices);
        view.setVisibility('mesh', visRef.current.mesh);
        const nextSources: ScaleCalibrationSource[] = [];
        if (visRef.current.points && nextCloud) {
          nextSources.push(scaleSourceForEntry(nextCloud.loaded));
        }
        if (visRef.current.mesh && nextMesh) {
          nextSources.push(scaleSourceForEntry(nextMesh.loaded));
        }
        const nextFactor =
          nextSources.length > 0 &&
          nextSources.every((source) =>
            calibrationMatchesSource(props.project.scaleCalibration, source),
          )
            ? (props.project.scaleCalibration?.factor ?? 1)
            : 1;
        view.setScale(nextFactor);
        setCloud(nextCloud?.loaded ?? null);
        setMesh(nextMesh?.loaded ?? null);
        setMeshData(nextMesh && { positions: nextMesh.positions, indices: nextMesh.indices });
        view.fit();
      } catch (e) {
        if (!alive) return;
        view.setPointCloud(null);
        view.setMesh(null);
        setCloud(null);
        setMesh(null);
        setMeshData(null);
        setError(localizeError(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [entries, cloudId, meshId, props.project.scaleCalibration]);

  useEffect(() => {
    visRef.current.points = showPoints;
    viewRef.current?.setVisibility('points', showPoints);
  }, [showPoints]);
  useEffect(() => {
    visRef.current.mesh = showMesh;
    viewRef.current?.setVisibility('mesh', showMesh);
  }, [showMesh]);

  useEffect(() => {
    view?.setProjection(orthographic ? 'orthographic' : 'perspective');
  }, [view, orthographic]);
  useEffect(() => {
    view?.setWireframe(wireframe);
  }, [view, wireframe]);

  useEffect(() => {
    if (!view || !showEdges || !meshData) return;
    const controller = new AbortController();
    setEdgeStatus({ state: 'busy' });
    computeEdgeOverlay({ ...meshData, factor: meshFactor }, controller.signal)
      .then((overlay) => {
        if (controller.signal.aborted) return;
        view.setEdgeOverlay(overlay);
        setEdgeStatus(
          overlay
            ? {
                state: 'done',
                boundary: edgeCount(overlay.boundary),
                nonManifold: edgeCount(overlay.nonManifold),
              }
            : { state: 'skipped' },
        );
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setEdgeStatus({ state: 'error', error: localizeError(cause) });
      });
    return () => {
      controller.abort();
      view.setEdgeOverlay(null);
      setEdgeStatus(null);
    };
  }, [view, showEdges, meshData, meshFactor]);

  // 倍率・表示ON/OFFを反映した後の範囲を取るため、それらのeffectより後に置く。
  useEffect(() => {
    setClipBounds(clipPreview ? view?.displayBounds() ?? null : null);
  }, [view, clipPreview, cloud, mesh, showPoints, showMesh, factor]);
  const clipPosition = clipPreview ? parseNumber(planePositionText(clipInput, clipBounds)) : NaN;
  useEffect(() => {
    view?.setClipPlane(
      Number.isFinite(clipPosition) ? axisPlane(clipInput.axis, clipPosition, clipInput.keepSide) : null,
    );
  }, [view, clipPosition, clipInput.axis, clipInput.keepSide]);

  const isDemo = isDemoEntry(cloud) || isDemoEntry(mesh);
  const hasGeometry = Boolean(cloud || mesh);
  const hasVisibleGeometry = visibleSources.length > 0;
  const rawDistance =
    measurementPoints.length === 2
      ? modelDistance(measurementPoints[0], measurementPoints[1])
      : null;

  async function saveImage(): Promise<void> {
    if (!view) return;
    const showsDemo = (showPoints && isDemoEntry(cloud)) || (showMesh && isDemoEntry(mesh));
    setSavingImage(true);
    setImageError(null);
    try {
      const blob = await view.capturePng((ctx, frame) => {
        const bar = frame.unitsPerPixel === null ? null : chooseScaleBar(frame.unitsPerPixel);
        drawSnapshotAnnotations(ctx, frame, frame.theme, {
          scaleBar: bar && {
            ...bar,
            label: scaleBarLabel(bar.length, props.project.unit, scaleBasis, language),
          },
          demoLabel: showsDemo ? tr('デモデータ(合成)', 'Demo data (synthetic)') : null,
        });
      });
      downloadBlob(blob, snapshotFileName(props.project.name, timestampName()));
    } catch (cause) {
      setImageError(localizeError(cause));
    } finally {
      setSavingImage(false);
    }
  }

  function toggleMeasurement(): void {
    const next = !measurementMode;
    if (next && !coordinateSource) return;
    setMeasurementMode(next);
    if (next) setMeasurementSource(coordinateSource ?? null);
    setScaleStatus(null);
    viewRef.current?.setMeasurementEnabled(next);
  }

  function clearPoints(): void {
    setMeasurementPoints([]);
    setMeasurementSource(null);
    setCoordinateInputs([...EMPTY_COORDINATES]);
    setKnownDistance('');
    setScaleStatus(null);
    viewRef.current?.clearMeasurement();
  }

  function syncMeasurementPoints(points: MeasurementPoint[]): void {
    const next = points.slice(0, 2);
    setMeasurementPoints(next);
    if (next.length === 2) {
      // 表示は6桁に丸める。校正計算にはmeasurementPointsの内部値をそのまま使う。
      setCoordinateInputs(next.flatMap((point) => point.map((value) => String(Number(value.toPrecision(6))))));
    } else if (next.length === 0) {
      setCoordinateInputs([...EMPTY_COORDINATES]);
    }
  }

  function applyCoordinatePoints(): void {
    if (!coordinateSource) {
      setScaleStatus({
        ja: '座標を適用する再構成系列を1つだけ表示してください',
        en: 'Show exactly one reconstruction coordinate frame before applying coordinates.',
      });
      return;
    }
    const values = coordinateInputs.map(Number);
    if (
      values.length !== 6 ||
      values.some(
        (value, index) => !coordinateInputs[index].trim() || !Number.isFinite(value),
      )
    ) {
      setScaleStatus({
        ja: 'A・B両点のX/Y/Z座標をすべて有限の数値で入力してください',
        en: 'Enter finite X/Y/Z coordinates for both points A and B.',
      });
      return;
    }
    const points: MeasurementPoint[] = [
      [values[0], values[1], values[2]],
      [values[3], values[4], values[5]],
    ];
    syncMeasurementPoints(points);
    setMeasurementSource(coordinateSource);
    viewRef.current?.setMeasurementPoints(points);
    setScaleStatus(null);
  }

  async function saveScale(): Promise<void> {
    if (
      measurementPoints.length !== 2 ||
      !coordinateSource ||
      !measurementSource ||
      !scaleSourcesMatch(measurementSource, coordinateSource)
    ) {
      setScaleStatus({
        ja: '選択点と現在表示中の形状が一致しません。2点を選び直してください',
        en: 'The selected points do not match the visible geometry. Select the two points again.',
      });
      return;
    }
    try {
      const calibration = makeScaleCalibration(
        [measurementPoints[0], measurementPoints[1]],
        Number(knownDistance),
        props.project.unit,
        measurementSource,
      );
      const updated = await updateProjectScaleCalibration(props.project.id, calibration);
      props.onProjectChange(updated);
      setMeasurementMode(false);
      viewRef.current?.setMeasurementEnabled(false);
      viewRef.current?.setScale(calibration.factor);
      viewRef.current?.fit();
      setScaleStatus({
        ja: `スケールを保存しました (倍率 ${calibration.factor.toPrecision(6)})`,
        en: `Scale saved (factor ${calibration.factor.toPrecision(6)})`,
      });
    } catch (cause) {
      setScaleStatus(localizeError(cause));
    }
  }

  async function resetScale(): Promise<void> {
    try {
      const updated = await updateProjectScaleCalibration(props.project.id, null);
      props.onProjectChange(updated);
      setMeasurementMode(false);
      viewRef.current?.setMeasurementEnabled(false);
      clearPoints();
      viewRef.current?.setScale(1);
      viewRef.current?.fit();
      setScaleStatus({ ja: 'スケール設定を解除しました', en: 'Scale calibration cleared' });
    } catch (cause) {
      setScaleStatus(localizeError(cause));
    }
  }

  return (
    <Section
      title={tr('3Dビューア', '3D viewer')}
      aside={
        <div className="row wrap viewer-controls">
          {isDemo && <Badge tone="demo">{tr('デモデータ(合成)', 'Demo data (synthetic)')}</Badge>}
          {(cloud?.stage?.origin === 'external' || mesh?.stage?.origin === 'external') && (
            <Badge tone="info">{tr('外部取込形状', 'External geometry')}</Badge>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={showPoints}
              onChange={(e) => setShowPoints(e.target.checked)}
            />
            {tr('点群', 'Point cloud')}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={showMesh}
              onChange={(e) => setShowMesh(e.target.checked)}
            />
            {tr('サーフェス', 'Surface')}
          </label>
          <button onClick={() => viewRef.current?.fit()}>{tr('フィット', 'Fit view')}</button>
          <button
            className={measurementMode ? 'primary' : ''}
            disabled={loading || (!measurementMode && !coordinateSource)}
            onClick={toggleMeasurement}
          >
            {measurementMode ? tr('点選択を終了', 'Finish picking') : tr('2点を計測', 'Measure 2 points')}
          </button>
        </div>
      }
    >
      {error && (
        <p className="warn-box">
          {tr('3Dデータを読み込めません: ', 'Could not load 3D data: ')}
          {tr(error.ja, error.en)}
        </p>
      )}
      {entries.length > 0 && (
        <div className="row wrap viewer-history">
          {(['pointcloud', 'mesh'] as const).map((kind) => {
            const options = entries.filter((entry) => entry.asset.kind === kind);
            if (options.length === 0) return null;
            const isCloud = kind === 'pointcloud';
            return (
              <label key={kind}>
                {isCloud ? tr('表示する点群(保存履歴)', 'Point cloud to show (history)') : tr('表示するサーフェス(保存履歴)', 'Surface to show (history)')}
                <select
                  value={isCloud ? cloudId : meshId}
                  disabled={loading}
                  data-testid={isCloud ? 'viewer-cloud-history' : 'viewer-mesh-history'}
                  onChange={(event) => (isCloud ? setCloudId(event.target.value) : setMeshId(event.target.value))}
                >
                  {[...options].reverse().map((entry) => (
                    <option key={entry.asset.id} value={entry.asset.id}>
                      {geometryHistoryLabel(entry, tr, language)}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </div>
      )}
      <div className="viewer-toolbar">
        <div className="viewer-presets" role="group" aria-label={tr('視点プリセット', 'View presets')}>
          {VIEW_PRESETS.map((preset) => (
            <button
              key={preset.id}
              className="mini"
              aria-label={tr(preset.labelJa, preset.labelEn)}
              disabled={!hasVisibleGeometry}
              onClick={() => view?.setViewPreset(preset.id)}
            >
              {tr(preset.ja, preset.en)}
            </button>
          ))}
        </div>
        <label
          className="check"
          title={tr(
            'スケールバーは正射影でのみ表示します。透視投影では奥行きによって長さが変わるためです。',
            'The scale bar appears only in orthographic projection because on-screen length varies with depth in perspective.',
          )}
        >
          <input
            type="checkbox"
            checked={orthographic}
            onChange={(e) => setOrthographic(e.target.checked)}
          />
          {tr('正射影（スケールバー）', 'Orthographic (scale bar)')}
        </label>
        <label className="check">
          <input type="checkbox" checked={wireframe} onChange={(e) => setWireframe(e.target.checked)} />
          {tr('ワイヤーフレーム', 'Wireframe')}
        </label>
        <label className="check">
          <input type="checkbox" checked={showEdges} onChange={(e) => setShowEdges(e.target.checked)} />
          {tr('境界辺・非多様体辺', 'Boundary / non-manifold edges')}
        </label>
        <label className="check">
          <input type="checkbox" checked={clipPreview} onChange={(e) => setClipPreview(e.target.checked)} />
          {tr('切断プレビュー', 'Cut preview')}
        </label>
        <button
          className="mini"
          disabled={!hasGeometry || loading || savingImage}
          onClick={() => void saveImage()}
        >
          {tr('PNG保存', 'Save PNG')}
        </button>
      </div>
      {clipPreview && (
        <div className="viewer-clip">
          <div className="row wrap diagnostics-controls cleaning-controls">
            <PlaneFields value={clipInput} bounds={clipBounds} unit={props.project.unit} slider onChange={setClipInput} />
          </div>
          <p className="hint">
            {tr(
              `表示だけを切り、保存データは変えません(PNGには切った状態で写ります)。位置は現在の表示倍率 ×${Number(factor.toPrecision(7))} の寸法です。`,
              `This only hides part of the display; stored data does not change (saved PNGs show the cut). The position uses dimensions at the current display scale ×${Number(factor.toPrecision(7))}.`,
            )}{' '}
            {visibleSources.length > 1 && !framesMatch
              ? tr(
                '表示中の点群とサーフェスは座標系列が異なるため、この位置は「切断平面で削除」の値と一致しない場合があります。削除する対象だけを表示してから位置を決めてください。',
                'The displayed point cloud and surface belong to different coordinate series, so this position may not match Delete by cutting plane. Show only the geometry you intend to cut before choosing the position.',
              )
              : tr(
                '実際に削除するには「形状診断」の「切断平面で削除」に同じ値を入力してください。',
                'To delete that side, enter the same values under Delete by cutting plane in Diagnostics.',
              )}
          </p>
        </div>
      )}
      {imageError && (
        <p className="warn-box" role="alert">
          {tr('画像を保存できません: ', 'Could not save the image: ')}
          {tr(imageError.ja, imageError.en)}
        </p>
      )}
      <div className="viewer" ref={containerRef}>
        <ScaleBarOverlay view={view} unit={props.project.unit} basis={scaleBasis} />
        {!loading && !cloud && !mesh && (
          <div className="viewer-empty">
            {tr('表示できる3Dデータがまだありません。', 'No 3D data is available to display yet.')}
            <br />
            {tr(
              '「パイプライン」タブでデモ生成するか、「取込」タブからPLY/STL形状を追加してください。',
              'Generate demo data in Pipeline, or add PLY/STL geometry from Import.',
            )}
          </div>
        )}
      </div>
      {showEdges && (
        <div className="viewer-edge-legend" role="status">
          {!mesh && !loading && tr('辺を表示できるサーフェスがありません。', 'There is no surface to show edges for.')}
          {edgeStatus?.state === 'busy' && tr('辺を検査中…', 'Checking edges…')}
          {edgeStatus?.state === 'skipped' &&
            tr(
              '辺の検査は未実施です。頂点または三角形が20万を超えています。',
              'Edge check skipped: the surface exceeds 200,000 vertices or triangles.',
            )}
          {edgeStatus?.state === 'error' && (
            <>
              {tr('辺を検査できません: ', 'Could not check edges: ')}
              {tr(edgeStatus.error.ja, edgeStatus.error.en)}
            </>
          )}
          {edgeStatus?.state === 'done' && (
            <>
              <span>
                <i style={{ background: EDGE_OVERLAY_COLORS[resolvedTheme].boundary }} />
                {tr(
                  `境界辺（1面のみ）: ${edgeStatus.boundary.toLocaleString()}`,
                  `Boundary edges (one face): ${edgeStatus.boundary.toLocaleString()}`,
                )}
              </span>
              <span>
                <i style={{ background: EDGE_OVERLAY_COLORS[resolvedTheme].nonManifold }} />
                {tr(
                  `非多様体辺（3面以上）: ${edgeStatus.nonManifold.toLocaleString()}`,
                  `Non-manifold edges (3+ faces): ${edgeStatus.nonManifold.toLocaleString()}`,
                )}
              </span>
              {!showMesh && (
                <span>{tr('サーフェス非表示中は辺も表示しません。', 'Edges are hidden while the surface is hidden.')}</span>
              )}
            </>
          )}
        </div>
      )}
      {!coordinateSource && visibleSources.length > 1 && (
        <p className="warn-box">
          {tr(
            '表示中の点群とサーフェスは別の再構成系列です。誤った校正を防ぐため、一方を非表示にしてから2点を計測してください。',
            'The visible point cloud and surface belong to different reconstruction series. Hide one before measuring to avoid calibrating the wrong coordinate frame.',
          )}
        </p>
      )}
      {(measurementMode || measurementPoints.length > 0 || props.project.scaleCalibration) && (
        <div className="measurement-panel">
          <div className="row wrap">
            <strong>{tr('2点間スケール', 'Two-point scale')}</strong>
            {props.project.scaleCalibration && calibrationApplies && (
              <Badge tone="ok">
                {tr(
                  `設定済み ×${factor.toPrecision(6)} (${props.project.unit}/モデル単位)`,
                  `Calibrated ×${factor.toPrecision(6)} (${props.project.unit}/model unit)`,
                )}
              </Badge>
            )}
          </div>
          {props.project.scaleCalibration && coordinateSource && !calibrationApplies && (
            <p className="warn-box">
              {tr(
                '保存済みスケールは別の再構成結果に対する設定です。現在の形状には適用していません。2点を選び直して再校正してください。',
                'The saved scale belongs to a different reconstruction. It is not applied to the current geometry; pick two points and recalibrate.',
              )}
            </p>
          )}
          {measurementMode && (
            <p className="hint">
              {tr(
                `形状上をクリック/タップして2点を選択してください (${measurementPoints.length}/2)。ドラッグは従来どおり回転です。`,
                `Click or tap two positions on the geometry (${measurementPoints.length}/2). Dragging still rotates the view.`,
              )}
            </p>
          )}
          <fieldset className="coordinate-entry">
            <legend>{tr('座標を直接入力（キーボード操作）', 'Enter coordinates (keyboard)')}</legend>
            <div className="coordinate-grid">
              {(['A', 'B'] as const).flatMap((pointLabel, pointIndex) =>
                (['X', 'Y', 'Z'] as const).map((axis, axisIndex) => {
                  const inputIndex = pointIndex * 3 + axisIndex;
                  return (
                    <label key={`${pointLabel}-${axis}`}>
                      {pointLabel} {axis}
                      <input
                        type="number"
                        step="any"
                        value={coordinateInputs[inputIndex]}
                        onChange={(event) => {
                          const next = [...coordinateInputs];
                          next[inputIndex] = event.target.value;
                          setCoordinateInputs(next);
                        }}
                      />
                    </label>
                  );
                }),
              )}
            </div>
            <button className="mini" onClick={applyCoordinatePoints}>
              {tr('入力座標を2点に設定', 'Set the two entered points')}
            </button>
          </fieldset>
          {rawDistance !== null && (
            <div className="measurement-form">
              <span className="hint">
                {tr(
                  `モデル距離: ${rawDistance.toPrecision(7)} / 現在の表示距離: ${(rawDistance * factor).toPrecision(7)} ${props.project.unit}`,
                  `Model distance: ${rawDistance.toPrecision(7)} / current displayed distance: ${(rawDistance * factor).toPrecision(7)} ${props.project.unit}`,
                )}
              </span>
              <label>
                {tr(`実測距離 (${props.project.unit})`, `Measured distance (${props.project.unit})`)}
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={knownDistance}
                  onChange={(event) => setKnownDistance(event.target.value)}
                />
              </label>
              <button
                className="primary"
                disabled={!Number.isFinite(Number(knownDistance)) || Number(knownDistance) <= 0}
                onClick={() => void saveScale()}
              >
                {tr('実測距離でスケールを保存', 'Save scale from measured distance')}
              </button>
            </div>
          )}
          <div className="row wrap">
            {measurementPoints.length > 0 && (
              <button className="mini" onClick={clearPoints}>
                {tr('選択点をクリア', 'Clear picked points')}
              </button>
            )}
            {props.project.scaleCalibration && (
              <button className="mini danger" onClick={() => void resetScale()}>
                {tr('スケール設定を解除', 'Clear scale calibration')}
              </button>
            )}
          </div>
          <p className="hint" role="status" aria-live="polite">{scaleStatus && tr(scaleStatus.ja, scaleStatus.en)}</p>
          <p className="hint">
            {tr(
              '校正は表示と形状ファイルの出力に適用されます。元の段階データは上書きしません。',
              'Calibration is applied to display and geometry file export. Original stage data is never overwritten.',
            )}
          </p>
        </div>
      )}
      <div className="hint">
        {tr(
          'ドラッグ/1本指: 回転 ・ ホイール/2本指ピンチ: ズーム ・ 右ドラッグ/2本指ドラッグ: 移動',
          'Drag / one finger: rotate · wheel / two-finger pinch: zoom · right drag / two-finger drag: pan',
        )}
        {cloud && tr(` | 点群: ${String(cloud.asset.meta?.count ?? cloud.stage?.stats?.vertices ?? '-')}点`, ` | Point cloud: ${String(cloud.asset.meta?.count ?? cloud.stage?.stats?.vertices ?? '-')} points`)}
        {mesh && tr(` | サーフェス: ${String(mesh.asset.meta?.triangles ?? mesh.stage?.stats?.triangles ?? '-')}三角形`, ` | Surface: ${String(mesh.asset.meta?.triangles ?? mesh.stage?.stats?.triangles ?? '-')} triangles`)}
      </div>
    </Section>
  );
}
