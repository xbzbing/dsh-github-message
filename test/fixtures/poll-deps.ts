// 轮询用例的共用前置：配置、emitter 包装与依赖装配。
// 放在 fixtures 里是为了让 poller 的用例能按主题拆成多个文件，各自不超过 500 行。

import type { EmitResultLike, PollConfig, SourceHandleLike } from '../../src/poller.ts';
import type { SignalDraft } from '../../src/signals.ts';
import { MemorySeen } from '../../src/state.ts';
import type { FakeGh } from './fake-gh.ts';

export const NOW = Date.parse('2026-11-07T12:00:00Z');
export const DAY = 24 * 60 * 60_000;

export const CONFIG: PollConfig = {
  windowMs: 7 * DAY,
  repos: ['xbzbing/dsh-my-superagent'],
  issueScope: 'repos',
  prScope: 'review',
  orgs: [],
  maxRepos: 10,
  maxOrgs: 10,
  maxResults: 100,
  maxPages: 3,
  includeDrafts: true,
  mentionMode: 'notifications',
  timeoutMs: 1_000,
  login: 'alice',
  dryRun: false,
};

export function collector(drafts: SignalDraft[], result?: (draft: SignalDraft) => EmitResultLike): SourceHandleLike {
  return {
    async emit(draft) {
      drafts.push(draft);
      return result?.(draft) ?? { accepted: true, id: `id-${drafts.length}`, duplicate: false };
    },
  };
}

export function depsOf(gh: FakeGh, drafts: SignalDraft[], seen = new MemorySeen(), config: Partial<PollConfig> = {}) {
  return {
    client: gh,
    handle: collector(drafts),
    config: { ...CONFIG, ...config },
    seen,
    now: () => NOW,
  };
}
