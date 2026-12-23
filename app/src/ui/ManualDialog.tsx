import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n';

type ManualDialogProps = {
  open: boolean;
  onClose: () => void;
};

/** A concise, in-app guide that makes the demo/validation boundaries explicit. */
export function ManualDialog({ open, onClose }: ManualDialogProps) {
  const { tr } = useI18n();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => closeRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown);
      restoreFocusRef.current?.focus();
    };
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div className="manual-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="manual-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-guide-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="manual-head">
          <div>
            <p className="eyebrow">Scan2FEM</p>
            <h2 id="quick-guide-title">{tr('簡易マニュアル', 'Quick guide')}</h2>
          </div>
          <button ref={closeRef} type="button" className="mini" onClick={onClose}>
            {tr('閉じる', 'Close')}
          </button>
        </div>

        <div className="manual-content">
          <section>
            <h3>{tr('このアプリについて', 'What this app does')}</h3>
            <p>
              {tr(
                'Scan2FEMは、撮影画像・動画を整理し、3D形状からFEM用データを準備する流れをブラウザ内で試す静的Webアプリです。FEM解析そのものは行いません。',
                'Scan2FEM is a static web app for organizing captures and exploring a browser-based workflow toward FEM-ready data. It does not run FEM analysis itself.',
              )}
            </p>
          </section>

          <section>
            <h3>{tr('基本の流れ', 'Basic workflow')}</h3>
            <ol>
              <li>{tr('プロジェクトを作成します。', 'Create a project.')}</li>
              <li>{tr('プロジェクト一覧では、名称・対象物名・メモの検索、並べ替え、「複製」ができます。処理の実行中は複製できません。一時停止中の処理と作成途中の段階は複製されません。', 'The project list supports searching by name, object or note, sorting, and Duplicate. Duplicate is unavailable while a job is running; paused jobs and unfinished stages are not copied.')}</li>
              <li>{tr('「取込」から静止画・動画を追加するか、カメラ撮影を使います。', 'Add images or videos from Import, or use camera capture.')}</li>
              <li>
                {tr(
                  '動画はキーフレーム抽出、静止画はブレ判定を行えます。「パイプライン」で画像診断、「画像」で候補の確認と焦点距離候補の記録ができます。',
                  'Videos can be processed into key frames and still images can be blur-scored. Review image checks in Pipeline and record focal hints in Images.',
                )}
              </li>
              <li>
                {tr(
                  '「パイプライン」の「デモ生成」で操作を試すか、「取込」でPLY/STL形状とその入力単位を指定して追加します。',
                  'Try Generate demo in Pipeline, or import PLY/STL geometry and select its input unit in Import.',
                )}
              </li>
              <li>
                {tr(
                  '「ビューア」で形状上の2点（または座標）と実測距離を指定すると、表示と形状出力のスケールを校正できます。',
                  'In Viewer, pick two geometry points (or enter coordinates) and their measured distance to calibrate display and geometry export scale.',
                )}
              </li>
              <li>
                {tr(
                  '「ビューア」では視点の切替、正射影でのスケールバー表示、PNG保存ができ、ワイヤーフレームと、境界辺・非多様体辺の位置も重ねて確認できます。',
                  'Viewer also offers preset views, a scale bar in orthographic projection, PNG export, and overlays for the wireframe and for boundary and non-manifold edges.',
                )}
              </li>
              <li>{tr(
                '「形状診断」で保存履歴を選ぶと、寸法・面積・退化面・境界辺などを確認し、単位と由来を含むJSONを保存できます。元形状は変更しません。',
                'In Diagnostics, choose a stored history entry to inspect dimensions, area, degenerate faces and edges, and save a JSON report with units and provenance. Original geometry stays unchanged.',
              )}</li>
              <li>{tr(
                '同じ画面の「サーフェスのクリーニング」で、頂点の溶接、退化面・重複面・浮遊成分の除去、面の向きの統一を行い、結果を新しい履歴として保存できます。最大辺数を指定すると、平坦に近い小さな穴も埋められます(大きな欠損や曲面の復元には使えません)。自己交差の検査・解消は行いません。',
                'Surface cleaning on the same screen welds vertices, removes degenerate, duplicate and floating faces, and unifies face orientation, saving the result as new history. With a maximum edge count it also fills small, nearly flat holes, but cannot restore large missing areas or curved surfaces. Self-intersections are not checked or resolved.',
              )}</li>
              <li>{tr(
                '「点群のフィルタ」では、周囲から離れた点の除去と、セル幅を指定した間引きができます。元の点群は残り、結果は新しい履歴になります。',
                'Point cloud filter removes points far from their neighbors and thins the cloud by cell size. The original stays, and the result is saved as new history.',
              )}</li>
              <li>{tr(
                '「切断平面で削除」では、机面や背景など、軸に垂直な平面の片側を点群・サーフェスから削除して新しい履歴に保存できます。切り口は開いたままです。「ビューア」の「切断プレビュー」で、保存前に位置を確かめられます。',
                'Delete by cutting plane removes everything on one side of an axis-aligned plane, such as a table top or background, from a point cloud or surface and saves it as new history. The cut stays open. Use Cut preview in Viewer to check the position first.',
              )}</li>
              <li>{tr('「出力」からプロジェクトZIPを保存します。形状は保存履歴を選び、点群ならPLY、サーフェスならPLY・STL・MSH・VTK・INP・OBJで保存できます。MSH・VTK・INP・OBJも表面の三角形メッシュ(シェル)で、ソリッドFEMメッシュではありません。INPは厚さ・材料・シェル断面の定義が別途必要です。読込先でもプロジェクトと同じ単位を指定してください。', 'Save a project ZIP from Export. Choose geometry from history: PLY for points, or PLY, STL, MSH, VTK, INP or OBJ for surfaces. MSH, VTK, INP and OBJ are also triangular surface (shell) meshes, not solid FEM meshes; INP still needs thickness, material and a shell section. Select the same project unit in the receiving application.')}</li>
              <li>{tr('「出力」の「品質確認レポート(HTML)」では、選んだ形状の寸法・校正・検査結果・処理履歴・未検査項目を1つのHTMLに保存できます。ブラウザの印刷からPDFにもできます。', 'Quality check report (HTML) in Export saves the dimensions, calibration, inspection results, history and unchecked items of the chosen geometry as one HTML file, which you can print to PDF from the browser.')}</li>
            </ol>
          </section>

          <section>
            <h3>{tr('大切な制約', 'Important limitations')}</h3>
            <ul>
              <li>
                {tr(
                  '「デモ」は合成データ、「外部取込」はファイル由来です。実撮影画像からのSfM/MVS/サーフェス再構成は未実装です。',
                  '“Demo” is synthetic and “External import” comes from a file. SfM/MVS/surface reconstruction from captured images is not implemented.',
                )}
              </li>
              <li>
                {tr(
                  '四面体メッシュとMSH/VTU/INP出力は未実装です。2点スケールは座標系を校正する機能で、形状精度を保証するものではありません。',
                  'Tetrahedral meshing and MSH/VTU/INP export are not implemented. Two-point scale calibrates the coordinate frame; it does not validate geometric accuracy.',
                )}
              </li>
              <li>
                {tr(
                  '表示された形状だけで設計・製造・安全性の判断を行わないでください。',
                  'Do not use the displayed geometry for design, manufacturing, or safety decisions.',
                )}
              </li>
            </ul>
          </section>

          <section>
            <h3>{tr('データとカメラ', 'Data and camera')}</h3>
            <p>
              {tr(
                'このアプリには画像・動画を受け取るバックエンドはなく、通常はブラウザのIndexedDBに保存されます。端末ストレージ欄で使用量と永続保存状態を確認できます。画像一覧は保存済みサムネイルを使い、原画は詳細を開いた時だけ読みます。カメラはHTTPSまたはlocalhostが必要です。必要なプロジェクトはZIPでもバックアップしてください。ZIPには実行中・一時停止中ジョブの再開状態は含まれません。ZIPの復元上限は1ファイル256MiB、展開データとZIP本体は各1GiB、9,999アセット、管理情報8MiBです。上限を超える出力は拒否されます。バックアップを復元できることを確認してから元データを削除してください。',
                'This app has no backend for receiving images or videos; data is normally stored in browser IndexedDB. Device storage shows usage and persistence state. The gallery uses saved thumbnails and loads originals only for details. Camera access requires HTTPS or localhost. Back up important projects as ZIP files; job resume state is not included. Restore limits are 256 MiB per file, 1 GiB each for expanded data and the ZIP, 9,999 assets, and 8 MiB of metadata. Export is rejected above these limits. Verify that the backup can be restored before deleting the original data.',
              )}
            </p>
          </section>
        </div>

        <div className="manual-footer">
          <button type="button" className="primary" onClick={onClose}>
            {tr('理解しました', 'Got it')}
          </button>
        </div>
      </div>
    </div>
  );
}
