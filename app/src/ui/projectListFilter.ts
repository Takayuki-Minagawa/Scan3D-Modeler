import type { Project } from '../types';

export const PROJECT_SORTS = ['updated', 'name', 'created'] as const;
export type ProjectSort = (typeof PROJECT_SORTS)[number];

const SORT_STORAGE_KEY = 'scan2fem:projectListSort';

export function parseProjectSort(value: unknown): ProjectSort {
  return PROJECT_SORTS.find((sort) => sort === value) ?? 'updated';
}

/** localStorageは使えない場合がある(プライベートブラウズ等)。検索語は保存しない。 */
export function readProjectSort(): ProjectSort {
  try {
    return parseProjectSort(window.localStorage.getItem(SORT_STORAGE_KEY));
  } catch {
    return 'updated';
  }
}

export function saveProjectSort(sort: ProjectSort): void {
  try {
    window.localStorage.setItem(SORT_STORAGE_KEY, sort);
  } catch {
    // 保存できなくても、この画面の間は選択を保つ
  }
}

/** 名称・対象物名・メモの部分一致。大文字小文字と前後の空白を無視する。 */
export function filterProjects(projects: readonly Project[], query: string): Project[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...projects];
  return projects.filter((project) =>
    [project.name, project.objectName, project.note ?? ''].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
}

const nameCollator = new Intl.Collator('ja', { numeric: true });

/** 日時は新しい順。同値は更新日時・IDの順で比べ、入力順に依存しない並びにする。 */
export function sortProjects(projects: readonly Project[], sort: ProjectSort): Project[] {
  return [...projects].sort((a, b) => {
    const primary =
      sort === 'name'
        ? nameCollator.compare(a.name, b.name)
        : sort === 'created'
          ? b.createdAt - a.createdAt
          : 0;
    return primary || b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}
