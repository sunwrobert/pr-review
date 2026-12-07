import type { PullRequest } from './github';
import { isConflicted, isFailing } from './status';

export type SmartFilter = 'all' | 'ready' | 'small' | 'recent' | 'attention' | 'tested' | 'threads';
export type SortOrder = 'smart' | 'updated' | 'size';

export const SMALL_DIFF_LINES = 150;
export const RECENT_HOURS = 48;

const HOUR_MS = 3_600_000;

export function diffSize(pull: PullRequest): number {
  return pull.additions + pull.deletions;
}

export function hoursSinceUpdate(pull: PullRequest, now: number): number {
  return (now - Date.parse(pull.updatedAt)) / HOUR_MS;
}

export function isGreen(pull: PullRequest): boolean {
  if (pull.failingRequired != null && pull.checkState !== 'PENDING' && pull.checkState !== 'EXPECTED') return pull.failingRequired.length === 0;
  return pull.checkState === 'SUCCESS';
}

export function isApproved(pull: PullRequest): boolean {
  return pull.reviewDecision === 'APPROVED';
}

export function isMergeStateKnown(pull: PullRequest): boolean {
  return pull.mergeStateStatus !== 'UNKNOWN';
}

export function isMergeable(pull: PullRequest): boolean {
  if (pull.isDraft || pull.mergeable === 'CONFLICTING') return false;
  if (pull.mergeStateStatus === 'CLEAN' || pull.mergeStateStatus === 'HAS_HOOKS') return true;
  // GitHub reports UNSTABLE when only optional (non-required) checks failed/cancelled while all required checks passed.
  return pull.mergeStateStatus === 'UNSTABLE' && pull.failingRequired != null && pull.failingRequired.length === 0;
}

export function isReady(pull: PullRequest): boolean {
  if (pull.queueEntry != null) return false;
  return isApproved(pull) && isGreen(pull) && isMergeable(pull);
}

export function isSmall(pull: PullRequest): boolean {
  return diffSize(pull) <= SMALL_DIFF_LINES;
}

export function isRecent(pull: PullRequest, now: number): boolean {
  return hoursSinceUpdate(pull, now) <= RECENT_HOURS;
}

export function matchesSmartFilter(pull: PullRequest, filter: SmartFilter, now: number): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'ready':
      return isReady(pull);
    case 'small':
      return isSmall(pull);
    case 'recent':
      return isRecent(pull, now);
    case 'attention':
    case 'tested':
      return true;
    case 'threads':
      return (pull.openThreads ?? 0) > 0;
    default:
      return filter satisfies never;
  }
}

/**
 * Shared base tier used by both rule-based and AI ranking so scoring a PR with Clef never flips tiers:
 * Ready (+2000) > Actionable/waiting (+800) > Already queued (+200) > Failing (-700) > Changes requested (-900) > Conflicted (-1100) > Draft (-1300).
 */
function baseTierScore(pull: PullRequest, now: number): number {
  const hours = Math.max(0, hoursSinceUpdate(pull, now));
  const recencyPenalty = Math.log2(1 + hours) * 18;
  const threadPenalty = (pull.openThreads ?? 0) > 0 ? 40 : 0;
  if (isConflicted(pull)) return -1_100 - recencyPenalty;
  if (pull.isDraft) return -1_300 - recencyPenalty;
  if (pull.queueEntry != null) return 200 - recencyPenalty;
  if (pull.reviewDecision === 'CHANGES_REQUESTED') return -900 - recencyPenalty;
  if (isFailing(pull)) return -700 - recencyPenalty;
  if (isReady(pull)) return 2_000 - recencyPenalty - threadPenalty;
  return 800 - recencyPenalty - threadPenalty;
}

export function readinessScore(pull: PullRequest, now: number): number {
  const quality = (isApproved(pull) ? 220 : 0) + (isGreen(pull) ? 140 : 0) + (isMergeable(pull) ? 90 : 0);
  const sizePenalty = Math.min(180, Math.log2(1 + diffSize(pull)) * 18);
  return baseTierScore(pull, now) + quality - sizePenalty;
}

export type AiScoreLookup = (pull: PullRequest) => number | undefined;

const AI_QUALITY_WEIGHT = 600;

/**
 * Unified smart ranking: preserves exact actionability tiers (Ready > Waiting > Queued > Blocked) and puts
 * Clef scores on the same 0..600 quality scale as the rule fallback so a high Clef score boosts a PR cleanly
 * instead of demoting it below unscored PRs.
 */
export function smartScore(pull: PullRequest, now: number, aiScore: AiScoreLookup): number {
  const ai = aiScore(pull);
  if (ai == null) return readinessScore(pull, now);
  return baseTierScore(pull, now) + ai * AI_QUALITY_WEIGHT;
}

export function sortPulls(pulls: readonly PullRequest[], order: SortOrder, now: number, aiScore: AiScoreLookup = () => undefined): PullRequest[] {
  const sorted = [...pulls];
  switch (order) {
    case 'smart':
    {
      const scores = new Map(sorted.map((pull) => [pull.id, smartScore(pull, now, aiScore)]));
      return sorted.sort((left, right) => (scores.get(right.id) ?? 0) - (scores.get(left.id) ?? 0));
    }
    case 'updated': {
      const times = new Map(sorted.map((pull) => [pull.id, Date.parse(pull.updatedAt)]));
      return sorted.sort((left, right) => (times.get(right.id) ?? 0) - (times.get(left.id) ?? 0));
    }
    case 'size':
      return sorted.sort((left, right) => diffSize(left) - diffSize(right));
    default:
      return order satisfies never;
  }
}
