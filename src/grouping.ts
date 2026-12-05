import { conventionalScope } from './filter-query';
import type { PullRequest } from './github';
import { isReady } from './smart';
import { prStatus } from './status';

export type GroupMode = 'off' | 'repo' | 'area' | 'status';

export interface PullGroup {
  id: string;
  label: string;
  pullIds: string[];
}

export const GROUP_MODES: readonly GroupMode[] = ['off', 'repo', 'area', 'status'];

export const GROUP_MODE_LABELS: Record<GroupMode, string> = {
  off: 'Group',
  repo: 'Repo',
  area: 'Area',
  status: 'Status',
};

export function nextGroupMode(mode: GroupMode): GroupMode {
  return GROUP_MODES[(GROUP_MODES.indexOf(mode) + 1) % GROUP_MODES.length] ?? 'off';
}

export function parseGroupMode(raw: string | null): GroupMode {
  if (raw === 'repo' || raw === 'area' || raw === 'status' || raw === 'off') return raw;
  // Migrate old boolean `'1'` setting to repo grouping.
  return raw === '1' ? 'repo' : 'off';
}

const SCOPE_ALIASES: Record<string, string> = {
  mc: 'mission-control',
  'mission-control': 'mission-control',
  intern: 'interns',
  interns: 'interns',
  ori: 'ori',
  ui: 'web',
  frontend: 'web',
  web: 'web',
  e2e: 'tests',
  test: 'tests',
  tests: 'tests',
  'web-e2e': 'tests',
  monitor: 'monitors',
  monitors: 'monitors',
  doc: 'docs',
  docs: 'docs',
};

const STATUS_ORDER = ['Ready', 'In merge queue', 'Conflicts', 'Checks failing', 'Changes requested', 'Blocked', 'Checks running', 'Not approved', 'Draft'] as const;

function repoShortName(pull: PullRequest): string {
  return (pull.repository.nameWithOwner.split('/').at(-1) ?? pull.repository.nameWithOwner).replace(/^terraform-provider-/, 'tf-');
}

function areaFromPaths(paths: readonly string[] | undefined): string | null {
  if (paths == null || paths.length === 0) return null;
  const counts = new Map<string, number>();
  for (const path of paths) {
    const parts = path.split('/').filter(Boolean);
    if (parts.length < 2) continue;
    const candidate = ['packages', 'services', 'projects', 'apps'].includes(parts[0]!) ? parts[1]! : parts[0]!;
    if (candidate.startsWith('.') || candidate === 'src' || candidate === 'tests') continue;
    const normalized = SCOPE_ALIASES[candidate.toLowerCase()] ?? candidate.toLowerCase();
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
}

/** Deterministic area label: non-primary repo name -> conventional scope -> top touched package/service -> Other. */
export function areaOf(pull: PullRequest, primaryRepo: string | undefined): string {
  if (primaryRepo != null && pull.repository.nameWithOwner !== primaryRepo) return repoShortName(pull);
  const scope = conventionalScope(pull.title);
  if (scope != null && scope !== '') {
    const normalized = SCOPE_ALIASES[scope] ?? scope;
    if (normalized !== '') return normalized;
  }
  const fromFiles = areaFromPaths(pull.filePaths);
  if (fromFiles != null) return fromFiles;
  const typeMatch = /^(feat|fix|refactor|perf|chore|test|docs|ci|build):/i.exec(pull.title.trim());
  if (typeMatch?.[1] != null) {
    const type = typeMatch[1].toLowerCase();
    if (type === 'test') return 'tests';
    if (type === 'docs') return 'docs';
    if (type === 'ci' || type === 'build') return 'ci';
  }
  return 'Other';
}

function statusBucketOf(pull: PullRequest): string {
  if (isReady(pull)) return 'Ready';
  return prStatus(pull).label;
}

function toGroups(buckets: Map<string, PullRequest[]>, mode: Exclude<GroupMode, 'off'>, order?: readonly string[]): PullGroup[] {
  const entries = [...buckets.entries()].filter(([, list]) => list.length > 0);
  entries.sort(([leftKey, leftList], [rightKey, rightList]) => {
    if (leftKey === 'Other') return 1;
    if (rightKey === 'Other') return -1;
    if (order != null) {
      const li = order.indexOf(leftKey);
      const ri = order.indexOf(rightKey);
      if (li !== ri) return (li < 0 ? 999 : li) - (ri < 0 ? 999 : ri);
    }
    if (rightList.length !== leftList.length) return rightList.length - leftList.length;
    return leftKey.localeCompare(rightKey);
  });
  return entries.map(([label, list]) => ({
    id: `${mode}:${label.toLowerCase()}`,
    label: `${label} (${list.length})`,
    pullIds: list.map((pull) => pull.id),
  }));
}

/** Deterministic, instant grouping across all PRs (no AI latency, no 200-PR cap). */
export function groupPullsBy(pulls: readonly PullRequest[], mode: Exclude<GroupMode, 'off'>, primaryRepo?: string): PullGroup[] {
  if (pulls.length === 0) return [];
  const buckets = new Map<string, PullRequest[]>();
  const add = (key: string, pull: PullRequest): void => {
    const list = buckets.get(key);
    if (list != null) list.push(pull);
    else buckets.set(key, [pull]);
  };

  switch (mode) {
    case 'repo': {
      pulls.forEach((pull) => add(repoShortName(pull), pull));
      return toGroups(buckets, 'repo');
    }
    case 'area': {
      pulls.forEach((pull) => add(areaOf(pull, primaryRepo), pull));
      // Fold single-PR orphan areas into Other on larger queues so the list stays scannable.
      if (pulls.length >= 12) {
        const orphans: PullRequest[] = [];
        for (const [key, list] of [...buckets.entries()]) {
          if (key !== 'Other' && list.length === 1) {
            orphans.push(...list);
            buckets.delete(key);
          }
        }
        orphans.forEach((pull) => add('Other', pull));
      }
      return toGroups(buckets, 'area');
    }
    case 'status': {
      pulls.forEach((pull) => add(statusBucketOf(pull), pull));
      return toGroups(buckets, 'status', STATUS_ORDER);
    }
    default:
      return mode satisfies never;
  }
}
