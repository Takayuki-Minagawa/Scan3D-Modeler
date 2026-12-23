import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createProject, deleteProject, listProjects } from '../db/projects';
import { duplicateProject } from '../db/duplicateProject';
import { localizeError } from '../errorText';
import { stopProjectJobs } from '../jobs/runner';
import { cleanupStaleZipImports, importProjectZip } from '../export/zip';
import type { CaptureMethod, Project, ScaleMethod, Unit } from '../types';
import { useI18n } from '../i18n';
import { StoragePanel } from '../storage/StoragePanel';
import { formatBytes, type ProjectStorageSummary } from '../storage/metrics';
import { getProjectStorageSummaries } from '../storage/projectStorage';
import { Section } from './common';
import { fmtDateTime } from './misc';
import { AppControls } from './AppControls';
import { useConfirm } from './ConfirmDialog';
import { projectValidationMessage } from './ProjectEditForm';
import { validateProjectInput } from './projectValidation';
import {
  filterProjects,
  PROJECT_SORTS,
  readProjectSort,
  saveProjectSort,
  sortProjects,
  type ProjectSort,
} from './projectListFilter';

type LocalizedMessage = { ja: string; en: string };

/** トップ画面: プロジェクト一覧+新規作成(使用書§7)+ZIPインポート */
export function ProjectList(props: { onOpen: (id: string) => void }) {
  const { language, tr } = useI18n();
  const [confirmDialog, confirm] = useConfirm();
  const [projects, setProjects] = useState<Project[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [status, setStatus] = useState<LocalizedMessage | null>(null);
  const [projectStorage, setProjectStorage] = useState<Record<
    string,
    ProjectStorageSummary
  > | null>(null);
  const [projectStorageError, setProjectStorageError] = useState(false);
  const [storageRefreshKey, setStorageRefreshKey] = useState(0);
  const importRef = useRef<HTMLInputElement>(null);
  const reloadSequence = useRef(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ProjectSort>(readProjectSort);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const visibleProjects = useMemo(
    () => sortProjects(filterProjects(projects, query), sort),
    [projects, query, sort],
  );

  const [name, setName] = useState('');
  const [objectName, setObjectName] = useState('');
  const [unit, setUnit] = useState<Unit>('mm');
  const [w, setW] = useState('100');
  const [h, setH] = useState('100');
  const [d, setD] = useState('100');
  const [captureMethod, setCaptureMethod] = useState<CaptureMethod>('video');
  const [scaleMethod, setScaleMethod] = useState<ScaleMethod>('twoPoint');
  const [formErrors, setFormErrors] = useState<string[]>([]);

  const captureMethodLabels: Record<CaptureMethod, string> = {
    video: tr('動画', 'Video'),
    photos: tr('静止画', 'Photos'),
    mixed: tr('動画+静止画', 'Video + photos'),
  };
  const scaleMethodLabels: Record<ScaleMethod, string> = {
    marker: tr('寸法既知マーカー', 'Known-size marker'),
    knownDimension: tr('対象物上の既知寸法', 'Known dimension on object'),
    twoPoint: tr('2点間の実測寸法を後で入力', 'Enter a measured two-point distance later'),
    later: tr('後で設定', 'Set later'),
  };

  const sortLabels: Record<ProjectSort, string> = {
    updated: tr('更新日時の新しい順', 'Recently updated'),
    name: tr('名称順', 'Name'),
    created: tr('作成日時の新しい順', 'Recently created'),
  };

  async function reload() {
    const sequence = ++reloadSequence.current;
    const nextProjects = await listProjects();
    if (sequence !== reloadSequence.current) return;
    setProjects(nextProjects);
    setProjectStorage(null);
    setProjectStorageError(false);
    try {
      const summaries = await getProjectStorageSummaries(nextProjects.map((p) => p.id));
      if (sequence === reloadSequence.current) setProjectStorage(summaries);
    } catch {
      if (sequence === reloadSequence.current) setProjectStorageError(true);
    }
  }
  useEffect(() => {
    void reload();
    void cleanupStaleZipImports().catch(() => undefined);
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => {
      reloadSequence.current += 1;
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const result = validateProjectInput({ name, objectName, w, h, d });
    if (!result.ok) {
      setFormErrors(result.errors.map((error) => projectValidationMessage(error, tr)));
      return;
    }
    setFormErrors([]);
    const p = await createProject({ ...result.value, unit, captureMethod, scaleMethod });
    props.onOpen(p.id);
  }

  async function handleImport(file: File | null) {
    if (!file) return;
    setStatus({ ja: 'インポート中…', en: 'Importing…' });
    try {
      const p = await importProjectZip(file);
      setStatus({ ja: `インポートしました: ${p.name}`, en: `Imported: ${p.name}` });
      // 保存は完了している。一覧の再取得だけが失敗しても「失敗」と表示しない(再試行による二重作成を防ぐ)。
      await reload().catch(() => undefined);
      setStorageRefreshKey((key) => key + 1);
    } catch (e) {
      const reason = localizeError(e);
      setStatus({
        ja: `インポート失敗: ${reason.ja}`,
        en: `Import failed: ${reason.en}`,
      });
    } finally {
      if (importRef.current) importRef.current.value = '';
    }
  }

  async function duplicate(p: Project) {
    setDuplicatingId(p.id);
    setStatus({ ja: `複製中…: ${p.name}`, en: `Duplicating…: ${p.name}` });
    try {
      const result = await duplicateProject(p.id);
      const ja = [`複製しました: ${result.project.name}`];
      const en = [`Duplicated: ${result.project.name}`];
      if (result.excludedRunningStages > 0) {
        ja.push(`未完了の段階${result.excludedRunningStages}件は複製していません。`);
        en.push(`Unfinished stages not copied: ${result.excludedRunningStages}.`);
      }
      if (result.droppedCalibration) {
        ja.push('校正の参照元を複製できないため、スケール校正は引き継いでいません。');
        en.push('The scale calibration was not copied because its source could not be copied.');
      }
      setStatus({ ja: ja.join(' / '), en: en.join(' / ') });
      // 保存は完了している。一覧の再取得だけが失敗しても「失敗」と表示しない(再試行による二重作成を防ぐ)。
      await reload().catch(() => undefined);
      setStorageRefreshKey((key) => key + 1);
    } catch (e) {
      const reason = localizeError(e);
      setStatus({ ja: `複製失敗: ${reason.ja}`, en: `Duplication failed: ${reason.en}` });
    } finally {
      setDuplicatingId(null);
    }
  }

  async function remove(p: Project) {
    if (
      !(await confirm({
        title: tr('プロジェクトを削除', 'Delete project'),
        message: tr(
          `プロジェクト「${p.name}」と、その画像・動画・形状履歴をすべて削除します。元に戻せません。必要ならZIPで退避してから削除してください。`,
          `Delete project “${p.name}” with all its images, videos and geometry history? This cannot be undone. Export a ZIP first if you need it.`,
        ),
        confirmLabel: tr('削除する', 'Delete'),
        danger: true,
      }))
    ) {
      return;
    }
    setStatus({
      ja: '削除中…(実行中のジョブを停止しています)',
      en: 'Deleting… (stopping active jobs)',
    });
    // 実行中ジョブを全タブで停止させてから削除する(孤児データ防止)
    await stopProjectJobs(p.id);
    await deleteProject(p.id);
    setStatus(null);
    await reload();
    setStorageRefreshKey((key) => key + 1);
  }

  function focusProjectStorageBreakdown() {
    const target = document.getElementById('project-storage-breakdown');
    target?.scrollIntoView({ block: 'start' });
    target?.focus({ preventScroll: true });
  }

  const today = new Date().toISOString().slice(0, 10);

  return (
    <main className="container">
      <header className="app-head app-head-with-controls">
        <div>
          <h1>Scan2FEM</h1>
          <p className="hint">
            {tr(
              '小型対象物の撮影画像から3D形状を再構成し、FEM用メッシュデータを作成する静的Webアプリ(すべての処理は端末内で完結し、サーバへ送信されません)',
              'A static web app for organizing captures and exploring a workflow toward FEM-ready data. Processing stays in this browser; no project data is uploaded by this app.',
            )}
          </p>
        </div>
        <AppControls />
      </header>

      <StoragePanel
        refreshKey={storageRefreshKey}
        onManageStorage={focusProjectStorageBreakdown}
      />

      <div
        id="project-storage-breakdown"
        tabIndex={-1}
        className="storage-breakdown-target"
        aria-label={tr('プロジェクト別ストレージ内訳', 'Storage breakdown by project')}
      >
        <Section
          title={tr('プロジェクト', 'Projects')}
          aside={
            <div className="row">
              <input
                ref={importRef}
                type="file"
                accept=".zip"
                className="hidden"
                onChange={(e) => void handleImport(e.target.files?.[0] ?? null)}
              />
              <button
                onClick={() => importRef.current?.click()}
                disabled={duplicatingId !== null}
              >
                {tr('ZIPインポート', 'Import ZIP')}
              </button>
              <button className="primary" onClick={() => setShowForm((v) => !v)}>
                {tr('新規プロジェクト', 'New project')}
              </button>
            </div>
          }
        >
          {status && (
            <p className="hint" role="status" aria-live="polite">
              {tr(status.ja, status.en)}
            </p>
          )}
          {showForm && (
            <form className="form" onSubmit={(e) => void submit(e)}>
              <label>
                {tr('プロジェクト名 *', 'Project name *')}
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tr(
                    `例: L型ブラケット_${today}_TEST01`,
                    `Example: L-bracket_${today}_TEST01`,
                  )}
                  required
                />
              </label>
              <label>
                {tr('対象物名称 *', 'Object name *')}
                <input
                  value={objectName}
                  onChange={(e) => setObjectName(e.target.value)}
                  placeholder={tr('例: L型ブラケット', 'Example: L-bracket')}
                  required
                />
              </label>
              <div className="form-row">
                <label>
                  {tr('単位', 'Unit')}
                  <select value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
                    <option value="mm">mm</option>
                    <option value="cm">cm</option>
                    <option value="m">m</option>
                  </select>
                </label>
                <label>
                  {tr('幅', 'Width')}
                  <input type="number" value={w} onChange={(e) => setW(e.target.value)} min="0.001" step="any" required />
                </label>
                <label>
                  {tr('高さ', 'Height')}
                  <input type="number" value={h} onChange={(e) => setH(e.target.value)} min="0.001" step="any" required />
                </label>
                <label>
                  {tr('奥行き', 'Depth')}
                  <input type="number" value={d} onChange={(e) => setD(e.target.value)} min="0.001" step="any" required />
                </label>
              </div>
              <div className="form-row">
                <label>
                  {tr('撮影方法', 'Capture method')}
                  <select
                    value={captureMethod}
                    onChange={(e) => setCaptureMethod(e.target.value as CaptureMethod)}
                  >
                    {Object.entries(captureMethodLabels).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr('スケール設定', 'Scale setting')}
                  <select
                    value={scaleMethod}
                    onChange={(e) => setScaleMethod(e.target.value as ScaleMethod)}
                  >
                    {Object.entries(scaleMethodLabels).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="hint">
                {tr(
                  '撮影方法とスケール設定は記録用の参考情報です(後から編集できます)。概算寸法は形状診断で校正後の寸法と大きく食い違う場合の警告に使います。',
                  'Capture method and scale setting are reference notes (editable later). The approximate size is used to warn when inspected dimensions differ greatly.',
                )}
              </p>
              {formErrors.length > 0 && (
                <ul className="warn-box" role="alert">
                  {formErrors.map((error) => <li key={error}>{error}</li>)}
                </ul>
              )}
              <div className="row">
                <button type="submit" className="primary">
                  {tr('プロジェクトを作成', 'Create project')}
                </button>
                <button type="button" onClick={() => setShowForm(false)}>
                  {tr('キャンセル', 'Cancel')}
                </button>
              </div>
            </form>
          )}

          {projects.length > 0 && (
            <p className="hint project-storage-note">
              {tr(
                '保存サイズは各プロジェクトのアセット本体の合計概算です。ブラウザ全体の使用量にはデータベース管理領域なども含まれます。',
                'Saved size is the approximate total of asset bodies in each project. Overall browser usage also includes database overhead.',
              )}
            </p>
          )}

          {projects.length > 0 && (
            <div className="project-list-controls">
              <label className="project-search">
                {tr('検索(名称・対象物名・メモ)', 'Search (name, object, note)')}
                <input
                  ref={searchRef}
                  type="text"
                  inputMode="search"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  data-testid="project-search"
                />
              </label>
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchRef.current?.focus();
                  }}
                >
                  {tr('検索をクリア', 'Clear search')}
                </button>
              )}
              <label>
                {tr('並べ替え', 'Sort by')}
                <select
                  value={sort}
                  onChange={(e) => {
                    const next = e.target.value as ProjectSort;
                    setSort(next);
                    saveProjectSort(next);
                  }}
                  data-testid="project-sort"
                >
                  {PROJECT_SORTS.map((value) => (
                    <option key={value} value={value}>
                      {sortLabels[value]}
                    </option>
                  ))}
                </select>
              </label>
              <span className="hint" aria-live="polite" data-testid="project-count">
                {tr(
                  `${visibleProjects.length} / ${projects.length} 件`,
                  `${visibleProjects.length} of ${projects.length}`,
                )}
              </span>
            </div>
          )}

          {projects.length > 0 && visibleProjects.length === 0 && (
            <p className="hint">
              {tr(
                '検索に一致するプロジェクトがありません。',
                'No projects match your search.',
              )}
            </p>
          )}

          {projects.length === 0 && !showForm ? (
            <p className="hint">
              {tr(
                'プロジェクトがまだありません。「新規プロジェクト」から作成してください。',
                'No projects yet. Create one with New project.',
              )}
            </p>
          ) : (
            <ul className="project-list">
              {visibleProjects.map((p) => (
                <li key={p.id} className="project-item">
                  <button
                    type="button"
                    className="project-open"
                    onClick={() => props.onOpen(p.id)}
                    aria-label={tr(
                      `プロジェクト「${p.name}」を開く`,
                      `Open project “${p.name}”`,
                    )}
                    aria-describedby={`project-storage-${p.id}`}
                  >
                    <strong>{p.name}</strong>
                    <span className="hint">
                      {p.objectName} ・ {tr('約', 'Approx. ')}
                      {p.approxSize.w}×{p.approxSize.h}×{p.approxSize.d}
                      {p.unit} ・ {tr('更新 ', 'Updated ')}
                      {fmtDateTime(p.updatedAt, language)}
                    </span>
                    <span
                      id={`project-storage-${p.id}`}
                      className="hint project-storage-size"
                    >
                      {projectStorageError
                        ? tr('保存サイズを取得できません', 'Saved size unavailable')
                        : projectStorage
                          ? tr(
                              `保存データ 約 ${formatBytes(projectStorage[p.id]?.bytes ?? 0, language)}`,
                              `Saved data approx. ${formatBytes(projectStorage[p.id]?.bytes ?? 0, language)}`,
                            )
                          : tr('保存サイズを計算中…', 'Calculating saved size…')}
                    </span>
                  </button>
                  <div className="project-actions">
                    <button
                      type="button"
                      className="mini"
                      disabled={duplicatingId !== null}
                      onClick={() => void duplicate(p)}
                      aria-label={tr(
                        `プロジェクト「${p.name}」を複製`,
                        `Duplicate project “${p.name}”`,
                      )}
                    >
                      {duplicatingId === p.id
                        ? tr('複製中…', 'Duplicating…')
                        : tr('複製', 'Duplicate')}
                    </button>
                    <button
                      type="button"
                      className="mini danger"
                      disabled={duplicatingId !== null}
                      onClick={() => void remove(p)}
                    >
                      {tr('削除', 'Delete')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <footer className="hint center">
        {tr(
          '本アプリが生成する形状は撮影時に見えた表面形状です。内部構造・板厚などは画像から判定できません。解析結果のみでの安全性判断は行わないでください。',
          'The app can only represent surfaces visible in captures; it cannot infer internal structure or thickness. Do not make safety decisions from these results alone.',
        )}
      </footer>
      {confirmDialog}
    </main>
  );
}
