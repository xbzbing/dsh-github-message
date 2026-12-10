// 把三类 GitHub 事实翻译成 my-superagent/v1 的 SignalDraft。
// 这里只做字段收敛与截断，不做“要不要打扰主人”的判断。

import { KIND_ISSUE, KIND_MENTION, KIND_REPO, KIND_REVIEW, KIND_SELF } from './constants.ts';
import type { MentionCandidate } from './notifications.ts';
import type { IssueCandidate, ReviewCandidate } from './search.ts';
import type { SeenLike } from './state.ts';
import { cleanText, githubUrl, repoKey } from './text.ts';

export interface SignalLink {
  title: string;
  url: string;
}

export interface SignalDraft {
  sourceEventId: string;
  kind: string;
  occurredAt: number;
  subject: string;
  summary: string;
  actor?: { id: string };
  links?: SignalLink[];
  payload?: Record<string, unknown>;
}

const MAX_SUBJECT = 512;
const MAX_SUMMARY = 2000;
const MAX_EVENT_ID = 256;
const MAX_TITLE = 300;
const MAX_EXCERPT = 400;

function stamp(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function link(title: string, url: string): SignalLink[] | undefined {
  const valid = githubUrl(url);
  return valid === undefined ? undefined : [{ title, url: valid }];
}

function actorOf(id: string | undefined): { id: string } | undefined {
  return id === undefined || id === '' ? undefined : { id: id.slice(0, 128) };
}

export type PullKeyPrefix = 'review' | 'self' | 'repo';

// 事件键里仓库段的预算：GitHub 的 owner + 仓库名合计不超过 140 字符，留到 160 是为了让末尾的
// `:draft` 一定塞得进 MAX_EVENT_ID（前缀 + 160 + #编号 + : + 40 位 sha + :draft 约 222）。
// 超过 140 只可能来自非 GitHub 输入；160 以外被截掉的部分不再参与去重，两个只在尾部不同的仓库会撞键。
const MAX_KEY_REPO = 160;

// 草稿与「可以评审了」是同一提交的两条事实：核心对草稿只记不提（判成还没准备好），
// 等到转正式的那一条才提醒。事件键带上草稿标记，转正式才不会被自己的去重挡住。
function pullEventKey(prefix: PullKeyPrefix, review: ReviewCandidate, draft: boolean): string {
  const repo = repoKey(review.repo).slice(0, MAX_KEY_REPO);
  return `${prefix}:${repo}#${review.number}:${review.headSha}${draft ? ':draft' : ''}`.slice(0, MAX_EVENT_ID);
}

/** 同一提交的草稿键与正式键：转正式时报的是 `ready`。 */
export function pullEventKeys(prefix: PullKeyPrefix, review: ReviewCandidate): { draft: string; ready: string } {
  return { draft: pullEventKey(prefix, review, true), ready: pullEventKey(prefix, review, false) };
}

/**
 * 同一提交的草稿那一轮报过、转正式这一轮还没报过。
 * 这一格不能交给 GitHub 去刷 `updated_at`：闲置超过时间窗的草稿 PR 转正式会被窗口静默挡掉。
 * 只对已经上报过草稿的事实成立——`includeDrafts=false`、未接核心与 dryRun 都不写去重记录。
 */
export function pendingReadyTransition(prefix: PullKeyPrefix, review: ReviewCandidate, seen: SeenLike, now: number): boolean {
  if (review.draft) return false;
  const keys = pullEventKeys(prefix, review);
  return seen.has(keys.draft, now) && !seen.has(keys.ready, now);
}

// 三类 PR 的 kind、事件键前缀与 via 固定成一张表：前缀与 kind 不能各改各的，
// 否则两条流会被核心当成同一条去重掉（例如自提 PR 与自有仓库 PR 撞键）。
const PULL_SOURCE = {
  requested: { kind: KIND_REVIEW, prefix: 'review', via: 'search' },
  self: { kind: KIND_SELF, prefix: 'self', via: 'self' },
  repo: { kind: KIND_REPO, prefix: 'repo', via: 'repo-owned' },
} as const;

function pullDraftWith(review: ReviewCandidate, source: keyof typeof PULL_SOURCE): SignalDraft {
  const { kind, prefix, via } = PULL_SOURCE[source];
  // 展示与 subject 用 200，事件键用 MAX_KEY_REPO（160）：两个预算分开，改一个别牵连另一个。
  const repo = review.repo.slice(0, 200);
  const title = cleanText(review.title, MAX_TITLE);
  const draft: SignalDraft = {
    sourceEventId: pullEventKey(prefix, review, review.draft),
    kind,
    occurredAt: stamp(review.updatedAt),
    subject: `github:${repo}/pull/${review.number}`.slice(0, MAX_SUBJECT),
    summary: `${repo} #${review.number} ${title}`.slice(0, MAX_SUMMARY),
    payload: {
      repo,
      number: review.number,
      title,
      author: review.author ?? null,
      headSha: review.headSha,
      baseRef: cleanText(review.baseRef, 200),
      draft: review.draft,
      updatedAt: new Date(stamp(review.updatedAt)).toISOString(),
      url: githubUrl(review.url) ?? null,
      via,
    },
  };
  const actor = actorOf(review.author);
  if (actor !== undefined) draft.actor = actor;
  const links = link('查看 PR', review.url);
  if (links !== undefined) draft.links = links;
  return draft;
}

export function reviewDraft(review: ReviewCandidate): SignalDraft {
  return pullDraftWith(review, 'requested');
}

// 自己提的 PR（ADR-0087）：提醒说的是「要不要评审自己这次改动」。
export function selfPullDraft(review: ReviewCandidate): SignalDraft {
  return pullDraftWith(review, 'self');
}

// 自有仓库里别人开的 PR（ADR-0007）：独立 kind，核心按作者与仓库权限分流。
export function repoPullDraft(review: ReviewCandidate): SignalDraft {
  return pullDraftWith(review, 'repo');
}

export function issueDraft(issue: IssueCandidate): SignalDraft {
  const repo = issue.repo.slice(0, 200);
  const title = cleanText(issue.title, MAX_TITLE);
  const labels = issue.labels
    .map((label) => cleanText(label, 50))
    .filter((label) => label !== '')
    .slice(0, 20);
  const draft: SignalDraft = {
    sourceEventId: `issue:${repoKey(repo)}#${issue.number}`.slice(0, MAX_EVENT_ID),
    kind: KIND_ISSUE,
    occurredAt: stamp(issue.createdAt),
    subject: `github:${repo}/issues/${issue.number}`.slice(0, MAX_SUBJECT),
    summary: `新 Issue：${repo} #${issue.number} ${title}`.slice(0, MAX_SUMMARY),
    payload: {
      repo,
      number: issue.number,
      title,
      author: issue.author ?? null,
      labels,
      state: 'open',
      createdAt: new Date(stamp(issue.createdAt)).toISOString(),
      url: githubUrl(issue.url) ?? null,
      via: 'search',
    },
  };
  const actor = actorOf(issue.author);
  if (actor !== undefined) draft.actor = actor;
  const links = link('查看 Issue', issue.url);
  if (links !== undefined) draft.links = links;
  return draft;
}

export function mentionDraft(mention: MentionCandidate): SignalDraft {
  const repo = mention.repo.slice(0, 200);
  const title = cleanText(mention.title, MAX_TITLE);
  const excerpt = cleanText(mention.excerpt, MAX_EXCERPT);
  // 没有评论 id 时用稳定的 body 标记，避免正文每次编辑都生成新事件。
  const suffix = mention.commentId ?? 'body';
  const draft: SignalDraft = {
    sourceEventId: `mention:${repoKey(repo)}#${mention.number}:${suffix}`.slice(0, MAX_EVENT_ID),
    kind: KIND_MENTION,
    occurredAt: stamp(mention.occurredAt),
    subject: `github:${repo}/issues/${mention.number}`.slice(0, MAX_SUBJECT),
    summary: `${repo} #${mention.number} 有人 @ 你`.slice(0, MAX_SUMMARY),
    payload: {
      repo,
      number: mention.number,
      title,
      commentId: mention.commentId ?? null,
      author: mention.author ?? null,
      excerpt,
      url: githubUrl(mention.url) ?? null,
      via: mention.via,
      isPull: mention.isPull,
      reason: mention.reason,
    },
  };
  const actor = actorOf(mention.author);
  if (actor !== undefined) draft.actor = actor;
  const links = link('查看讨论', mention.url);
  if (links !== undefined) draft.links = links;
  return draft;
}
