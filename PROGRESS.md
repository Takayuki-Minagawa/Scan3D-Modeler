# 開発進捗記録(PROGRESS)

**このファイルは開発の中断・再開のための引き継ぎ台帳です。**
作業を再開するときは、①このファイル ②[Webアプリ構築_作業計画.md](Webアプリ構築_作業計画.md) ③`git log` の3つを読めば状況を把握できます。作業を進めたら必ずこのファイルを更新してください。

最終更新: 2026-12-24(ループ1〜3をmainへマージし、GitHub Pagesへ再公開)

---

## 現在地

**フェーズ1(基盤+パイプライン貫通)を実装中。追加計画のA-1〜A-6、B-1〜B-4、C-1〜C-8を実装し、フェーズ0の再現可能な環境診断まで着手済み。**
MITライセンス・依存ライセンス検査、容量保全、保存サムネイル/EXIF、2点スケール、COI対応PWA、ビューアのコード分割が入った。
実再構成(OpenMVG/自前MVS/PoissonRecon/Manifold/fTetWild のWASM化)は**Emscripten未整備・実測条件未充足でソースビルド未実施**。2026-09-25時点でCMakeは利用可能になったが、引き続きスタブ+合成デモで代替中。
2026-09-25にWeb・GitHub調査に基づくF1〜F3を実装し、[PR #3](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/3)をレビュー・修正後にマージした。作業用の追加機能計画MDは整理のため削除。開発中のGitHub Actionsは禁止、最終公開時のGitHub Pagesのみ許可。
2026-09-30は全面改修を不要と判断し、形状の検証・読込を共通化して、履歴ごとの非破壊診断とJSON保存を追加した。外部PLYとZIP復元の検証も補強。[PR #4](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/4)は28テスト・本番ビルド・ブラウザ確認・独立レビューと修正を経てmainへマージ済み（`e5137c9`）。[GitHub Pages公開版](https://takayuki-minagawa.github.io/Scan3D-Modeler/)も更新済み（公開コミット`364bbde`）。2026-10-15に修正要望対応の[PR #6](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/6)をmainへマージし（`7bf78e4`）、公開版も再公開済み（公開コミット`eca277f`、ヘッダーに「版 7bf78e4」を表示）。
2026-12-24に、計画→サブエージェント実装→PR→独立レビュー→マージのループを3回実施した([PR #7](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/7) `dede551`、[PR #8](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/8) `7d00438`、[PR #9](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/9) `88a847c`)。WASMなしで成立する範囲として、解析向け出力(MSH/VTK/INP/OBJ)、非破壊クリーニング・穴埋め・点群フィルタ・切断平面、ビューア強化、品質確認レポート、プロジェクト検索/複製を追加。mainは `88a847c`、157テスト、`npm audit` 0件。公開版も再公開済み(公開コミット `2291ba8`、ヘッダーに「版 88a847c」)。4回目のループは行っていない。残る項目は、Emscripten・実撮影データ・実機が必要なものか、効果の小さいものに限られるため(「次にやること」参照)。

```
cd app && npm install && npm run dev   # http://localhost:5173
npm test                              # 形状診断・入出力のローカル回帰テスト
npm run build                          # ライセンス検査+型チェック+本番ビルド+PWA precache生成
```

## 作業計画との対応表

| 計画項目 | 状態 | 実装場所/備考 |
|---|---|---|
| 1A-1 雛形+COOP/COEP | ✅ | `app/vite.config.ts`。開発用CIはActions利用制限により撤去済み |
| 1A-2 プロジェクト管理 | ✅ | `app/src/db/projects.ts`, `app/src/ui/ProjectList.tsx`(使用書§7の項目。材料/解析目的は前提P5により除外) |
| 1A-3 ZIPエクスポート/インポート | ✅ | `app/src/export/zip.ts`(インポート時に全ID/校正由来を振り直し、runtime schemaを検証) |
| 1A-4 ジョブ基盤(進捗/中断/再開) | ✅ | `app/src/jobs/runner.ts`。checkpointをIndexedDB永続化。リロード後も「続きから再開」動作を実機確認済み |
| 1A-5 段階データ履歴モデル | ✅ | `app/src/db/stages.ts`(追記のみ、seq連番。使用書§25) |
| 1B-1 カメラ撮影UI | ✅(コード) | `app/src/capture/CapturePanel.tsx`。デバイス選択(スマホ/USB/内蔵)・静止画・録画。**実カメラでの動作確認は未実施**(検証環境にカメラなし) |
| 1B-2 ファイル取込 | ✅ | `app/src/capture/ImportPanel.tsx`。原画+256pxサムネイル+EXIFを保存し、未知形式は原画を保持して個別スキップ |
| 1B-3 キーフレーム抽出+ブレ判定 | ✅(コード) | `app/src/capture/frameExtract.ts` + `workers/blur.worker.ts`。1フレーム毎checkpoint。**実動画での動作確認は未実施** |
| 1B-4 画像一覧・除外UI | ✅ | `app/src/capture/Gallery.tsx`。一覧はサムネイルのみ、詳細で原画/EXIFを遅延表示 |
| 1C-1〜3 SfM/MVS/サーフェス | 🔲 スタブのみ | `app/src/pipeline/reconstructStub.ts` にIF定義。**フェーズ0(WASM移植検証)が先** |
| 1C-4 スケール設定(2点間) | ✅ | `viewer/ViewerPanel.tsx`, `viewer/scale.ts`。レイキャスト/座標入力→実測距離→由来付き倍率保存。別再構成系列へ誤適用しない |
| 1D 3Dビューア | ✅ | `app/src/viewer/threeView.ts`。点群/メッシュ/タッチ/フィット/計測、遅延読込 |
| 形状診断(2026-09-30追加) | ✅(コード) | `app/src/geometry/`。履歴選択、寸法・三角面診断、校正由来・検査条件付きJSON。形状を修復・変更しない |
| 1E 形状クリーニング | 🔶 部分 | 1E-3の一部(溶接・退化/重複面・浮遊成分除去・向き統一・小さな穴の穴埋め・境界辺/非多様体辺の集計)と、1E-1の一部(点群の外れ値除去・間引き)、1E-2の一部(切断平面による削除)を `geometry/` に実装。机面・背景の自動検出、矩形選択による削除、自己交差は未着手 |
| 1F-1〜2 四面体メッシュ | 🔲 スタブのみ | PoissonRecon→Manifold→fTetWildのWASM検証待ち |
| 1F-3 出力 | 🔶 部分 | PLY/STL/ZIPに加え、表面三角形のMSH 2.2/VTK/INP(S3)/OBJを実装。座標系列一致時のみ校正倍率を適用。四面体のMSH/VTU/INPは実メッシュ実装後 |

凡例: ✅完了 / 🔶部分完了 / 🔲未着手

## 動作確認済み(2026-07-12, Chrome/localhost)

- プロジェクト作成 → 一覧 → 削除
- デモ再構成ジョブ: 進捗表示 → **一時停止 → ページリロード → 「続きから再開」→ 完了**(チェックポイント再開の実証)
- 段階履歴: dense#1/#2, surface#1/#2 が追記保持されること
- ビューア: 72,000点の点群+サーフェス表示、穴の確認、フィット
- 出力: ZIP(1.7MB)/PLY/STLのエクスポート実行
- `npm run build`(tsc+vite)成功

## PR #1 レビュー対応(2026-07-12, セッション2)

レビュー指摘(P1×4, P2×7)+依存脆弱性に対応。主な変更:

| 指摘 | 対応 |
|---|---|
| 別タブからのジョブ二重実行(P1) | Web Locksでジョブ単位の排他ロック(`jobs/lock.ts`)。reconcileはロック保持中ジョブを触らない。停止要求・状態変化はBroadcastChannelでタブ間転送。`updateJob`は単一txnの読み書きで巻き戻し防止 |
| 実行中ZIPの再開不能/参照切れ(P1) | 実行中ジョブありは拒否。単一readonly txnでスナップショット取得+blob欠落は明示エラー。running stageは除外(インポート側も旧ZIPのrunningをfailedへ変換) |
| カメラstream競合(P1) | getUserMedia要求に世代番号。古い要求の解決時はtrack即停止 |
| ブレ除外フレームが重複基準を汚染(P1) | lastThumbの更新を採用(鮮明)フレームに限定 |
| 録画チャンク混在(P2) | チャンクをMediaRecorderごとのクロージャへ。保存完了まで次録画を禁止 |
| 実行中プロジェクト削除で孤児(P2) | 削除前に`stopProjectJobs`(全タブcancel+ロック解放待ち)。`createStage`/`addAsset`はproject存在をtxn内検証。削除も単一txn |
| stage採番競合(P2) | 採番と書き込みを単一readwrite txn化+DB v2で`(projectId,kind,seq)`のunique index |
| 失敗/中止ジョブのstageがrunning残留(P2) | `ctx.bindStage`でジョブとstageを関連付け、終了時にfailedへ確定 |
| デモ再構成の再開で成果物重複(P2) | stage IDを先にcheckpointへ確定→作りかけを掃除→同IDで再作成。ready済みはスキップ |
| ジョブ購読がパイプライン画面限定(P2) | 購読を常時マウントのProjectPageへ移動 |
| ビューアfitが縦画面で見切れ(P2) | 外接球半径と水平/垂直FOVの狭い方から距離を計算 |
| npm audit(esbuild/vite) | vite 8.1.4 / plugin-react 6.0.3 へ更新(0 vulnerabilities)。devサーバは`host: true`を廃止しlocalhost限定 |

### レビュー対応後の動作確認(Chrome/localhost, 2タブ)

- DB v1→v2 移行: 既存データ保持のままunique index作成
- **両タブ同時「続きから再開」→ 実行は片方のみ**(Web Lock、`isJobLive`で確認)
- 実行中に別タブをリロード → reconcileがジョブを一時停止に落とさない(status=runningのまま進行)
- **別タブから一時停止**(BroadcastChannel)→ checkpoint保存・ロック解放
- 2回の中断・タブをまたぐ再開後も dense/surface 各1件のみ生成(冪等)、running残留ゼロ
- 実行中のZIPエクスポート → 明示エラーで拒否
- **実行中プロジェクトの削除 → 孤児データゼロ**(stage/asset/job/blob、ジョブレコード復活なし)
- スマホ縦(375×812)でビューアfit → L字全体が見切れなく表示
- `npm run build` 成功、コンソールエラーなし

⚠️ カメラ・録画まわりの修正(stream世代管理・チャンク分離)はコードレビューと型検査のみで、実カメラでの動作確認は未実施(検証環境にカメラなし)。

## PR #1 再レビュー対応(2026-07-12, 2巡目: P1×3, P2×9+残課題3)

| 指摘 | 対応 |
|---|---|
| v1の重複seqでunique index構築が失敗しDBが開けない(P1) | v2移行でindex作成前に重複(projectId,kind,seq)を再採番するmigrationを追加 |
| 旧v1タブがあるとupgradeが無期限blockedで空画面(P1) | openDBの`blocked`で「他のタブを閉じてください」バナーを表示、接続成功時に自動除去 |
| reconcileのTOCTOU(done巻き戻し/孤立running取りこぼし)(P1) | 各ジョブのロックを実際に取得した状態でstatusを再読して判断。focus/visibility復帰時にも再整合(間引きあり)。run()はreconcileとの瞬間競合に1回だけ再試行 |
| createJobRecordがproject存在を見ない(P2) | projects/jobs同一txnで検証。UI側(パイプライン/取込/撮影)にもエラー表示を追加 |
| updateAssetのget/putが別txn(P2) | 単一readwrite txn化+project存在も同scopeで確認(削除済みメタの復活防止) |
| ZIPインポートが本体欠落を黙って飛ばす(P2) | 書込み前に全アセットの存在+サイズ一致を検証し、欠落は明示エラーで中止 |
| デモ再構成のsurface保存中に停止要求が観測されない(P2) | return前に`throwIfStopped`追加(frameExtractのready確定前にも)。成果物は冪等のため再開は即完了 |
| ビューア再読込で非表示設定が勝手に解除(P2) | geometry再作成直後に現在の表示ON/OFFを再適用 |
| 全通知でビューア/ギャラリーがBlob全再読込(P2) | 通知に`projectId`+種別(progress/change)を付与し、ProjectPageは自プロジェクトのchangeのみ反応(実測: デモ1回で再読込28回→4回) |
| カメラ起動失敗のcatchでstreamが解放されない(P2) | catch経路でtrack停止+ref/srcObject解除 |
| 全編ブレ動画で毎コマ全解像度JPEGを保存(P2) | ブレ画像同士の重複基準(lastBlurThumb)を追加。採用側の基準とは分離 |
| 静止画の採点が保存画像と別フレーム(P2) | 採点を保存canvasから算出 |
| blur workerエラーで永久待機(残課題) | error/messageerrorで保留中の全要求をreject、workerは作り直し |
| 保存動画を後から抽出する導線がない(残課題) | 取込画面に保存済み動画一覧+「フレーム抽出」ボタンを追加 |
| Vite 8のNode最低要件が未記載(残課題) | package.json `engines`とREADMEに20.19+/22.12+を明記 |

### 再レビュー対応後の動作確認(Chrome/localhost, 2タブ)

- **v1 DB(重複seq入り)→v2移行**: dense 1,1,2→1,2,3 / surface 3,3→3,4 に再採番、unique index作成、データ保持のまま起動
- **旧v1接続を別タブで保持**→アプリタブに案内バナー表示→接続を閉じると自動続行しバナー除去
- **孤立running(ロック保持者なし)**: リロードなしでfocusイベントのみで一時停止へ回復
- **実行中ジョブ(別タブ)**: focus reconcileが触らない(runningのまま完走)。done後のreconcileでも巻き戻しなし
- **通知イベント**: デモ1回でprogress24/change4(タブ間転送含む)。点群OFFのままジョブ完了→再読込後もOFF維持(スクリーンショット確認)
- **surface保存中のpause**: stagesストアをreadwriteホールドして保存中を再現→停止要求→解放後、done化せず一時停止(最終`throwIfStopped`で観測)。再開は新規stageゼロで即完了
- **削除済みプロジェクトでジョブ開始**→明示エラー・ジョブレコード0件
- **欠損ZIP**(アセット本体1件除去)→欠落アセット名入りエラーで拒否・部分取込なし。正常ZIPは取込成功(回帰なし)
- **合成webm実動画**(canvas+MediaRecorder、duration=Infinity経路): 全編ブレ3.2秒→保存1枚のみ(検査12コマ・採用0)。ノイズ+グレー混合→採用3枚・保存3枚で洪水なし。取込画面の「フレーム抽出」ボタン経由でも実行確認
- **updateAsset並行更新**(除外×画質を同時書込)→両方生存(lost updateなし)
- コンソールエラーなし(2タブとも)、`npm run build` 成功

## PR #1 再レビュー対応(2026-07-12, 3巡目: P1×1, P2×8, P3×1)

| 指摘 | 対応 |
|---|---|
| 旧v1 ZIPの重複seqをv2へ復元できない(P1) | import時にもkindごとにseqを再採番。payload/BlobはDB transaction前に準備 |
| Web Lock解放後にterminalジョブを逐次再実行(P2) | runTokenを開始/再開ごとにclaimし、lock取得後も同token・非terminalを単一txnで確認 |
| Controller登録前/完了確定中の停止要求が消失(P2) | stopRequestedをrunToken付きでDBへ永続化。done/failed/paused/canceledを単一txnで仲裁しcancelを優先 |
| focus/visibilityのreconcile間引きで孤立runningを取りこぼす(P2) | wakeイベント時点からの期限を保持し、実行中/間引き中の要求をtrailing実行 |
| 旧Viewer effectが後着して新geometry/非表示状態を上書き(P2) | 全I/O/decodeをlocalへ準備し、最終alive確認後にgeometry+visibility+stateを同期反映。欠損時はclear+明示エラー |
| ZIP準備中の同期例外で部分import(P2) | 全ArrayBuffer/Blobをtransaction開始前に生成し、全requestとtx.doneを同時監視 |
| MediaRecorder.start失敗後に録画不能(P2) | constructor/startを同じtryで保護し、handler/ref/状態を確実に解放してエラー表示 |
| カメラ切替後に偽のREC表示(P2) | track停止前にrecording→savingへ同期遷移。inactiveな残留Recorderも解放 |
| 同一動画の抽出ジョブを重複起動(P2) | createJobRecordのprojects/jobs単一txnでrunning/pausedを拒否。UIも別タブ通知と開始中状態で無効化 |
| db.tsの実NULでGitがbinary判定(P3) | ソース表記を`\u0000`へ変更(NUL byte 0件) |

### 3巡目対応後の動作確認(Chrome/localhost, 2タブ)

- **一時停止→2タブ同時再開**: claim成功は1タブだけ。両タブで同一進捗を表示し、成果物はdense/surface各1組のみ追加
- **別タブから一時停止**: stopRequested永続化+BroadcastChannelで両タブともpausedへ確定
- **ビューア表示OFFの維持**: 点群/サーフェスをOFFのまま別タブで再開・成果物更新後もcheckbox OFF、読込エラーなし
- **旧v1 ZIP seq正規化の純粋関数テスト**: dense 1,1,2→1,2,3 / surface 3,3→3,4 / gap 1,3は維持
- ZIP出力3.3MB成功、ブラウザ2タブのconsole warning/error 0件
- `npm run build`成功、`npm audit` 0件、`git diff --check`成功、NUL byte 0件
- 実カメラがないためMediaRecorder失敗/カメラ切替は型検査+ロジックレビューのみ(実機確認は継続課題)

## 公開UI・多言語対応(2026-07-12, セッション4)

- SVGファビコンを `app/public/favicon.svg` に追加し、`app/index.html` から参照するよう設定。スキャン枠と三角形メッシュをモチーフに、OSの明暗設定にも追従する配色とした
- `ui/theme.tsx` / `ThemeToggle.tsx` に端末設定・ライト・ダークのテーマ選択を追加。選択は `localStorage` に保存し、端末設定選択時はOSの変更にも追従。Three.jsビューアも `data-theme` を監視して背景・照明・点群・メッシュ・グリッドの配色を切り替える
- `i18n.tsx` に言語状態を追加。初期値はブラウザ言語に関わらず日本語で、画面上のボタンから英語へ切替可能。選択は `localStorage` に保存し、`html lang`、タイトル、descriptionも連動して更新する
- プロジェクト、取込、撮影、画像一覧、パイプライン、ビューア、出力の表示文言を日英化。作成済みジョブは言語非依存のtitle/message/errorキーで保存・表示時に翻訳し、旧IndexedDBレコードも安全にフォールバックする。動的な進捗・状態・エラーも言語切替に追従する
- アプリ内の「簡易マニュアル」を日英で追加。基本手順、デモの制約、FEM用途の注意、ブラウザ保存とカメラ要件、ZIPの再開状態に関する制約を明記。Escape、Tab循環、フォーカス復帰に対応
- プロジェクト行と画像の採用/除外操作を実ボタン化し、キーボードで操作可能にした。ライトテーマでは主要ボタン、タブ、進捗表示の文字コントラストを確保
- READMEを公開前提へ見直し。合成デモ・未実装範囲・非保証用途・ローカルデータ/プライバシー・ZIPの制約・ライセンス未設定を日英で明示

### 公開UI対応後の確認

- Chrome/localhostで日本語初期表示、英語切替、ライトテーマ切替、日英簡易マニュアルの表示を確認
- `npm run typecheck`、`npm run build` 成功。`npm audit` は脆弱性0件、`git diff --check` 成功
- 本番ビルドに `dist/favicon.svg` が含まれることを確認

## 追加機能・ライセンス対応(2026-07-18)

- **A-1〜A-6**: MIT `LICENSE` を追加し、README/package.json/配布物を統一。production npm依存とvendored/WASM由来コードの許可ライセンスをビルド/CIで検査し、`third-party-licenses.txt` とリポジトリLICENSEをdistへ同梱
- **B-1〜B-4**: MIT配布方針と両立しない同梱候補を計画から除外。OpenMVG(MPL-2.0)→自前MVS(MIT)→PoissonRecon(MIT)→Manifold(Apache-2.0)→fTetWild(MPL-2.0)へ検証経路を更新。libiglはMPLコアだけを候補とする
- **C-1/C-8**: `navigator.storage.estimate()/persist()` の容量・永続保存UI、80%警告、プロジェクト別概算、ZIP退避/個別削除導線を追加。撮影/取込/ジョブ中もプロジェクト画面で確認可能
- **C-2/C-6**: 原画と256px JPEGサムネイルをatomic保存。ギャラリーはサムネイルだけを常時読み、原画は詳細時に遅延読込。JPEG EXIFの寸法・日時・カメラ・焦点・撮像素子推定とSfM用`focalPx`候補を保存/表示
- **C-3**: 点群/サーフェスの2点選択または座標入力と実測距離からスケールを保存。元段階は不変。校正元stage/assetを記録し、別系列の表示/PLY/STLへ古い倍率を適用しない
- **C-4/C-5**: COI用Service WorkerとPWAを統合。build時に全配布アセットをhash付きprecacheへ注入し、初回準備後はオフライン起動可能。更新は作業中に強制reloadせず、明示操作で切替
- **C-7**: Three.jsビューアを`React.lazy`で分離。初期chunkを約748KBから約283KBへ縮小（viewer chunkは別読込）
- **フェーズ0着手**: `scripts/check-phase0-toolchain.sh` と `docs/phase0/` を追加。Node/npm/Gitは確認済み、CMake/Emscripten不足を記録。0-3〜0-5の実WASMビルドは固定ツールチェーン導入後に継続

### 追加対応の検証

- `npm run licenses:check` / `npm run licenses:verify` / `npm run typecheck` / `npm run build`
- PWA precacheへ13配布資源が注入されることを確認。新規originで初回導入→明示再読込→`WASM並列: 有効`、オンラインでプロジェクト作成/デモ生成、サーバ停止後のオフライン再読込と遅延viewer表示をブラウザ確認。console error/warning 0件
- ブラウザで座標A=(0,0,0)、B=(10,0,0)、実測25mmを入力し、倍率2.5の保存、表示距離25mm、校正由来付きZIP(846.9KB)出力まで確認
- ZIP importはProject/Stage/Asset/scaleCalibrationをruntime検証し、壊れた列挙値・非有限数・参照切れ・thumbnail関係をDB transaction前に拒否
- `npm audit`、`git diff --check`、依存ライセンスnoticeの再生成差分なしを確認

## PR #2 レビュー対応(2026-07-18)

LGTM付きレビューの軽微な提案4件を確認し、次のとおり反映した。

| 指摘 | 対応 |
|---|---|
| 全precacheのうち1件失敗でService Worker install全体が失敗する | `index.html` から起動必須module/CSSを抽出し、HTML/JS/CSSの4資源だけを`cache.addAll`で原子的に保存。lazy chunk・worker・アイコン・ライセンス文書の9資源はアプリ起動後のアイドル時に個別保存し、1件失敗しても導入を継続。データ節約/2G回線では暖機を省略して利用時キャッシュへフォールバック |
| 校正単位とプロジェクト単位の潜在的不整合 | プロジェクト単位は作成後不変であることを型・コメントで明示し、`updateProjectScaleCalibration`でも単位一致を必須化。ZIP import側の既存検証と二重に防御 |
| CIでライセンス検査が二重実行 | CIは`npm run build`へ一本化。build内の`licenses:check`/`licenses:verify`は維持 |
| LICENSE本文を持たない依存でverifyが停止する運用 | 配布条件を確認できない依存は意図的にbuildを止める方針と、依存追加時の`licenses:generate`手順をREADME日英へ追記 |

### PR #2 レビュー対応後の検証

- `npm run build`成功。生成SWは shell 4資源 / optional 9資源を分離
- Node VMでService Workerを実行し、install時はshellだけを保存すること、optional 1件を意図的に失敗させても暖機処理が完了することを確認
- source/dist両Service Workerの`node --check`成功、`npm audit` 0件、`git diff --check`成功

## 未確認・既知の課題

- [ ] 実カメラ(スマホ/USB/内蔵)での撮影動作 — HTTPSまたはlocalhostが必要。Android実機は `adb reverse tcp:5173 tcp:5173` で localhost 接続可(レビュー対応のstream世代管理・録画チャンク分離も実機未確認)
- [x] 実動画でのフレーム抽出 — 合成webm(canvas+MediaRecorder)でduration=Infinity経路含め確認済み。実カメラ撮影動画では未確認
- [ ] Web Locks非対応ブラウザ(Safari 15.3以前等)では単一実行保証がないため従来動作(単一タブ想定)にフォールバック
- [ ] iOS Safari(MediaRecorder/ImageCapture差異)
- [ ] PWA更新時の複数タブ長時間併用 — 旧cache保持/sole-client cleanupはコードレビュー済み。実端末で更新を跨ぐ長時間試験は継続QA
- [x] バンドル748KB(Three.js) — ビューアを遅延読込し初期chunk約283KBへ分割
- [x] Galleryの全原画Blob URL — 256pxサムネイルを別アセットとして保存し一覧で利用
- [x] 大容量ZIPのメモリ使用(fflateを全メモリで使用) → 出力を逐次化し、読込を容量制限付きで逐次展開
- [x] IndexedDBの容量制限に対する警告UI(navigator.storage.estimate/persist)

## 追加機能実装と確認(2026-09-25)

- **M0:** GitHubリポジトリ設定でActionsを無効化し、再読込後も「Disable actions」であることを確認。既存Pagesサイトを一時的にUnpublishし、作業ブランチから `.github/workflows/ci.yml` と `deploy-pages.yml` を撤去した。最終Pages公開まではActionsを再有効化しない。
- **M1:** [フェーズ0環境確認](docs/phase0/2026-09-25-environment.md)を記録。CMakeは利用できるがEmscripten/Android接続環境と実撮影データ・CAD正解形状が不足し、0-3〜0-8の合否は未判定。F4/F5は実データで測定するまで着手判断を保留。
- **M2/F1:** 採用・除外、解像度、ブレ候補、焦点距離候補欠損、機種混在を表示。サムネイル由来の露出/近似類似候補を画像カードに表示。画像詳細で焦点距離px値と入力根拠を保存可能。診断で自動除外しない。
- **M3/F2:** PLY点群/三角面、ASCII/binary STLをWorkerで解析。有限座標・面索引・容量を検査し、入力単位からプロジェクト単位へ換算して段階・アセット・Blobを単一transactionで追記。履歴/ビューア/出力に外部取込由来を表示。
- **M4/F3:** Blob.streamとfflateの逐次ZIP生成。対応ブラウザに直接保存を用意し、通常ダウンロードは128MiBに制限。取込はZIPを逐次展開し、中央ディレクトリ、エントリ名/数、CRC、実際の展開後サイズ、マニフェスト参照を検査してから単一transactionで確定。64MiB超の展開データはOPFSへ一時退避し、成功・失敗後に掃除。再読込で残った一時ディレクトリは次回起動時にWeb Locksの排他下で掃除する。
- **ローカル試験:** `npm run typecheck`/`npm run build`成功。ブラウザでPLY点群/面、ASCII/binary STL取込、外部由来表示、暗い画像・明るい画像・近似重複の候補表示、焦点距離候補の再読込後保持、旧v1 ZIP復元、余分な項目・展開後容量超過・CRC不一致・破損ZIPの拒否、ZIP出力を確認。不正座標PLYは保存前に拒否。65MiB展開ZIPのOPFS経由取込と、CRC不一致時の拒否・容量非増加、取込後のBlob再出力を確認。
- **PRレビュー:** PLYの宣言頂点数が上限を超えてもローダーが先に配列確保する問題を再現し、PLY/STLヘッダの解析前検査を追加。通常PLY取込と上限超過PLY/STLの拒否をブラウザで再確認。ZIPの宣言サイズ超過時も展開中に拒否するよう補強。サブエージェント再レビューで追加のマージ阻害問題なし。PR #3はmainへマージ済み。
- **M6/公開:** ローカルの `npm run build` で生成した `app/dist` を `gh-pages` ブランチのルートへ手動配置（`cb2340a`）。Pagesを同ブランチから配信し、最終公開時にActionsを再有効化。開発用workflowは復活させていない。[公開URL](https://takayuki-minagawa.github.io/Scan3D-Modeler/)でアプリ起動、新ビルドJS取得、外部PLY/STL案内、WASM並列の分離実行表示を確認。Edge DevToolsで通信をOfflineにして再読込後も起動画面が表示され、通信設定を復元した。実機カメラは未確認。

## 次にやること(優先順)

1. Emscripten固定版、20〜60枚の実撮影画像、CAD正解形状、Android端末を揃え、フェーズ0の技術・性能・精度検証を続ける。F4/F5はこの測定で採否を決める。fTetWildのGMP依存(LGPLv3/GPLv2の見込み)とMIT配布方針の整合も、ここで一次資料により確認する。
2. 2026-12-24に追加した機能の実環境確認: 解析向け出力のGmsh・CalculiX・ParaViewでの読込、OSに保存されたファイルの中身、実カメラ、スマホ実機での処理時間、品質レポートのA4印刷。
3. 環境なしで進められる小粒の残り: 机面の自動検出と矩形選択による削除(1E-2の残り)、パイプライン画面で切断済み・フィルタ済み段階を区別して表示、診断結果の永続化、画像の並べ替え・複数選択、設定画面、キーボードショートカット。

## 追加機能の再調査(2026-09-25)

Web、GitHubの一次資料と現在のコードを照合し、画像セット診断、外部PLY/STL取込、大容量ZIPの逐次入出力を優先して実装した。表示専用軽量化と永続的なOPFS保存は、実データの速度・メモリ・保存時間を計測した後に採否を決める。調査時の詳細な計画はGit履歴 `fdedfdc` に残す。

## 形状診断・リファクタリング(2026-09-30)

- **判断と調査:** 静的アプリ・IndexedDB・Worker構成の全面改修は不要。外部取込には座標や索引の検査がある一方、保存メッシュの復号やZIP復元後の形状利用では検証が分散していたため、共通の形状データ境界を優先した。実SfM/MVS・四面体生成はフェーズ0の実データ・精度・端末条件が未充足のため今回の対象外とした。
- **一次資料:** [Three.js r169 PLYLoader](https://github.com/mrdoob/three.js/blob/r169/examples/jsm/loaders/PLYLoader.js)の面属性による非indexed化、[STLLoader](https://threejs.org/docs/pages/STLLoader.html)の三角形ごとの独立頂点、[Open3D](https://open3d.org/docs/release/tutorial/geometry/mesh.html)の辺・頂点多様体／自己交差の区別、[Trimesh](https://github.com/mikedh/trimesh)の寸法・面積・退化面の診断を参照した。[Manifold](https://github.com/elalish/manifold)のJS/WASM利用は将来候補だが、非多様体入力を一般に修復できるものとして扱わず、今回は追加していない。
- **読込・検証の共通化:** `geometry/validation.ts`、`data.ts`、`repository.ts`へ有限XYZ・完全なバイナリ長・三角形索引・完了履歴の取得を集約。ビューア、PLY/STL出力、診断で同じ読込経路を使用する。倍率1でも入力を検査し、校正後のFloat32オーバーフローを拒否する。
- **破損入力対策:** ZIP復元はCRCやサイズの一致だけでは座標・索引の正当性を保証できないため、すべての形状本体をWorkerで検査してから最初のDB書込みへ進める。PLYは専用パーサで宣言・数値型・要素数・本体長を検査し、面属性付き形状が点群扱いになる問題や不完全な形状の黙認を修正。ASCII／binary little-endian／binary big-endianの点群・三角形・四角形に対応し、四角形は三角形化、色・UV等の付加属性は読み飛ばす。未対応の多角形や破損した本体は保存前に拒否する。
- **非破壊診断:** 「形状診断」タブで保存履歴を選択し、頂点・三角形数、外接箱の寸法・最小／最大座標、三角形面積合計、面積0の退化面、境界辺、非多様体辺、共有辺の向き不整合、重複面を表示する。診断用の頂点統合は座標完全一致だけ。退化面を辺集計から除き、重複面は面積に含める。辺・重複面は20万頂点／20万三角形を上限として、超過時は未実施を表示する。
- **校正と記録:** 対象と由来が一致する校正だけをPLY/STL出力と同じFloat32座標へ適用。JSONにschemaVersion、対象asset／stage、由来、単位、倍率、作成日時、検査条件と未検査項目を保存する。Workerは中止、画面離脱、30秒の時間切れで終了。元形状は変更せず、自己交差・頂点多様体性・実形状の精度・FEM適合性は未検査と明示する。
- **ローカル検証:** `npm test` の28テスト、`npm run typecheck`、`npm run build`、ライセンス検査、`git diff --check` が成功。解析解を持つ四面体・平面、STL形式の独立頂点、退化面／微小面／重複面／3面共有辺、点群、校正倍率と面積、検査上限、不正座標・索引・内部バイナリ、PLYの色／UV付き面・四角形・両エンディアン・破損入力、STL再取込を確認した。レポートの単位・由来・JSON直列化、Workerの事前中止／実行中中止／エラー／時間切れも検査。初期JavaScript chunkは約313KB。
- **運用:** 作業開始時に `codex/reconstruction-quality-refactor` ブランチを作成し、GitHub Actionsを無効化。開発中はローカル検証のみを実施し、workflowは追加していない。[PR #4](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/4)を作成し、独立した2名のサブエージェントでレビュー後、ユーザーの指示でmainへマージした。追加指示に従い、最後のGitHub Pages公開時だけActionsを利用した。

### PR #4レビュー・検証・整理

- 形状計算／入力解析と、UI／ZIP／データ連携を独立レビュー。CR改行のbinary PLYの本体先頭がLFの場合に1バイト消費する指摘を修正し、CR・LF・CRLFとUTF-8コメントを含む回帰テストを追加。レビュアーは改行3種類×両エンディアン×本体先頭3種類の18ケースと切断拒否を独立確認し、再レビューで阻害事項なし。
- 診断JSONに元の入力単位と、適用した校正の参照元／更新時刻も記録するよう改善。小画面の選択欄のはみ出しを修正し、317px幅と1024px幅で水平オーバーフローがないことを確認。
- ブラウザで面色付きPLYのサーフェス保存、四面体の寸法10mm・面積236.6025mm²、校正×2で20mm・946.4102mm²、別系列点群のcm→mm換算と校正非適用、履歴選択で旧結果が消えること、日英表示、ビューアの4三角面表示を確認。実Workerで正常ZIP復元に成功し、同じサイズ／正しいCRCでもNaNを含む形状ZIPは保存前に拒否（対象プロジェクトが一覧に残らない）。コンソール警告／エラーなし。
- JSON生成と直列化は自動テスト済み。内蔵ブラウザのdownloadイベントから保存先を取得できなかったため、OS上に保存されたJSONファイルの確認は未実施。実カメラ・iOS・長時間PWA試験は既存の継続課題。
- 開発用の推移依存だけを互換更新（brace-expansion 1.1.21、nanoid 3.3.19、postcss 8.5.28）し、npm監査の高3件を0件へ解消。本番依存・配布ライセンス通知の変更なし。
- 一時作業計画と完了済みの追加機能・ライセンス計画を削除。今回の計画はGit履歴 `ef3195d`、旧計画はmainの履歴に保持。未実施フェーズの正本 `Webアプリ構築_作業計画.md` は必要なため保持する。旧追加計画の低優先候補は、段階データの恒久OPFS保存、プロジェクト複製、ビューアPNG保存（フェーズ0の実測後に再評価）。ZIP逐次化は実装済み。
- PR #4をマージし、ローカルmainを同期。マージ済みの `codex/reconstruction-quality-refactor` をローカル・GitHubの両方から削除した。不要な計画MDの削除もmainへ反映済み。mainと公開用gh-pages、未実施フェーズの正本計画を保持し、Actions無効を維持する。

### GitHub Pages公開(2026-09-30)

- mainのローカル `npm run build`（型検査・ライセンス検査・PWA生成を含む）に成功し、検証済みの`app/dist`を既存の`gh-pages`へ配置した。`.nojekyll`を維持し、公開コミット`364bbde8cc7fea09190958db0b071e60aa057c8a`をプッシュ。
- ユーザーの追加指示に従い、Pages公開時のみActionsを有効化。[pages build and deployment #36712833275](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/actions/runs/36712833275)は成功し、Pages APIも対象コミットの`built`を返した。開発用workflowは0件のまま。公開完了後にActionsを再び無効化した。
- 公開URLの16配信ファイルすべてがHTTP 200を返し、SHA-256がローカルビルドと一致。公開ブラウザでアプリ起動、新しい`index-DppKCDwH.js`の読込、形状診断のマニュアル追加を確認。コンソール警告・エラーなし。

## 再開手順(使用制限などで中断した場合)

1. このファイルと `git log --oneline` で現在地を確認
2. `cd app && npm install && npm run dev` で起動確認
3. 上記「次にやること」から着手。コミットは計画項目単位で細かく
4. アプリ内の実行中ジョブはIndexedDBのcheckpointから「続きから再開」できる(ユーザーデータは失われない)


## 履歴出力と入力・バックアップの整合性改善(2026-10-04)

- 作業ブランチ `codex/project-recovery-and-export` を先に作成し、コード、公開GitHubの状態、Three.js公式PLYExporter/GitHub実装とLoC STL形式資料を調査。大規模改修は不要と判断し、局所リファクタリングと入出力改善に限定した。
- 出力画面で保存履歴を選択でき、点群PLYに加えサーフェスPLY/STLを保存可能。サーフェスPLYは共有頂点と面索引・向きを保持する。校正由来不一致の出力を防ぎ、変換をWorker化して中止・30秒制限・画面離脱時の解放を追加。出力中の重複操作も抑止。
- STLの描画用パーサ依存を解消。binaryの完全長一致とASCII全体構造を検証し、壊れた末尾facetや余剰データを部分取込しない。BOM・改行形式・複数solid・solidヘッダ付きbinaryを検証。
- ZIPの保存・復元制限を共通化。1件256MiB、ZIP/展開データ1GiB、管理情報8MiB、9,999アセットを保存前検査。実fflateヘッダ・data descriptorを含む総サイズとBlobサイズ整合も確認。直接保存のファイル選択はユーザー操作直後に維持し、検証後に書込みを開始する。
- 初回統合検証: 全48テスト、型検査、ライセンス検査を含む本番ビルドが成功。依存追加なし、npm監査0件。初期chunk約318KB。GitHub Actionsは使用せずローカル検証。
- ブラウザで既存テスト形状の履歴切替、別系列校正の出力抑止、一致する校正×2の表示、実WorkerでPLY(300B)/STL(284B)生成を確認。コンソール警告・エラー0件。内蔵ブラウザのdownloadイベントは保存先を返さず、ディスク上の保存確認は別途必要。
- 既存の未実施フェーズ計画は保持する。実再構成/WASM、四面体メッシュ、実カメラ等は今回の変更対象外。監査で見つかった動画抽出の保存直後クラッシュ時の重複防止は、2026-12-24のループ2で修正済み。
- 調査資料: https://threejs.org/docs/pages/PLYExporter.html 、https://github.com/mrdoob/three.js/blob/master/examples/jsm/exporters/PLYExporter.js 、https://www.loc.gov/preservation/digital/formats/fdd/fdd000505.shtml 、https://www.loc.gov/preservation/digital/formats/fdd/fdd000506.shtml


### PR #5 独立レビュー・最終検証

- [PR #5](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/5)作成後、3名のサブエージェントが各自の実装担当以外をレビュー。出力UI・Worker、STL/ZIP、非同期状態・文書を確認し、追加の修正必須事項なし。
- PLYをThree.js PLYLoaderでも読込み、共有索引・点群・TypedArray部分ビューの互換性を独立確認。STL切断316ケース・構文破損5ケースを拒否。
- 実ZIP出力→復元をDB境界のみモックした独立ビルドで確認。256MiB超過、保存サイズ不一致、不正IDの直接保存はcreateWritable/Blob.stream開始前に拒否。128MiBの通常保存上限もヘッダを含めて判定。
- ブラウザで日英の形状出力と通常ZIP出力(2.4KB)、375px幅で水平はみ出しがないことを確認。通常出力の保存先は内蔵ブラウザから取得できなかったため、OS保存ファイル自体の確認は未実施。コード上の生成/往復と画面の生成完了は確認済み。
- 完了した一時作業計画 `WORK_PLAN.md` を削除（初期計画はコミット `c925290` に保持）。未実施フェーズの正本計画は継続開発に必要なため保持。
- GitHub上のPRは競合なし、Actionsは無効でworkflow未実行。最終マージ後、mainへ同期して今回の作業ブランチをローカル/リモートから削除する。

## 修正要望レポート対応(2026-10-15)

- **入力と調査:** 公開版(`364bbde`)の動作確認レポート `Scan2FEM_修正要望_2026-10-15.md`(リポジトリ外)。GitHubで `gh-pages`=`364bbde`(2026-09-30)、`main`=`a3e4e51`(2026-10-04)を確認し、公開版がPR #5以降を含まないというレポートの指摘が事実であることを確認。未解決Issue・PRなし。Actions無効を維持し、ローカル検証のみ。作業ブランチ `claude/fix-requests-2026-10-15`。一時計画 `WORK_PLAN.md` は完了後に削除(内容はコミット `b6d6ca0` に保持)。
- **確認ダイアログと動画削除:** `window.confirm` を全廃し `ui/ConfirmDialog.tsx`(role=alertdialog、Esc・Tab循環・初期フォーカスはキャンセル、`data-testid` 付き)へ統一。`db/assets.ts` の `deleteVideoAsset` は抽出ジョブの有無確認と削除を単一transactionで行い、実行中・一時停止中は `VideoInUseError` で拒否。抽出フレームは同時削除か保持かを選べる。新規フレームは `sourceAssetId` で抽出元動画を参照し(`db/videoFrames.ts`、旧フレームは動画名で照合、同名動画が複数なら対象外)、ZIP検証は frame→video 参照を許容、動画削除済みの参照は復元時に外す。
- **取込:** ドラッグ&ドロップ(フォルダ再帰展開)、フォルダ選択(`webkitdirectory`)、クリップボード貼付けに対応(`capture/importFiles.ts`)。MIMEが空の場合だけ拡張子で補う。件数進捗(progressbar)と中止、直近5件の取込ログ(role=status)、対象外ファイルのスキップ件数、対応形式の明記、「取込後に自動でフレーム抽出」(localStorage保存)。カメラ起動失敗は `capture/cameraError.ts` で権限拒否/未検出/使用中/条件不一致/非セキュア/非対応に分類して原因別に案内。
- **ビューア・履歴表示:** 点群とサーフェスの保存履歴を個別に選択(既定は最新、再読込後も選択維持)。`geometry/labels.ts` で診断・出力・ビューアの履歴ラベルを「由来 · 種類 #seq · 保存日時 · ファイル名」に共通化。座標欄は6桁表示で内部値は保持。
- **ビルド版表示:** `app/scripts/build-info.mjs` + Vite `define` で `__BUILD_INFO__`(コミット短縮ハッシュ、未コミット変更は`+`、ビルド日時)を埋め込み、ヘッダーに表示。依存追加なし。
- **プロジェクト・ナビゲーション:** 作成時に3辺とも正の数を必須化(`ui/projectValidation.ts`、`min=0.001`+送信時検証)。`ui/ProjectEditForm.tsx` と `updateProjectDetails` で名称・対象物名・概算寸法・撮影方法・スケール設定・メモを後から編集可能(単位は固定)。形状診断で診断寸法が概算寸法と10倍以上食い違う場合に警告。タブを `#/p/<id>/<tab>` に反映(`ui/route.ts`)し、tablist/tab/tabpanel・`aria-selected`・矢印/Home/Endキー操作、スマホ幅で折返し。プロジェクト画面のストレージカードは1行表示(警告時は自動展開)。
- **画像一覧:** カードにファイル名・動画時刻・手入力焦点距離、読込不可バッジ。詳細に前へ/次へ(←→)・位置・削除。焦点距離検証を条件別に。一括除外に確認、「除外をすべて採用に戻す」。除外ボタンの折返しを修正。
- **ジョブ一覧:** 最新12件の注記と「すべて表示」、完了ジョブは段階成果(点数・三角形数など)を表示、経過時間(作成〜終了、一時停止込み)。外部形状取込の結果に role=status。
- **ローカル検証:** `npm test` 55テスト(新規: importFiles / cameraError / videoFrames / projectValidation / route)、`npm run typecheck`、`npm run build`(ライセンス検査・PWA生成込み)成功。初期chunk約345KB。内蔵ブラウザ(localhost:5173, 1024×768)で、寸法0の作成拒否、作成後 `#/p/<id>`、ARIAタブ、ストレージ1行表示、ビルド版表示、合成ファイル(JPEG×2・PNG・偽HEIC・テキスト・1.5秒webm)のドロップ取込→ログ2件・対象外1件スキップ・読込不可バッジ・自動抽出6フレーム、画像詳細の→送りとEsc、デモ生成2回→完了ジョブの成果表示と経過時間、ビューアで点群#1/#2の切替(別系列の警告表示)、ブラウザの戻るでタブ復帰、動画削除ダイアログ(フレーム6枚同時削除)、編集フォームでの更新と0拒否、375px幅でタブ2段折返し・横スクロールなし、英語表示、コンソールエラー0件を確認。
- **未検証・継続課題:** 実カメラでの権限拒否メッセージ表示、OSダイアログ経由のフォルダ選択と実機での貼付け、レポートの低優先項目(ビューアの軸/スケールバー/視点プリセット/PNG保存、画像の並べ替え・複数選択、パイプラインの履歴一覧、診断結果の永続化、出力内容の選択、設定画面、プロジェクト一覧の検索・複製、外部形状の単位記憶、キーボードショートカット)は見送り。

### GitHub Pages再公開(2026-10-15)

- [PR #6](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/6)(`claude/fix-requests-2026-10-15`、8コミット)をユーザー指示によりmerge commitでmainへマージ(`7bf78e4`)。マージ後のmainで `npm ci` → `npm test`(55テスト成功)→ `npm run build`(ライセンス検査・型検査・vite build・PWA precache生成)を通し、初期chunk `index-2prt-1K3.js` 345.10 kB(gzip 112.01 kB)、ViewerPanel chunk 525.28 kB。埋込みビルド版は `7bf78e4`(未コミット変更なし)。
- `gh-pages` を別worktreeに取り出し、旧アセット(`index-DppKCDwH.js`、`ViewerPanel-CO7SnUfw.js`、`STLLoader-Boq_malA.js` ほか)を削除して `app/dist` をルートへ配置、`.nojekyll` を維持。公開コミット `eca277fb7d6f3c4cdcb14f6ac35d95479c9bec40` をユーザー承認後にプッシュ。
- Pagesビルドのためだけに Actions を一時有効化(`actions/permissions` の `enabled` は `-F` で真偽値として送る必要あり。`-f` だと422)。push時点ではActionsが無効だったため `POST /pages/builds` で明示的にビルドを要求。[pages build and deployment #38706591034](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/actions/runs/38706591034) は成功し、Pages APIは `eca277f` の `built` を返した。開発用workflowは追加せず、完了後にActionsを再び無効化(`enabled: false` を確認)。
- 公開URLの17配信ファイル(`.nojekyll` 含む)すべてがHTTP 200を返し、SHA-256がローカル `app/dist` と一致。内蔵ブラウザで公開版を開き、ヘッダーに「版 7bf78e4 · 2026/10/15 17:32」、新しい `index-2prt-1K3.js` / `index-C_NFuFAC.css` の読込、Service Worker登録1件、コンソールエラー0件を確認。
- 運用メモ: zshで `while read sha path` のように変数名 `path` を使うと `PATH` が上書きされコマンドが見つからなくなる。検証スクリプトは別名か Python で書く。

## ループ1: 解析向け出力・非破壊クリーニング・ビューア強化(2026-12-24)

- **判断と調査:** 全面改修は不要。1114行の `export/zip.ts` からマニフェストのスキーマ検証を `export/zipSchema.ts` へ分離(挙動不変)。追加機能は、2026-10-15の利用者レポートで見送った項目(視点プリセット・スケールバー・PNG保存)と、計画の1E-3・1F-3/4-4のうちWASMなしで成立する部分を優先した。追加依存なし。
- **運用:** 司令塔(メイン)が計画・統合・ブラウザ確認を行い、実装はOpusのサブエージェント3体が別worktreeで並行担当(出力/クリーニング/ビューア)。作業ブランチ `claude/loop1-cleaning-viewer-export`。GitHub Actionsは無効のまま、検証はローカルのみ。
- **依存:** `npm audit fix` でvite(critical)・semver(moderate)を解消し0件。本番依存・ライセンス通知は変更なし。
- **解析向け出力(1F-3/4-4の一部):** `export/solverFormats.ts`。サーフェスを Gmsh MSH 2.2 / VTK legacy PolyData / Abaqus・CalculiX INP(S3) / OBJ で出力。PLY/STLと同じWorker・中止・30秒制限・校正適用・由来不一致時の抑止を使う。いずれも表面の三角形メッシュで四面体ソリッドではないこと、INPは断面・材料が未定義であることをUIとファイル先頭に明記。
- **非破壊クリーニング(1E-3の一部):** `geometry/cleaning.ts`(純TS)+Worker。空間ハッシュによる許容誤差付き溶接、退化面・重複面の除去、浮遊成分の除去(最大成分比/面数)、多様体辺を介した向き統一(閉じた殻は外向き)、処理後の境界辺・非多様体辺・向き矛盾辺の集計。`cleaned` 段階として元段階を参照しつつ追記し、元は不変。上限は三角形20万・頂点60万。穴埋め・自己交差の解消は行わない。UIは「形状診断」タブ内。
- **校正系列:** `geometry/coordinateFrame.ts` の `coordinateStageId` が cleaned→surface→点群 の連鎖をたどる。ビューア・出力・診断・ZIP復元検証で同じ関数を使い、クリーニング済み形状でも元と同じ校正が適用される。
- **ビューア(1D):** 視点プリセット7種、透視/正射影の切替、正射影時のみのスケールバー(1-2-5系列、未校正・校正未適用を表記)、PNG保存(背景合成、スケールバーと「デモ」の描き込み)、ワイヤーフレーム、境界辺・非多様体辺の色分け表示(分類は診断と同じ定義、Worker、20万超は未実施)。
- **ローカル検証:** `npm test` 88テスト、`npm run build`(ライセンス検査・型検査・PWA生成)成功、`npm audit` 0件。内蔵ブラウザ(localhost:5173)で、デモ生成→クリーニング保存(実Worker・IndexedDB、クリーニング済み #1)→ビューアで正射影・ワイヤーフレーム・境界辺0件・スケールバー「20 mm(未校正)」・PNG生成(1898×948、不透明)→クリーニング済みサーフェスだけを表示して2点校正(×2.5)→出力画面で校正適用表示、INP/MSHの内容確認→ZIP出力(868KB)→同ZIPの復元成功、コンソールエラー0件を確認。
- **未検証:** Gmsh・CalculiX・Abaqus・ParaViewでの実読込(未導入)、OSに保存されたファイルの確認(内蔵ブラウザはダウンロード先を返さない)、スマホ実機での処理時間、実カメラ。
- **フェーズ0への注意(未検証の調査メモ):** fTetWildはビルドにGMP(LGPLv3/GPLv2)を要求する見込みとの調査報告あり。MIT配布方針(AGPL/GPL非同梱)との整合は、フェーズ0のライセンス検査で一次資料により確認すること。

### PR #7 レビューとマージ(2026-12-24)

- [PR #7](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/7)を、実装担当とは別のOpusサブエージェント2体(形状アルゴリズム・出力形式/UI・three.js・統合)がレビュー。マージ阻害なし。指摘に従い、計測マーカーの描画順、クリーニング保存後のストレージ表示更新、向き統一の対象外と件数の判定座標の明記、溶接境界テストの3軸化を反映し、mainへマージ(`dede551`)。作業ブランチとworktreeは削除済み。

## ループ2: 穴埋め・点群フィルタ・品質レポート・プロジェクト検索/複製・堅牢化(2026-12-24)

- **運用:** 作業ブランチ `claude/loop2-repair-report-projects`。Opusのサブエージェント4体が別worktreeで並行実装し、メインが統合・検証。追加依存なし、Actions無効のままローカル検証のみ。
- **穴埋め(1E-3):** `geometry/holeFilling.ts`。処理後の境界が作る単純な閉ループ(分岐・非多様体・向き不整合を除く、辺数3〜200)だけを、頂点を追加せず折れ角最小の動的計画法で三角形化。既定は無効。平らな板の外周は埋めないが、曲がった板の外周や本来の開口は埋まり得る(UIに明記)。未処理ループは理由別に集計。
- **点群フィルタ(1E-1の一部):** `geometry/pointFilter.ts`。k-d木によるk近傍の統計的外れ値除去→ボクセル間引き(各セルは入力順で最初の元の点を残す)。`dense` の新しいseqとして追記し、`params.operation='pointFilter'` で判別。座標を動かさないため `coordinateStageId` が元点群の校正系列を継承する。上限100万点、k≤64。段階を持たない旧形式の点群は校正を継承しない。
- **品質確認レポート(4-6の一部):** `report/qualityReport.ts`。プロジェクト情報、対象形状と由来、校正の状態、寸法・面積・水密性の指標、処理履歴、検査条件、未検査項目、免責を自己完結HTML(外部参照・スクリプトなし、全ユーザー入力をエスケープ、印刷用CSS)で出力。合否判定は出さない。履歴にデモが含まれれば冒頭と末尾に「デモ」を表示。四面体メッシュ品質は未実装と明記。
- **プロジェクト一覧:** 検索(名称・対象物名・メモ)、並べ替え(localStorage保存)、複製(`db/duplicateProject.ts`)。複製は5ストアの単一readwrite transactionで、ID採番と全参照(段階連鎖・サムネイル・フレーム→動画・校正)の付け替えを行い、Blobは1件ずつget→put。ZIPと同じ方針で実行中ジョブは拒否、running段階は除外。複製中は他タブのDB書き込みが待たされる。
- **堅牢化:** ZIPマニフェストの相互参照検証を `export/zipReferences.ts` の純関数へ分離(挙動不変)し、校正系列の連鎖・循環・参照切れ・生成→検証の往復をテスト化。フレーム抽出は、保存完了からcheckpoint保存までの間に落ちると同じフレームを別IDで再保存しうることをコードで確定し、再開時に `meta.timeMs` で保存済みフレームを照合して再保存を省くよう修正(checkpoint形式は不変)。
- **ローカル検証:** `npm test` 137テスト、`npm run build`、`npm audit` 0件。内蔵ブラウザ(localhost:5173)で、校正付きプロジェクトの複製(段階3・アセット3・Blob、校正参照が複製先のIDを指すこと)、検索「コピー」で1/3件、複製先で点群フィルタ(72,000→3,346点、フィルタ済み点群 #2)、穴埋め有効のクリーニング(クリーニング済み #2)、品質レポートHTML(9KB、script 0、外部URLなし、校正×2.5適用の寸法150/150/100mm、デモ表示)、ZIP出力(911KB)→復元成功を確認。
- **未検証:** 穴のある実メッシュでのブラウザ上の穴埋め(自動テストのみ)、実動画でのクラッシュ再開、複製中のタブ終了・容量不足、レポートのA4印刷プレビュー、スマホ実機での処理時間。
- **既知の残課題(ループ3で解消):** フレーム抽出の孤立running段階、zip.ts と `buildDuplicateRecords` のID付け替えの重複。

### PR #8 レビューとマージ(2026-12-24)

- [PR #8](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/8)を別のOpusサブエージェント2体がレビュー。マージ阻害なし。穴埋めは約7.9万回の乱数検査で欠陥の増加0、複製はheadless Chromeの実IndexedDBで原子性・Blob独立を確認。指摘に従い、レポートの未翻訳ラベルと名称、複製成功後の誤った失敗表示、対象切替後のエラー残留、穴埋めの上限事前判定、対角線ガードの回帰テスト(粗いトーラス3,000試行、ガードを外すと失敗)を反映し、mainへマージ(`7d00438`)。

## ループ3: 切断平面による削除・ID付け替え共通化・フレーム抽出の堅牢化(2026-12-24)

- **運用:** 作業ブランチ `claude/loop3-cutplane-hardening`。Opusのサブエージェント2体が別worktreeで並行実装。追加依存なし、Actions無効のままローカル検証のみ。
- **切断平面(1E-2の一部):** `geometry/planeCut.ts`。軸に垂直な平面(内部は一般平面 n·p ≥ d)の片側を削除。点群は残す側の点を入力順のまま残す。サーフェスは平面をまたぐ面を切り分け、同じ辺の交点を1頂点として共有、切り口は開いたまま。最大座標×2⁻²¹以内は「平面上」とみなして残し、平面に載る面は法線が残す側を向くものだけ削除する。サーフェスは `cleaned`、点群は `dense` の新しいseqとして追記(`params.operation='planeCut'`)し、校正系列を継承。変化なしは保存しない。UIは「形状診断」タブ、ビューアに表示だけを切る「切断プレビュー」。既知の限界: 太さが最大座標の十数ulp未満の部分では切り口に非多様体辺ができうる。パイプライン画面の段階カードは種別だけで表示するため、切断済みも「クリーニング済み」「密点群」と出る。
- **ID付け替えの共通化:** `db/remapProjectRecords.ts`。ZIP取込とプロジェクト複製の採番・全参照の付け替えを統合。取込固有(running→failed、seq再採番、「(インポート)」)と複製固有(running除外、連番名、校正を外したときの扱い)は各側に残した。
- **フレーム抽出:** `createStage` 後・最初のcheckpoint前に落ちるとrunningのframes段階が孤立しうることをコードで確定し、段階IDを先にcheckpointへ保存→`bindStage`→無ければ作成、の順に変更(checkpoint形式は不変。旧版で既に孤立した段階は回収しない)。ループ本体をDOM・保存・採点を注入できる関数に切り出し、照合をエンジン経由でテスト(照合を外す等の変異で失敗することを確認)。
- **ローカル検証:** `npm test` 157テスト、`npm run build`、`npm audit` 0件。内蔵ブラウザで、クリーニング済みサーフェスをY=75mm(校正×2.5)で切断(20→14面、切断済みサーフェス #2)→穴埋め(1穴・6面追加、境界辺0)→点群の切断(72,000→22,643点)→ビューアの切断プレビューとPNG保存→品質レポート(切断済み点群の名称と処理条件が日本語表記)→ZIP出力(1.1MB)→復元成功→プロジェクト複製成功を確認。
- **未検証:** 上限付近(三角形20万・100万点)の切断の処理時間、実動画でのクラッシュ再開、スマホ実機。

### PR #9 レビューとマージ(2026-12-24)

- [PR #9](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/pull/9)を別のOpusサブエージェント2体がレビュー。マージ阻害なし。切断は約17.7万回の乱数検査で欠陥の増加0、ID付け替えは旧実装との一致をZIP 4,000件・複製2万件で確認。指摘に従い、切断プレビューで校正系列の異なる形状を同時表示したときの案内と、校正倍率が変わったときの位置リセットを反映し、mainへマージ(`88a847c`)。作業ブランチとworktreeは削除済み。
- **レビュー後修正のブラウザ確認(マージ・公開後、main `03dcfb4`、localhost:5173):** 切断プレビューの位置を10mmにしてワイヤーフレーム・正射影・計測モードを切り替えても10のまま、2点校正(60→150mm、×2.5)を保存すると既定の中央(74.99981、範囲 -0.15〜150.15)へ戻ることを確認。点群 #1 とサーフェス #2(別のデモ生成)を同時表示すると座標系列が異なる旨の案内が出て、同系列・単独表示では出ないことを確認。レビュー担当自身は実ブラウザでの確認をしていない。

### GitHub Pages再公開(2026-12-24)

- マージ後のmain(`88a847c`、未コミット変更なし)で `npm ci` → `npm test`(157テスト成功)→ `npm run build` を通し、`app/dist` 20ファイルを生成。`vite preview`(localhost:4173)で、Service Worker登録1件、分離実行有効、クリーニング・点群フィルタ・切断の各Workerの保存、ビューアと辺表示Workerの読込、コンソールエラー0件を確認。
- `gh-pages` を別worktreeに取り出し、`app/dist` をルートへ配置(`.nojekyll` 維持)。公開コミット `2291ba8ff477d87c8b7b4adc9138816e0a16cde6`(直前は `eca277f`、戻す場合はこれを再公開)。Pagesビルドのためだけに Actions を一時有効化し、[pages build and deployment #51457593183](https://github.com/Takayuki-Minagawa/Scan3D-Modeler/actions/runs/51457593183) の成功後に再び無効化(`enabled: false` を確認)。開発用workflowは追加していない。
- 公開URLの21配信ファイル(`.nojekyll` 含む)すべてがHTTP 200を返し、SHA-256がローカル `app/dist` と一致。一時プロファイルのheadless Chromeで、ヘッダー「版 88a847c · 2026/12/24 07:50」、Service Worker登録(activated)、再読込後の「WASM並列: 有効」(crossOriginIsolated)、コンソールエラー0件を確認。内蔵ブラウザでは公開版でデモ生成→クリーニング保存→切断保存(各Worker)が成功。
- **注意:** アプリ内蔵ブラウザ(Claudeデスクトップ)では、公開版のService Worker登録だけが「An unknown error occurred when fetching the script」で失敗し「WASM並列: 準備失敗」と表示された(同じファイルのfetchは200、headless Chromeでは登録成功)。今回の公開で `coi-serviceworker.js` が変わったのは生成されるビルドIDとプリキャッシュ一覧だけで、処理は前回と同じ。前回(2026-10-15)は同じ内蔵ブラウザで登録できていたため、原因は未特定。旧版(`7bf78e4`)のService Workerが入った状態からの更新も未確認。利用者の通常のChrome・Edge・Safari・スマホでの公開版確認は未実施。
