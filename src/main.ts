import { hydrateIcons, icon } from './icons';
import { attachScrollFade } from './scroll-fade';
import { startAutoUpdate } from './updater';
import { collectStack, findStacks, orderByStacks, type StackSlot } from './stacks';
import { StableOrder } from './stable-order';
import { forgetThreads, loadThreads, replyToThread, setThreadResolved, type ReviewThread } from './threads';
import { findInDiff, findInDom, type FindHit } from './find-in-pr';
import { applyPastedOrder, parsePastedOrder, parsePullReference, selectPasteSource, type PastedOrder } from './pasted-order';
import { kbdHtml, watchKbdGlyphs } from './kbd-glyphs';
import { animateDialogCancel, flash, glideScrollBy, glideScrollTo, setVisibleWithMotion } from './motion';
import { buildAgentPrompt, isConflicted, isFailing, isTriageCandidate, needsAttention, prStatus, TRIAGE_META, TRIAGE_ORDER, triageReasons, type TriageReason } from './status';
import { applyThemeColors, SYSTEM_THEME_ID, THEMES, themeById, type AppTheme } from './themes';
import { ThemePicker } from './theme-picker';
import './styles.css';
import { approvePull, dequeuePull, closePull, commentOnPull, messageDevinSession, fetchViewerLogin, resetConnections, usesMergeQueue, fetchBodyExcerpts, fetchDiff, fetchMergeStates, fetchPull, fetchQueue, fetchStackNeighbors, pollMergeStatuses, type MergeState, type MergeStateUpdate, type PullExcerptRow, mergePull, openInBrowser, readClipboard, type MergeMethod, type PullRequest, type QueueKind } from './github';
import { evaluateLocalMatch, evaluateMatch, highlightTitleHtml, parseFilterQuery, passesHardConstraints, type FilterQuery, type MatchEvaluation } from './filter-query';
import { diffCacheKey, invalidatePullDetails, loadPullDetails } from './pull-details';
import { GroupedReview } from './grouped-review';
import { groupWithAi } from './file-grouping-ai';
import type { FileGrouping, PromptFile } from './file-groups';
import { NavHistory, type NavEntry, type NavSource } from './nav-history';
import { DiffView, parseDiff, type DiffStyle, type ParsedFile } from './diffs';
import { sanitizeHtml } from './sanitize';
import { hydrateMermaid } from './mermaid';
import { CommandRegistry, renderShortcut, type Command } from './commands';
import { Layout, type LayoutPreset } from './layout';
import { Lightbox, collectMedia } from './lightbox';
import { enableWindowDrag } from './window-drag';
import { enableTooltips } from './tooltip';
import { ContextMenu } from './context-menu';
import { GROUP_MODE_LABELS, groupPullsBy, nextGroupMode, parseGroupMode, type GroupMode, type PullGroup } from './grouping';
import { translateNaturalFilter } from './nl-filter';
import { adoptImages, hydratePrivateImages, imageUrlsInHtml, preloadImages } from './image-cache';
import { routeLinksToBrowser } from './external-links';
import { SEMANTIC_MATCH_THRESHOLD, semanticMatches } from './semantic-search';
import { VirtualList, type VirtualRow } from './virtual-list';
import { invalidateConversation, loadConversation, type ConversationItem } from './conversation';
import { isReady, isRecent, isSmall, matchesSmartFilter, sortPulls, type SmartFilter, type SortOrder } from './smart';
import { assessReadiness, isReadinessAvailable, readinessScore, type ReadinessResult } from './readiness';

interface State {
  kind: QueueKind;
  pulls: PullRequest[];
  filter: string;
  smartFilter: SmartFilter;
  sortOrder: SortOrder;
  checkedIds: Set<string>;
  selectedId: string | null;
  activeFileIndex: number;
  diffStyle: DiffStyle;
}

const PREFETCH_AHEAD = 5;
const DIFF_CACHE_LIMIT = 24;
const QUEUE_REFRESH_MS = 120_000;
const VIEW_TITLES: Record<QueueKind, string> = { review: 'Review requested', involved: 'Involved', mine: 'Created by me' };
const MERGE_LABELS: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Merge', rebase: 'Rebase and merge' };

const element = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (found == null) throw new Error(`missing #${id}`);
  return found as T;
};

hydrateIcons();

const dom = {
  list: element<HTMLOListElement>('pr-list'),
  filter: element<HTMLInputElement>('filter'),
  filterCount: element('filter-count'),
  filterClear: element<HTMLButtonElement>('filter-clear'),
  viewTitle: element('view-title'),
  empty: element('empty'),
  pr: element('pr'),
  crumbs: element('crumbs'),
  statusBar: element('status-bar'),
  descPane: element('desc-pane'),
  inspector: element('inspector'),
  bodySplit: element('pr-body-split'),
  files: element('files'),
  fileCount: element('file-count'),
  diffRoot: element('diff-root'),
  approve: element<HTMLButtonElement>('approve'),
  merge: element<HTMLButtonElement>('merge'),
  confirm: element<HTMLDialogElement>('confirm'),
  confirmTitle: element('confirm-title'),
  confirmText: element('confirm-text'),
  help: element<HTMLDialogElement>('help'),
  shortcutList: element('shortcut-list'),
  sort: element<HTMLSelectElement>('sort'),
  filterBar: element('filter-bar'),
  bulkBar: element('bulk-bar'),
  bulkCount: element('bulk-count'),
  bulkFix: element<HTMLButtonElement>('bulk-fix'),
  bulkDequeue: element<HTMLButtonElement>('bulk-dequeue'),
  bulkMerge: element<HTMLButtonElement>('bulk-merge'),
  bulkApprove: element<HTMLButtonElement>('bulk-approve'),
  bulkClose: element<HTMLButtonElement>('bulk-close'),
  closePull: element<HTMLButtonElement>('close-pull'),
  closeDialog: element<HTMLDialogElement>('close-dialog'),
  closeTitle: element('close-title'),
  closeList: element<HTMLOListElement>('close-list'),
  closeComment: element<HTMLTextAreaElement>('close-comment'),
  closeConfirm: element<HTMLButtonElement>('close-confirm'),
  closeConfirmLabel: element('close-confirm-label'),
  commentDialog: element<HTMLDialogElement>('comment-dialog'),
  commentTitle: element('comment-title'),
  commentBody: element<HTMLTextAreaElement>('comment-body'),
  commentHint: element('comment-hint'),
  commentSend: element<HTMLButtonElement>('comment-send'),
  commentSendLabel: element('comment-send-label'),
  bulkConfirm: element<HTMLDialogElement>('bulk-confirm'),
  triage: element<HTMLDialogElement>('triage'),
  triageTitle: element('triage-title'),
  triageSummary: element('triage-summary'),
  triageSections: element('triage-sections'),
  triageCopy: element<HTMLButtonElement>('triage-copy'),
  triageDevin: element<HTMLButtonElement>('triage-devin'),
  triageMessage: element<HTMLTextAreaElement>('triage-message'),
  bulkConfirmTitle: element('bulk-confirm-title'),
  bulkConfirmList: element('bulk-confirm-list'),
  bulkConfirmNote: element('bulk-confirm-note'),
  toast: element('toast'),
};

const state: State = {
  kind: 'mine',
  pulls: [],
  filter: '',
  smartFilter: ((['all', 'ready', 'attention', 'threads'] as const).find((filter) => filter === localStorage.getItem('smartFilter')) ?? 'all') as SmartFilter,
  sortOrder: (localStorage.getItem('sortOrder') as SortOrder | null) ?? 'smart',
  checkedIds: new Set<string>(),
  selectedId: null,
  activeFileIndex: 0,
  diffStyle: localStorage.getItem('diffStyle') === 'unified' ? 'unified' : 'split',
};

let viewer: string | null = null;
const diffCache = new Map<string, Promise<ParsedFile[]>>();
const queueCache = new Map<QueueKind, PullRequest[]>();
let isSelectedQueued = false;
let isSelectedQueueKnown = false;
const diffView = new DiffView(dom.diffRoot, state.diffStyle, { onToggle: (id, isCollapsed) => markFileCollapsed(id, isCollapsed) });
/** Files the diff pane shows right now (after Grouped / Hide tests); `allFiles` is the whole PR. */
let currentFiles: ParsedFile[] = [];
let allFiles: ParsedFile[] = [];
let groupingSubject: PullRequest | null = null;
let renderToken = 0;
let toastTimer: number | undefined;

const MERGE_ICON = icon('merge');
const MERGE_KEYS = `${kbdHtml('⌘')}${kbdHtml('↵')}`;

const MERGE_METHOD: MergeMethod = 'squash';
syncMergeLabel();


/** The merge button is redrawn on every select, refresh and queue lookup; touching the DOM only on a real change keeps it from flashing. */
function setMergeButton(html: string, title: string, isDequeue = false): void {
  if (dom.merge.dataset.html !== html) {
    dom.merge.innerHTML = html;
    dom.merge.dataset.html = html;
  }
  if (dom.merge.title !== title) dom.merge.title = title;
  dom.merge.classList.toggle('dequeue', isDequeue);
}

function syncMergeLabel(pull?: PullRequest): void {
  const selectedCount = state.checkedIds.size;
  if (selectedCount === 0 && pull?.queueEntry != null) return renderDequeueButton(pull.queueEntry);
  if (selectedCount === 0 && pull != null && stackMergeCount(pull) > 1) return syncStackMergeLabel(pull);
  const baseLabel = isSelectedQueued ? 'Merge when ready' : MERGE_LABELS[MERGE_METHOD];
  const label = selectedCount > 0 ? `${isSelectedQueued ? 'Queue' : 'Merge'} ${selectedCount} selected` : baseLabel;
  setMergeButton(`${MERGE_ICON}${selectedCount > 0 ? `<span class="merge-count">${selectedCount}</span>` : ''}${MERGE_KEYS}`, `${label}  ⌘↵`);
}

type ToastTone = 'info' | 'success' | 'error';

const TOAST_ICONS: Record<ToastTone, string> = {
  info: icon('info'),
  success: icon('circleCheck'),
  error: icon('circleAlert'),
};
const SUCCESS_PATTERN = /^(approved|merged|closed|queued|copied|added|#\d+ (queued|added))/i;

function toast(message: string, isError = false): void {
  const tone: ToastTone = isError ? 'error' : SUCCESS_PATTERN.test(message) ? 'success' : 'info';
  dom.toast.innerHTML = `<span class="toast-icon">${TOAST_ICONS[tone]}</span><span class="toast-text"></span>`;
  const text = dom.toast.querySelector('.toast-text');
  if (text != null) text.textContent = message;
  dom.toast.className = `show ${tone}`;
  toastLifetimeMs = isError ? 9000 : 4500;
  scheduleToastHide();
}

let toastLifetimeMs = 4500;

document.addEventListener('pointerdown', (event) => {
  if (dom.toast.contains(event.target as Node)) return;
  const selection = window.getSelection();
  if (selection != null && dom.toast.contains(selection.anchorNode)) selection.removeAllRanges();
}, true);

function scheduleToastHide(): void {
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    const hasSelection = dom.toast.contains(window.getSelection()?.anchorNode ?? null) && window.getSelection()?.isCollapsed === false;
    if (dom.toast.matches(':hover') || hasSelection) {
      scheduleToastHide();
      return;
    }
    dom.toast.classList.remove('show');
  }, toastLifetimeMs);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function relativeTime(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 60) return `${Math.max(minutes, 1)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d` : `${Math.round(days / 30)}mo`;
}

function loadBody(pull: PullRequest, isPriority = false): Promise<string> {
  return loadPullDetails(pull).then((details) => {
    preloadImages(imageUrlsInHtml(details.bodyHtml), isPriority);
    return details.bodyHtml;
  });
}

function loadDiff(pull: PullRequest): Promise<ParsedFile[]> {
  const key = diffCacheKey(pull);
  const cached = diffCache.get(key);
  if (cached != null) return cached;
  const pending = fetchDiff(pull).then(
    (patch) =>
      new Promise<ParsedFile[]>((resolve, reject) => {
        const parse = (): void => {
          try {
            resolve(parseDiff(key, patch));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
        if (patch.length < 200_000) parse();
        else requestAnimationFrame(() => window.setTimeout(parse, 0));
      }),
  );
  pending.catch(() => diffCache.delete(key));
  diffCache.set(key, pending);
  if (diffCache.size > DIFF_CACHE_LIMIT) diffCache.delete(diffCache.keys().next().value ?? '');
  return pending;
}

const SEMANTIC_DEBOUNCE_MS = 350;
const SEMANTIC_MIN_CHARS = 4;
let semanticQuery = '';
let semanticScores = new Map<string, number>();
let translatedRaw = '';
let translatedFilterQuery: FilterQuery | null = null;
let translatedLabel = '';
let semanticError: string | null = null;
let isSemanticLoading = false;
let semanticTimer: number | undefined;
let semanticAbort: AbortController | null = null;

let parsedFilterRaw = '';
let parsedFilterCache: FilterQuery = parseFilterQuery('');

function currentFilterQuery(): FilterQuery {
  if (state.filter !== parsedFilterRaw) {
    parsedFilterRaw = state.filter;
    parsedFilterCache = parseFilterQuery(state.filter);
  }
  return parsedFilterCache;
}

/** Active translated query when local search had 0 hits and NL->filter translation produced an exact structured filter. */
function activeTranslatedQuery(): FilterQuery | null {
  return translatedFilterQuery != null && translatedRaw === state.filter.trim().toLowerCase() ? translatedFilterQuery : null;
}

let matchInfoById = new Map<string, MatchEvaluation>();

function semanticScoreFor(pull: PullRequest, query: FilterQuery): number | undefined {
  if (query.semanticText === '' || semanticQuery !== query.semanticText) return undefined;
  return semanticScores.get(pull.id);
}

const FILTER_AI_ICON = icon('sparkles');

function renderFilterCount(pulls: readonly PullRequest[], query: FilterQuery): void {
  const hasQuery = !query.isEmpty;
  const box = dom.filter.closest('.search');
  box?.classList.toggle('has-query', hasQuery);
  if (dom.filterCount.hidden !== !hasQuery) dom.filterCount.hidden = !hasQuery;
  if (dom.filterClear.hidden !== !hasQuery) dom.filterClear.hidden = !hasQuery;
  if (!hasQuery) return;
  const count = pulls.length;
  const translated = activeTranslatedQuery();
  const isSemanticDone = isAiEnabled && query.semanticText !== '' && semanticQuery === query.semanticText && !isSemanticLoading;
  const aiAdded = isSemanticDone ? pulls.filter((pull) => matchInfoById.get(pull.id)?.kind === 'ai').length : 0;
  const usedAi = translated != null || aiAdded > 0 || isSemanticLoading;
  const renderKey = `${count}:${usedAi ? 1 : 0}`;
  if (dom.filterCount.dataset.key !== renderKey) {
    dom.filterCount.dataset.key = renderKey;
    dom.filterCount.innerHTML = usedAi ? `${FILTER_AI_ICON}<span>${count}</span>` : String(count);
  }
  dom.filterCount.classList.toggle('is-empty', count === 0 && !isSemanticLoading);
  dom.filterCount.classList.toggle('is-ai', usedAi);
  dom.filterCount.classList.toggle('is-ai-checked', false);
  dom.filterCount.classList.toggle('is-ai-error', semanticError != null && !isSemanticLoading);
  const title = isSemanticLoading
    ? 'Interpreting search with AI…'
    : translated != null
      ? `${count} matching PR${count === 1 ? '' : 's'} · AI filter: ${translated.raw}${translatedLabel !== '' ? ` (${translatedLabel})` : ''}`
      : semanticError != null && isAiEnabled
        ? `No local matches · AI fallback failed: ${semanticError}`
        : aiAdded > 0
          ? `${count} conceptual match${count === 1 ? '' : 'es'} via Clairic`
          : count === 0
            ? 'No matching PRs'
            : `${count} exact/local match${count === 1 ? '' : 'es'} (sorted by relevance)`;
  if (dom.filterCount.dataset.tip !== title) dom.filterCount.dataset.tip = title;
}

function renderSearchState(): void {
  const box = dom.filter.closest('.search');
  box?.classList.toggle('searching', isSemanticLoading);
  const query = currentFilterQuery();
  const pulls = filteredPulls();
  renderFilterCount(pulls, query);
  renderListEmpty(pulls.length, query.raw.toLowerCase());
}

function clearFilterInput(): void {
  if (dom.filter.value === '' && state.filter === '') return;
  dom.filter.value = '';
  state.filter = '';
  translatedRaw = '';
  translatedFilterQuery = null;
  translatedLabel = '';
  semanticError = null;
  scheduleSemanticSearch();
  invalidateList();
  renderList();
  renderSearchState();
}

/**
 * Precision-first AI fallback: NEVER runs when local search already found exact/local matches (so searches like
 * `Ori` or `mission-control` stay crisp with zero noise). On 0 local hits, runs 1 fast LLM call to translate
 * natural-language intent into exact qualifiers, falling back to Jev conceptual scoring only if still 0 hits.
 */
function scheduleSemanticSearch(): void {
  window.clearTimeout(semanticTimer);
  semanticAbort?.abort();
  semanticError = null;
  const query = currentFilterQuery();
  const rawLower = query.raw.toLowerCase();
  if (translatedRaw !== rawLower) {
    translatedRaw = '';
    translatedFilterQuery = null;
    translatedLabel = '';
  }
  if (!isAiEnabled || query.isEmpty || rawLower.length < SEMANTIC_MIN_CHARS || /^#?\d+$/.test(rawLower)) {
    isSemanticLoading = false;
    renderSearchState();
    return;
  }
  // If local search already matched PRs, trust the exact local results — don't pollute them with loose AI hits.
  const now = Date.now();
  const localHits = listedPulls().some((pull) => evaluateLocalMatch(pull, query, stackSlots.has(pull.id), now).score > 0);
  if (localHits) {
    isSemanticLoading = false;
    renderSearchState();
    return;
  }
  semanticTimer = window.setTimeout(() => {
    const controller = new AbortController();
    semanticAbort = controller;
    isSemanticLoading = true;
    renderSearchState();
    const repos = [...new Set(listedPulls().map((pull) => repoName(pull)))];
    void (async () => {
      try {
        // Step 1: 1-call NL -> structured filter translation (handles "ready ori prs from today", "small failing billing prs", etc.)
        const translated = await translateNaturalFilter(query.raw, repos);
        if (controller.signal.aborted || state.filter.trim().toLowerCase() !== rawLower) return;
        if (translated.query !== '') {
          const parsed = parseFilterQuery(translated.query);
          const translatedNow = Date.now();
          const hasTranslatedHits = !parsed.isEmpty && listedPulls().some((pull) => evaluateLocalMatch(pull, parsed, stackSlots.has(pull.id), translatedNow).score > 0);
          if (hasTranslatedHits) {
            translatedRaw = rawLower;
            translatedFilterQuery = parsed;
            translatedLabel = translated.explanation;
            invalidateList();
            renderList();
            return;
          }
        }
        // Step 2: purely conceptual query with 0 local/translated hits -> high-confidence Jev semantic rescue on recent PRs.
        if (query.semanticText.length < SEMANTIC_MIN_CHARS) return;
        const candidates = listedPulls().filter((pull) => passesHardConstraints(pull, query, stackSlots.has(pull.id), Date.now()));
        if (candidates.length === 0) return;
        await semanticMatches(query.semanticText, candidates, controller.signal, (partial) => {
          if (controller.signal.aborted || currentFilterQuery().semanticText !== query.semanticText) return;
          semanticQuery = query.semanticText;
          semanticScores = partial;
          invalidateList();
          renderList();
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        semanticError = errorMessage(error).split('\n')[0] ?? 'unknown error';
        console.warn('AI filter fallback failed', semanticError);
      } finally {
        if (semanticAbort === controller) {
          isSemanticLoading = false;
          renderSearchState();
        }
      }
    })();
  }, SEMANTIC_DEBOUNCE_MS);
}

const stableOrder = new StableOrder();
const PASTED_ORDER_KEY = 'pastedOrder.v1';
let pastedOrder: PastedOrder | null = loadPastedOrder();

function loadPastedOrder(): PastedOrder | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PASTED_ORDER_KEY) ?? 'null') as { numbers: number[]; headings: [number, string][] } | null;
    return saved == null ? null : { numbers: saved.numbers, headings: new Map(saved.headings) };
  } catch {
    return null;
  }
}
const leaving = new Map<string, { pull: PullRequest; label: string; isPending?: boolean }>();
let listCacheKey = '';
let filteredCache: PullRequest[] = [];
let visibleCache: PullRequest[] = [];
let listVersion = 0;

function invalidateList(): void {
  listVersion += 1;
}

function currentListKey(): string {
  return [listVersion, leaving.size, pastedOrder?.numbers.length ?? -1, listedPulls(), state.filter, translatedFilterQuery?.raw ?? '', state.smartFilter, state.sortOrder, groupMode, semanticQuery, semanticScores, aiResults.size, collapsedGroups.size].map((part) => (typeof part === 'object' ? objectId(part) : String(part))).join('|');
}

const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;

function objectId(value: object): string {
  let id = objectIds.get(value);
  if (id == null) {
    id = nextObjectId++;
    objectIds.set(value, id);
  }
  return String(id);
}

function withLeaving(ranked: PullRequest[]): PullRequest[] {
  if (leaving.size === 0) return ranked;
  const present = new Set(ranked.map((pull) => pull.id));
  return [...ranked, ...[...leaving.values()].filter((entry) => !present.has(entry.pull.id)).map((entry) => entry.pull)];
}

let stackSlots: Map<string, StackSlot> = new Map();

function computeLists(): void {
  const key = currentListKey();
  if (key === listCacheKey) return;
  listCacheKey = key;
  const pulls = listedPulls();
  stackSlots = findStacks(pulls);
  const effectiveQuery = activeTranslatedQuery() ?? currentFilterQuery();
  const needle = effectiveQuery.raw.toLowerCase();
  const now = Date.now();
  const nextMatches = new Map<string, MatchEvaluation>();
  const matching = pulls.filter((pull) => {
    const passesSmart =
      state.smartFilter === 'attention'
        ? isMergeStateSettled(pull) && needsAttention(pull)
        : state.smartFilter === 'tested'
          ? isTested(pull)
          : matchesSmartFilter(pull, state.smartFilter, now);
    if (!passesSmart) return false;
    if (effectiveQuery.isEmpty) return true;
    const evaluation = evaluateMatch(pull, effectiveQuery, {
      isStacked: stackSlots.has(pull.id),
      now,
      semanticScore: semanticScoreFor(pull, effectiveQuery),
      semanticThreshold: SEMANTIC_MATCH_THRESHOLD,
    });
    if (evaluation.score <= 0) return false;
    nextMatches.set(pull.id, evaluation);
    return true;
  });
  matchInfoById = nextMatches;
  const baseRanked = sortPulls(matching, state.sortOrder, now, aiScoreFor);
  // Exact and title matches always sort ahead of branch/file/body/fuzzy/AI matches; ties keep the chosen sort order.
  const isRelevanceSorted = effectiveQuery.positiveText.length > 0;
  const ranked = !isRelevanceSorted
    ? baseRanked
    : [...baseRanked].sort((left, right) => (nextMatches.get(right.id)?.score ?? 0) - (nextMatches.get(left.id)?.score ?? 0));
  filteredCache =
    pastedOrder != null
      ? withLeaving(applyPastedOrder(orderByStacks(ranked, stackSlots), pastedOrder))
      : isRelevanceSorted
        ? withLeaving(ranked)
        : orderByStacks(stableOrder.apply(withLeaving(ranked), [state.kind, state.smartFilter, state.sortOrder, needle, groupMode].join('|')), stackSlots);
  visibleCache = groupMode === 'off' ? filteredCache : listSections(filteredCache).flatMap((section) => (section.group != null && collapsedGroups.has(section.group.id) ? [] : section.pulls));
}

function filteredPulls(): PullRequest[] {
  computeLists();
  return filteredCache;
}

function visiblePulls(): PullRequest[] {
  computeLists();
  return visibleCache;
}

let smartCountsSource: PullRequest[] | null = null;
let smartCountsPasted: PastedOrder | null = null;
let lastStatesVersion = -1;

function smartCountScope(): PullRequest[] {
  return pastedOrder == null ? state.pulls : applyPastedOrder(listedPulls(), pastedOrder);
}

function renderSmartCounts(): void {
  if (smartCountsSource === state.pulls && smartCountsPasted === pastedOrder && lastStatesVersion === listVersion && dom.sort.value === state.sortOrder && dom.filterBar.querySelector('.chip.active')?.getAttribute('data-smart') === state.smartFilter) return;
  smartCountsSource = state.pulls;
  smartCountsPasted = pastedOrder;
  lastStatesVersion = listVersion;
  const scope = smartCountScope();
  const now = Date.now();
  const counts: Record<SmartFilter, number> = {
    all: scope.length,
    ready: scope.filter(isReady).length,
    small: scope.filter(isSmall).length,
    recent: scope.filter((pull) => isRecent(pull, now)).length,
    attention: scope.filter((pull) => isMergeStateSettled(pull) && needsAttention(pull)).length,
    threads: scope.filter((pull) => (pull.openThreads ?? 0) > 0).length,
    tested: scope.filter(isTested).length,
  };
  dom.filterBar.querySelectorAll<HTMLElement>('[data-smart-count]').forEach((badge) => (badge.textContent = String(counts[badge.dataset.smartCount as SmartFilter])));
  dom.filterBar.querySelectorAll<HTMLElement>('[data-smart]').forEach((chip) => chip.classList.toggle('active', chip.dataset.smart === state.smartFilter));
  dom.sort.value = state.sortOrder;
}

/** PRs a pasted link pulled in from outside this view (the rest of its stack); cleared with the pasted order. */
let pastedExtras: PullRequest[] = [];
let listedSource: [PullRequest[], PullRequest[]] | null = null;
let listedCache: PullRequest[] = [];

/** The view's PRs plus any pasted extras it doesn't already have. */
function listedPulls(): PullRequest[] {
  if (listedSource?.[0] === state.pulls && listedSource[1] === pastedExtras) return listedCache;
  listedSource = [state.pulls, pastedExtras];
  const present = new Set(state.pulls.map((pull) => pull.id));
  const extras = pastedExtras.filter((pull) => !present.has(pull.id));
  listedCache = extras.length === 0 ? state.pulls : [...state.pulls, ...extras];
  return listedCache;
}

let pullIndexSource: PullRequest[] | null = null;
let pullIndex = new Map<string, PullRequest>();

function pullById(id: string | null): PullRequest | undefined {
  if (id == null) return undefined;
  const pulls = listedPulls();
  if (pullIndexSource !== pulls) {
    pullIndexSource = pulls;
    pullIndex = new Map(pulls.map((pull) => [pull.id, pull]));
  }
  return pullIndex.get(id);
}

function selectedPull(): PullRequest | undefined {
  return pullById(state.selectedId);
}

function queuePosition(entry: NonNullable<PullRequest['queueEntry']>): string {
  return entry.position < 0 ? 'In merge queue' : `In merge queue #${entry.position + 1}`;
}

function queueLabel(pull: PullRequest): string {
  const entry = pull.queueEntry;
  if (entry == null) return '';
  if (entry.position < 0) return 'Added to the merge queue · waiting for GitHub to confirm';
  const phase = entry.state === 'AWAITING_CHECKS' ? 'running checks' : entry.state === 'MERGEABLE' ? 'merging' : entry.state === 'UNMERGEABLE' ? 'failed' : entry.state.toLowerCase().replace(/_/g, ' ');
  return `In merge queue · #${entry.position + 1} · ${phase}`;
}

function statusIcon(pull: PullRequest): string {
  const status = prStatus(pull);
  return `<span class="status ${status.tone}" title="${escapeHtml(status.tone === 'queued' ? queueLabel(pull) : status.label)}"></span>`;
}

function checksIcon(pull: PullRequest): string {
  if (pull.failingRequired != null && (pull.checkState === 'FAILURE' || pull.checkState === 'ERROR')) {
    if (pull.failingRequired.length > 0) return `<span class="check bad" title="Required checks failing: ${escapeHtml(pull.failingRequired.join(', '))}">${icon('x')}</span>`;
    return `<span class="check ok" title="Required checks passed${pull.failingOptional != null && pull.failingOptional > 0 ? ` · ${pull.failingOptional} optional failed` : ''}">${icon('check')}</span>`;
  }
  switch (pull.checkState) {
    case 'SUCCESS':
      return `<span class="check ok" title="Checks passed">${icon('check')}</span>`;
    case 'FAILURE':
    case 'ERROR':
      return `<span class="check bad" title="Checks failed">${icon('x')}</span>`;
    case 'PENDING':
    case 'EXPECTED':
      return `<span class="check wait" title="Checks running">${icon('circleDashed')}</span>`;
    case null:
      return '';
    default:
      return pull.checkState satisfies never;
  }
}

function readinessDot(pull: PullRequest): string {
  const score = aiScoreFor(pull);
  if (score == null) return '';
  const percent = Math.round(Math.max(0, Math.min(1, score)) * 100);
  const toneName = percent >= 70 ? 'ok' : percent >= 50 ? 'wait' : 'bad';
  const result = aiResults.get(aiKey(pull));
  const isRisky = (result?.risk ?? 0) >= 0.75;
  const title = [`Readiness ${percent}`, result?.reason ?? '', isRisky ? 'High-risk area: review carefully' : ''].filter((part) => part !== '').join(' · ');
  return `<span class="ai-score ${toneName}${isRisky ? ' risky' : ''}" title="${escapeHtml(title)}">${percent}</span>`;
}

function avatar(pull: PullRequest): string {
  const url = pull.author?.avatarUrl;
  return url == null ? '<span class="avatar"></span>' : `<img class="avatar" src="${escapeHtml(url)}&s=40" alt="" decoding="async" />`;
}

function repoName(pull: PullRequest): string {
  return pull.repository.nameWithOwner.split('/')[1] ?? pull.repository.nameWithOwner;
}

function mostCommonRepo(): string | undefined {
  const counts = new Map<string, number>();
  state.pulls.forEach((pull) => counts.set(pull.repository.nameWithOwner, (counts.get(pull.repository.nameWithOwner) ?? 0) + 1));
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
}

function repoTag(pull: PullRequest, primaryRepo: string | undefined): string {
  if (pull.repository.nameWithOwner === primaryRepo) return '';
  return `<span class="repo-tag">${escapeHtml(repoName(pull).replace(/^terraform-provider-/, 'tf-'))}</span>`;
}

function renderCounts(): void {
  document.querySelectorAll<HTMLElement>('[data-count]').forEach((badge) => {
    const pulls = queueCache.get(badge.dataset.count as QueueKind);
    badge.textContent = pulls == null ? '' : String(pulls.length);
  });
}

let groupMode: GroupMode = parseGroupMode(localStorage.getItem('grouped'));
const collapsedGroups = new Set<string>(JSON.parse(localStorage.getItem('collapsedGroups') ?? '[]') as string[]);

function toggleGrouping(): void {
  groupMode = nextGroupMode(groupMode);
  localStorage.setItem('grouped', groupMode);
  invalidateList();
  renderList();
  toast(groupMode === 'off' ? 'Grouping off' : `Grouped by ${GROUP_MODE_LABELS[groupMode].toLowerCase()}`);
}

interface ListSection {
  group: PullGroup | null;
  pulls: PullRequest[];
}

function pastedSections(pulls: PullRequest[], order: PastedOrder): ListSection[] {
  const sections: ListSection[] = [];
  for (const pull of pulls) {
    const label = order.headings.get(pull.number) ?? 'Pasted order';
    const last = sections.at(-1);
    if (last?.group?.label === label) last.pulls.push(pull);
    else sections.push({ group: { id: `pasted:${sections.length}:${label}`, label, pullIds: [] }, pulls: [pull] });
  }
  sections.forEach((section) => section.group != null && (section.group.pullIds = section.pulls.map((pull) => pull.id)));
  return sections;
}

function listSections(pulls: PullRequest[]): ListSection[] {
  if (pastedOrder != null) return pastedSections(pulls, pastedOrder);
  if (groupMode === 'off') return [{ group: null, pulls }];
  const byId = new Map(pulls.map((pull) => [pull.id, pull]));
  return groupPullsBy(pulls, groupMode, mostCommonRepo())
    .map((group): ListSection => ({
      group,
      pulls: group.pullIds.map((id) => byId.get(id)).filter((pull): pull is PullRequest => pull != null),
    }))
    .filter((section) => section.pulls.length > 0);
}

function groupHeader(section: ListSection): string {
  const group = section.group;
  if (group == null) return '';
  const isCollapsed = collapsedGroups.has(group.id);
  return `<li class="group-row${isCollapsed ? ' collapsed' : ''}" data-group="${escapeHtml(group.id)}">
    <span class="caret">${icon('chevronRight')}</span>
    <span class="group-label" title="${escapeHtml(group.label)}">${escapeHtml(group.label)}</span>
    <button class="group-select" data-group-select="${escapeHtml(group.id)}" title="Select all ${section.pulls.length} in group">Select</button>
  </li>`;
}

const ROW_HEIGHT = 40;
const GROUP_ROW_HEIGHT = 34;
const virtualList = new VirtualList(dom.list);

/** Stack rail classes: which neighbours in the list belong to the same stack, so the rail joins them. */
function stackClasses(pulls: readonly PullRequest[], index: number): string {
  const stackId = stackSlots.get(pulls[index]!.id)?.stackId;
  if (stackId == null) return '';
  const isJoinedUp = index > 0 && stackSlots.get(pulls[index - 1]!.id)?.stackId === stackId;
  const isJoinedDown = index < pulls.length - 1 && stackSlots.get(pulls[index + 1]!.id)?.stackId === stackId;
  return ` in-stack${isJoinedUp ? ' stack-up' : ''}${isJoinedDown ? ' stack-down' : ''}`;
}

function stackPill(pull: PullRequest): string {
  const slot = stackSlots.get(pull.id);
  if (slot == null) return '';
  const position = slot.index === 0 ? 'bottom, merges first' : slot.index === slot.size - 1 ? 'top' : `on ${pull.baseRefName}`;
  return `<span class="stack-pill" title="Stacked PR ${slot.index + 1} of ${slot.size} (${escapeHtml(position)})">${icon('layers')}${slot.index + 1}/${slot.size}</span>`;
}

function matchBadge(pull: PullRequest, query: FilterQuery): string {
  if (query.isEmpty || query.positiveText.length === 0) return '';
  const match = matchInfoById.get(pull.id);
  if (match == null) return '';
  switch (match.kind) {
    case 'file':
      return `<span class="match-pill" title="Matched file: ${escapeHtml(match.matchedFile ?? '')}">file</span>`;
    case 'body':
      return '<span class="match-pill" title="Matched in PR description">body</span>';
    case 'fuzzy':
      return '<span class="match-pill" title="Fuzzy match">~</span>';
    case 'ai': {
      const pct = Math.round((semanticScoreFor(pull, query) ?? 0) * 100);
      return `<span class="ai-match-pill" title="Matched conceptually by Clairic (${pct}%)">AI</span>`;
    }
    case 'exact':
    case 'title':
    case 'meta':
    case 'none':
      return '';
    default:
      return match.kind satisfies never;
  }
}

function rowHtml(pull: PullRequest, primaryRepo: string | undefined, query: FilterQuery, stackClass = ''): string {
  const isChecked = state.checkedIds.has(pull.id);
  const exit = leaving.get(pull.id);
  const titleMarkup = query.positiveText.length > 0 ? highlightTitleHtml(pull.title, query, escapeHtml) : escapeHtml(pull.title);
  return `<li data-key="${pull.id}" data-id="${pull.id}" class="${pull.id === state.selectedId ? 'selected' : ''}${stackClass}${isChecked ? ' checked' : ''}${pull.queueEntry != null ? ' queued' : ''}${exit != null ? ' leaving' : ''}${exit?.isPending === true ? ' pending' : ''}${failedMerges.has(pull.id) ? ' merge-failed' : ''}"${exit != null ? ` data-leaving="${escapeHtml(exit.label)}"` : ''}>
        <span class="check-box" data-check="${pull.id}" role="checkbox" aria-checked="${isChecked}" title="Select  E / ⇧V"></span>
        ${statusIcon(pull)}
        <span class="id" title="${escapeHtml(pull.repository.nameWithOwner)}">${repoTag(pull, primaryRepo)}#${pull.number}</span>
        <span class="t">${stackPill(pull)}${matchBadge(pull, query)}${titleMarkup}</span>
        <span class="right">${(pull.openThreads ?? 0) > 0 ? `<span class="thread-pill" title="${pull.openThreads} unresolved thread${pull.openThreads === 1 ? '' : 's'}  ⇧C">${icon('comment')}${pull.openThreads}</span>` : ''}${pull.queueEntry != null ? `<span class="queue-pill" title="${escapeHtml(queueLabel(pull))}">Queued</span>` : ''}${readinessDot(pull)}${checksIcon(pull)}<span class="delta"><i class="add">+${pull.additions}</i> <i class="del">−${pull.deletions}</i></span><span class="age">${relativeTime(pull.updatedAt)}</span>${avatar(pull)}</span>
      </li>`;
}

function renderListEmpty(count: number, needle: string): void {
  const box = document.getElementById('list-empty');
  if (box == null) return;
  const isBooting = !lastFetchedAt.has(state.kind) && state.pulls.length === 0;
  const isSearching = needle !== '' && isSemanticLoading;
  const isAwaiting = count === 0 && state.pulls.length > 0 && isAwaitingMergeStates();
  const kind = count > 0 || isBooting ? '' : isSearching ? 'searching' : isAwaiting ? 'checking' : state.pulls.length === 0 ? 'empty' : needle !== '' ? 'no-results' : 'filtered';
  if (box.dataset.kind === kind) return;
  box.dataset.kind = kind;
  const filterLabel = state.smartFilter === 'ready' ? 'Ready' : state.smartFilter === 'attention' ? 'Unready' : state.smartFilter === 'threads' ? 'waiting on review threads' : state.smartFilter;
  const views: Record<string, string> = {
    searching: `${icon('search', 'empty-ico')}<b>Searching…</b><span>Looking for “${escapeHtml(needle)}”</span><div class="empty-skel"><span></span><span></span><span></span></div>`,
    checking: `<div class="empty-overlay"><b>Checking merge status…</b><span>Asking GitHub which PRs are ready to merge</span></div>`,
    'no-results': `${icon('search', 'empty-ico')}<b>No pull requests match “${escapeHtml(needle)}”</b><span>Try another word, or clear the filter</span><button type="button" class="ghost" data-empty-action="clear-filter">Clear filter <kbd>esc</kbd></button>`,
    filtered: `${icon('circleCheck', 'empty-ico')}<b>Nothing is ${escapeHtml(filterLabel)} right now</b><span>Everything else is still in All</span><button type="button" class="ghost" data-empty-action="show-all">Show all <kbd>⌥</kbd><kbd>0</kbd></button>`,
    empty: `${icon('circleCheck', 'empty-ico')}<b>Inbox zero</b><span>No open pull requests in this view</span>`,
  };
  box.innerHTML = kind === '' ? '' : kind === 'checking' ? `<div class="list-checking">${listSkeleton()}${views[kind]}</div>` : `<div class="list-empty-inner">${views[kind]}</div>`;
  box.hidden = kind === '';
}

/** A pasted list that matches nothing in a loaded view (pasted wrong, saved from an old session, or everything since merged) just hides every PR, so drop it. */
function dropEmptyPastedOrder(): boolean {
  if (pastedOrder == null || !lastFetchedAt.has(state.kind) || state.filter.trim() !== '') return false;
  const numbers = new Set(pastedOrder.numbers);
  if (listedPulls().some((pull) => numbers.has(pull.number))) return false;
  const count = pastedOrder.numbers.length;
  setPastedOrder(null);
  toast(`None of the ${count} pasted PRs are in ${VIEW_TITLES[state.kind]}, so showing every PR`);
  return true;
}

function renderList(): void {
  if (dropEmptyPastedOrder()) return;
  const pulls = filteredPulls();
  const primaryRepo = mostCommonRepo();
  const sections = listSections(pulls);
  const query = activeTranslatedQuery() ?? currentFilterQuery();
  const needle = currentFilterQuery().raw.toLowerCase();
  const rows: VirtualRow[] = [];
  for (const section of sections) {
    const group = section.group;
    if (group != null) rows.push({ key: `group:${group.id}`, height: GROUP_ROW_HEIGHT, render: () => groupHeader(section).replace('<li ', `<li data-key="group:${escapeHtml(group.id)}" `) });
    if (section.group != null && collapsedGroups.has(section.group.id)) continue;
    section.pulls.forEach((pull, index) => {
      const stackClass = stackClasses(section.pulls, index);
      rows.push({ key: pull.id, height: ROW_HEIGHT, render: () => rowHtml(pull, primaryRepo, query, stackClass) });
    });
  }
  dom.list.classList.toggle('grouped', groupMode !== 'off');
  virtualList.setRows(rows);
  renderFilterCount(pulls, currentFilterQuery());
  renderListEmpty(pulls.length, needle);
  virtualList.highlightKey(pulls.some((pull) => pull.id === state.selectedId) ? state.selectedId : null);
  const groupBtn = document.getElementById('toggle-grouping');
  groupBtn?.classList.toggle('active', groupMode !== 'off');
  const groupLabel = document.getElementById('grouping-label');
  if (groupLabel != null) groupLabel.textContent = GROUP_MODE_LABELS[groupMode];
  renderCounts();
  renderSmartCounts();
  renderBulkBar();
  syncDetailVisibility(pulls);
}

let pendingAutoSelect = 0;

function isAwaitingMergeStates(): boolean {
  if (state.smartFilter !== 'ready' && state.smartFilter !== 'attention') return false;
  return state.pulls.some((pull) => pull.mergeStateStatus === 'UNKNOWN' && !pull.isDraft);
}

function isMergeStateSettled(pull: PullRequest): boolean {
  return pull.isDraft || pull.mergeStateStatus !== 'UNKNOWN';
}

function syncDetailVisibility(pulls: PullRequest[]): void {
  const hasSelection = selectedPull() != null;
  if (state.pulls.length > 0) document.getElementById('list-skeleton')?.remove();
  if (hasSelection) {
    clearBootSkeletons();
    dom.pr.hidden = false;
    dom.empty.hidden = true;
    return;
  }
  const first = pulls[0];
  if (first != null) {
    cancelAnimationFrame(pendingAutoSelect);
    pendingAutoSelect = requestAnimationFrame(() => {
      if (selectedPull() == null) void select(first, 'replace');
    });
    return;
  }
  if (!lastFetchedAt.has(state.kind) && state.pulls.length === 0) return;
  if (pulls.length === 0 && state.pulls.length > 0 && isAwaitingMergeStates()) {
    dom.pr.hidden = true;
    dom.empty.hidden = false;
    if (!dom.empty.classList.contains('is-loading')) {
      dom.empty.classList.add('is-loading');
      dom.empty.innerHTML = `<div class="boot-skeleton" aria-busy="true">${bootSkeleton()}</div>`;
    }
    return;
  }
  clearBootSkeletons();
  showDiffLoading(false);
  renderDiffNotice(null);
  dom.pr.hidden = true;
  dom.empty.hidden = false;
  dom.empty.textContent = state.pulls.length === 0 ? 'No pull requests here.' : pulls.length === 0 ? 'No matches.' : 'Select a pull request';
}

function mergeState(pull: PullRequest): { label: string; tone: string } {
  if (pull.queueEntry != null) return { label: pull.queueEntry.state === 'UNMERGEABLE' ? 'Queue failed' : queuePosition(pull.queueEntry), tone: pull.queueEntry.state === 'UNMERGEABLE' ? 'bad' : 'wait' };
  if (pull.isDraft) return { label: 'Draft', tone: 'muted' };
  if (pull.mergeable === 'CONFLICTING') return { label: 'Conflicts', tone: 'bad' };
  switch (pull.mergeStateStatus) {
    case 'CLEAN':
    case 'HAS_HOOKS':
      return { label: 'Ready', tone: 'ok' };
    case 'UNSTABLE':
      return { label: 'Checks failing', tone: 'bad' };
    case 'BLOCKED':
      return { label: 'Blocked', tone: 'bad' };
    case 'BEHIND':
      return { label: 'Behind base', tone: 'wait' };
    default:
      return { label: 'Checking…', tone: 'muted' };
  }
}

function reviewLabel(pull: PullRequest): { label: string; tone: string } {
  switch (pull.reviewDecision) {
    case 'APPROVED':
      return { label: 'Approved', tone: 'ok' };
    case 'CHANGES_REQUESTED':
      return { label: 'Changes requested', tone: 'bad' };
    case 'REVIEW_REQUIRED':
      return { label: 'Review required', tone: 'wait' };
    case null:
      return { label: 'Not approved', tone: 'wait' };
    default:
      return pull.reviewDecision satisfies never;
  }
}

function checksLabel(pull: PullRequest): { label: string; tone: string } {
  if (pull.failingRequired != null && (pull.checkState === 'FAILURE' || pull.checkState === 'ERROR')) {
    return pull.failingRequired.length > 0 ? { label: `Required failing (${pull.failingRequired.join(', ')})`, tone: 'bad' } : { label: 'Required passing', tone: 'ok' };
  }
  switch (pull.checkState) {
    case 'SUCCESS':
      return { label: 'Passing', tone: 'ok' };
    case 'FAILURE':
    case 'ERROR':
      return { label: 'Failing', tone: 'bad' };
    case 'PENDING':
    case 'EXPECTED':
      return { label: 'Running', tone: 'wait' };
    case null:
      return { label: 'Not approved', tone: 'wait' };
    default:
      return pull.checkState satisfies never;
  }
}



function skeletonLine(width: string, extra = ''): string {
  return `<span class="sk-line ${extra}" style="width:${width}"></span>`;
}

function conversationSkeleton(): string {
  return `<div class="skeleton">${[0, 1].map(() => `<div class="sk-comment"><span class="sk-avatar"></span><div class="sk-comment-body">${skeletonLine('28%')}${skeletonLine('92%')}${skeletonLine('70%')}</div></div>`).join('')}</div>`;
}

const REVIEW_LABELS: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: 'approved', tone: 'ok' },
  CHANGES_REQUESTED: { label: 'requested changes', tone: 'bad' },
  COMMENTED: { label: 'reviewed', tone: 'muted' },
  DISMISSED: { label: 'review dismissed', tone: 'muted' },
};

let showBotComments = localStorage.getItem('showBotComments') !== '0';

function conversationItemHtml(item: ConversationItem): string {
  const review = item.reviewState == null ? null : REVIEW_LABELS[item.reviewState] ?? { label: item.reviewState.toLowerCase(), tone: 'muted' };
  const avatarHtml = item.avatarUrl == null ? '<span class="avatar"></span>' : `<img class="avatar" src="${escapeHtml(item.avatarUrl)}&s=48" alt="" decoding="async" />`;
  const action = review == null ? 'commented' : `<span class="review-state tone-${review.tone}">${review.label}</span>`;
  const inline = item.inlineCount > 0 ? `<span class="muted">· ${item.inlineCount} inline comment${item.inlineCount === 1 ? '' : 's'}</span>` : '';
  const body = item.html.trim() === '' ? '' : `<div class="markdown comment-body">${sanitizeHtml(item.html)}</div>`;
  return `<article class="comment${item.isBot ? ' is-bot' : ''}${review != null ? ` review tone-${review.tone}` : ''}">
    <header>${avatarHtml}<b>${escapeHtml(item.author)}</b>${item.isBot ? '<span class="bot-tag">bot</span>' : ''}${action}${inline}<a class="comment-time" href="${escapeHtml(item.url)}" title="Open on GitHub">${relativeTime(item.at)} ago</a></header>
    ${body}
  </article>`;
}

let showResolvedThreads = false;
let currentThreads: ReviewThread[] = [];

function threadHtml(thread: ReviewThread): string {
  const location = `${thread.path}${thread.line != null ? `:${thread.line}` : ''}`;
  const [first, ...rest] = thread.comments;
  const commentHtml = (comment: ReviewThread['comments'][number], isReply: boolean): string => `<div class="thread-comment${isReply ? ' is-reply' : ''}">
      <header>${comment.avatarUrl == null ? '<span class="avatar"></span>' : `<img class="avatar" src="${escapeHtml(comment.avatarUrl)}&s=40" alt="" decoding="async" />`}<b>${escapeHtml(comment.author)}</b>${comment.isBot ? '<span class="bot-tag">bot</span>' : ''}<a class="comment-time" href="${escapeHtml(comment.url)}" title="Open on GitHub">${relativeTime(comment.at)} ago</a></header>
      <div class="markdown comment-body">${sanitizeHtml(comment.html)}</div>
    </div>`;
  const resolveLabel = thread.isResolved ? 'Unresolve' : 'Resolve';
  return `<article class="thread${thread.isResolved ? ' is-resolved' : ''}${thread.isOutdated ? ' is-outdated' : ''}" data-thread="${escapeHtml(thread.id)}">
    <header class="thread-head">
      <button type="button" class="thread-loc" data-thread-jump="${escapeHtml(thread.id)}" title="Show in diff">${icon('preview')}<code>${escapeHtml(location)}</code></button>
      ${thread.isOutdated ? '<span class="thread-tag">outdated</span>' : ''}
      ${thread.isResolved ? '<span class="thread-tag ok">resolved</span>' : ''}
      <span class="thread-actions">
        <button type="button" class="ghost thread-reply-open" data-thread-reply="${escapeHtml(thread.id)}" title="Reply">${icon('comment')}Reply</button>
        ${thread.canResolve ? `<button type="button" class="ghost thread-resolve" data-thread-resolve="${escapeHtml(thread.id)}" data-resolved="${thread.isResolved ? '1' : '0'}" title="${resolveLabel} thread">${icon(thread.isResolved ? 'refresh' : 'check')}${resolveLabel}</button>` : ''}
      </span>
    </header>
    ${first == null ? '' : commentHtml(first, false)}
    ${rest.map((comment) => commentHtml(comment, true)).join('')}
    ${thread.totalComments > thread.comments.length ? `<div class="thread-more muted">${thread.totalComments - thread.comments.length} more on GitHub</div>` : ''}
    <form class="thread-reply" data-thread-form="${escapeHtml(thread.id)}" hidden>
      <textarea rows="3" placeholder="Reply… (↵ to send${thread.canResolve && !thread.isResolved ? ', ⌘↵ to send and resolve' : ''}, ⇧↵ for a new line)"></textarea>
      <div class="thread-reply-actions">
        <button type="button" class="ghost" data-thread-cancel>Cancel <kbd>esc</kbd></button>
        ${thread.canResolve && !thread.isResolved ? '<button type="button" class="ghost" data-thread-send-resolve>Reply &amp; resolve <kbd>⌘</kbd><kbd>↵</kbd></button>' : ''}
        <button type="button" class="primary" data-thread-send>Reply <kbd>↵</kbd></button>
      </div>
    </form>
  </article>`;
}

function syncThreadsButton(open: number | null): void {
  const button = document.getElementById('threads-button') as HTMLButtonElement | null;
  const badge = button?.querySelector<HTMLElement>('.threads-badge');
  if (button == null || badge == null) return;
  button.disabled = open == null || open === 0 && currentThreads.length === 0;
  badge.hidden = open == null || open === 0;
  badge.textContent = String(open ?? 0);
  button.dataset.tip = open == null ? 'Loading review threads…' : open === 0 ? (currentThreads.length === 0 ? 'No review threads on this PR' : 'All review threads resolved') : `Resolve ${open} open review thread${open === 1 ? '' : 's'}  ⇧C`;
}

function renderThreads(section: HTMLElement, threads: ReviewThread[]): void {
  currentThreads = threads;
  syncThreadsButton(threads.filter((thread) => !thread.isResolved).length);
  const open = threads.filter((thread) => !thread.isResolved);
  const resolved = threads.length - open.length;
  section.hidden = threads.length === 0;
  if (threads.length === 0) return;
  const shown = showResolvedThreads ? threads : open;
  section.innerHTML = `<div class="conversation-head"><span>${open.length === 0 ? 'Review threads' : `Open threads <span class="thread-count">${open.length}</span>`}</span>${resolved > 0 ? `<button type="button" class="link-button" data-toggle-resolved>${showResolvedThreads ? 'Hide' : 'Show'} ${resolved} resolved</button>` : ''}</div>
    <div class="thread-list">${shown.length === 0 ? '<p class="muted thread-empty">All threads resolved.</p>' : shown.map(threadHtml).join('')}</div>`;
  clampLongComments(section);
  hydratePrivateImages(section);
  void hydrateMermaid(section);
}

async function refreshThreads(pull: PullRequest, description: HTMLElement, token: number, isFresh = false): Promise<void> {
  const section = description.querySelector<HTMLElement>('[data-threads]');
  if (section == null) return;
  try {
    const threads = await loadThreads(pull, isFresh);
    if (token !== renderToken) return;
    renderThreads(section, threads);
    const open = threads.filter((thread) => !thread.isResolved).length;
    if (pull.openThreads !== open) {
      pull.openThreads = open;
      invalidateList();
      renderList();
    }
  } catch (error) {
    if (token !== renderToken) return;
    section.hidden = false;
    section.innerHTML = `<p class="error">Could not load review threads: ${escapeHtml(errorMessage(error))}</p>`;
  }
}

async function toggleThreadResolved(threadId: string, resolved: boolean): Promise<void> {
  const pull = selectedPull();
  const section = dom.descPane.querySelector<HTMLElement>('[data-threads]');
  if (pull == null || section == null) return;
  const thread = currentThreads.find((candidate) => candidate.id === threadId);
  if (thread == null) return;
  const previous = thread.isResolved;
  thread.isResolved = resolved;
  renderThreads(section, currentThreads);
  pull.openThreads = currentThreads.filter((candidate) => !candidate.isResolved).length;
  invalidateList();
  renderList();
  try {
    await setThreadResolved(threadId, resolved);
    forgetThreads(pull);
    toast(`${resolved ? 'Resolved' : 'Reopened'} thread on ${thread.path} · #${pull.number}`);
  } catch (error) {
    thread.isResolved = previous;
    renderThreads(section, currentThreads);
    pull.openThreads = currentThreads.filter((candidate) => !candidate.isResolved).length;
    invalidateList();
    renderList();
    toast(`Updating thread on ${thread.path} · #${pull.number} failed: ${errorMessage(error)}`, true);
  }
}

async function sendThreadReply(threadId: string, form: HTMLElement, alsoResolve: boolean): Promise<void> {
  const pull = selectedPull();
  const textarea = form.querySelector('textarea');
  const body = textarea?.value.trim() ?? '';
  if (pull == null || textarea == null || body === '') return;
  form.querySelectorAll('button').forEach((button) => (button.disabled = true));
  try {
    await replyToThread(threadId, body);
    if (alsoResolve) await setThreadResolved(threadId, true);
    toast(`${alsoResolve ? 'Replied and resolved' : 'Replied'} on #${pull.number}`);
    await refreshThreads(pull, dom.descPane, renderToken, true);
  } catch (error) {
    form.querySelectorAll('button').forEach((button) => (button.disabled = false));
    toast(`Reply on #${pull.number} failed: ${errorMessage(error)}`, true);
  }
}

function jumpToThread(threadId: string): void {
  const thread = currentThreads.find((candidate) => candidate.id === threadId);
  if (thread != null && !currentFiles.some((candidate) => candidate.diff.name === thread.path) && allFiles.some((candidate) => candidate.diff.name === thread.path)) groupedReview.reveal(thread.path);
  const file = currentFiles.find((candidate) => candidate.diff.name === thread?.path);
  if (thread == null || file == null) {
    toast(`${thread?.path ?? 'That file'} is not in the current diff`, true);
    return;
  }
  if (thread.line != null) diffView.scrollToLine(file.id, thread.line, 'additions');
  else diffView.scrollToFile(file.id);
}

/** ⇧C: if the selected PR still has open threads, resolve all that can be resolved. */
async function resolveAllOpenThreads(): Promise<void> {
  const pull = selectedPull();
  if (pull == null) return;
  if (pull.openThreads != null && pull.openThreads === 0) {
    toast(`No open review threads on #${pull.number}`);
    return;
  }
  const threads = currentThreads.length > 0 ? currentThreads : await loadThreads(pull).catch((): ReviewThread[] => []);
  const open = threads.filter((thread) => !thread.isResolved && thread.canResolve);
  if (open.length === 0) {
    toast(threads.some((thread) => !thread.isResolved) ? `Open threads cannot be resolved by you on #${pull.number}` : `No open review threads on #${pull.number}`);
    return;
  }
  const resolvedIds = new Set<string>();
  const results = await Promise.allSettled(
    open.map(async (thread) => {
      await setThreadResolved(thread.id, true);
      resolvedIds.add(thread.id);
    }),
  );
  const failed = results.filter((result) => result.status === 'rejected').length;
  forgetThreads(pull);
  const updated = threads.map((thread) => (resolvedIds.has(thread.id) ? { ...thread, isResolved: true } : thread));
  const section = dom.descPane.querySelector<HTMLElement>('[data-threads]');
  if (section != null && selectedPull()?.id === pull.id) renderThreads(section, updated);
  pull.openThreads = updated.filter((thread) => !thread.isResolved).length;
  invalidateList();
  renderList();
  toast(
    failed === 0
      ? `Resolved ${resolvedIds.size} thread${resolvedIds.size === 1 ? '' : 's'} on #${pull.number}`
      : `Resolved ${resolvedIds.size}, failed ${failed} on #${pull.number}`,
    failed > 0,
  );
}

dom.descPane.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const resolve = target.closest<HTMLElement>('[data-thread-resolve]');
  if (resolve != null) return void toggleThreadResolved(resolve.dataset.threadResolve ?? '', resolve.dataset.resolved !== '1');
  const jump = target.closest<HTMLElement>('[data-thread-jump]');
  if (jump != null) return jumpToThread(jump.dataset.threadJump ?? '');
  if (target.closest('[data-toggle-resolved]') != null) {
    showResolvedThreads = !showResolvedThreads;
    const section = dom.descPane.querySelector<HTMLElement>('[data-threads]');
    if (section != null) renderThreads(section, currentThreads);
    return;
  }
  const replyOpen = target.closest<HTMLElement>('[data-thread-reply]');
  if (replyOpen != null) {
    const form = dom.descPane.querySelector<HTMLElement>(`[data-thread-form="${CSS.escape(replyOpen.dataset.threadReply ?? '')}"]`);
    if (form != null) {
      form.hidden = false;
      form.querySelector('textarea')?.focus();
    }
    return;
  }
  const form = target.closest<HTMLElement>('[data-thread-form]');
  if (form == null) return;
  if (target.closest('[data-thread-cancel]') != null) form.hidden = true;
  else if (target.closest('[data-thread-send-resolve]') != null) void sendThreadReply(form.dataset.threadForm ?? '', form, true);
  else if (target.closest('[data-thread-send]') != null) void sendThreadReply(form.dataset.threadForm ?? '', form, false);
});

dom.descPane.addEventListener('keydown', (event) => {
  const form = (event.target as HTMLElement).closest<HTMLElement>('[data-thread-form]');
  if (form == null) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    form.hidden = true;
    return;
  }
  if (isSubmitKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    void sendThreadReply(form.dataset.threadForm ?? '', form, event.metaKey || event.ctrlKey);
  }
});

function renderConversation(container: Element, items: ConversationItem[]): void {
  const visible = showBotComments ? items : items.filter((item) => !item.isBot);
  const botCount = items.filter((item) => item.isBot).length;
  const count = container.querySelector('.conversation-count');
  if (count != null) count.innerHTML = `${items.length} · <button class="link-button" data-toggle-bots>${showBotComments ? 'Hide' : 'Show'} ${botCount} bot${botCount === 1 ? '' : 's'}</button>`;
  const list = container.querySelector('.conversation-list');
  if (list == null) return;
  const signature = visible.map((item) => `${item.id}:${item.html.length}:${item.reviewState ?? ''}`).join('|');
  if (list.getAttribute('data-signature') === signature) return;
  const isFirstRender = !list.hasAttribute('data-signature');
  list.setAttribute('data-signature', signature);
  if (visible.length === 0) list.innerHTML = `<p class="muted">${items.length === 0 ? 'No comments yet.' : 'Only bot comments · hidden.'}</p>`;
  else {
    const existing = new Map([...list.querySelectorAll<HTMLElement>('[data-comment-id]')].map((node) => [node.dataset.commentId ?? '', node]));
    const nodes = visible.map((item) => {
      const kept = existing.get(item.id);
      if (kept != null && kept.dataset.commentSize === String(item.html.length)) return kept;
      const holder = document.createElement('div');
      holder.innerHTML = conversationItemHtml(item);
      const node = holder.firstElementChild as HTMLElement;
      adoptImages(existing.values(), [node]);
      node.dataset.commentId = item.id;
      node.dataset.commentSize = String(item.html.length);
      return node;
    });
    list.replaceChildren(...nodes);
  }
  if (isFirstRender) list.classList.add('fade-in');
  preloadImages(imageUrlsInHtml(visible.map((item) => item.html).join('')));
  clampLongComments(list);
  hydratePrivateImages(list);
  void hydrateMermaid(list);
}

const COMMENT_CLAMP_PX = 320;

function clampLongComments(list: Element): void {
  requestAnimationFrame(() => {
    list.querySelectorAll<HTMLElement>('.comment-body').forEach((body) => {
      if (body.scrollHeight <= COMMENT_CLAMP_PX + 40 || body.nextElementSibling?.classList.contains('comment-more')) return;
      body.classList.add('is-clamped');
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'comment-more';
      more.textContent = 'Show more';
      more.addEventListener('click', () => {
        const isClamped = body.classList.toggle('is-clamped');
        more.textContent = isClamped ? 'Show more' : 'Show less';
        if (isClamped) body.closest('.comment')?.scrollIntoView({ block: 'nearest' });
      });
      body.after(more);
    });
  });
}

function listSkeleton(): string {
  const titles = [72, 58, 81, 64, 49, 77, 60, 69, 54, 74, 62, 57, 79, 51];
  return titles.map((width, index) => `<div class="sk-row" style="--delay:${index * 40}ms"><span class="sk-dot"></span><span class="sk-line sk-id"></span><span class="sk-line" style="width:${width}%"></span><span class="sk-line sk-age"></span></div>`).join('');
}

function bootSkeleton(): string {
  return `<div class="boot-head"><span class="sk-line" style="width:180px"></span><span class="sk-dot"></span></div>
    <div class="boot-split"><div class="boot-desc">${descriptionSkeleton()}</div><div class="boot-diff">${diffSkeleton()}</div></div>`;
}

function renderBootSkeletons(): void {
  const list = document.getElementById('list-skeleton');
  if (list != null && state.pulls.length === 0) list.innerHTML = listSkeleton();
  const boot = dom.empty.querySelector('.boot-skeleton');
  if (boot != null) boot.innerHTML = bootSkeleton();
}

function clearBootSkeletons(): void {
  document.getElementById('list-skeleton')?.remove();
  dom.empty.classList.remove('is-loading');
}

function descriptionSkeleton(): string {
  return `<div class="skeleton" aria-label="Loading description" aria-busy="true">
    ${skeletonLine('22%', 'sk-heading')}
    ${skeletonLine('96%')}${skeletonLine('88%')}${skeletonLine('64%')}
    ${skeletonLine('30%', 'sk-heading')}
    ${skeletonLine('92%')}${skeletonLine('81%')}${skeletonLine('86%')}${skeletonLine('48%')}
    <span class="sk-block"></span>
  </div>`;
}

function filesSkeleton(): string {
  const widths = ['62%', '48%', '74%', '55%', '68%', '40%'];
  return `<div class="skeleton files-skeleton" aria-busy="true">${widths.map((width) => `<div class="sk-file"><span class="sk-line" style="width:${width}"></span><span class="sk-line sk-count"></span></div>`).join('')}</div>`;
}

function diffSkeleton(): string {
  const cards = [9, 6, 11].map((lines, card) => `<div class="sk-diff-card">
      <div class="sk-diff-head"><span class="sk-dot"></span><span class="sk-line" style="width:${[44, 58, 36][card]}%"></span></div>
      ${Array.from({ length: lines }, (_, line) => `<div class="sk-diff-row"><span class="sk-gutter"></span><span class="sk-line${line % 4 === 1 ? ' sk-add' : line % 5 === 3 ? ' sk-del' : ''}" style="width:${35 + ((line * 37 + card * 13) % 55)}%"></span></div>`).join('')}
    </div>`);
  return `<div class="skeleton diff-skeleton" aria-busy="true">${cards.join('')}</div>`;
}

let diffLoadingRemoveTimer = 0;

function showDiffLoading(isLoading: boolean): void {
  window.clearTimeout(diffLoadingRemoveTimer);
  let overlay = document.getElementById('diff-loading');
  if (!isLoading) {
    if (overlay == null) return;
    overlay.classList.add('done');
    diffLoadingRemoveTimer = window.setTimeout(() => {
      document.getElementById('diff-loading')?.remove();
    }, 180);
    return;
  }
  if (overlay == null) {
    overlay = document.createElement('div');
    overlay.id = 'diff-loading';
    dom.diffRoot.parentElement?.insertBefore(overlay, dom.diffRoot);
  }
  overlay.classList.remove('done');
  overlay.innerHTML = diffSkeleton();
}

/** Shows a visible notice in place of `#diff-root` when a diff fails to load or every file is hidden (never a blank white pane). */
function renderDiffNotice(notice: { message: string; isError?: boolean; actionLabel?: string; onAction?: () => void } | null): void {
  const existing = document.getElementById('diff-notice');
  if (notice == null) {
    existing?.remove();
    dom.diffRoot.hidden = false;
    return;
  }
  dom.diffRoot.hidden = true;
  const box = existing ?? document.createElement('div');
  box.id = 'diff-notice';
  box.className = `diff-notice${notice.isError ? ' is-error' : ''}`;
  box.innerHTML = `<p>${escapeHtml(notice.message)}</p>${notice.actionLabel != null ? `<button type="button" class="ghost">${escapeHtml(notice.actionLabel)}</button>` : ''}`;
  if (existing == null) dom.diffRoot.parentElement?.insertBefore(box, dom.diffRoot);
  const action = box.querySelector('button');
  if (action != null && notice.onAction != null) action.addEventListener('click', notice.onAction, { once: true });
}

function descriptionHtml(bodyHtml: string): string {
  return bodyHtml.trim() === '' ? '<p class="muted">No description provided.</p>' : sanitizeHtml(bodyHtml);
}

function renderDescription(pull: PullRequest): HTMLElement {
  const wrapper = document.createElement('article');
  wrapper.className = 'description';
  const body = descriptionSkeleton();
  wrapper.innerHTML = `
    <h1>${escapeHtml(pull.title)}</h1>
    <div class="byline">${avatar(pull)}<b>${escapeHtml(pull.author?.login ?? 'ghost')}</b> opened ${relativeTime(pull.createdAt)} ago · <code>${escapeHtml(pull.headRefName)}</code> → <code>${escapeHtml(pull.baseRefName)}</code></div>
    <div class="markdown">${body}</div>
    <section class="threads" data-threads hidden></section>
    <section class="conversation" data-conversation><div class="conversation-head"><span>Conversation</span><span class="muted conversation-count"></span></div><div class="conversation-list">${conversationSkeleton()}</div></section>
    <div class="files-divider"><span>${pull.changedFiles} files changed</span><span><i class="add">+${pull.additions}</i> <i class="del">−${pull.deletions}</i></span></div>`;
  return wrapper;
}


const DEVIN_LOGO = '<svg class="devin-logo" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M5.9 1.6 8.3 3v2.8L5.9 7.2 3.5 5.8V3zM11.1 4.6l2.4 1.4v2.8l-2.4 1.4-2.4-1.4V6zM5.9 8.8l2.4 1.4V13l-2.4 1.4L3.5 13v-2.8z"/><path d="M8.2 5.7 8.9 6.2M8.2 10.3 8.9 9.8" stroke="currentColor" stroke-width="1.2"/></svg>';
const BULK_FIX_MESSAGE = 'Fix CI and merge conflicts if any, then request review if it is not approved yet';
const REVIEW_REQUEST = 'request review if it is not approved yet';

/** The ⇧F message: fix what is broken, then ask for review when the PR still needs approval. Null when nothing needs fixing. */
function devinFixMessage(pull: PullRequest): string | null {
  const conflicted = isConflicted(pull);
  const failing = isFailing(pull);
  const fix = conflicted && failing ? 'Fix CI and merge conflicts' : conflicted ? 'Fix merge conflicts' : failing ? 'Fix CI' : null;
  if (fix == null) return null;
  return pull.reviewDecision === 'APPROVED' ? fix : `${fix}, then ${REVIEW_REQUEST}`;
}

function fixButton(pull: PullRequest): string {
  const message = devinFixMessage(pull);
  if (message == null) return '';
  const disabled = fixingWithDevin.has(pull.id) ? ' disabled' : '';
  return `<button type="button" class="fix-conflicts" id="fix-with-devin" title="Send “${message}” to the linked Devin session  ⇧F"${disabled}>${DEVIN_LOGO}<span>Fix with Devin</span><kbd>⇧</kbd><kbd>F</kbd></button>`;
}

function chip(content: string, title: string, className = ''): string {
  return `<span class="chip-meta ${className}" title="${escapeHtml(title)}">${content}</span>`;
}

function renderDetailMeta(pull: PullRequest): void {
  const checks = checksLabel(pull);
  const review = reviewLabel(pull);
  const merge = mergeState(pull);
  const summary = [merge.label, review.tone === 'muted' ? '' : review.label, checks.tone === 'muted' ? '' : `Checks ${checks.label.toLowerCase()}`].filter((part) => part !== '').join(' · ');
  dom.statusBar.innerHTML = [
    chip(`${avatar(pull)}${escapeHtml(pull.author?.login ?? 'ghost')}`, 'Author', 'plain'),
    chip(`<code>${escapeHtml(pull.headRefName)}</code><span class="arrow">→</span><code>${escapeHtml(pull.baseRefName)}</code>`, `${pull.headRefName} → ${pull.baseRefName}`, 'plain branch'),
    isConflicted(pull) ? chip(`${icon('conflict')}Merge conflicts`, `${pull.headRefName} conflicts with ${pull.baseRefName}: rebase or merge ${pull.baseRefName} to fix`, 'conflicts tone-bad') : '',
    isFailing(pull) ? chip(`${icon('x')}Required checks failing`, `Failing required checks: ${(pull.failingRequired ?? []).join(', ') || 'see GitHub'}`, 'conflicts tone-bad') : '',
    fixButton(pull),
    `<span class="status-summary" title="${escapeHtml(summary)}">${statusIcon(pull)}</span>`,
  ].join('');
  dom.merge.disabled = pull.queueEntry == null && (pull.isDraft || pull.mergeable === 'CONFLICTING' || leaving.has(pull.id));
  dom.closePull.disabled = leaving.has(pull.id);
  const isOwn = isOwnPull(pull);
  dom.approve.disabled = isOwn;
  dom.approve.title = isOwn ? 'You can’t approve your own pull request' : 'Approve  A';
  if (pull.queueEntry != null && state.checkedIds.size === 0) renderDequeueButton(pull.queueEntry);
}

function renderDequeueButton(entry: NonNullable<PullRequest['queueEntry']>): void {
  setMergeButton(`${icon('x')}<span class="dequeue-label">Dequeue</span>${kbdHtml('⇧')}${kbdHtml('Q')}`, `${queuePosition(entry)} · remove it from the queue  ⇧Q or ⌘↵`, true);
}

function syncQueueState(pull: PullRequest): void {
  isSelectedQueued = false;
  isSelectedQueueKnown = false;
  syncMergeLabel(pull);
  void usesMergeQueue(pull, queueBase(pull)).then((isQueued) => {
    if (selectedPull()?.id !== pull.id) return;
    isSelectedQueued = isQueued;
    isSelectedQueueKnown = true;
    syncMergeLabel(pull);
  });
}

let lastDescription: { pullId: string; element: HTMLElement } | null = null;

function renderDetail(pull: PullRequest): void {
  syncQueueState(pull);
  currentThreads = [];
  syncThreadsButton(null);
  void syncDevinButton(pull);
  void syncPreviewButton(pull);
  dom.crumbs.innerHTML = `<span class="repo" title="${escapeHtml(pull.repository.nameWithOwner)}">${escapeHtml(repoName(pull))}</span><span class="sep">›</span><a class="cur pr-link" href="${escapeHtml(pull.url)}" title="Open on GitHub  O">#${pull.number}</a>`;
  renderDetailMeta(pull);
  const description = renderDescription(pull);
  const previousDescription = lastDescription?.pullId === pull.id ? lastDescription.element : null;
  lastDescription = { pullId: pull.id, element: description };
  if (reviewMode === 'side') {
    dom.descPane.replaceChildren(description);
    diffView.setHeader(undefined);
  } else {
    dom.descPane.replaceChildren();
    diffView.setHeader(description);
  }
  const token = renderToken;
  void refreshThreads(pull, description, token);
  void loadConversation(pull).then(
    (items) => {
      if (token !== renderToken) return;
      const section = description.querySelector('[data-conversation]');
      if (section == null) return;
      renderConversation(section, items);
      const previousList = previousDescription?.querySelector('.conversation-list');
      const list = section.querySelector('.conversation-list');
      if (previousList != null && list != null) {
        adoptImages([previousList], [list]);
        list.classList.remove('fade-in');
      }
      section.addEventListener('click', (event) => {
        if ((event.target as HTMLElement).closest('[data-toggle-bots]') == null) return;
        showBotComments = !showBotComments;
        localStorage.setItem('showBotComments', showBotComments ? '1' : '0');
        renderConversation(section, items);
      });
    },
    (error: unknown) => {
      if (token !== renderToken) return;
      const list = description.querySelector('.conversation-list');
      if (list != null) list.innerHTML = `<p class="error">Could not load comments: ${escapeHtml(errorMessage(error))}</p>`;
    },
  );
  void loadBody(pull, true).then(
    (bodyHtml) => {
      if (token !== renderToken) return;
      const target = description.querySelector('.markdown');
      if (target != null) {
        const html = descriptionHtml(bodyHtml);
        target.innerHTML = html;
        target.setAttribute('data-body', html);
        const previousBody = previousDescription?.querySelector('.markdown');
        if (previousBody?.getAttribute('data-body') === html) adoptImages([previousBody], [target]);
        else target.classList.add('fade-in');
        hydratePrivateImages(target);
        void hydrateMermaid(target);
      }
    },
    (error: unknown) => {
      if (token !== renderToken) return;
      const target = description.querySelector('.markdown');
      if (target != null) target.innerHTML = `<p class="error">Could not load description: ${escapeHtml(errorMessage(error))}</p>`;
    },
  );
}

function fileLabel(file: ParsedFile): string {
  const slash = file.diff.name.lastIndexOf('/');
  const directory = slash >= 0 ? file.diff.name.slice(0, slash + 1) : '';
  return `<span class="base">${escapeHtml(file.diff.name.slice(slash + 1))}</span><span class="dir">${escapeHtml(directory)}</span>`;
}

function renderFiles(files: ParsedFile[]): void {
  dom.fileCount.textContent = String(files.length);
  dom.files.innerHTML = files
    .map(
      (file, index) => `<button data-index="${index}" data-id="${escapeHtml(file.id)}" class="file ${file.diff.type}${diffView.isCollapsed(file.id) ? ' collapsed' : ''}" title="${escapeHtml(file.diff.name)}">
        <span class="name">${fileLabel(file)}</span><span class="counts"><i class="add">+${file.additions}</i><i class="del">−${file.deletions}</i></span>
      </button>`,
    )
    .join('');
}

function showFiles(files: ParsedFile[]): void {
  const isChange = files.length !== currentFiles.length || files.some((file, index) => file.id !== currentFiles[index]?.id);
  currentFiles = files;
  state.activeFileIndex = -1;
  if (files.length === 0) {
    diffView.show([]);
    renderFiles([]);
    if (allFiles.length > 0) {
      renderDiffNotice({
        message: `All ${allFiles.length} file${allFiles.length === 1 ? '' : 's'} in this PR are hidden by Hide tests.`,
        actionLabel: 'Show test files  ⇧H',
        onAction: () => groupedReview.toggleHideTests(),
      });
    } else {
      renderDiffNotice({ message: 'No file changes in this pull request.' });
    }
    return;
  }
  renderDiffNotice(null);
  if (!isChange) {
    diffView.ensureVisible();
    return;
  }
  diffView.resetScroll();
  diffView.show(files);
  renderFiles(files);
}

async function groupingFor(files: readonly PromptFile[]): Promise<FileGrouping> {
  const pull = groupingSubject;
  if (pull == null) throw new Error('no pull request');
  const html = await loadBody(pull).catch(() => '');
  const holder = document.createElement('div');
  holder.innerHTML = sanitizeHtml(html);
  return groupWithAi(pull.title, holder.textContent ?? '', files);
}

function markFileCollapsed(id: string, isCollapsed: boolean): void {
  dom.files.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.toggle('collapsed', isCollapsed);
}

function setActiveFile(index: number): void {
  const file = currentFiles[index];
  if (file == null) return;
  state.activeFileIndex = index;
  dom.files.querySelector('.active')?.classList.remove('active');
  const button = dom.files.querySelector<HTMLElement>(`[data-index="${index}"]`);
  button?.classList.add('active');
  button?.scrollIntoView({ block: 'nearest' });
  if (diffView.isCollapsed(file.id)) diffView.toggle(file.id, false);
  diffView.scrollToFile(file.id);
}

function prefetchAround(pull: PullRequest): void {
  const pulls = visiblePulls();
  const index = pulls.findIndex((candidate) => candidate.id === pull.id);
  const neighbours = [...pulls.slice(index + 1, index + 1 + PREFETCH_AHEAD), ...(index > 0 ? [pulls[index - 1]] : [])];
  const run = (): void =>
    neighbours.forEach((candidate) => {
      if (candidate == null || state.selectedId !== pull.id) return;
      void loadDiff(candidate).catch(() => undefined);
      void loadBody(candidate).catch(() => undefined);
    });
  const idle = (window as unknown as { requestIdleCallback?: (fn: () => void, options?: { timeout: number }) => void }).requestIdleCallback;
  if (idle != null) idle(run, { timeout: 300 });
  else window.setTimeout(run, 120);
}

let detailFrame = 0;
let lastSelectAt = 0;
const RAPID_SELECT_MS = 90;

const navHistory = new NavHistory();

function select(pull: PullRequest, source: NavSource = 'jump', isImmediate = false): Promise<void> {
  cancelAnimationFrame(pendingAutoSelect);
  const previousId = state.selectedId;
  if (previousId !== pull.id && source !== 'none') {
    navHistory.saveScroll(dom.descPane.scrollTop, diffView.scrollPosition());
    navHistory.visit({ kind: state.kind, pullId: pull.id }, source, Date.now());
  }
  syncNavButtons();
  state.selectedId = pull.id;
  if (previousId != null && previousId !== pull.id && leaving.has(previousId)) scheduleLeave(previousId);
  state.activeFileIndex = -1;
  virtualList.scrollToKey(pull.id);
  virtualList.highlightKey(pull.id);
  virtualList.forEachRendered((element) => {
    const isSelected = element.dataset.key === pull.id;
    if (element.classList.contains('selected') !== isSelected) element.classList.toggle('selected', isSelected);
  });
  const now = performance.now();
  const isRapid = !isImmediate && now - lastSelectAt < RAPID_SELECT_MS;
  lastSelectAt = now;
  cancelAnimationFrame(detailFrame);
  window.clearTimeout(detailFrame);
  if (!isRapid) return renderSelection(pull);
  return new Promise((resolve) => {
    detailFrame = window.setTimeout(() => {
      if (state.selectedId === pull.id) void renderSelection(pull).then(resolve);
      else resolve();
    }, RAPID_SELECT_MS);
  });
}

let lastRenderedPullId: string | null = null;

function resetScrollForNewPull(pull: PullRequest): void {
  if (lastRenderedPullId === pull.id) return;
  lastRenderedPullId = pull.id;
  dom.descPane.scrollTop = 0;
  diffView.resetScroll();
  dom.files.scrollTop = 0;
}

async function renderSelection(pull: PullRequest): Promise<void> {
  const token = ++renderToken;
  if (!element('find-bar').hidden) closeFind();
  resetScrollForNewPull(pull);
  clearBootSkeletons();
  document.getElementById('diff-loading')?.remove();
  renderDiffNotice(null);
  dom.empty.hidden = true;
  dom.pr.hidden = false;
  currentFiles = [];
  allFiles = [];
  groupedReview.clear();
  diffView.show([]);
  renderDetail(pull);
  const diffPromise = loadDiff(pull);
  let isSettled = false;
  void diffPromise.finally(() => (isSettled = true)).catch(() => undefined);
  const skeletonTimer = window.setTimeout(() => {
    if (isSettled || token !== renderToken) return;
    dom.files.innerHTML = filesSkeleton();
    dom.fileCount.textContent = '';
    showDiffLoading(true);
  }, 60);
  prefetchAround(pull);
  try {
    const files = await diffPromise;
    if (token !== renderToken) return;
    allFiles = files;
    groupingSubject = pull;
    showFiles(groupedReview.load(files));
  } catch (error) {
    if (token !== renderToken) return;
    const message = errorMessage(error).split('\n')[0] ?? 'request failed';
    dom.files.innerHTML = `<div class="error pad">${escapeHtml(message)}</div>`;
    renderDiffNotice({
      message: `Could not load diff: ${message}`,
      isError: true,
      actionLabel: 'Retry',
      onAction: () => {
        diffCache.delete(diffCacheKey(pull));
        void resetConnections().finally(() => {
          if (selectedPull()?.id === pull.id) void renderSelection(pull);
        });
      },
    });
  } finally {
    window.clearTimeout(skeletonTimer);
    if (token === renderToken) showDiffLoading(false);
  }
}

function movePull(delta: number): void {
  const pulls = visiblePulls();
  if (pulls.length === 0) return;
  const index = pulls.findIndex((pull) => pull.id === state.selectedId);
  const next = pulls[Math.min(pulls.length - 1, Math.max(0, index + delta))];
  if (next != null && next.id !== state.selectedId) void select(next, 'step');
  if (next != null && visualAnchorId != null) {
    state.selectedId = next.id;
    syncVisualRange();
  }
}

const LIST_PAGE_ROWS = 10;
const DIFF_LINE_PX = 60;

function listPageSize(): number {
  return Math.max(1, Math.floor(dom.list.clientHeight / ROW_HEIGHT / 2)) || LIST_PAGE_ROWS;
}

function jumpPull(position: 'first' | 'last'): void {
  const pulls = visiblePulls();
  const target = position === 'first' ? pulls[0] : pulls.at(-1);
  if (target != null && target.id !== state.selectedId) void select(target);
}

type PaneTarget = 'list' | 'middle' | 'right';
type VimMotion = 'half-down' | 'half-up' | 'page-down' | 'page-up' | 'line-down' | 'line-up' | 'top' | 'bottom';

const PANE_MODIFIER: Record<PaneTarget, string> = { list: '⌃', middle: '⌥', right: '⌘' };
const PANE_LABEL: Record<PaneTarget, string> = { list: 'list', middle: 'middle pane', right: 'right pane' };
const MOTION_KEYS: Record<VimMotion, string> = { 'half-down': 'd', 'half-up': 'u', 'page-down': 'f', 'page-up': 'b', 'line-down': 'e', 'line-up': 'y', top: 'g', bottom: '⇧g' };
const MOTION_TITLE: Record<VimMotion, string> = { 'half-down': 'Half page down', 'half-up': 'Half page up', 'page-down': 'Page down', 'page-up': 'Page up', 'line-down': 'Scroll down', 'line-up': 'Scroll up', top: 'Top', bottom: 'Bottom' };
const SKIPPED_MOTIONS: Partial<Record<PaneTarget, VimMotion[]>> = { right: ['page-down', 'page-up'] };
const EXTRA_MOTION_KEYS: Partial<Record<PaneTarget, Partial<Record<VimMotion, string[]>>>> = {
  list: { 'line-down': ['⌃n'], 'line-up': ['⌃p'] },
  middle: { 'line-down': ['⌥j'], 'line-up': ['⌥k'] },
};

function paneElement(pane: Exclude<PaneTarget, 'list'>): HTMLElement {
  if (reviewMode === 'side') return pane === 'middle' ? dom.descPane : dom.diffRoot;
  return pane === 'middle' ? dom.diffRoot : dom.files;
}

function scrollPane(pane: Exclude<PaneTarget, 'list'>, motion: VimMotion): void {
  const target = paneElement(pane);
  const page = target.clientHeight;
  const deltas: Record<VimMotion, number> = {
    'half-down': page * 0.5, 'half-up': -page * 0.5, 'page-down': page * 0.9, 'page-up': -page * 0.9,
    'line-down': DIFF_LINE_PX, 'line-up': -DIFF_LINE_PX, top: -target.scrollHeight, bottom: target.scrollHeight,
  };
  const isStep = motion === 'line-down' || motion === 'line-up';
  if (isStep) {
    if (target === dom.diffRoot) diffView.stepBy(deltas[motion]);
    else glideScrollBy(target, deltas[motion]);
    return;
  }
  if (target === dom.diffRoot) diffView.glideBy(deltas[motion]);
  else glideScrollTo(target, target.scrollTop + deltas[motion]);
}

function moveList(motion: VimMotion): void {
  const half = listPageSize();
  const steps: Record<VimMotion, number> = { 'half-down': half, 'half-up': -half, 'page-down': half * 2, 'page-up': -half * 2, 'line-down': 1, 'line-up': -1, top: -Infinity, bottom: Infinity };
  const step = steps[motion];
  if (step === -Infinity) return jumpPull('first');
  if (step === Infinity) return jumpPull('last');
  movePull(step);
}

function vimCommands(): Command[] {
  const panes: PaneTarget[] = ['list', 'middle', 'right'];
  const motions = Object.keys(MOTION_KEYS) as VimMotion[];
  return panes.flatMap((pane) =>
    motions.filter((motion) => !(SKIPPED_MOTIONS[pane] ?? []).includes(motion)).map((motion): Command => ({
      id: `vim-${pane}-${motion}`,
      section: `Vim · ${PANE_LABEL[pane]} (${PANE_MODIFIER[pane]})`,
      title: `${MOTION_TITLE[motion]} in ${PANE_LABEL[pane]}`,
      aliases: 'vim scroll',
      keys: [`${PANE_MODIFIER[pane]}${MOTION_KEYS[motion]}`, ...(EXTRA_MOTION_KEYS[pane]?.[motion] ?? [])],
      run: () => (pane === 'list' ? moveList(motion) : scrollPane(pane, motion)),
      isEnabled: pane === 'list' ? undefined : hasPull,
    })),
  );
}

function moveFile(delta: number): void {
  if (currentFiles.length === 0) return;
  setActiveFile(Math.min(currentFiles.length - 1, Math.max(0, state.activeFileIndex + delta)));
}

function toggleCurrentFile(): void {
  const file = currentFiles[Math.max(0, state.activeFileIndex)];
  if (file != null) diffView.toggle(file.id);
}

const mergeStateCache = new Map<string, { fingerprint: string; fetchedAt: number; state: MergeState }>();
/** A PR's updatedAt does not change when its base branch moves, so conflicts can appear on an untouched PR; re-check after this long. */
const MERGE_STATE_MAX_AGE_MS = 3 * 60_000;

function mergeStateFingerprint(pull: PullRequest): string {
  return `${pull.updatedAt}|${pull.headRefOid ?? ''}|${pull.checkState ?? ''}|${pull.reviewDecision ?? ''}|${pull.queueEntry != null ? '1' : '0'}`;
}

function cachedMergeState(pull: PullRequest): MergeState | null {
  const cached = mergeStateCache.get(pull.id);
  if (cached == null || cached.fingerprint !== mergeStateFingerprint(pull) || Date.now() - cached.fetchedAt > MERGE_STATE_MAX_AGE_MS) return null;
  return cached.state;
}

const AI_CONCURRENCY = 4;
const AI_CACHE_KEY = 'clefReadiness.v1';
const aiResults = new Map<string, ReadinessResult>(Object.entries(JSON.parse(localStorage.getItem(AI_CACHE_KEY) ?? '{}') as Record<string, ReadinessResult>));
const aiPending = new Set<string>();
let isAiEnabled = false;
let aiRenderFrame = 0;

function aiKey(pull: PullRequest): string {
  return `${pull.id}:${pull.updatedAt}`;
}

function aiScoreFor(pull: PullRequest): number | undefined {
  const result = isAiEnabled ? aiResults.get(aiKey(pull)) : undefined;
  return result == null ? undefined : readinessScore(pull, result);
}

function persistAiResults(): void {
  const live = new Set(state.pulls.map(aiKey));
  const kept = Object.fromEntries([...aiResults.entries()].filter(([key]) => live.has(key)).slice(-400));
  localStorage.setItem(AI_CACHE_KEY, JSON.stringify(kept));
}

function scheduleAiRender(): void {
  cancelAnimationFrame(aiRenderFrame);
  aiRenderFrame = requestAnimationFrame(() => {
    const key = state.selectedId;
    if (key == null) renderList();
    else virtualList.preserveOffset(key, renderList);
    const pull = selectedPull();
    if (pull != null) renderDetailMeta(pull);
    renderAiStatus();
  });
}

function renderAiStatus(): void {
  const searchBox = dom.filter.closest('.search');
  searchBox?.classList.toggle('ai-on', isAiEnabled);
  dom.filter.placeholder = isAiEnabled ? 'Filter (AI)' : 'Filter';
  dom.filter.dataset.tip = isAiEnabled
    ? 'Filter pull requests · multi-word, OR, -exclude, file:, lines:, age:, is:ready/draft/failing + Clairic & Clef  /'
    : 'Filter pull requests · multi-word, OR, -exclude, file:, lines:, age:, is:ready/draft/failing  /';
  const badge = document.getElementById('ai-status');
  if (badge == null) return;
  if (!isAiEnabled) {
    badge.textContent = 'Rules';
    badge.title = 'Built-in rules · set OPENROUTER_API_KEY for smart ranking';
    badge.className = 'ai-status off';
    return;
  }
  const scored = state.pulls.filter((pull) => aiResults.has(aiKey(pull))).length;
  badge.textContent = aiPending.size > 0 ? `AI ${scored}/${state.pulls.length}` : 'AI';
  badge.title = 'Smart sort ranks by AI readiness';
  badge.className = aiPending.size > 0 ? 'ai-status busy' : 'ai-status on';
}

async function scoreWithJev(pulls: PullRequest[]): Promise<void> {
  if (!isAiEnabled) return;
  const now = Date.now();
  // Score Ready and recently-updated unqueued PRs first so the top of the list gets Clef scores immediately.
  const queue = sortPulls(
    pulls.filter((pull) => !pull.isDraft && pull.queueEntry == null && !aiResults.has(aiKey(pull)) && !aiPending.has(aiKey(pull))),
    'smart',
    now,
    aiScoreFor,
  );
  queue.forEach((pull) => aiPending.add(aiKey(pull)));
  renderAiStatus();
  const worker = async (): Promise<void> => {
    for (let pull = queue.shift(); pull != null; pull = queue.shift()) {
      const key = aiKey(pull);
      try {
        aiResults.set(key, await assessReadiness(pull));
        invalidateList();
        smartCountsSource = null;
      } catch (error) {
        console.warn('clef readiness failed', pull.number, errorMessage(error));
      } finally {
        aiPending.delete(key);
        scheduleAiRender();
      }
    }
  };
  await Promise.all(Array.from({ length: AI_CONCURRENCY }, worker));
  persistAiResults();
}
let mergeStateRenderFrame = 0;
const mergeStateInFlight = new Set<string>();
const saveQueueTimers = new Map<QueueKind, number>();

function scheduleSaveQueue(kind: QueueKind): void {
  const existing = saveQueueTimers.get(kind);
  if (existing != null) window.clearTimeout(existing);
  saveQueueTimers.set(kind, window.setTimeout(() => {
    saveQueueTimers.delete(kind);
    const pulls = queueCache.get(kind);
    if (pulls != null) saveQueue(kind, pulls);
  }, 400));
}

function applyMergeStates(updates: MergeStateUpdate[]): void {
  if (updates.length === 0) return;
  const byId = new Map(updates.map((update) => [update.id, update]));
  let activeChanged = false;
  for (const [kind, pulls] of queueCache.entries()) {
    let changed = false;
    const updated = pulls.map((pull) => {
      const update = byId.get(pull.id);
      if (update == null) return pull;
      changed = true;
      const next: PullRequest = {
        ...pull,
        mergeable: update.mergeable ?? pull.mergeable,
        mergeStateStatus: update.mergeStateStatus ?? pull.mergeStateStatus,
        openThreads: update.openThreads ?? pull.openThreads,
        failingRequired: update.failingRequired ?? pull.failingRequired,
        failingOptional: update.failingOptional ?? pull.failingOptional,
      };
      if (next.mergeStateStatus !== 'UNKNOWN' && next.failingRequired != null) {
        mergeStateCache.set(next.id, {
          fingerprint: mergeStateFingerprint(next),
          fetchedAt: Date.now(),
          state: {
            id: next.id,
            mergeable: next.mergeable,
            mergeStateStatus: next.mergeStateStatus,
            openThreads: next.openThreads ?? 0,
            failingRequired: next.failingRequired,
            failingOptional: next.failingOptional ?? 0,
          },
        });
      }
      return next;
    });
    if (!changed) continue;
    queueCache.set(kind, updated);
    scheduleSaveQueue(kind);
    if (kind === state.kind) {
      state.pulls = updated;
      activeChanged = true;
    }
  }
  if (!activeChanged) return;
  invalidateList();
  cancelAnimationFrame(mergeStateRenderFrame);
  mergeStateRenderFrame = requestAnimationFrame(() => {
    renderList();
    if (selectedPull() == null) {
      const first = visiblePulls()[0];
      if (first != null) void select(first, 'replace');
    }
    const pull = selectedPull();
    if (pull != null) renderDetailMeta(pull);
  });
}

const MERGE_STATE_RETRY_MS = [2_000, 5_000, 10_000, 20_000];

async function retryUnknownMergeStatuses(initialUnknown: string[]): Promise<void> {
  let pending = initialUnknown;
  for (let attempt = 0; pending.length > 0; attempt += 1) {
    const delay = MERGE_STATE_RETRY_MS[attempt];
    if (delay == null) return;
    await new Promise((resolve) => window.setTimeout(resolve, delay));
    const stillUnknown: string[] = [];
    await pollMergeStatuses(pending, (states) => {
      applyMergeStates(states);
      stillUnknown.push(...states.filter((mergeState) => mergeState.mergeStateStatus === 'UNKNOWN').map((mergeState) => mergeState.id));
    });
    pending = stillUnknown;
  }
}

/** Runs the initial merge-state + failing-checks pass (non-drafts first, deduped across tabs), then polls UNKNOWNs in the background. */
async function loadMergeStates(pulls: PullRequest[]): Promise<void> {
  const pendingPulls = pulls
    .filter((pull) => cachedMergeState(pull) == null && !mergeStateInFlight.has(pull.id))
    .sort((left, right) => Number(left.isDraft) - Number(right.isDraft));
  if (pendingPulls.length === 0) return;
  pendingPulls.forEach((pull) => mergeStateInFlight.add(pull.id));
  const unknown: string[] = [];
  try {
    await fetchMergeStates(pendingPulls, (states) => {
      applyMergeStates(states);
      unknown.push(...states.filter((mergeState) => mergeState.mergeStateStatus === 'UNKNOWN').map((mergeState) => mergeState.id));
    });
  } finally {
    pendingPulls.forEach((pull) => mergeStateInFlight.delete(pull.id));
  }
  if (unknown.length > 0) {
    void retryUnknownMergeStatuses(unknown).catch((error: unknown) => console.warn('merge status retry failed', errorMessage(error)));
  }
}

/** The last good list per view, shown instantly on launch while GitHub is asked again (it can take several seconds). */
const SAVED_QUEUE_KEY = (kind: QueueKind): string => `queue.v1.${kind}`;
const SAVED_QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const savedQueueAt = new Map<QueueKind, number>();

function saveQueue(kind: QueueKind, pulls: PullRequest[]): void {
  try {
    localStorage.setItem(SAVED_QUEUE_KEY(kind), JSON.stringify({ at: Date.now(), viewer, pulls }));
  } catch {
    localStorage.removeItem(SAVED_QUEUE_KEY(kind));
  }
}

function restoreSavedQueues(): void {
  (['mine', 'review', 'involved'] satisfies QueueKind[]).forEach((kind) => {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_QUEUE_KEY(kind)) ?? 'null') as { at: number; pulls: PullRequest[] } | null;
      if (saved == null || !Array.isArray(saved.pulls) || Date.now() - saved.at > SAVED_QUEUE_MAX_AGE_MS) return;
      const restored = saved.pulls.map(withOptimisticQueue);
      queueCache.set(kind, restored);
      savedQueueAt.set(kind, saved.at);
      for (const pull of restored) {
        if (pull.bodyExcerpt != null && !bodyExcerptCache.has(pull.id)) {
          bodyExcerptCache.set(pull.id, { updatedAt: pull.updatedAt, excerpt: pull.bodyExcerpt, filePaths: pull.filePaths });
        }
        if (pull.mergeStateStatus !== 'UNKNOWN' && pull.failingRequired != null && !mergeStateCache.has(pull.id)) {
          mergeStateCache.set(pull.id, {
            fingerprint: mergeStateFingerprint(pull),
            fetchedAt: saved.at,
            state: {
              id: pull.id,
              mergeable: pull.mergeable,
              mergeStateStatus: pull.mergeStateStatus,
              openThreads: pull.openThreads ?? 0,
              failingRequired: pull.failingRequired,
              failingOptional: pull.failingOptional ?? 0,
            },
          });
        }
      }
    } catch {
      localStorage.removeItem(SAVED_QUEUE_KEY(kind));
    }
  });
  renderCounts();
  const pulls = queueCache.get(state.kind);
  if (pulls != null && pulls.length > 0) applyQueue(pulls);
}

const inFlight = new Map<QueueKind, Promise<void>>();
const refreshGeneration = new Map<QueueKind, number>();
const lastFetchedAt = new Map<QueueKind, number>();
const lastRefreshError = new Map<QueueKind, string>();
const MIN_REFRESH_GAP_MS = 20_000;
const QUEUE_HARD_TIMEOUT_MS = 35_000;
const WAKE_JUMP_MS = 25_000;
let isReconnecting = false;
let lastTickerAt = Date.now();

let refreshTicker: number | undefined;

function renderRefreshStatus(): void {
  const status = document.getElementById('refresh-status');
  const button = document.getElementById('refresh-button');
  const isOffline = navigator.onLine === false;
  const isLoading = inFlight.has(state.kind) || isReconnecting;
  const failedMessage = lastRefreshError.get(state.kind);
  button?.classList.toggle('spinning', isLoading);
  document.getElementById('list-pane')?.classList.toggle('loading', isLoading);
  status?.classList.toggle('active', isLoading);
  status?.classList.toggle('is-error', !isLoading && (isOffline || failedMessage != null));
  if (status == null) return;
  if (isOffline) {
    status.textContent = 'Offline';
    status.title = 'No network connection · will reconnect automatically when back online';
    return;
  }
  if (isReconnecting) {
    status.textContent = 'Reconnecting…';
    status.title = 'Resetting connection pool and syncing with GitHub…';
    return;
  }
  if (isLoading) {
    status.textContent = 'Refreshing…';
    status.title = 'Refreshing… click or press R again to reset connection';
    return;
  }
  if (failedMessage != null) {
    status.textContent = 'Disconnected · retry';
    status.title = `Last refresh failed: ${failedMessage} · click or press ⌘⇧R to reconnect`;
    return;
  }
  const at = lastFetchedAt.get(state.kind);
  if (at == null) {
    const savedAt = savedQueueAt.get(state.kind);
    status.textContent = savedAt == null ? '' : 'Saved list';
    if (savedAt != null) status.title = `Showing the list from ${new Date(savedAt).toLocaleString()} until GitHub answers`;
    return;
  }
  const seconds = Math.round((Date.now() - at) / 1000);
  status.textContent = seconds < 10 ? 'Just now' : seconds < 60 ? `${seconds}s ago` : `${Math.round(seconds / 60)}m ago`;
  status.title = `Last refreshed ${new Date(at).toLocaleTimeString()}`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function reconnectAndRefresh(reason?: string): Promise<void> {
  if (navigator.onLine === false) {
    renderRefreshStatus();
    toast('Offline — waiting for network', true);
    return;
  }
  isReconnecting = true;
  // Invalidate any wedged in-flight refresh across all tabs so fresh requests take over cleanly.
  (['mine', 'review', 'involved'] satisfies QueueKind[]).forEach((kind) => {
    refreshGeneration.set(kind, (refreshGeneration.get(kind) ?? 0) + 1);
    inFlight.delete(kind);
    lastRefreshError.delete(kind);
  });
  renderRefreshStatus();
  if (reason != null) toast(`${reason} · reconnecting to GitHub…`);
  await resetConnections();
  isReconnecting = false;
  if (viewer == null) {
    void fetchViewerLogin().then((login) => {
      viewer = login;
      const pull = selectedPull();
      if (pull != null) renderDetailMeta(pull);
      renderBulkBar();
    });
  }
  const active = state.kind;
  await refresh(active, true);
  (['mine', 'review', 'involved'] satisfies QueueKind[]).filter((kind) => kind !== active).forEach((kind) => void refresh(kind, true));
}

function summarizeChange(before: PullRequest[], after: PullRequest[]): string {
  const beforeIds = new Set(before.map((pull) => pull.id));
  const afterIds = new Set(after.map((pull) => pull.id));
  const added = after.filter((pull) => !beforeIds.has(pull.id)).length;
  const removed = before.filter((pull) => !afterIds.has(pull.id)).length;
  const beforeById = new Map(before.map((pull) => [pull.id, pull]));
  const updated = after.filter((pull) => {
    const previous = beforeById.get(pull.id);
    return previous != null && previous.updatedAt !== pull.updatedAt;
  }).length;
  const parts = [added > 0 ? `${added} new` : '', removed > 0 ? `${removed} closed or merged` : '', updated > 0 ? `${updated} updated` : ''].filter((part) => part !== '');
  return parts.length === 0 ? `Up to date · ${after.length} PRs` : `Refreshed · ${parts.join(' · ')}`;
}

function manualRefresh(): void {
  stableOrder.reset();
  const before = queueCache.get(state.kind) ?? [];
  const kind = state.kind;
  const started = Date.now();
  // Pressing R while stuck or after a failed refresh resets the HTTP pool instead of refusing with "Already refreshing".
  if (inFlight.has(kind) || lastRefreshError.has(kind)) {
    void reconnectAndRefresh('Resetting connection');
    return;
  }
  toast('Refreshing pull requests…');
  const pending = refresh(kind, true);
  renderRefreshStatus();
  void pending.then(() => {
    if (kind !== state.kind || !lastFetchedAt.has(kind) || (lastFetchedAt.get(kind) ?? 0) < started) return;
    toast(summarizeChange(before, queueCache.get(kind) ?? []));
  });
}

const bodyExcerptCache = new Map<string, { updatedAt: string; excerpt: string; filePaths?: string[] }>();
const bodyExcerptInFlight = new Set<string>();

function applyBodyExcerpts(excerpts: readonly PullExcerptRow[]): void {
  if (excerpts.length === 0) return;
  const byId = new Map(excerpts.map((item) => [item.id, item]));
  let activeChanged = false;
  queueCache.forEach((pulls, kind) => {
    let changed = false;
    const updated = pulls.map((pull) => {
      const row = byId.get(pull.id);
      if (row == null) return pull;
      const sameExcerpt = pull.bodyExcerpt === row.bodyExcerpt;
      const sameFiles = row.filePaths == null || (pull.filePaths?.length === row.filePaths.length && pull.filePaths.every((p, idx) => p === row.filePaths?.[idx]));
      if (sameExcerpt && sameFiles) return pull;
      bodyExcerptCache.set(pull.id, { updatedAt: pull.updatedAt, excerpt: row.bodyExcerpt, filePaths: row.filePaths });
      changed = true;
      return { ...pull, bodyExcerpt: row.bodyExcerpt, ...(row.filePaths != null ? { filePaths: row.filePaths } : {}) };
    });
    if (!changed) return;
    queueCache.set(kind, updated);
    saveQueue(kind, updated);
    if (kind === state.kind) {
      state.pulls = updated;
      activeChanged = true;
    }
  });
  if (activeChanged && !currentFilterQuery().isEmpty) {
    invalidateList();
    renderList();
  }
}

function loadBodyExcerpts(pulls: readonly PullRequest[]): void {
  const missing = pulls
    .filter((pull) => {
      if (bodyExcerptInFlight.has(pull.id)) return false;
      const cached = bodyExcerptCache.get(pull.id);
      return cached == null || cached.updatedAt !== pull.updatedAt || cached.filePaths == null;
    })
    .map((pull) => pull.id);
  if (missing.length === 0) return;
  missing.forEach((id) => bodyExcerptInFlight.add(id));
  void fetchBodyExcerpts(missing, applyBodyExcerpts)
    .catch((error: unknown) => console.warn('body excerpts failed', errorMessage(error)))
    .finally(() => missing.forEach((id) => bodyExcerptInFlight.delete(id)));
}

const lastMergeStatesPass = new Map<QueueKind, Promise<void>>();

function refresh(kind: QueueKind, isForced = false): Promise<void> {
  if (navigator.onLine === false) {
    renderRefreshStatus();
    return Promise.resolve();
  }
  const running = inFlight.get(kind);
  if (running != null) return running;
  if (!isForced && Date.now() - (lastFetchedAt.get(kind) ?? 0) < MIN_REFRESH_GAP_MS) return Promise.resolve();
  if (isForced) {
    for (const pull of queueCache.get(kind) ?? []) mergeStateCache.delete(pull.id);
  }
  const generation = (refreshGeneration.get(kind) ?? 0) + 1;
  refreshGeneration.set(kind, generation);
  const isCurrent = (): boolean => refreshGeneration.get(kind) === generation;
  const pending = withTimeout(fetchQueue(kind), QUEUE_HARD_TIMEOUT_MS, `timed out after ${QUEUE_HARD_TIMEOUT_MS / 1000}s`)
    .then((pulls) => {
      if (!isCurrent()) return;
      lastRefreshError.delete(kind);
      lastFetchedAt.set(kind, Date.now());
      const merged = pulls.map((pull) => {
        const cachedState = cachedMergeState(pull);
        const withState = cachedState != null ? { ...pull, ...cachedState } : pull;
        const cachedExcerpt = bodyExcerptCache.get(pull.id);
        const withExcerpt =
          cachedExcerpt != null && cachedExcerpt.updatedAt === pull.updatedAt
            ? { ...withState, bodyExcerpt: cachedExcerpt.excerpt, ...(cachedExcerpt.filePaths != null ? { filePaths: cachedExcerpt.filePaths } : {}) }
            : withState;
        return withOptimisticQueue(withExcerpt);
      });
      queueCache.set(kind, merged);
      saveQueue(kind, merged);
      renderCounts();
      if (kind === state.kind) applyQueue(merged);
      if (kind === state.kind) void scoreWithJev(merged);
      const mergePass = loadMergeStates(merged)
        .catch((error: unknown) => console.warn('merge states failed', errorMessage(error)))
        .finally(() => {
          if (kind === state.kind && isCurrent()) loadBodyExcerpts(queueCache.get(kind) ?? merged);
        });
      lastMergeStatesPass.set(kind, mergePass);
    })
    .catch((error: unknown) => {
      if (!isCurrent()) return;
      const summary = errorMessage(error).split('\n')[0] ?? 'request failed';
      lastRefreshError.set(kind, summary);
      if (kind !== state.kind) return;
      toast(`GitHub: ${summary} · press R to reconnect`, true);
      if (state.pulls.length === 0) {
        clearBootSkeletons();
        dom.empty.textContent = `Could not load: ${errorMessage(error)}`;
      }
    })
    .finally(() => {
      if (isCurrent()) inFlight.delete(kind);
      renderRefreshStatus();
    });
  inFlight.set(kind, pending);
  renderRefreshStatus();
  return pending;
}

function applyQueue(pulls: PullRequest[]): void {
  const previous = selectedPull();
  state.pulls = pulls.filter((pull) => !leaving.has(pull.id)).concat([...leaving.values()].map((entry) => entry.pull));
  renderList();
  const stillThere = previous == null ? undefined : pulls.find((pull) => pull.id === previous.id);
  if (stillThere != null) {
    if (stillThere.updatedAt !== previous?.updatedAt) refreshSelectedInPlace(stillThere, previous?.headRefOid);
    return;
  }
  const first = visiblePulls()[0];
  if (first != null) void select(first, 'replace', true);
}

/** Updates the open PR after a background refresh without rebuilding the description, so images and scroll stay put. */
function refreshSelectedInPlace(pull: PullRequest, previousHeadOid?: string): void {
  renderDetailMeta(pull);
  syncQueueState(pull);
  const token = renderToken;
  invalidatePullDetails(pull);
  void loadPullDetails(pull).then((details) => {
    if (token !== renderToken || state.selectedId !== pull.id) return;
    preloadImages(imageUrlsInHtml(details.bodyHtml), true);
    const target = dom.descPane.querySelector('.description .markdown');
    if (target != null) {
      const next = descriptionHtml(details.bodyHtml);
      if (target.getAttribute('data-body') !== next) {
        patchHtml(target, next);
        hydratePrivateImages(target);
        void hydrateMermaid(target);
      }
    }
    const section = dom.descPane.querySelector('[data-conversation]');
    if (section != null) renderConversation(section, details.conversation);
    const threadsSection = dom.descPane.querySelector<HTMLElement>('[data-threads]');
    if (threadsSection != null) renderThreads(threadsSection, details.threads);
  }, () => undefined);
  // If new commits landed while away, refresh the diff too so it stays in sync with the updated PR.
  if (previousHeadOid != null && pull.headRefOid != null && pull.headRefOid !== previousHeadOid) {
    void loadDiff(pull).then((files) => {
      if (token !== renderToken || state.selectedId !== pull.id) return;
      allFiles = files;
      groupingSubject = pull;
      showFiles(groupedReview.load(files));
    }, () => undefined);
  }
}

/** Replaces children only where the markup differs, keeping existing <img>/<video> nodes (and their decoded pixels) alive. */
function patchHtml(target: Element, html: string): void {
  target.setAttribute('data-body', html);
  const next = document.createElement('div');
  next.innerHTML = html;
  const current = [...target.children];
  const incoming = [...next.children];
  if (current.length !== incoming.length) {
    target.replaceChildren(...incoming);
    return;
  }
  incoming.forEach((node, index) => {
    const existing = current[index];
    if (existing != null && existing.outerHTML !== node.outerHTML) existing.replaceWith(node);
  });
}

const FIND_HIGHLIGHT = 'pr-find';
const FIND_CURRENT = 'pr-find-current';
let findHits: FindHit[] = [];
let findIndex = -1;
let findTimer = 0;

function findBar(): { bar: HTMLElement; input: HTMLInputElement; count: HTMLElement } {
  return { bar: element('find-bar'), input: element<HTMLInputElement>('find-input'), count: element('find-count') };
}

function openFind(): void {
  const { bar, input } = findBar();
  bar.hidden = false;
  const selection = window.getSelection()?.toString().trim() ?? '';
  if (selection !== '' && selection.length < 120 && !selection.includes('\n')) input.value = selection;
  input.focus();
  input.select();
  runFind();
}

function closeFind(): void {
  const { bar } = findBar();
  bar.hidden = true;
  clearFindHighlights();
  findHits = [];
  findIndex = -1;
}

function clearFindHighlights(): void {
  CSS.highlights?.delete(FIND_HIGHLIGHT);
  CSS.highlights?.delete(FIND_CURRENT);
  diffView.clearLineMark();
}

function runFind(): void {
  const { input, count } = findBar();
  const query = input.value.trim();
  clearFindHighlights();
  if (query.length === 0) {
    findHits = [];
    findIndex = -1;
    count.textContent = '';
    return;
  }
  const textHits = findInDom(dom.descPane, query);
  findHits = [...textHits, ...findInDiff(currentFiles, query)];
  const ranges = textHits.flatMap((hit) => (hit.kind === 'text' ? [hit.range] : []));
  if (ranges.length > 0 && typeof Highlight !== 'undefined') CSS.highlights.set(FIND_HIGHLIGHT, new Highlight(...ranges));
  findIndex = findHits.length === 0 ? -1 : 0;
  showFindHit();
}

function stepFind(delta: number): void {
  if (findHits.length === 0) return;
  findIndex = (findIndex + delta + findHits.length) % findHits.length;
  showFindHit();
}

function showFindHit(): void {
  const { count } = findBar();
  CSS.highlights?.delete(FIND_CURRENT);
  if (findIndex < 0) {
    count.textContent = findBar().input.value.trim() === '' ? '' : 'No matches';
    count.classList.toggle('none', findBar().input.value.trim() !== '');
    return;
  }
  count.classList.remove('none');
  const hit = findHits[findIndex];
  if (hit == null) return;
  count.textContent = `${findIndex + 1} of ${findHits.length}${hit.kind === 'diff' ? ` · ${hit.fileName.split('/').pop()}:${hit.lineNumber}` : ''}`;
  if (hit.kind === 'text') {
    diffView.clearLineMark();
    if (typeof Highlight !== 'undefined') CSS.highlights.set(FIND_CURRENT, new Highlight(hit.range));
    const rect = hit.range.getBoundingClientRect();
    const pane = dom.descPane.getBoundingClientRect();
    if (rect.top < pane.top + 40 || rect.bottom > pane.bottom - 40) glideScrollTo(dom.descPane, dom.descPane.scrollTop + rect.top - pane.top - pane.height / 3);
    return;
  }
  diffView.scrollToLine(hit.fileId, hit.lineNumber, hit.side);
}

function wireFindBar(): void {
  const { input } = findBar();
  input.addEventListener('input', () => {
    window.clearTimeout(findTimer);
    findTimer = window.setTimeout(runFind, 60);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      stepFind(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
    } else if (event.key === 'g' && event.metaKey) {
      event.preventDefault();
      stepFind(event.shiftKey ? -1 : 1);
    }
  });
  element('find-next').addEventListener('click', () => stepFind(1));
  element('find-prev').addEventListener('click', () => stepFind(-1));
  element('find-close').addEventListener('click', closeFind);
}

function setPastedOrder(order: PastedOrder | null): void {
  pastedOrder = order;
  if (order == null) pastedExtras = [];
  if (order == null) localStorage.removeItem(PASTED_ORDER_KEY);
  else localStorage.setItem(PASTED_ORDER_KEY, JSON.stringify({ numbers: order.numbers, headings: [...order.headings] }));
  invalidateList();
  renderList();
  renderPastedChip();
  const first = visiblePulls()[0];
  if (order != null && first != null) void select(first);
  if (order != null) selectPasted(order);
}

/** A pasted list is usually something to act on in bulk, so its PRs start out checked. */
function selectPasted(order: PastedOrder): void {
  const numbers = new Set(order.numbers);
  const ids = visiblePulls().filter((pull) => numbers.has(pull.number) && !leaving.has(pull.id)).map((pull) => pull.id);
  clearChecked();
  if (ids.length === 0) return;
  checkAnchorId = ids[0] ?? null;
  setChecked(ids, true);
}

function renderPastedChip(): void {
  const chip = document.getElementById('pasted-order');
  if (chip == null) return;
  chip.hidden = pastedOrder == null;
  if (pastedOrder == null) return;
  const matched = state.pulls.filter((pull) => pastedOrder?.numbers.includes(pull.number)).length;
  chip.querySelector('.pasted-count')!.textContent = `${matched}/${pastedOrder.numbers.length}`;
}

function isPastedPullPayload(text: string): boolean {
  const order = parsePastedOrder(text);
  if (order.numbers.length >= 2) return true;
  return order.numbers.length === 1 && /github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/i.test(text);
}

function applyPastedText(text: string): boolean {
  const order = parsePastedOrder(text);
  if (order.numbers.length === 1) {
    const reference = parsePullReference(text, mostCommonRepo());
    if (reference == null) return false;
    clearFilterInput();
    void showPastedStack(reference.repo, reference.number);
    return true;
  }
  if (order.numbers.length < 2) return false;
  clearFilterInput();
  setPastedOrder(order);
  if (pastedOrder == null) return true;
  if (state.smartFilter !== 'all' && visiblePulls().length === 0) {
    state.smartFilter = 'all';
    localStorage.setItem('smartFilter', 'all');
    renderList();
    selectPasted(order);
    const first = visiblePulls()[0];
    if (first != null) void select(first);
  }
  const matched = state.pulls.filter((pull) => order.numbers.includes(pull.number)).length;
  const missing = order.numbers.length - matched;
  toast(`Showing and selected your list · ${matched} PR${matched === 1 ? '' : 's'}${missing > 0 ? ` · ${missing} not in this view (other view or closed)` : ''} · Esc to deselect, Esc again to show every PR`);
  return true;
}

let pastedStackToken = 0;

/** A pasted single PR: lists it with every open PR in its stack, bottom first, fetching any this view doesn't have. */
async function showPastedStack(repo: string, number: number): Promise<void> {
  const token = ++pastedStackToken;
  toast(`Finding the stack for ${repo}#${number}…`);
  try {
    const { pull, isOpen, stack } = await fetchPull(repo, number);
    if (token !== pastedStackToken) return;
    if (!isOpen) {
      toast(`${repo}#${number} is already merged or closed`, true);
      return;
    }
    const members = stack != null ? stack.pulls : await collectStack(pull, fetchStackNeighbors);
    if (token !== pastedStackToken) return;
    const ordered = stack != null ? members : orderByStacks(members, findStacks(members));
    const heading = ordered.length > 1 ? `Stack of #${number}` : `#${number}`;
    pastedExtras = ordered;
    setPastedOrder({ numbers: ordered.map((member) => member.number), headings: new Map(ordered.map((member) => [member.number, heading])) });
    const pasted = pullById(pull.id);
    if (pasted != null) void select(pasted);
    toast(ordered.length > 1 ? `Stack of #${number} · ${ordered.length} open PRs selected, bottom first · Esc to deselect, Esc again to clear` : `#${number} is not stacked · Esc to clear`);
  } catch (error) {
    if (token === pastedStackToken) toast(`Could not load ${repo}#${number}: ${errorMessage(error)}`, true);
  }
}

async function readSystemClipboard(): Promise<string> {
  try {
    return await readClipboard();
  } catch {
    return navigator.clipboard.readText();
  }
}

function insertTextIntoEditable(target: HTMLElement, text: string): void {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const normalized = target instanceof HTMLInputElement ? text.replace(/\r?\n/g, ' ') : text;
    target.focus();
    const inserted = typeof document.execCommand === 'function' && document.execCommand('insertText', false, normalized);
    if (!inserted) {
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      target.setRangeText(normalized, start, end, 'end');
      target.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return;
  }
  if (target.isContentEditable && typeof document.execCommand === 'function') {
    document.execCommand('insertText', false, text);
  }
}

async function handleAppPaste(): Promise<void> {
  const active = document.activeElement;
  let text = '';
  try {
    text = await readSystemClipboard();
  } catch {
    toast('Clipboard unavailable', true);
    return;
  }
  if (active === dom.filter && isPastedPullPayload(text)) {
    dom.filter.blur();
    applyPastedText(text);
    return;
  }
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable)) {
    insertTextIntoEditable(active, text);
    return;
  }
  if (!applyPastedText(text)) toast('No PR numbers found on the clipboard', true);
}

window.addEventListener('pr-review-paste', () => void handleAppPaste());

document.addEventListener('paste', (event) => {
  const target = event.target;
  const plain = event.clipboardData?.getData('text/plain') ?? '';
  const html = event.clipboardData?.getData('text/html') ?? '';
  const payload = selectPasteSource(plain, html);
  if (target === dom.filter && isPastedPullPayload(payload)) {
    event.preventDefault();
    dom.filter.blur();
    applyPastedText(payload);
    return;
  }
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) return;
  if (applyPastedText(payload)) event.preventDefault();
});

function switchKind(kind: QueueKind, restoreId: string | null = null): void {
  state.kind = kind;
  state.checkedIds.clear();
  state.selectedId = null;
  dom.viewTitle.textContent = VIEW_TITLES[kind];
  document.querySelectorAll<HTMLButtonElement>('.views button').forEach((button) => button.classList.toggle('active', button.dataset.kind === kind));
  state.pulls = queueCache.get(kind) ?? [];
  renderList();
  const restored = restoreId == null ? undefined : visiblePulls().find((pull) => pull.id === restoreId);
  const first = restored ?? visiblePulls()[0];
  if (first != null) void select(first, restoreId == null ? 'jump' : 'none', true);
  void scoreWithJev(state.pulls);
  renderRefreshStatus();
  stableOrder.reset();
  void refresh(kind);
}

function checkedPulls(): PullRequest[] {
  return [...state.checkedIds].map((id) => pullById(id)).filter((pull): pull is PullRequest => pull != null);
}

function renderBulkBar(): void {
  const checked = checkedPulls();
  const hasSelection = checked.length > 0;
  const wasHidden = dom.bulkBar.hidden || dom.bulkBar.classList.contains('leaving');
  syncMergeLabel(selectedPull());
  setVisibleWithMotion(dom.bulkBar, hasSelection);
  dom.list.classList.toggle('selecting', hasSelection);
  if (!hasSelection) return;
  const readyCount = checked.filter(isReady).length;
  dom.bulkCount.innerHTML = `<b>${checked.length}</b> selected${readyCount < checked.length ? ` · <span class="warn">${checked.length - readyCount} not ready</span>` : ''}`;
  dom.bulkMerge.disabled = checked.every((pull) => pull.isDraft || pull.mergeable === 'CONFLICTING');
  dom.bulkFix.disabled = checked.every((pull) => leaving.has(pull.id) || fixingWithDevin.has(pull.id));
  dom.bulkApprove.disabled = checked.every(isOwnPull);
  dom.bulkDequeue.hidden = !checked.some((pull) => pull.queueEntry != null);
  dom.bulkClose.disabled = checked.every((pull) => leaving.has(pull.id));
  dom.bulkApprove.title = dom.bulkApprove.disabled ? 'You can’t approve your own pull requests' : 'Approve selected  ⇧A';
  if (wasHidden && state.selectedId != null) {
    requestAnimationFrame(() => {
      if (state.selectedId != null) virtualList.scrollToKey(state.selectedId);
    });
  }
}

function syncCheckedRows(): void {
  virtualList.forEachRendered((element) => {
    const isChecked = state.checkedIds.has(element.dataset.key ?? '');
    if (element.classList.contains('checked') === isChecked) return;
    element.classList.toggle('checked', isChecked);
    element.querySelector('.check-box')?.setAttribute('aria-checked', String(isChecked));
  });
}

function setChecked(ids: Iterable<string>, isChecked: boolean): void {
  for (const id of ids) {
    if (isChecked) state.checkedIds.add(id);
    else state.checkedIds.delete(id);
  }
  syncCheckedRows();
  renderBulkBar();
}

let checkAnchorId: string | null = null;

/** Shift-click ranges from the last checked row, or, before anything is checked, from the open PR (like a file manager). */
function rangeAnchorId(): string | null {
  if (state.checkedIds.size === 0) return state.selectedId;
  return checkAnchorId ?? state.selectedId;
}

function toggleChecked(id: string, isRange: boolean): void {
  const pulls = visiblePulls();
  const anchorId = isRange ? rangeAnchorId() : null;
  const anchorIndex = pulls.findIndex((pull) => pull.id === anchorId);
  const targetIndex = pulls.findIndex((pull) => pull.id === id);
  if (isRange && anchorIndex >= 0 && targetIndex >= 0 && anchorIndex !== targetIndex) {
    const [start, end] = anchorIndex < targetIndex ? [anchorIndex, targetIndex] : [targetIndex, anchorIndex];
    checkAnchorId = anchorId;
    setChecked(pulls.slice(start, end + 1).map((pull) => pull.id), true);
    return;
  }
  checkAnchorId = id;
  setChecked([id], !state.checkedIds.has(id));
}

function toggleCheckedCurrent(isRange: boolean): void {
  if (state.selectedId != null) toggleChecked(state.selectedId, isRange);
}

let visualAnchorId: string | null = null;

function toggleVisualMode(): void {
  if (visualAnchorId != null) {
    visualAnchorId = null;
    dom.list.classList.remove('visual');
    toast(`${state.checkedIds.size} selected`);
    return;
  }
  if (state.selectedId == null) return;
  visualAnchorId = state.selectedId;
  dom.list.classList.add('visual');
  setChecked([state.selectedId], true);
  toast('Visual mode: J/K to extend, ⌘↵ merge, ⇧A approve, ⇧F fix, ⇧D message Devin, ⇧X triage, Esc to exit');
}

function syncVisualRange(): void {
  if (visualAnchorId == null || state.selectedId == null) return;
  const pulls = visiblePulls();
  const anchor = pulls.findIndex((pull) => pull.id === visualAnchorId);
  const cursor = pulls.findIndex((pull) => pull.id === state.selectedId);
  if (anchor < 0 || cursor < 0) return;
  const [start, end] = anchor < cursor ? [anchor, cursor] : [cursor, anchor];
  state.checkedIds = new Set(pulls.slice(start, end + 1).map((pull) => pull.id));
  syncCheckedRows();
  renderBulkBar();
}

function extendSelection(delta: number): void {
  if (state.selectedId == null) return;
  if (!state.checkedIds.has(state.selectedId)) setChecked([state.selectedId], true);
  movePull(delta);
  if (state.selectedId != null) setChecked([state.selectedId], true);
}

function selectAllVisible(): void {
  const pulls = visiblePulls();
  const isAllChecked = pulls.every((pull) => state.checkedIds.has(pull.id));
  setChecked(pulls.map((pull) => pull.id), !isAllChecked);
}

function selectReady(): void {
  setChecked(visiblePulls().filter(isReady).map((pull) => pull.id), true);
}

function selectUnready(): void {
  const unready = smartCountScope().filter(needsAttention);
  if (unready.length === 0) {
    toast('Every PR is ready');
    return;
  }
  setChecked(unready.map((pull) => pull.id), true);
  toast(`Selected ${unready.length} PR${unready.length === 1 ? '' : 's'} that need attention · ⇧X to fix with an agent`);
}

function clearChecked(): void {
  checkAnchorId = null;
  visualAnchorId = null;
  dom.list.classList.remove('visual');
  setChecked([...state.checkedIds], false);
}

function setSmartFilter(filter: SmartFilter): void {
  state.smartFilter = state.smartFilter === filter && filter !== 'all' ? 'all' : filter;
  localStorage.setItem('smartFilter', state.smartFilter);
  renderList();
  if (pastedOrder != null && state.checkedIds.size > 0) {
    const visible = new Set(visiblePulls().map((pull) => pull.id));
    const hiddenChecked = [...state.checkedIds].filter((id) => !visible.has(id));
    if (hiddenChecked.length > 0) setChecked(hiddenChecked, false);
  }
  const first = visiblePulls()[0];
  if (first != null && !visiblePulls().some((pull) => pull.id === state.selectedId)) void select(first, 'replace');
}

function setSortOrder(order: SortOrder): void {
  state.sortOrder = order;
  localStorage.setItem('sortOrder', order);
  renderList();
}

function cycleSortOrder(): void {
  const orders: SortOrder[] = ['smart', 'updated', 'size'];
  const next = orders[(orders.indexOf(state.sortOrder) + 1) % orders.length] ?? 'smart';
  setSortOrder(next);
  toast(`Sort: ${dom.sort.selectedOptions[0]?.textContent ?? next}`);
}

function confirmBulkMerge(pulls: PullRequest[], method: MergeMethod): Promise<boolean> {
  const notReady = pulls.filter((pull) => !isReady(pull)).length;
  dom.bulkConfirmTitle.textContent = `${MERGE_LABELS[method]} ${pulls.length} pull request${pulls.length === 1 ? '' : 's'}?`;
  dom.bulkConfirmList.innerHTML = pulls
    .map((pull) => `<li>${statusIcon(pull)}<span class="id">#${pull.number}</span><span class="t">${escapeHtml(pull.title)}</span>${isReady(pull) ? '<span class="tone ok"><i></i>Ready</span>' : `<span class="tone wait"><i></i>${escapeHtml(mergeState(pull).label)}</span>`}</li>`)
    .join('');
  dom.bulkConfirmNote.textContent = notReady > 0 ? `${notReady} not ready. GitHub will reject any that branch protection blocks; the rest still merge.` : 'Merged one at a time, in this order. Branch protection and merge queues still apply.';
  dom.bulkConfirm.returnValue = '';
  dom.bulkConfirm.showModal();
  return new Promise((resolve) => dom.bulkConfirm.addEventListener('close', () => resolve(dom.bulkConfirm.returnValue === 'ok'), { once: true }));
}

const LEAVE_AFTER_MS = 3_000;
const LEAVE_ANIMATION_MS = 220;
const leaveTimers = new Map<string, number>();
const failedMerges = new Map<string, number>();

function markPending(pull: PullRequest, label: string): void {
  leaving.set(pull.id, { pull, label, isPending: true });
  window.clearTimeout(leaveTimers.get(pull.id));
  invalidateList();
  renderList();
  if (selectedPull()?.id === pull.id) renderDetailMeta(pull);
}

function rollbackPending(pull: PullRequest): void {
  leaving.delete(pull.id);
  window.clearTimeout(leaveTimers.get(pull.id));
  leaveTimers.delete(pull.id);
  invalidateList();
  renderList();
  failedMerges.set(pull.id, Date.now());
  invalidateList();
  renderList();
  window.setTimeout(() => {
    failedMerges.delete(pull.id);
    virtualList.element(pull.id)?.classList.remove('merge-failed');
  }, 4_000);
  if (selectedPull()?.id === pull.id) renderDetailMeta(pull);
}

function markLeaving(pull: PullRequest, label: string): void {
  leaving.set(pull.id, { pull, label });
  invalidateList();
  renderList();
  scheduleLeave(pull.id);
}

function scheduleLeave(id: string): void {
  window.clearTimeout(leaveTimers.get(id));
  leaveTimers.set(id, window.setTimeout(() => finishLeaving(id), LEAVE_AFTER_MS));
}

function finishLeaving(id: string): void {
  if (!leaving.has(id) || leaving.get(id)?.isPending === true) return;
  if (state.selectedId === id) {
    scheduleLeave(id);
    return;
  }
  const row = virtualList.element(id);
  const remove = (): void => {
    leaving.delete(id);
    leaveTimers.delete(id);
    state.pulls = state.pulls.filter((candidate) => candidate.id !== id);
    invalidateList();
    renderList();
  };
  if (row == null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return remove();
  row.classList.add('removing');
  window.setTimeout(remove, LEAVE_ANIMATION_MS);
}

const MERGE_CONCURRENCY = 3;

/** Queued PRs stay open, so they stay in the list. GitHub enqueues asynchronously, so until it reports an entry we show one ourselves. */
const QUEUE_CONFIRM_MS = 10 * 60_000;
const PENDING_QUEUE_ENTRY = { position: -1, state: 'PENDING' } as const satisfies NonNullable<PullRequest['queueEntry']>;
const optimisticQueued = new Map<string, number>();

/** Dequeues are asynchronous too: a refresh right after one can still report the old entry, so hide it for a short while. */
const DEQUEUE_CONFIRM_MS = 2 * 60_000;
const optimisticDequeued = new Map<string, number>();

function withOptimisticQueue(pull: PullRequest): PullRequest {
  const dequeuedUntil = optimisticDequeued.get(pull.id);
  if (dequeuedUntil != null) {
    if (pull.queueEntry == null || Date.now() > dequeuedUntil) optimisticDequeued.delete(pull.id);
    else return { ...pull, queueEntry: null };
  }
  if (pull.queueEntry != null) {
    optimisticQueued.delete(pull.id);
    return pull;
  }
  const expiresAt = optimisticQueued.get(pull.id);
  if (expiresAt == null) return pull;
  if (Date.now() > expiresAt) {
    optimisticQueued.delete(pull.id);
    return pull;
  }
  return { ...pull, queueEntry: PENDING_QUEUE_ENTRY };
}

/** The pull plus the PRs below it in its stack: one queue of the top lands them all. */
function queuedTogether(pull: PullRequest): PullRequest[] {
  const slot = stackSlots.get(pull.id);
  if (slot == null) return [pull];
  return state.pulls.filter((candidate) => {
    const other = stackSlots.get(candidate.id);
    return other != null && other.stackId === slot.stackId && other.index <= slot.index;
  });
}

function markQueued(pull: PullRequest): void {
  const ids = new Set(queuedTogether(pull).map((target) => target.id));
  const expiresAt = Date.now() + QUEUE_CONFIRM_MS;
  ids.forEach((id) => {
    optimisticDequeued.delete(id);
    optimisticQueued.set(id, expiresAt);
    leaving.delete(id);
    window.clearTimeout(leaveTimers.get(id));
    leaveTimers.delete(id);
  });
  reapplyQueueState(ids);
}

function reapplyQueueState(ids: ReadonlySet<string>): void {
  const apply = (pulls: PullRequest[]): PullRequest[] => pulls.map((candidate) => (ids.has(candidate.id) ? withOptimisticQueue(candidate) : candidate));
  state.pulls = apply(state.pulls);
  queueCache.forEach((pulls, kind) => queueCache.set(kind, apply(pulls)));
  invalidateList();
  renderList();
  renderBulkBar();
  const selected = selectedPull();
  if (selected != null && ids.has(selected.id)) {
    renderDetailMeta(selected);
    syncMergeLabel(selected);
  }
}

function markDequeued(pull: PullRequest): void {
  optimisticQueued.delete(pull.id);
  optimisticDequeued.set(pull.id, Date.now() + DEQUEUE_CONFIRM_MS);
  reapplyQueueState(new Set([pull.id]));
}

/** Pulls ⇧Q acts on: the queued ones among the checked pulls, or the open pull when nothing is checked. */
function dequeueTargets(): PullRequest[] {
  const scope = state.checkedIds.size > 0 ? checkedPulls() : [selectedPull()].filter((pull): pull is PullRequest => pull != null);
  return scope.filter((pull) => pull.queueEntry != null && !leaving.has(pull.id));
}

async function dequeueSelected(target?: PullRequest): Promise<void> {
  const targets = target != null ? (target.queueEntry != null && !leaving.has(target.id) ? [target] : []) : dequeueTargets();
  if (targets.length === 0) {
    toast(target == null && state.checkedIds.size > 0 ? 'None of the selected PRs are in a merge queue' : 'This PR is not in a merge queue');
    return;
  }
  const results = await Promise.allSettled(targets.map(async (pull) => {
    await dequeuePull(pull);
    markDequeued(pull);
  }));
  const failures = results.flatMap((result, index) => (result.status === 'rejected' ? [`#${targets[index]!.number}: ${errorMessage(result.reason).split('\n')[0]}`] : []));
  const done = targets.length - failures.length;
  const list = targets.length === 1 ? `#${targets[0]!.number}` : `${done} PR${done === 1 ? '' : 's'}`;
  toast(failures.length === 0 ? `Removed ${list} from the merge queue` : `Removed ${done}, failed ${failures.length} — ${failures.join(' · ')}`, failures.length > 0);
  void refresh(state.kind, true);
}

async function runMerge(pull: PullRequest, isQueued: boolean): Promise<string | null> {
  const isStacked = stackMergeCount(pull) > 1;
  markPending(pull, isQueued ? 'Queueing…' : 'Merging…');
  try {
    const status = await mergePull(pull, MERGE_METHOD, isQueued, isStacked);
    if (isQueued) {
      markQueued(pull);
    } else if (status === 'pending') {
      // Async stacked merge is still running on GitHub; keep it visible until refresh confirms whether it merged or conflicted.
      rollbackPending(pull);
      toast(`#${pull.number} merge is still running on GitHub…`);
    } else {
      markLeaving(pull, 'Merged');
      if (state.checkedIds.has(pull.id)) setChecked([pull.id], false);
      // A direct merge updates the repo's base branch, so sibling PRs' cached mergeability is now stale.
      for (const sibling of state.pulls) {
        if (sibling.id !== pull.id && sibling.repository.nameWithOwner === pull.repository.nameWithOwner) {
          mergeStateCache.delete(sibling.id);
        }
      }
    }
    return null;
  } catch (error) {
    rollbackPending(pull);
    void recheckMergeState(pull);
    return `#${pull.number}: ${errorMessage(error).split('\n')[0]}`;
  }
}

/** After a merge is refused, ask GitHub again so a conflict (or any other blocker) shows up right away instead of on a later refresh. */
async function recheckMergeState(pull: PullRequest): Promise<void> {
  mergeStateCache.delete(pull.id);
  await loadMergeStates([pull]).catch((error: unknown) => console.warn('merge state recheck failed', errorMessage(error)));
  const fresh = state.pulls.find((candidate) => candidate.id === pull.id);
  if (fresh != null && isConflicted(fresh) && !isConflicted(pull)) toast(`#${pull.number} now has merge conflicts with ${pull.baseRefName}`, true);
}

/** A stacked PR merges with everything below it, so per stack only the highest checked PR is sent. */
/** The branch a merge lands on: a stacked PR merges into its stack's base (usually main), not the branch below it. */
function queueBase(pull: PullRequest): string {
  const slot = stackSlots.get(pull.id);
  return pull.stack?.baseRefName ?? (slot == null ? undefined : pullById(slot.stackId)?.baseRefName) ?? pull.baseRefName;
}

/** How many PRs one merge of `pull` lands: itself plus everything stacked below it. */
function stackMergeCount(pull: PullRequest): number {
  return pull.stack?.mergeCount ?? (stackSlots.get(pull.id)?.index ?? 0) + 1;
}

/** A PR based on another PR's branch outside a GitHub stack: merging it directly would land it in that branch, so it may only go through the stack base's queue. */
function isOnParentBranch(pull: PullRequest): boolean {
  return pull.stack == null && pull.baseRefName !== queueBase(pull);
}

function syncStackMergeLabel(pull: PullRequest): void {
  const below = stackMergeCount(pull) - 1;
  const base = queueBase(pull);
  const isBlocked = isSelectedQueueKnown && !isSelectedQueued && isOnParentBranch(pull);
  setMergeButton(`${MERGE_ICON}<span class="merge-count">×${below + 1}</span>${MERGE_KEYS}`, isBlocked
    ? `#${pull.number} is stacked on ${pull.baseRefName} and ${base} has no merge queue — merge the bottom of the stack first`
    : `${isSelectedQueued ? 'Queue' : 'Merge'} #${pull.number} and the ${below} stacked below it into ${base}  ⌘↵`);
}

function topOfEachStack(pulls: PullRequest[]): PullRequest[] {
  const top = new Map<string, PullRequest>();
  pulls.forEach((pull) => {
    const slot = stackSlots.get(pull.id);
    const current = slot == null ? undefined : top.get(slot.stackId);
    if (slot != null && (current == null || (stackSlots.get(current.id)?.index ?? 0) < slot.index)) top.set(slot.stackId, pull);
  });
  return pulls.filter((pull) => {
    const slot = stackSlots.get(pull.id);
    return slot == null || top.get(slot.stackId) === pull;
  });
}

async function bulkMerge(): Promise<void> {
  const candidates = topOfEachStack(checkedPulls().filter((pull) => !pull.isDraft && pull.mergeable !== 'CONFLICTING' && !leaving.has(pull.id)));
  if (candidates.length === 0) return;
  const allFlags = await Promise.all(candidates.map((pull) => usesMergeQueue(pull, queueBase(pull))));
  const blocked = candidates.filter((pull, index) => !allFlags[index] && isOnParentBranch(pull));
  if (blocked.length > 0) toast(`Skipped ${blocked.map((pull) => `#${pull.number}`).join(', ')}: stacked on another PR's branch with no merge queue on the stack base`, true);
  const pulls = candidates.filter((pull) => !blocked.includes(pull));
  if (pulls.length === 0) return;
  const queueFlags = pulls.map((pull) => allFlags[candidates.indexOf(pull)] ?? false);
  const isAllQueued = queueFlags.every(Boolean);
  if (!isAllQueued && !(await confirmBulkMerge(pulls, MERGE_METHOD))) return;
  const verb = isAllQueued ? 'Queued' : 'Merged';
  clearChecked();
  pulls.forEach((pull, index) => markPending(pull, queueFlags[index] ? 'Queueing…' : 'Merging…'));
  toast(`${isAllQueued ? 'Queueing' : 'Merging'} ${pulls.length} pull request${pulls.length === 1 ? '' : 's'}…`);
  const failures: string[] = [];
  const queuedWork: { pull: PullRequest; isQueued: boolean }[] = [];
  const directLanes = new Map<string, PullRequest[]>();
  pulls.forEach((pull, index) => {
    const isQueued = queueFlags[index] ?? false;
    if (isQueued) {
      queuedWork.push({ pull, isQueued: true });
    } else {
      // Serialize direct merges per repo+base branch so PRs don't race against `main` with `Base branch was modified` / duplicate merge-async 409s.
      const laneKey = `${pull.repository.nameWithOwner}#${queueBase(pull)}`;
      const lane = directLanes.get(laneKey) ?? [];
      lane.push(pull);
      directLanes.set(laneKey, lane);
    }
  });
  const queuedWorker = async (): Promise<void> => {
    for (let next = queuedWork.shift(); next != null; next = queuedWork.shift()) {
      const failure = await runMerge(next.pull, next.isQueued);
      if (failure != null) failures.push(failure);
    }
  };
  const directLaneWork = [...directLanes.values()];
  const directWorker = async (): Promise<void> => {
    for (let lane = directLaneWork.shift(); lane != null; lane = directLaneWork.shift()) {
      for (const pull of lane) {
        const failure = await runMerge(pull, false);
        if (failure != null) failures.push(failure);
      }
    }
  };
  await Promise.all([
    ...Array.from({ length: Math.min(MERGE_CONCURRENCY, queuedWork.length) }, queuedWorker),
    ...Array.from({ length: Math.min(MERGE_CONCURRENCY, directLanes.size) }, directWorker),
  ]);
  const done = pulls.length - failures.length;
  toast(failures.length === 0 ? `${verb} ${done} pull request${done === 1 ? '' : 's'}` : `${verb} ${done}, failed ${failures.length} — ${failures.join(' · ')}`, failures.length > 0);
  void refresh(state.kind, true);
}

function isOwnPull(pull: PullRequest): boolean {
  return viewer != null && pull.author?.login.toLowerCase() === viewer.toLowerCase();
}

async function bulkApprove(): Promise<void> {
  const checked = checkedPulls();
  const pulls = checked.filter((pull) => !isOwnPull(pull));
  if (pulls.length === 0) {
    if (checked.length > 0) toast('You can’t approve your own pull requests', true);
    return;
  }
  dom.bulkApprove.disabled = true;
  const results = await Promise.allSettled(pulls.map((pull) => approvePull(pull)));
  const failed = results.filter((result) => result.status === 'rejected').length;
  const skipped = checked.length - pulls.length;
  const skippedNote = skipped > 0 ? ` · skipped ${skipped} of yours` : '';
  toast(failed === 0 ? `Approved ${pulls.length}${skippedNote}` : `Approved ${pulls.length - failed}, failed ${failed}${skippedNote}`, failed > 0);
  dom.bulkApprove.disabled = false;
  void refresh(state.kind);
}

async function approveSelected(target?: PullRequest): Promise<void> {
  const pull = target ?? selectedPull();
  if (pull == null || (target == null && dom.approve.disabled)) return;
  if (isOwnPull(pull)) {
    toast('You can’t approve your own pull request', true);
    return;
  }
  const isCurrent = selectedPull()?.id === pull.id;
  if (isCurrent) dom.approve.disabled = true;
  try {
    await approvePull(pull);
    toast(`Approved #${pull.number}`);
    void refresh(state.kind);
  } catch (error) {
    toast(`Approve #${pull.number} failed: ${errorMessage(error)}`, true);
  } finally {
    if (selectedPull()?.id === pull.id) dom.approve.disabled = isOwnPull(pull);
  }
}

function confirmMerge(pull: PullRequest, method: MergeMethod): Promise<boolean> {
  dom.confirmTitle.textContent = `${MERGE_LABELS[method]} #${pull.number}?`;
  dom.confirmText.innerHTML = `${escapeHtml(pull.title)}<br><span class="muted">${escapeHtml(pull.headRefName)} → ${escapeHtml(pull.baseRefName)} · ${escapeHtml(pull.repository.nameWithOwner)}</span>`;
  dom.confirm.returnValue = '';
  dom.confirm.showModal();
  return new Promise((resolve) => dom.confirm.addEventListener('close', () => resolve(dom.confirm.returnValue === 'ok'), { once: true }));
}

async function mergeSelected(target?: PullRequest): Promise<void> {
  const pull = target ?? selectedPull();
  if (pull?.queueEntry != null) return dequeueSelected(pull);
  const isDisabled = pull == null || pull.isDraft || pull.mergeable === 'CONFLICTING' || leaving.has(pull.id) || (target == null && dom.merge.disabled);
  if (isDisabled) return;
  const isQueued = await usesMergeQueue(pull, queueBase(pull));
  if (!isQueued && isOnParentBranch(pull)) {
    toast(`#${pull.number} is stacked on ${pull.baseRefName}: ${queueBase(pull)} has no merge queue, so merge the bottom of the stack first`, true);
    return;
  }
  if (!isQueued && !(await confirmMerge(pull, MERGE_METHOD))) return;
  const failure = await runMerge(pull, isQueued);
  const below = stackMergeCount(pull) - 1;
  const withBelow = below > 0 ? ` with the ${below} stacked below it` : '';
  if (failure != null) toast(`Merge #${pull.number} failed: ${failure.replace(/^#\d+: /, '')}`, true);
  else toast(isQueued ? `#${pull.number}${withBelow} added to the merge queue` : `Merged #${pull.number}${withBelow}`);
  void refresh(state.kind);
}

/** Pulls ⇧W acts on: every checked pull, or the selected one when nothing is checked. */
function closeTargets(): PullRequest[] {
  const scope = state.checkedIds.size > 0 ? checkedPulls() : [selectedPull()].filter((pull): pull is PullRequest => pull != null);
  return scope.filter((pull) => !leaving.has(pull.id));
}

let closingPulls: PullRequest[] = [];

function openCloseDialog(targets?: PullRequest[]): void {
  closingPulls = (targets ?? closeTargets()).filter((pull) => !leaving.has(pull.id));
  if (closingPulls.length === 0) return;
  const [only] = closingPulls;
  const count = closingPulls.length;
  dom.closeTitle.textContent = count === 1 && only != null ? `Close #${only.number}?` : `Close ${count} pull requests?`;
  dom.closeConfirmLabel.textContent = count === 1 ? 'Close' : `Close ${count}`;
  dom.closeList.innerHTML = closingPulls.map((pull) => `<li>${statusIcon(pull)}<span class="id">#${pull.number}</span><span class="t">${escapeHtml(pull.title)}</span><span class="muted">${escapeHtml(pull.repository.nameWithOwner)}</span></li>`).join('');
  dom.closeComment.value = '';
  dom.closeConfirm.disabled = false;
  dom.closeDialog.showModal();
  dom.closeComment.focus();
}

async function runClose(pull: PullRequest, comment: string): Promise<string | null> {
  markPending(pull, 'Closing…');
  try {
    await closePull(pull, comment);
    markLeaving(pull, 'Closed');
    return null;
  } catch (error) {
    rollbackPending(pull);
    return `#${pull.number}: ${errorMessage(error).split('\n')[0]}`;
  }
}

async function confirmClose(): Promise<void> {
  const pulls = closingPulls;
  if (pulls.length === 0 || dom.closeConfirm.disabled) return;
  const comment = dom.closeComment.value.trim();
  closingPulls = [];
  dom.closeDialog.close();
  // Only uncheck the PRs actually being closed, so closing one PR via right-click keeps the rest of your bulk selection intact.
  const checkedClosed = pulls.map((pull) => pull.id).filter((id) => state.checkedIds.has(id));
  if (checkedClosed.length > 0) setChecked(checkedClosed, false);
  const failures: string[] = [];
  const work = [...pulls];
  const worker = async (): Promise<void> => {
    for (let next = work.shift(); next != null; next = work.shift()) {
      const failure = await runClose(next, comment);
      if (failure != null) failures.push(failure);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MERGE_CONCURRENCY, pulls.length) }, worker));
  const done = pulls.length - failures.length;
  const [only] = pulls;
  if (pulls.length === 1 && only != null) toast(failures.length === 0 ? `Closed #${only.number}` : `Close ${failures[0] ?? ''}`.replace(/^Close (#\d+): /, 'Close $1 failed: '), failures.length > 0);
  else toast(failures.length === 0 ? `Closed ${done} pull requests` : `Closed ${done}, failed ${failures.length} — ${failures.join(' · ')}`, failures.length > 0);
  void refresh(state.kind);
}

function toggleStyle(): void {
  state.diffStyle = state.diffStyle === 'split' ? 'unified' : 'split';
  localStorage.setItem('diffStyle', state.diffStyle);
  diffView.setStyle(state.diffStyle);
  toast(state.diffStyle === 'split' ? 'Split view' : 'Unified view');
}

type ReviewMode = 'stacked' | 'side';
let layoutRef: Layout | null = null;
const reviewMode: ReviewMode = 'side';

function applyReviewMode(): void {
  const isSide = reviewMode === 'side';
  element('app').classList.toggle('mode-side', isSide);
  diffView.setFlush(isSide);
  if (isSide) dom.inspector.append(dom.diffRoot);
  else dom.bodySplit.insertBefore(dom.diffRoot, dom.bodySplit.querySelector('.resizer[data-resize="inspector"]'));
  const pull = selectedPull();
  if (pull != null) renderDetail(pull);
  layoutRef?.refit();
}

const PRESET_LABELS: Record<LayoutPreset, string> = { review: 'Review', diff: 'Diff focus', read: 'Read description' };

function applyLayoutPreset(preset: LayoutPreset): void {
  layout.applyPreset(preset);
  toast(`Layout: ${PRESET_LABELS[preset]}`);
}

const layout = new Layout(element('app'), () => syncPaneButtons());
layoutRef = layout;
const lightbox = new Lightbox((url) => void openInBrowser(url).catch((error: unknown) => toast(`Opening ${url} failed: ${errorMessage(error)}`, true)));

function descriptionRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#pr-body-split .description');
}

function openMedia(index = 0): void {
  const root = descriptionRoot();
  const items = root == null ? [] : collectMedia(root);
  if (!lightbox.open(items, index)) toast(`No images, videos or HTML previews in #${selectedPull()?.number ?? ''}'s description`);
}

function openMediaFrom(target: HTMLElement): boolean {
  const root = descriptionRoot();
  if (root == null || !root.contains(target)) return false;
  const items = collectMedia(root);
  const index = items.findIndex((item) => item.source === target || item.source.contains(target) || target.contains(item.source));
  if (index < 0) return false;
  return lightbox.open(items, index);
}
function isLiveEntry(entry: NavEntry): boolean {
  return (entry.kind === state.kind ? state.pulls : queueCache.get(entry.kind) ?? []).some((pull) => pull.id === entry.pullId) && !leaving.has(entry.pullId);
}

function restoreEntry(entry: NavEntry): void {
  if (entry.kind !== state.kind) switchKind(entry.kind, entry.pullId);
  let pull = visiblePulls().find((candidate) => candidate.id === entry.pullId);
  if (pull == null) {
    const hidden = state.pulls.find((candidate) => candidate.id === entry.pullId);
    if (hidden == null) return;
    clearFiltersFor(hidden);
    pull = visiblePulls().find((candidate) => candidate.id === entry.pullId) ?? hidden;
  }
  void select(pull, 'none').then(() => {
    if (state.selectedId !== entry.pullId) return;
    dom.descPane.scrollTop = entry.descScroll;
    diffView.restoreScroll(entry.diffScroll);
  });
}

/** Back/forward lands on a PR the current filter hides: clear the filter rather than leave the list out of sync. */
function clearFiltersFor(pull: PullRequest): void {
  if (state.filter !== '') {
    dom.filter.value = '';
    state.filter = '';
    renderSearchState();
  }
  if (state.smartFilter !== 'all' && !visiblePulls().some((candidate) => candidate.id === pull.id)) {
    state.smartFilter = 'all';
    localStorage.setItem('smartFilter', state.smartFilter);
  }
  listSections(filteredPulls()).forEach((section) => {
    if (section.group != null && collapsedGroups.has(section.group.id) && section.pulls.some((candidate) => candidate.id === pull.id)) {
      collapsedGroups.delete(section.group.id);
    }
  });
  invalidateList();
  renderList();
}

function goHistory(delta: -1 | 1): void {
  navHistory.saveScroll(dom.descPane.scrollTop, diffView.scrollPosition());
  const entry = navHistory.go(delta, isLiveEntry);
  syncNavButtons();
  if (entry == null) return;
  restoreEntry(entry);
}

function syncNavButtons(): void {
  const back = document.getElementById('nav-back') as HTMLButtonElement | null;
  const forward = document.getElementById('nav-forward') as HTMLButtonElement | null;
  const previous = navHistory.peek(-1, isLiveEntry);
  const next = navHistory.peek(1, isLiveEntry);
  if (back != null) {
    back.disabled = previous == null;
    back.title = previous == null ? 'Back  ⌘←' : `Back to ${historyLabel(previous)}  ⌘←`;
  }
  if (forward != null) {
    forward.disabled = next == null;
    forward.title = next == null ? 'Forward  ⌘→' : `Forward to ${historyLabel(next)}  ⌘→`;
  }
}

function historyLabel(entry: NavEntry): string {
  const pull = (entry.kind === state.kind ? state.pulls : queueCache.get(entry.kind) ?? []).find((candidate) => candidate.id === entry.pullId);
  return pull == null ? 'previous PR' : `#${pull.number} ${pull.title}`;
}

const groupedReview = new GroupedReview(
  {
    bar: element('review-bar'),
    meta: element('review-bar-meta'),
    groups: element('review-groups'),
    summary: element('review-group-summary'),
    groupedToggle: element<HTMLButtonElement>('toggle-grouped-review'),
    testsToggle: element<HTMLButtonElement>('toggle-hide-tests'),
    summaryToggle: element<HTMLButtonElement>('toggle-group-summary'),
  },
  { show: (files) => showFiles([...files]), groupWithAi: groupingFor, isAiAvailable: () => isAiEnabled, escape: escapeHtml, onToast: (message, isError) => toast(message, isError) },
);

const listPane = element('list-pane');
new ResizeObserver(([entry]) => listPane.classList.toggle('narrow', (entry?.contentRect.width ?? 999) < 400)).observe(listPane);
const commands = new CommandRegistry();
const hasPull = (): boolean => selectedPull() != null;
const hasFiles = (): boolean => currentFiles.length > 0;

const TESTED_THRESHOLD = 0.75;

function isTested(pull: PullRequest): boolean {
  return (aiResults.get(aiKey(pull))?.tested ?? 0) >= TESTED_THRESHOLD;
}

let triagePulls: PullRequest[] = [];
const triageExcluded = new Set<string>();
let triageCursor = 0;
let triageMessageDraft = '';
const DRAFT_DEVIN_MESSAGE = 'Finish this PR, make sure CI passes and there are no merge conflicts, then mark it ready for review with `gh pr ready`';

const pullsIn = (reason: TriageReason): PullRequest[] => triagePulls.filter((pull) => triageReasons(pull).includes(reason));
const triageSectionReasons = (): TriageReason[] => TRIAGE_ORDER.filter((reason) => pullsIn(reason).length > 0);

function triageIncluded(): Set<TriageReason> {
  return new Set(TRIAGE_ORDER.filter((reason) => triagePulls.some((pull) => !triageExcluded.has(pull.id) && triageReasons(pull).includes(reason))));
}

function triageTargets(): PullRequest[] {
  return triagePulls.filter((pull) => !triageExcluded.has(pull.id));
}

/** Message for one pull when the box is empty: drafts are asked to finish and go ready, the rest to fix CI and conflicts. */
function triageDefaultMessage(pull: PullRequest): string {
  return pull.isDraft ? DRAFT_DEVIN_MESSAGE : BULK_FIX_MESSAGE;
}

function renderTriageSummary(): void {
  const targets = triageTargets();
  const count = targets.length;
  const plural = count === 1 ? '' : 's';
  dom.triageCopy.disabled = count === 0;
  dom.triageCopy.firstChild!.textContent = `Copy prompt for ${count} PR${plural} `;
  dom.triageDevin.disabled = count === 0;
  element('triage-devin-label').textContent = `Send to ${count} Devin session${plural}`;
  const hasDrafts = targets.some((pull) => pull.isDraft);
  const hasOthers = targets.some((pull) => !pull.isDraft);
  dom.triageMessage.placeholder = hasDrafts && hasOthers ? `${BULK_FIX_MESSAGE} · drafts: finish and mark ready for review` : hasDrafts ? 'Finish, get CI green, then mark ready for review' : BULK_FIX_MESSAGE;
  dom.triage.querySelectorAll<HTMLInputElement>('input[data-pull]').forEach((input) => (input.checked = !triageExcluded.has(input.dataset.pull ?? '')));
  dom.triage.querySelectorAll<HTMLInputElement>('input[data-reason]').forEach((input) => {
    const reason = input.dataset.reason as TriageReason;
    const ids = pullsIn(reason).map((pull) => pull.id);
    const picked = ids.filter((id) => !triageExcluded.has(id)).length;
    input.checked = picked === ids.length;
    input.indeterminate = picked > 0 && picked < ids.length;
    const label = picked === ids.length ? `${ids.length}` : `${picked}/${ids.length}`;
    input.closest('.triage-section')?.querySelector('.triage-count')?.replaceChildren(label);
    const pill = dom.triageSummary.querySelector<HTMLElement>(`[data-summary-reason="${reason}"]`);
    if (pill != null) {
      pill.classList.toggle('is-off', picked === 0);
      pill.querySelector('.triage-count')?.replaceChildren(label);
    }
  });
}

function setTriagePicked(ids: readonly string[], isPicked: boolean): void {
  ids.forEach((id) => (isPicked ? triageExcluded.delete(id) : triageExcluded.add(id)));
  renderTriageSummary();
}

function invertTriagePicks(): void {
  const picked = triageTargets().map((pull) => pull.id);
  triageExcluded.clear();
  setTriagePicked(picked, false);
}

/** Picks a group if any of it is unpicked, otherwise unpicks it. */
function toggleTriageGroup(ids: readonly string[]): void {
  setTriagePicked(ids, ids.some((id) => triageExcluded.has(id)));
}

function triageStops(): HTMLElement[] {
  return [...dom.triageSections.querySelectorAll<HTMLElement>('.triage-head, .triage-row')];
}

function moveTriageCursor(index: number): void {
  const stops = triageStops();
  if (stops.length === 0) return;
  triageCursor = Math.min(stops.length - 1, Math.max(0, index));
  stops.forEach((stop, position) => stop.classList.toggle('cursor', position === triageCursor));
  stops[triageCursor]?.scrollIntoView({ block: 'nearest' });
}

function toggleTriageAtCursor(): void {
  const input = triageStops()[triageCursor]?.querySelector('input');
  if (input == null) return;
  if (input.dataset.pull != null) toggleTriageGroup([input.dataset.pull]);
  else if (input.dataset.reason != null) toggleTriageGroup(pullsIn(input.dataset.reason as TriageReason).map((pull) => pull.id));
}

function openTriage(): void {
  const hasSelection = state.checkedIds.size > 0;
  const filtered = filteredPulls().filter((pull) => !leaving.has(pull.id));
  const isFiltered = !hasSelection && (state.filter.trim() !== '' || state.smartFilter !== 'all' || pastedOrder != null);
  const scope = hasSelection ? checkedPulls() : filtered;
  triagePulls = scope.filter(isTriageCandidate);
  triageExcluded.clear();
  const attentionCount = triagePulls.filter((pull) => !pull.isDraft).length;
  if (!hasSelection && attentionCount > 0) triagePulls.filter((pull) => pull.isDraft).forEach((pull) => triageExcluded.add(pull.id));
  if (triagePulls.length === 0) {
    toast(hasSelection ? 'Nothing in the selection needs attention' : isFiltered ? 'Nothing in the filtered list needs attention' : 'Every PR is approved, green and conflict-free');
    return;
  }
  const draftCount = triagePulls.length - attentionCount;
  const draftNote = draftCount > 0 ? ` · ${draftCount} draft${draftCount === 1 ? '' : 's'}` : '';
  const scopeNote = hasSelection ? ' in selection' : isFiltered ? ' in filtered list' : '';
  dom.triageTitle.textContent = `${attentionCount} PR${attentionCount === 1 ? '' : 's'} need attention${draftNote}${scopeNote}`;
  const reasons = triageSectionReasons();
  dom.triageSummary.innerHTML = reasons.map((reason) => {
    const meta = TRIAGE_META[reason];
    const count = pullsIn(reason).length;
    return `<button type="button" class="triage-pill tone-${meta.tone}" data-summary-reason="${reason}" title="Jump to ${escapeHtml(meta.title)}"><i class="triage-dot"></i><span>${escapeHtml(meta.title)}</span><span class="triage-count">${count}</span></button>`;
  }).join('');
  dom.triageSections.innerHTML = reasons.map((reason, index) => {
    const pulls = pullsIn(reason);
    const meta = TRIAGE_META[reason];
    const rows = pulls.map((pull) => `<li><label class="triage-row"><input type="checkbox" data-pull="${escapeHtml(pull.id)}" tabindex="-1" />${statusIcon(pull)}<span class="id">#${pull.number}</span><span class="t">${escapeHtml(pull.title)}</span><span class="age">${relativeTime(pull.updatedAt)}</span></label></li>`).join('');
    const key = index < 9 ? `<kbd class="triage-key">${index + 1}</kbd>` : '';
    return `<section class="triage-section tone-${meta.tone}" data-section-reason="${reason}"><label class="triage-head"><input type="checkbox" data-reason="${reason}" tabindex="-1" /><i class="triage-dot"></i><span>${meta.title}</span><span class="triage-count">${pulls.length}</span>${key}</label><ol class="bulk-list">${rows}</ol></section>`;
  }).join('');
  dom.triageMessage.value = triageMessageDraft;
  renderTriageSummary();
  dom.triage.returnValue = '';
  dom.triage.showModal();
  dom.triageCopy.focus();
  moveTriageCursor(0);
}

dom.triageSummary.addEventListener('click', (event) => {
  const pill = (event.target as HTMLElement).closest<HTMLElement>('[data-summary-reason]');
  const reason = pill?.dataset.summaryReason;
  if (reason == null) return;
  dom.triageSections.querySelector<HTMLElement>(`[data-section-reason="${reason}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
});
dom.triage.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement;
  if (input.dataset.pull != null) setTriagePicked([input.dataset.pull], input.checked);
  else if (input.dataset.reason != null) setTriagePicked(pullsIn(input.dataset.reason as TriageReason).map((pull) => pull.id), input.checked);
});
dom.triageMessage.addEventListener('input', () => (triageMessageDraft = dom.triageMessage.value));

/** Single-key bindings inside the ⇧X dialog while the message box is not focused. */
function handleTriageKey(event: KeyboardEvent): boolean {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const reasons = triageSectionReasons();
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  if (digit != null) {
    const reason = reasons[Number(digit) - 1];
    if (reason == null) return false;
    if (event.shiftKey) setTriagePicked(triagePulls.map((pull) => pull.id), false);
    toggleTriageGroup(pullsIn(reason).map((pull) => pull.id));
    return true;
  }
  if (event.shiftKey) return false;
  if (key === 'j' || key === 'ArrowDown') moveTriageCursor(triageCursor + 1);
  else if (key === 'k' || key === 'ArrowUp') moveTriageCursor(triageCursor - 1);
  else if (key === 'g' || key === 'Home') moveTriageCursor(0);
  else if (key === 'End') moveTriageCursor(Number.MAX_SAFE_INTEGER);
  else if (key === ' ' || key === 'x') toggleTriageAtCursor();
  else if (key === 'a') setTriagePicked(triagePulls.map((pull) => pull.id), true);
  else if (key === 'n') setTriagePicked(triagePulls.map((pull) => pull.id), false);
  else if (key === 'i') invertTriagePicks();
  else if (key === 'd') toggleTriageGroup(pullsIn('draft').map((pull) => pull.id));
  else if (key === 'm') dom.triageMessage.focus();
  else return false;
  return true;
}

dom.triage.addEventListener('keydown', (event) => {
  const isInMessage = event.target === dom.triageMessage;
  if (isInMessage && event.key === 'Escape') {
    event.preventDefault();
    dom.triageCopy.focus();
    return;
  }
  if (isInMessage && event.key === 'Enter' && !isSubmitKey(event)) return;
  if (!isInMessage && !event.metaKey && !event.ctrlKey && !event.altKey && handleTriageKey(event)) {
    event.preventDefault();
    return;
  }
  if (!(isInMessage ? isSubmitKey(event) : event.key === 'Enter' && (event.metaKey || event.ctrlKey)) || dom.triageDevin.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  dom.triage.close('devin');
});
dom.triage.addEventListener('close', () => {
  const included = triageIncluded();
  const targets = triageTargets();
  if (targets.length === 0) return;
  if (dom.triage.returnValue === 'devin') {
    const typed = dom.triageMessage.value.trim();
    void sendTriageToDevin(targets, (pull) => typed || triageDefaultMessage(pull));
    return;
  }
  if (dom.triage.returnValue !== 'copy') return;
  void navigator.clipboard.writeText(buildAgentPrompt(targets, included)).then(
    () => toast(`Copied agent prompt for ${targets.length} PR${targets.length === 1 ? '' : 's'} · paste it into your agent`),
    () => toast('Clipboard unavailable', true),
  );
});

const DEVIN_SESSION_PATTERN = /https:\/\/(?:[a-z0-9-]+\.)*(?:devin\.ai|devinenterprise\.com)\/(?:desktop\/)?sessions?\/[0-9a-f]{16,64}/i;

function devinSessionUrl(html: string): string | null {
  const match = DEVIN_SESSION_PATTERN.exec(html.replace(/&amp;/g, '&'));
  return match == null ? null : match[0].replace('/desktop/session/', '/sessions/');
}

const devinUrlCache = new Map<string, string>();

async function findDevinSession(pull: PullRequest): Promise<string | null> {
  const cached = devinUrlCache.get(pull.id);
  if (cached != null) return cached;
  const bodyPromise = loadBody(pull).catch(() => '');
  const conversationPromise = loadConversation(pull).catch((): ConversationItem[] => []);
  const fromBody = devinSessionUrl(await bodyPromise);
  if (fromBody != null) {
    devinUrlCache.set(pull.id, fromBody);
    return fromBody;
  }
  for (const item of await conversationPromise) {
    const url = devinSessionUrl(item.html);
    if (url != null) {
      devinUrlCache.set(pull.id, url);
      return url;
    }
  }
  return null;
}

const PREVIEW_HOST_PATTERN = /(?:^|\.)(?:preview\.[a-z0-9-]+\.[a-z]{2,}|vercel\.app|netlify\.app|pages\.dev|workers\.dev|onrender\.com|fly\.dev|up\.railway\.app|herokuapp\.com|amplifyapp\.com|web\.app|firebaseapp\.com|surge\.sh|github\.io)$/i;
const PREVIEW_WORD_PATTERN = /preview|deploy|staging/i;
const URL_PATTERN = /https?:\/\/[^\s"'<>)\]]+/gi;
const IGNORED_PREVIEW_HOSTS = /(?:^|\.)(?:github\.com|githubusercontent\.com|vercel\.com|netlify\.com|devin\.ai|devinenterprise\.com|datadoghq\.com|shields\.io)$/i;

function previewUrlsIn(html: string): string[] {
  const text = html.replace(/&amp;/g, '&');
  const urls = [...new Set([...text.matchAll(URL_PATTERN)].map((match) => match[0].replace(/[.,;:!?]+$/, '')))];
  return urls.filter((url) => {
    const host = URL.canParse(url) ? new URL(url).hostname : '';
    if (host === '' || IGNORED_PREVIEW_HOSTS.test(host)) return false;
    return PREVIEW_HOST_PATTERN.test(host) || (/(?:^|[.-])(?:pr|preview)-?\d+[.-]/i.test(host) && PREVIEW_WORD_PATTERN.test(text));
  });
}

async function findPreview(pull: PullRequest): Promise<string | null> {
  const items = await loadConversation(pull).catch((): ConversationItem[] => []);
  const fromComments = [...items].reverse().flatMap((item) => previewUrlsIn(item.html));
  if (fromComments[0] != null) return fromComments[0];
  const fromBody = previewUrlsIn(await loadBody(pull).catch(() => ''));
  return fromBody[0] ?? null;
}

async function syncPreviewButton(pull: PullRequest): Promise<void> {
  const button = document.getElementById('open-preview') as HTMLButtonElement | null;
  if (button == null) return;
  const url = await findPreview(pull);
  if (selectedPull()?.id !== pull.id) return;
  button.disabled = url == null;
  button.dataset.tip = url == null ? 'No preview deployment found' : `Open preview  P\n${url}`;
}

async function openPreview(): Promise<void> {
  const pull = selectedPull();
  if (pull == null) return;
  const url = await findPreview(pull);
  if (url == null) {
    toast(`No preview deployment found on #${pull.number}`, true);
    return;
  }
  await openInBrowser(url).then(
    () => toast(`Opened preview for #${pull.number}`),
    (error: unknown) => toast(`Opening preview for #${pull.number} failed: ${errorMessage(error)}`, true),
  );
}

async function syncDevinButton(pull: PullRequest): Promise<void> {
  const button = document.getElementById('open-devin') as HTMLButtonElement | null;
  if (button == null) return;
  const url = await findDevinSession(pull);
  if (selectedPull()?.id !== pull.id) return;
  button.disabled = url == null;
  button.dataset.tip = url == null ? 'No Devin session linked on this PR' : 'Open Devin session  D';
  const messageButton = document.getElementById('message-devin') as HTMLButtonElement | null;
  if (messageButton == null) return;
  messageButton.disabled = url == null;
  messageButton.dataset.tip = url == null ? 'No Devin session linked on this PR' : 'Message Devin session  ⇧D';
}

async function openDevinSession(target?: PullRequest): Promise<void> {
  const pull = target ?? selectedPull();
  if (pull == null) return;
  const url = await findDevinSession(pull);
  if (url == null) {
    toast(`No Devin session linked on #${pull.number}`, true);
    return;
  }
  await openInBrowser(url).then(
    () => toast(`Opened Devin session for #${pull.number}`),
    (error: unknown) => toast(`Opening Devin session for #${pull.number} failed: ${errorMessage(error)}`, true),
  );
}

function openSelectedOnGitHub(target?: PullRequest): void {
  const pull = target ?? selectedPull();
  if (pull == null) return;
  void openInBrowser(pull.url).then(
    () => toast(`Opened #${pull.number} on GitHub`),
    (error: unknown) => toast(`Opening #${pull.number} on GitHub failed: ${errorMessage(error)}`, true),
  );
}

/** ⌘C keeps its normal meaning while text in the description, diff or a dialog is highlighted. */
function hasTextSelection(): boolean {
  const selection = document.getSelection();
  return selection != null && !selection.isCollapsed && selection.toString().trim() !== '';
}

/** The checked PRs in list order (or the open one when nothing is checked), copied as one linked title per line. */
function copyPullLinks(): void {
  const checked = state.checkedIds;
  const pulls = checked.size > 0 ? [...visiblePulls().filter((pull) => checked.has(pull.id)), ...checkedPulls().filter((pull) => !visiblePulls().includes(pull))] : [selectedPull()].filter((pull): pull is PullRequest => pull != null);
  if (pulls.length === 0) return;
  const markdown = pulls.map((pull) => `[${pull.title.replace(/[[\]]/g, '\\$&')}](${pull.url})`).join('\n');
  const html = pulls.map((pull) => `<a href="${escapeHtml(pull.url)}">${escapeHtml(pull.title)}</a>`).join('<br>');
  const label = pulls.length === 1 ? `#${pulls[0]?.number ?? ''}` : `${pulls.length} PRs`;
  const done = (): void => toast(`Copied ${label} as links`);
  const plainOnly = (): void => void navigator.clipboard.writeText(markdown).then(done, () => toast('Clipboard unavailable', true));
  if (typeof ClipboardItem === 'undefined') return plainOnly();
  void navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([markdown], { type: 'text/plain' }) })]).then(done, plainOnly);
}

function copyText(text: string, label: string): void {
  void navigator.clipboard.writeText(text).then(
    () => toast(`Copied ${label}: ${text}`),
    () => toast('Clipboard unavailable', true),
  );
}

let themeId = localStorage.getItem('themeId') ?? (localStorage.getItem('theme') === 'dark' || localStorage.getItem('theme') === 'light' ? (localStorage.getItem('theme') as string) : SYSTEM_THEME_ID);
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function resolvedAppTheme(id: string = themeId): AppTheme {
  const fallback = themeById(systemDark.matches ? 'dark' : 'light') ?? THEMES[0]!;
  return id === SYSTEM_THEME_ID ? fallback : themeById(id) ?? fallback;
}

let diffThemeTimer = 0;

function applyTheme(id: string = themeId, diffDelayMs = 0): void {
  const theme = resolvedAppTheme(id);
  applyThemeColors(document.documentElement, theme);
  window.clearTimeout(diffThemeTimer);
  if (diffDelayMs <= 0) {
    diffView.setTheme(theme.mode, theme.diff);
    return;
  }
  diffThemeTimer = window.setTimeout(() => diffView.setTheme(theme.mode, theme.diff), diffDelayMs);
}

function setTheme(id: string): void {
  themeId = id;
  localStorage.setItem('themeId', id);
  applyTheme();
  toast(`Theme: ${id === SYSTEM_THEME_ID ? `System (${resolvedAppTheme().name})` : resolvedAppTheme().name}`);
}

const themePicker = new ThemePicker({
  current: () => themeId,
  preview: (id) => applyTheme(id, 220),
  commit: setTheme,
  cancel: () => applyTheme(),
});

type CommentMode = { kind: 'github' } | { kind: 'devin'; sessionId: string } | { kind: 'devin-bulk'; pulls: PullRequest[] };

const commentDrafts = new Map<string, string>();
let commentTarget: PullRequest | null = null;
let commentMode: CommentMode = { kind: 'github' };

const draftKey = (pull: PullRequest, mode: CommentMode): string => (mode.kind === 'devin-bulk' ? 'devin:bulk' : mode.kind === 'devin' ? `devin:${pull.id}` : pull.id);

function commentDialogCopy(pull: PullRequest, mode: CommentMode): { title: string; hint: string; placeholder: string; send: string } {
  switch (mode.kind) {
    case 'github':
      return { title: `Comment on #${pull.number}`, hint: `${pull.repository.nameWithOwner} · ${pull.title}`, placeholder: 'Leave a comment… (markdown, @mentions work)', send: 'Comment' };
    case 'devin':
      return { title: `Message Devin about #${pull.number}`, hint: `Sent straight to the linked Devin session · ${pull.title}`, placeholder: 'Tell Devin what to do… (goes to the session, not GitHub)', send: 'Send to Devin' };
    case 'devin-bulk': {
      const count = mode.pulls.length;
      return { title: `Message Devin about ${count} PRs`, hint: `Sent to each PR's linked Devin session · ${mode.pulls.map((target) => `#${target.number}`).join(', ')}`, placeholder: 'Tell every Devin session what to do… (goes to the sessions, not GitHub)', send: `Send to ${count} Devin sessions` };
    }
    default:
      return mode satisfies never;
  }
}

function showCommentDialog(pull: PullRequest, mode: CommentMode): void {
  commentTarget = pull;
  commentMode = mode;
  dom.commentDialog.dataset.mode = mode.kind === 'github' ? 'github' : 'devin';
  const copy = commentDialogCopy(pull, mode);
  dom.commentTitle.textContent = copy.title;
  dom.commentHint.textContent = copy.hint;
  dom.commentBody.placeholder = copy.placeholder;
  dom.commentSendLabel.textContent = copy.send;
  dom.commentBody.value = commentDrafts.get(draftKey(pull, mode)) ?? '';
  dom.commentSend.disabled = dom.commentBody.value.trim() === '';
  dom.commentDialog.showModal();
  dom.commentBody.focus();
  dom.commentBody.setSelectionRange(dom.commentBody.value.length, dom.commentBody.value.length);
}

function openCommentDialog(target?: PullRequest): void {
  const pull = target ?? selectedPull();
  if (pull != null) showCommentDialog(pull, { kind: 'github' });
}

function devinSessionId(url: string): string | null {
  return /\/sessions\/([0-9a-f]{16,64})/i.exec(url)?.[1] ?? null;
}

async function openDevinMessageDialog(target?: PullRequest): Promise<void> {
  if (target == null) {
    const checked = checkedPulls().filter((candidate) => !leaving.has(candidate.id));
    if (checked.length > 1) {
      showCommentDialog(checked[0]!, { kind: 'devin-bulk', pulls: checked });
      return;
    }
    target = checked[0] ?? selectedPull();
  }
  const pull = target;
  if (pull == null || leaving.has(pull.id)) return;
  const url = await findDevinSession(pull);
  const sessionId = url == null ? null : devinSessionId(url);
  if (sessionId == null) {
    toast(`No Devin session linked on #${pull.number}`, true);
    return;
  }
  showCommentDialog(pull, { kind: 'devin', sessionId });
}

function closeCommentDialog(): void {
  if (commentTarget != null) {
    const draft = dom.commentBody.value;
    const key = draftKey(commentTarget, commentMode);
    if (draft.trim() === '') commentDrafts.delete(key);
    else commentDrafts.set(key, draft);
  }
  dom.commentDialog.close();
}

async function submitComment(): Promise<void> {
  const pull = commentTarget;
  const mode = commentMode;
  const body = dom.commentBody.value.trim();
  if (pull == null || body === '' || dom.commentSend.disabled) return;
  if (mode.kind === 'devin') {
    sendToDevin(pull, mode.sessionId, body);
    return;
  }
  if (mode.kind === 'devin-bulk') {
    commentDrafts.delete(draftKey(pull, mode));
    dom.commentBody.value = '';
    commentTarget = null;
    dom.commentDialog.close();
    void sendTriageToDevin(mode.pulls, () => body);
    return;
  }
  dom.commentSend.disabled = true;
  try {
    await commentOnPull(pull, body);
    commentDrafts.delete(pull.id);
    dom.commentBody.value = '';
    commentTarget = null;
    dom.commentDialog.close();
    toast(`Commented on #${pull.number}`);
    invalidateConversation(pull);
    if (selectedPull()?.id === pull.id) renderDetail(pull);
  } catch (error) {
    toast(`Comment on #${pull.number} failed: ${errorMessage(error)}`, true);
    dom.commentSend.disabled = false;
  }
}

function sendToDevin(pull: PullRequest, sessionId: string, body: string): void {
  commentDrafts.delete(draftKey(pull, commentMode));
  dom.commentBody.value = '';
  commentTarget = null;
  dom.commentDialog.close();
  deliverToDevin(pull, sessionId, body);
}

const fixingWithDevin = new Set<string>();

async function devinSessionFor(pull: PullRequest): Promise<string | null> {
  const url = await findDevinSession(pull);
  return url == null ? null : devinSessionId(url);
}

function setFixButtonBusy(pull: PullRequest, isBusy: boolean): void {
  if (isBusy) fixingWithDevin.add(pull.id);
  else fixingWithDevin.delete(pull.id);
  const button = document.getElementById('fix-with-devin') as HTMLButtonElement | null;
  if (button != null && selectedPull()?.id === pull.id) button.disabled = isBusy;
}

async function fixWithDevin(target?: PullRequest): Promise<void> {
  if (target == null && state.checkedIds.size > 0) {
    await bulkFixWithDevin();
    return;
  }
  const pull = target ?? selectedPull();
  const message = pull == null ? null : devinFixMessage(pull);
  if (pull == null || message == null || fixingWithDevin.has(pull.id)) return;
  setFixButtonBusy(pull, true);
  const sessionId = await devinSessionFor(pull);
  if (sessionId == null) {
    setFixButtonBusy(pull, false);
    toast(`No Devin session linked on #${pull.number}`, true);
    return;
  }
  deliverToDevin(pull, sessionId, message, () => setFixButtonBusy(pull, false));
}

async function bulkFixWithDevin(): Promise<void> {
  const targets = checkedPulls().filter((pull) => !leaving.has(pull.id) && !fixingWithDevin.has(pull.id));
  if (targets.length === 0) return;
  targets.forEach((pull) => setFixButtonBusy(pull, true));
  dom.bulkFix.disabled = true;
  try {
    await sendTriageToDevin(targets, (pull) => devinFixMessage(pull) ?? BULK_FIX_MESSAGE);
  } finally {
    targets.forEach((pull) => setFixButtonBusy(pull, false));
    renderBulkBar();
  }
}

const DEVIN_BULK_CONCURRENCY = 4;

async function sendTriageToDevin(targets: readonly PullRequest[], messageFor: (pull: PullRequest) => string): Promise<void> {
  toast(`Finding Devin sessions for ${targets.map((pull) => `#${pull.number}`).join(', ')}…`);
  const sent: number[] = [];
  const skipped: number[] = [];
  const failures: string[] = [];
  const queue = [...targets];
  const worker = async (): Promise<void> => {
    for (let pull = queue.shift(); pull != null; pull = queue.shift()) {
      const sessionId = await devinSessionFor(pull).catch(() => null);
      if (sessionId == null) {
        skipped.push(pull.number);
        continue;
      }
      await messageDevinSession(sessionId, messageFor(pull)).then(
        () => sent.push(pull.number),
        (error: unknown) => failures.push(`#${pull.number} (${errorMessage(error)})`),
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(DEVIN_BULK_CONCURRENCY, targets.length) }, worker));
  const list = (numbers: number[]): string => numbers.sort((left, right) => left - right).map((number) => `#${number}`).join(', ');
  const messages = [...new Set(targets.map(messageFor))];
  const only = messages.length === 1 ? messages[0] ?? '' : null;
  const quoted = only == null ? 'messages' : `“${only.length > 60 ? `${only.slice(0, 60)}…` : only}”`;
  const parts = [sent.length > 0 ? `Sent ${quoted} to Devin for ${list(sent)}` : `Sent ${quoted} to no Devin sessions`];
  if (skipped.length > 0) parts.push(`no session on ${list(skipped)}`);
  if (failures.length > 0) parts.push(`failed: ${failures.join(', ')}`);
  toast(parts.join(' · '), failures.length > 0 || sent.length === 0);
}

function deliverToDevin(pull: PullRequest, sessionId: string, body: string, onSettled?: () => void): void {
  toast(`Sending to Devin · #${pull.number}…`);
  void messageDevinSession(sessionId, body).then(
    () => {
      onSettled?.();
      toast(`Sent to Devin · #${pull.number}: “${body.length > 60 ? `${body.slice(0, 60)}…` : body}”`);
    },
    (error: unknown) => {
      onSettled?.();
      if (onSettled == null) commentDrafts.set(`devin:${pull.id}`, body);
      toast(`Devin message for #${pull.number} failed: ${errorMessage(error)}`, true);
    },
  );
}

dom.commentBody.addEventListener('input', () => (dom.commentSend.disabled = dom.commentBody.value.trim() === ''));
dom.commentBody.addEventListener('keydown', (event) => {
  if (isSubmitKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    void submitComment();
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeCommentDialog();
  }
});
dom.commentDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeCommentDialog();
});
dom.commentSend.addEventListener('click', () => void submitComment());
element('comment-cancel').addEventListener('click', closeCommentDialog);
element('comment-button').addEventListener('click', () => openCommentDialog());
element('threads-button').addEventListener('click', () => void resolveAllOpenThreads());
element('open-devin').addEventListener('click', () => void openDevinSession());
element('message-devin').addEventListener('click', () => void openDevinMessageDialog());
dom.statusBar.addEventListener('click', (event) => {
  if ((event.target as HTMLElement).closest('#fix-with-devin') != null) void fixWithDevin();
});
element('open-preview').addEventListener('click', () => void openPreview());

function openThemePicker(): void {
  themePicker.open();
}

function syncPaneButtons(): void {
  document.getElementById('toggle-sidebar')?.classList.toggle('on', !layout.isHidden('list'));
}

function openHelp(): void {
  let section = '';
  dom.shortcutList.innerHTML = commands
    .list()
    .map((command) => {
      const heading = command.section !== section ? `<h4>${(section = command.section)}</h4>` : '';
      const keys = command.keys.map(renderShortcut).join('<span class="or">or</span>');
      return `${heading}<div class="shortcut"><span>${command.title}</span><span class="keys">${keys}</span></div>`;
    })
    .join('');
  dom.help.showModal();
  dom.help.scrollTop = 0;
  (document.activeElement as HTMLElement | null)?.blur();
}

const VIM_COMMANDS = vimCommands();

const DIFF_SCROLL_COMMANDS: Command[] = [
  { id: 'diff-scroll-down', section: 'Diff', title: 'Scroll diff down', aliases: 'vim line', keys: ['⌘j'], run: () => diffView.stepBy(DIFF_LINE_PX * 2), isEnabled: hasPull },
  { id: 'diff-scroll-up', section: 'Diff', title: 'Scroll diff up', aliases: 'vim line', keys: ['⌘k'], run: () => diffView.stepBy(-DIFF_LINE_PX * 2), isEnabled: hasPull },
];

const COMMANDS: Command[] = [
  { id: 'update', section: 'General', title: 'Check for updates / restart into update', aliases: 'upgrade version release', keys: ['⌘⇧u'], run: () => (restartIntoUpdate != null ? restartIntoUpdate() : (toast('Checking for updates…'), checkForUpdates())) },
  { id: 'help', section: 'General', title: 'Keyboard shortcuts', keys: ['?', '⌘/'], run: openHelp },
  { id: 'find', allowWhileTyping: true, section: 'General', title: 'Find in this PR (description, conversation and diff)', aliases: 'search text body diff code', keys: ['⌘f'], run: openFind, isEnabled: hasPull },
  { id: 'filter', section: 'General', title: 'Filter pull requests', keys: ['/'], run: () => { dom.filter.focus(); dom.filter.select(); const box = dom.filter.closest<HTMLElement>('.search'); if (box != null) flash(box); } },
  { id: 'refresh', allowWhileTyping: true, section: 'General', title: 'Refresh (press again while loading to reset connection)', keys: ['r', '⌘r'], run: manualRefresh },
  { id: 'reconnect', allowWhileTyping: true, section: 'General', title: 'Reconnect to GitHub (reset connection pool and reload)', aliases: 'network offline wake reset stuck socket', keys: ['⌘⇧r'], run: () => void reconnectAndRefresh('Manual reconnect') },

  { id: 'smart-all', section: 'Filter', title: 'Show all', aliases: 'clear filter', keys: ['⌥0'], run: () => setSmartFilter('all') },
  { id: 'smart-ready', section: 'Filter', title: 'Show ready to merge', aliases: 'green approved mergeable', keys: ['⌥1'], run: () => setSmartFilter('ready') },
  { id: 'smart-small', section: 'Filter', title: 'Show small diffs', aliases: 'tiny quick', keys: ['⌥2'], run: () => setSmartFilter('small') },
  { id: 'smart-recent', section: 'Filter', title: 'Show recently updated', aliases: 'new fresh', keys: ['⌥3'], run: () => setSmartFilter('recent') },
  { id: 'smart-tested', section: 'Filter', title: 'Show end-to-end tested', aliases: 'e2e verified qa proof screenshots recording', keys: ['⌥5'], run: () => setSmartFilter('tested') },
  { id: 'smart-threads', section: 'Filter', title: 'Show PRs with open review threads', aliases: 'unresolved comments threads feedback', keys: ['⌥6'], run: () => setSmartFilter('threads') },
  { id: 'smart-attention', section: 'Filter', title: 'Show PRs that need attention', aliases: 'unapproved conflicts failing blocked red yellow triage', keys: ['⌥4'], run: () => setSmartFilter('attention') },
  { id: 'paste-order', section: 'Filter', title: 'Show only a pasted list of PRs (just ⌘V anywhere)', aliases: 'paste order ranking priority report clipboard', keys: ['⇧o'], run: () => void readSystemClipboard().then((text) => applyPastedText(text) || toast('No PR numbers found on the clipboard', true), () => toast('Press ⌘V to paste your list', true)) },
  { id: 'paste-order-clear', section: 'Filter', title: 'Clear pasted list (show every PR again)', aliases: 'reset sort pasted order', keys: ['⌥⌫', 'esc'], run: () => { setPastedOrder(null); toast('Showing every PR again'); }, isEnabled: () => pastedOrder != null && state.checkedIds.size === 0 },
  { id: 'filter-clear', section: 'Filter', title: 'Clear text filter', aliases: 'reset search filter', keys: ['esc'], run: clearFilterInput, isEnabled: () => state.filter.trim() !== '' && state.checkedIds.size === 0 && pastedOrder == null },
  { id: 'group', section: 'Filter', title: 'Cycle grouping (Repo / Area / Status / Off)', aliases: 'cluster effort category batch group repo area status', keys: ['⇧t'], run: toggleGrouping },
  { id: 'sort', section: 'Filter', title: 'Cycle sort (smart / updated / smallest)', aliases: 'order', keys: ['⇧s'], run: cycleSortOrder },

  { id: 'visual', section: 'Select', title: 'Visual select mode (vim V)', aliases: 'multi range bulk vim', keys: ['⇧v'], run: toggleVisualMode, isEnabled: hasPull },
  { id: 'check', section: 'Select', title: 'Select / deselect pull request', aliases: 'check bulk multi', keys: ['e'], run: () => toggleCheckedCurrent(false), isEnabled: hasPull },
  { id: 'check-down', section: 'Select', title: 'Extend selection down', keys: ['⇧j', '⇧↓'], run: () => extendSelection(1), isEnabled: hasPull },
  { id: 'check-up', section: 'Select', title: 'Extend selection up', keys: ['⇧k', '⇧↑'], run: () => extendSelection(-1), isEnabled: hasPull },
  { id: 'check-all', section: 'Select', title: 'Select all visible', keys: ['⌘a'], run: selectAllVisible },
  { id: 'check-ready', section: 'Select', title: 'Select all ready', aliases: 'green approved', keys: ['⇧r'], run: selectReady },
  { id: 'check-unready', section: 'Select', title: 'Select all unready (conflicts, failing, not approved)', aliases: 'attention broken red yellow fix bulk', keys: ['⇧u'], run: selectUnready },
  { id: 'check-clear', section: 'Select', title: 'Clear selection', keys: ['esc', '⌫'], run: clearChecked, isEnabled: () => state.checkedIds.size > 0 },
  { id: 'bulk-approve', section: 'Select', title: 'Approve selected', aliases: 'bulk lgtm', keys: ['⇧a'], run: () => void bulkApprove(), isEnabled: () => state.checkedIds.size > 0 },

  { id: 'view-review', section: 'Views', title: 'Go to Review requested', keys: [], run: () => switchKind('review') },
  { id: 'view-involved', section: 'Views', title: 'Go to Involved', keys: [], run: () => switchKind('involved') },
  { id: 'view-mine', section: 'Views', title: 'Go to Created by me', keys: [], run: () => switchKind('mine') },

  { id: 'toggle-sidebar', section: 'Layout', title: 'Toggle pull request list', aliases: 'hide show pane sidebar navigation queue inbox', keys: ['⌘b', '⌘\\'], run: () => layout.toggle('list') },
  { id: 'layout-review', section: 'Layout', title: 'Layout: review (list 24% · description 36% · diff)', aliases: 'preset pane default balanced', keys: ['⌘1', '1'], run: () => applyLayoutPreset('review') },
  { id: 'layout-diff', section: 'Layout', title: 'Layout: diff focus (list minimal · description 26% · diff)', aliases: 'preset pane code wide', keys: ['⌘2', '2'], run: () => applyLayoutPreset('diff') },
  { id: 'layout-read', section: 'Layout', title: 'Layout: read description (list minimal · description 62% · diff)', aliases: 'preset pane body middle', keys: ['⌘3', '3'], run: () => applyLayoutPreset('read') },
  { id: 'focus-mode', section: 'Layout', title: 'Focus mode (hide all panels)', aliases: 'zen fullscreen hide panes', keys: ['⌘.', 'z'], run: () => layout.toggleFocus() },
  { id: 'theme', section: 'Layout', title: 'Choose theme', aliases: 'light dark mode appearance color catppuccin dracula tokyo night nord gruvbox github solarized monokai rose pine one dark', keys: ['t', '⌘⇧l'], run: openThemePicker },
  { id: 'reset-layout', section: 'Layout', title: 'Reset layout', aliases: 'panes widths default', keys: ['⌘⇧0'], run: () => layout.reset() },

  { id: 'nav-back', section: 'Navigate', title: 'Back', aliases: 'history previous last go back', keys: ['⌘←', '⌘[', '⌃-'], run: () => goHistory(-1), allowWhileTyping: true },
  { id: 'nav-forward', section: 'Navigate', title: 'Forward', aliases: 'history next go forward', keys: ['⌘→', '⌘]', '⌃⇧-'], run: () => goHistory(1), allowWhileTyping: true },
  { id: 'next-pr', section: 'Navigate', title: 'Next pull request', keys: ['j', '↓'], run: () => movePull(1) },
  { id: 'prev-pr', section: 'Navigate', title: 'Previous pull request', keys: ['k', '↑'], run: () => movePull(-1) },
  { id: 'page-diff-down', section: 'Navigate', title: 'Page down (middle pane)', keys: ['space'], run: () => scrollPane('middle', 'page-down'), isEnabled: hasPull },
  { id: 'page-diff-up', section: 'Navigate', title: 'Page up (middle pane)', keys: ['⇧space'], run: () => scrollPane('middle', 'page-up'), isEnabled: hasPull },
  { id: 'list-first', section: 'Navigate', title: 'First pull request', aliases: 'vim top', keys: ['g g', 'Home'], run: () => jumpPull('first') },
  { id: 'list-last', section: 'Navigate', title: 'Last pull request', aliases: 'vim bottom', keys: ['⇧g', 'End'], run: () => jumpPull('last') },
  { id: 'next-file', section: 'Navigate', title: 'Next file', keys: ['n', ']c', '⌥↓'], run: () => moveFile(1), isEnabled: hasFiles },
  { id: 'prev-file', section: 'Navigate', title: 'Previous file', keys: ['[c', '⌥↑'], run: () => moveFile(-1), isEnabled: hasFiles },
  { id: 'preview', section: 'Pull request', title: 'Open preview deployment', aliases: 'preview deploy vercel netlify cloudflare pages staging site web', keys: ['p'], run: () => void openPreview(), isEnabled: hasPull },
  { id: 'media', section: 'Navigate', title: 'Open first image / video / HTML preview', aliases: 'lightbox screenshot media picture gif recording', keys: ['i', '⌘⇧i'], run: () => openMedia(0), isEnabled: hasPull },
  { id: 'description', section: 'Navigate', title: 'Jump to description', keys: ['⌘↑'], run: () => diffView.scrollToTop(), isEnabled: hasPull },
  { id: 'devin', section: 'Pull request', title: 'Open Devin session', aliases: 'devin agent session link', keys: ['d'], run: () => void openDevinSession(), isEnabled: hasPull },
  { id: 'fix-with-devin', section: 'Pull request', title: 'Fix CI / merge conflicts with Devin (all selected when several are checked)', aliases: 'conflict rebase devin resolve merge fix ci checks failing bulk', keys: ['⇧f'], run: () => void fixWithDevin(), isEnabled: () => state.checkedIds.size > 0 || (selectedPull() != null && devinFixMessage(selectedPull()!) != null) },
  { id: 'message-devin', section: 'Pull request', title: 'Message Devin session (all selected when several are checked)', aliases: 'devin agent session send tell ask chat bulk', keys: ['⇧d'], run: () => void openDevinMessageDialog(), isEnabled: () => hasPull() || state.checkedIds.size > 0 },

  ...VIM_COMMANDS,
  ...DIFF_SCROLL_COMMANDS,
  { id: 'grouped-review', section: 'Diff', title: 'Grouped review (one group of related files at a time)', aliases: 'group files review guide scope feature pulls.review linear', keys: ['v'], run: () => groupedReview.toggleGrouped(), isEnabled: () => allFiles.length > 0 },
  { id: 'hide-tests', section: 'Diff', title: 'Hide / show test files', aliases: 'tests spec fixtures snapshots stories exclude', keys: ['⇧h'], run: () => groupedReview.toggleHideTests(), isEnabled: () => allFiles.length > 0 },
  { id: 'group-summary', section: 'Diff', title: 'Show / hide group summary', aliases: 'summary collapse description header bar hide', keys: ['⇧y'], run: () => groupedReview.toggleSummary(), isEnabled: () => groupedReview.isActive },
  { id: 'next-group', section: 'Diff', title: 'Next file group', keys: ['⌥]', ']g'], run: () => void groupedReview.moveGroup(1), isEnabled: () => groupedReview.isActive },
  { id: 'prev-group', section: 'Diff', title: 'Previous file group', keys: ['⌥[', '[g'], run: () => void groupedReview.moveGroup(-1), isEnabled: () => groupedReview.isActive },
  { id: 'toggle-file', section: 'Diff', title: 'Collapse / expand file', aliases: 'fold unfold hide', keys: ['x'], run: toggleCurrentFile, isEnabled: hasFiles },
  { id: 'toggle-bots', section: 'Pull request', title: 'Show / hide bot comments', aliases: 'devin perry github-actions automated comments conversation', keys: ['⇧b'], run: () => { showBotComments = !showBotComments; localStorage.setItem('showBotComments', showBotComments ? '1' : '0'); const pull = selectedPull(); if (pull != null) renderDetail(pull); toast(showBotComments ? 'Showing bot comments' : 'Hiding bot comments'); } },
  { id: 'diff-style', section: 'Diff', title: 'Toggle split / unified diff', aliases: 'side by side inline view', keys: ['s', '⌘⌥s'], run: toggleStyle },

  { id: 'resolve-threads', section: 'Pull request', title: 'Resolve all open review threads', aliases: 'close threads dismiss comments review feedback', keys: ['⇧c'], run: () => void resolveAllOpenThreads(), isEnabled: hasPull },
  { id: 'comment', section: 'Pull request', title: 'Write a comment', aliases: 'reply message mention devin note', keys: ['c'], run: openCommentDialog, isEnabled: hasPull },
  { id: 'approve', section: 'Pull request', title: 'Approve', aliases: 'lgtm review accept', keys: ['a'], run: () => void approveSelected(), isEnabled: () => { const pull = selectedPull(); return pull != null && !isOwnPull(pull); } },
  { id: 'close', section: 'Pull request', title: 'Close (all selected when several are checked)', aliases: 'close reject abandon discard decline won\'t merge', keys: ['⇧w'], run: openCloseDialog, isEnabled: () => closeTargets().length > 0 },
  { id: 'dequeue', section: 'Pull request', title: 'Remove from merge queue (all selected when several are checked)', aliases: 'unqueue dequeue cancel merge queue remove pull back', keys: ['⇧q'], run: () => void dequeueSelected(), isEnabled: () => dequeueTargets().length > 0 },
  { id: 'merge', section: 'Pull request', title: 'Merge, or dequeue a queued PR (all selected when several are checked)', aliases: 'squash ship land queue', keys: ['⌘↵', 'm'], run: () => void (state.checkedIds.size > 0 ? bulkMerge() : mergeSelected()), isEnabled: () => hasPull() || state.checkedIds.size > 0 },
  { id: 'fix-prompt', section: 'Pull request', title: 'Needs attention → copy agent prompt', aliases: 'triage unapproved broken red failing ci conflict agent devin claude codex prompt clipboard review', keys: ['⇧x'], run: openTriage },
  { id: 'open', section: 'Pull request', title: 'Open on GitHub', aliases: 'browser link url web', keys: ['o', '⌘o', 'g o'], run: openSelectedOnGitHub, isEnabled: hasPull },
  { id: 'copy-links', section: 'Select', title: 'Copy selected PRs as linked titles, one per line', aliases: 'copy list links titles markdown share slack', keys: ['⌘c'], run: copyPullLinks, isEnabled: () => (state.checkedIds.size > 0 || hasPull()) && !hasTextSelection() },
  { id: 'copy-url', section: 'Pull request', title: 'Copy link', keys: ['⌘⇧c', 'y'], run: () => { const pull = selectedPull(); if (pull != null) copyText(pull.url, 'link'); }, isEnabled: hasPull },
  { id: 'copy-branch', section: 'Pull request', title: 'Copy branch name', keys: ['⌘⇧.', 'b'], run: () => { const pull = selectedPull(); if (pull != null) copyText(pull.headRefName, 'branch'); }, isEnabled: hasPull },
];

const SEQUENCE_TIMEOUT_MS = 900;
const isSequenceShortcut = (shortcut: string): boolean => shortcut.includes(' ') || /^[[\]][a-z]$/.test(shortcut);
const sequenceCommands = COMMANDS.filter((command) => command.keys.some(isSequenceShortcut));
let pendingPrefix: string | null = null;
let prefixTimer: number | undefined;

commands.add(...COMMANDS.map((command) => ({ ...command, keys: command.keys.filter((shortcut) => !isSequenceShortcut(shortcut)) })));

const SEQUENCE_PREFIXES = new Set(['g', '[', ']']);

function handleSequence(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (pendingPrefix != null) {
    const shortcut = `${pendingPrefix} ${key}`;
    const bracketShortcut = `${pendingPrefix}${key}`;
    pendingPrefix = null;
    window.clearTimeout(prefixTimer);
    const command = sequenceCommands.find((candidate) => candidate.keys.includes(shortcut) || candidate.keys.includes(bracketShortcut));
    if (command == null) return false;
    event.preventDefault();
    command.run();
    return true;
  }
  if (!SEQUENCE_PREFIXES.has(key) || (event.shiftKey && key !== '[' && key !== ']')) return false;
  pendingPrefix = key;
  prefixTimer = window.setTimeout(() => (pendingPrefix = null), SEQUENCE_TIMEOUT_MS);
  event.preventDefault();
  return true;
}

document.addEventListener('keydown', (event) => {
  if ((event.isComposing && !event.altKey) || lightbox.isOpen || dom.confirm.open || dom.help.open || dom.bulkConfirm.open || dom.closeDialog.open || dom.triage.open || themePicker.isOpen || dom.commentDialog.open) return;
  const target = event.target;
  const isTyping = target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
  if (isTyping && (event.key === 'Escape' || (event.key === 'Enter' && !event.metaKey))) {
    if (event.key === 'Escape' && target === dom.filter && dom.filter.value !== '' && filteredPulls().length === 0) {
      dom.filter.value = '';
      dom.filter.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (event.key === 'Enter' && target === dom.filter) {
      const visible = visiblePulls();
      if (visible.length > 0 && !visible.some((pull) => pull.id === state.selectedId)) void select(visible[0]!);
    }
    (target as HTMLElement).blur();
    event.preventDefault();
    return;
  }
  if (!isTyping && handleSequence(event)) return;
  commands.handle(event, isTyping);
});

const HOVER_PREFETCH_MS = 150;
let hoverPrefetchTimer: number | undefined;
let hoverPrefetchId: string | null = null;

dom.list.addEventListener('pointerover', (event) => {
  const rowId = (event.target as HTMLElement).closest<HTMLElement>('li[data-id]')?.dataset.id ?? null;
  if (rowId === hoverPrefetchId) return;
  hoverPrefetchId = rowId;
  window.clearTimeout(hoverPrefetchTimer);
  if (rowId == null || rowId === state.selectedId) return;
  hoverPrefetchTimer = window.setTimeout(() => {
    const pull = pullById(rowId);
    if (pull == null || state.selectedId === rowId) return;
    void loadDiff(pull).catch(() => undefined);
    void loadPullDetails(pull).catch(() => undefined);
  }, HOVER_PREFETCH_MS);
});

dom.list.addEventListener('pointerleave', () => {
  hoverPrefetchId = null;
  window.clearTimeout(hoverPrefetchTimer);
});

const contextMenu = new ContextMenu();

dom.list.addEventListener('contextmenu', (event) => {
  const row = (event.target as HTMLElement).closest<HTMLElement>('li[data-id]');
  const rowId = row?.dataset.id;
  if (rowId == null) return;
  const pull = pullById(rowId);
  if (pull == null) return;
  event.preventDefault();
  const isLeaving = leaving.has(pull.id);
  const isChecked = state.checkedIds.has(pull.id);
  const isQueued = pull.queueEntry != null;
  const canMerge = !isLeaving && (isQueued || (!pull.isDraft && pull.mergeable !== 'CONFLICTING'));
  const fixMessage = devinFixMessage(pull);
  contextMenu.open({
    x: event.clientX,
    y: event.clientY,
    header: `#${pull.number} · ${pull.title}`,
    items: [
      {
        label: isChecked ? `Uncheck #${pull.number}` : `Check #${pull.number}`,
        icon: icon('check'),
        run: () => toggleChecked(pull.id, false),
      },
      { kind: 'separator' },
      {
        label: isQueued ? `Remove #${pull.number} from merge queue` : `Merge #${pull.number}`,
        icon: icon('merge'),
        disabled: !canMerge,
        run: () => void mergeSelected(pull),
      },
      {
        label: `Approve #${pull.number}`,
        icon: icon('check'),
        disabled: isLeaving || isOwnPull(pull),
        run: () => void approveSelected(pull),
      },
      {
        label: `Comment on #${pull.number}…`,
        icon: icon('comment'),
        disabled: isLeaving,
        run: () => openCommentDialog(pull),
      },
      {
        label: `Close #${pull.number}…`,
        icon: icon('circleX'),
        tone: 'danger',
        disabled: isLeaving,
        run: () => openCloseDialog([pull]),
      },
      { kind: 'separator' },
      {
        label: `Fix #${pull.number} with Devin`,
        icon: icon('sparkles'),
        disabled: isLeaving || fixMessage == null || fixingWithDevin.has(pull.id),
        run: () => void fixWithDevin(pull),
      },
      {
        label: `Message #${pull.number}’s Devin session…`,
        icon: icon('send'),
        disabled: isLeaving,
        run: () => void openDevinMessageDialog(pull),
      },
      {
        label: `Open #${pull.number}’s Devin session`,
        icon: DEVIN_LOGO,
        run: () => void openDevinSession(pull),
      },
      { kind: 'separator' },
      {
        label: `Open #${pull.number} on GitHub`,
        icon: icon('github'),
        run: () => openSelectedOnGitHub(pull),
      },
      {
        label: 'Copy link',
        run: () => copyText(pull.url, 'link'),
      },
      {
        label: 'Copy markdown link',
        run: () => copyText(`[${pull.title}](${pull.url})`, 'link'),
      },
      {
        label: 'Copy branch name',
        run: () => copyText(pull.headRefName, 'branch'),
      },
    ],
  });
});

dom.list.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const selectAll = target.closest<HTMLElement>('[data-group-select]');
  if (selectAll != null) {
    const section = listSections(filteredPulls()).find((candidate) => candidate.group?.id === selectAll.dataset.groupSelect);
    if (section != null) setChecked(section.pulls.map((pull) => pull.id), true);
    return;
  }
  const header = target.closest<HTMLElement>('.group-row');
  if (header?.dataset.group != null) {
    const id = header.dataset.group;
    if (collapsedGroups.has(id)) collapsedGroups.delete(id);
    else collapsedGroups.add(id);
    invalidateList();
    localStorage.setItem('collapsedGroups', JSON.stringify([...collapsedGroups]));
    renderList();
    return;
  }
  const row = target.closest<HTMLElement>('li');
  const rowId = row?.dataset.id;
  if (rowId != null && (target.closest('.check-box') != null || event.metaKey || event.shiftKey)) {
    event.preventDefault();
    toggleChecked(rowId, event.shiftKey);
    return;
  }
  const id = rowId;
  const pull = state.pulls.find((candidate) => candidate.id === id);
  if (pull != null) void select(pull);
});

dom.files.addEventListener('click', (event) => {
  const index = Number((event.target as HTMLElement).closest<HTMLElement>('button')?.dataset.index);
  if (Number.isInteger(index)) setActiveFile(index);
});

document.getElementById('pr-body-split')?.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const media = target.closest?.('.description img, .description video, .description a, .description .mermaid-diagram');
  if (media instanceof HTMLElement && openMediaFrom(media instanceof HTMLAnchorElement ? (media.querySelector('img') ?? media) : media)) {
    event.preventDefault();
    return;
  }
});

document.querySelectorAll<HTMLButtonElement>('.views button').forEach((button) =>
  button.addEventListener('click', () => switchKind(button.dataset.kind as QueueKind)),
);
let filterFrame = 0;
dom.filter.addEventListener('focus', () => loadBodyExcerpts(state.pulls));
dom.filter.addEventListener('input', () => {
  state.filter = dom.filter.value;
  cancelAnimationFrame(filterFrame);
  filterFrame = requestAnimationFrame(() => {
    dom.list.scrollTop = 0;
    renderList();
    renderSearchState();
  });
  scheduleSemanticSearch();
});
dom.filterClear.addEventListener('click', () => {
  clearFilterInput();
  dom.filter.focus();
});
element('toggle-sidebar').addEventListener('click', () => layout.toggle('list'));
element('nav-back').addEventListener('click', () => goHistory(-1));
element('nav-forward').addEventListener('click', () => goHistory(1));
// Mouse side buttons, like a browser.
window.addEventListener('mouseup', (event) => {
  if (event.button !== 3 && event.button !== 4) return;
  event.preventDefault();
  goHistory(event.button === 3 ? -1 : 1);
});
syncNavButtons();
element('open-help').addEventListener('click', openHelp);
element('open-github').addEventListener('click', () => openSelectedOnGitHub());
element('refresh-button').addEventListener('click', manualRefresh);
element('refresh-status').addEventListener('click', () => {
  if (lastRefreshError.has(state.kind) || inFlight.has(state.kind)) void reconnectAndRefresh('Reconnecting');
});
element('open-triage').addEventListener('click', openTriage);
wireFindBar();
element('pasted-order').addEventListener('click', (event) => {
  if ((event.target as HTMLElement).closest('.pasted-clear') != null) {
    setPastedOrder(null);
    toast('Showing every PR again');
  }
});
renderPastedChip();
element('list-empty').addEventListener('click', (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>('[data-empty-action]')?.dataset.emptyAction;
  if (action === 'clear-filter') {
    dom.filter.value = '';
    dom.filter.dispatchEvent(new Event('input', { bubbles: true }));
  } else if (action === 'show-all') setSmartFilter('all');
});
document.querySelectorAll<HTMLElement>('.h-scroll').forEach(attachScrollFade);
animateDialogCancel();
watchKbdGlyphs();
element('theme-button').addEventListener('click', openThemePicker);
refreshTicker = window.setInterval(() => {
  const now = Date.now();
  const jumped = now - lastTickerAt > WAKE_JUMP_MS;
  lastTickerAt = now;
  if (jumped) {
    // Wall clock jumped >25s on a 5s timer -> Mac woke from sleep; drop half-open HTTP/2 sockets proactively.
    void reconnectAndRefresh();
    return;
  }
  renderRefreshStatus();
}, 5_000);
void refreshTicker;
dom.crumbs.addEventListener('click', (event) => {
  if (!(event.target as HTMLElement).closest('.pr-link')) return;
  event.preventDefault();
  openSelectedOnGitHub();
});
applyReviewMode();
enableWindowDrag();
applyTheme();
enableTooltips();
routeLinksToBrowser(openInBrowser, (message) => toast(message, true));
systemDark.addEventListener('change', () => themeId === SYSTEM_THEME_ID && applyTheme());
dom.filterBar.addEventListener('click', (event) => {
  const chip = (event.target as HTMLElement).closest<HTMLElement>('[data-smart]');
  if (chip != null) setSmartFilter(chip.dataset.smart as SmartFilter);
});
dom.sort.addEventListener('change', () => setSortOrder(dom.sort.value as SortOrder));
element('toggle-grouping').addEventListener('click', toggleGrouping);
element('bulk-ready').addEventListener('click', selectReady);
element('bulk-unready').addEventListener('click', selectUnready);
element('bulk-clear').addEventListener('click', clearChecked);
dom.bulkFix.addEventListener('click', () => void bulkFixWithDevin());
dom.bulkDequeue.addEventListener('click', () => void dequeueSelected());
element('bulk-devin').addEventListener('click', () => void openDevinMessageDialog());
element('bulk-triage').addEventListener('click', openTriage);
element('bulk-all').addEventListener('click', selectAllVisible);
element('bulk-copy').addEventListener('click', copyPullLinks);
dom.bulkApprove.addEventListener('click', () => void bulkApprove());
dom.bulkMerge.addEventListener('click', () => void bulkMerge());
dom.bulkClose.addEventListener('click', () => openCloseDialog());
dom.closePull.addEventListener('click', () => openCloseDialog());
dom.closeConfirm.addEventListener('click', () => void confirmClose());
element('close-cancel').addEventListener('click', () => dom.closeDialog.close());
// ↵ confirms like the merge dialogs; ⇧↵ adds a line to the optional comment.
dom.closeDialog.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  void confirmClose();
});
syncPaneButtons();
dom.approve.addEventListener('click', () => void approveSelected());
dom.merge.addEventListener('click', () => void (state.checkedIds.size > 0 ? bulkMerge() : mergeSelected()));
/** Guarantees the right-hand detail/diff pane never stays blank after returning to a tab or waking from macOS sleep. */
function ensureDetailHealthy(): void {
  const pull = selectedPull();
  if (pull == null) {
    const first = visiblePulls()[0];
    if (first != null) void select(first, 'replace', true);
    return;
  }
  if (dom.pr.hidden || !dom.empty.hidden || dom.empty.classList.contains('is-loading') || (reviewMode === 'side' && dom.descPane.children.length === 0)) {
    clearBootSkeletons();
    dom.empty.hidden = true;
    dom.pr.hidden = false;
    void renderSelection(pull);
    return;
  }
  diffView.ensureVisible();
}

window.addEventListener('focus', () => {
  ensureDetailHealthy();
  if (lastRefreshError.has(state.kind)) void reconnectAndRefresh();
  else void refresh(state.kind);
});
window.addEventListener('online', () => void reconnectAndRefresh('Back online'));
window.addEventListener('offline', () => renderRefreshStatus());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  ensureDetailHealthy();
  if (lastRefreshError.has(state.kind)) void reconnectAndRefresh();
  else void refresh(state.kind);
});
window.setInterval(() => {
  if (document.visibilityState === 'visible') void refresh(state.kind);
}, QUEUE_REFRESH_MS);

void fetchViewerLogin().then((login) => {
  viewer = login;
  const pull = selectedPull();
  if (pull != null) renderDetailMeta(pull);
  renderBulkBar();
});

void isReadinessAvailable().then((isAvailable) => {
  isAiEnabled = isAvailable;
  renderAiStatus();
  if (isAvailable) void scoreWithJev(state.pulls);
});

const checkForUpdates = startAutoUpdate({
  onReady: (version, restart) => {
    const pill = document.getElementById('update-pill');
    if (pill == null) return;
    pill.hidden = false;
    pill.dataset.tip = `PR Review ${version} is installed. Restart to use it  ⌘⇧U`;
    pill.onclick = restart;
    restartIntoUpdate = restart;
    toast(`Updated to ${version} · restart when ready (⌘⇧U)`);
  },
  onError: (message) => toast(`Update check failed: ${message}`, true),
});
let restartIntoUpdate: (() => void) | null = null;

/** Load the active tab exclusively first so background tabs don't contend on the 12-slot GitHub pool or duplicate merge states. */
async function refreshBootQueues(): Promise<void> {
  const active = state.kind;
  await refresh(active, true);
  await (lastMergeStatesPass.get(active) ?? Promise.resolve());
  const background = (['mine', 'review', 'involved'] satisfies QueueKind[]).filter((kind) => kind !== active);
  for (const kind of background) {
    await refresh(kind, true);
    await (lastMergeStatesPass.get(kind) ?? Promise.resolve());
  }
}

restoreSavedQueues();
if (state.pulls.length === 0) renderBootSkeletons();
void refreshBootQueues();

if (import.meta.env.VITE_PR_REVIEW_HARNESS === '1') {
  Object.assign(window, {
    __prReview: {
      snapshot: () => ({
        selectedId: state.selectedId,
        checkedIds: [...state.checkedIds].sort(),
        visibleIds: visiblePulls().map((pull) => pull.id),
        smartFilter: state.smartFilter,
        filter: state.filter,
        isVisual: visualAnchorId != null,
        themeId,
        renderedRows: dom.list.querySelectorAll('li[data-id]').length,
      }),
    },
  });
}

/** Enter submits a dialog's text box; ⇧↵ (and IME composition) stays a new line. */
function isSubmitKey(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing;
}
