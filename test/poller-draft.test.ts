// 草稿与转正式是同一提交的两条事实：这里守三条 PR 流的跨轮去重与时间窗例外。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pollOnce } from '../src/poller.ts';
import { OWNED_PULL_QUERY } from '../src/pull-scope.ts';
import { REVIEW_QUERY, SELF_QUERY } from '../src/search.ts';
import type { SignalDraft } from '../src/signals.ts';
import { MemorySeen } from '../src/state.ts';
import { FakeGh, jsonResponse, prDetail, prSearchItem, searchPage } from './fixtures/fake-gh.ts';
import { CONFIG, DAY, depsOf, NOW } from './fixtures/poll-deps.ts';

// 三条 PR 流（别人请你评审、自提、自有仓库里别人开的）都要覆盖：核心只对后两条短路草稿，
// 但「同一提交转正式要重报一次」是三条流共用的去重规则，分开守才不会只守住不受影响的那条。
const DRAFT_CASES = [
  {
    name: '别人请你评审',
    query: REVIEW_QUERY,
    prefix: 'review',
    config: {},
    item: () => prSearchItem(),
  },
  {
    name: '自提 PR',
    query: SELF_QUERY,
    prefix: 'self',
    config: {},
    item: () => prSearchItem(),
  },
  {
    name: '自有仓库里别人开的 PR',
    query: OWNED_PULL_QUERY,
    prefix: 'repo',
    config: { prScope: 'owned' as const },
    author: 'bob',
    item: () => prSearchItem({ user: { login: 'bob' } }),
  },
] as const;

test('同一提交从草稿转正式再上报一次，三条 PR 流都一样', async () => {
  const sha = 'a'.repeat(40);
  for (const item of DRAFT_CASES) {
    const seen = new MemorySeen();
    let draft = true;
    const gh = new FakeGh((request) => {
      if (request.endpoint === 'search/issues') {
        return String(request.params?.q) === item.query ? searchPage([item.item()]) : searchPage([]);
      }
      // 详情里的作者才是最终作者：不改它，自有仓库那条会把这条当成「自己的 PR」过滤掉。
      const user = 'author' in item ? { user: { login: item.author } } : {};
      if (request.endpoint.includes('/pulls/42')) return jsonResponse(prDetail({ draft, ...user }));
      throw new Error(`unexpected ${request.endpoint}`);
    });
    const drafts: SignalDraft[] = [];
    const deps = {
      ...depsOf(gh, drafts, seen),
      config: { ...CONFIG, repos: [], mentionMode: 'off' as const, ...item.config },
    };

    await pollOnce(deps);
    assert.equal(drafts.length, 1, item.name);
    assert.equal(drafts[0]?.sourceEventId, `${item.prefix}:xbzbing/dsh-my-superagent#42:${sha}:draft`, item.name);

    draft = false;
    const second = await pollOnce(deps);
    assert.equal(second.emitted, 1, item.name);
    assert.equal(drafts.length, 2, item.name);
    assert.equal(drafts[1]?.sourceEventId, `${item.prefix}:xbzbing/dsh-my-superagent#42:${sha}`, item.name);

    // 第二轮已经报了正式态，第三轮不能再产生第三个键。
    const third = await pollOnce(deps);
    assert.equal(third.emitted, 0, item.name);
    assert.equal(third.duplicates, 1, item.name);
    assert.equal(seen.size, 2, item.name);
  }
});

test('闲置超过窗口的草稿转正式仍然上报，不等 updated_at 刷新', async () => {
  const seen = new MemorySeen();
  let draft = true;
  let now = NOW;
  // updated_at 一直停在第一轮的时刻：模拟「点 Ready for review 没刷新 PR 的 updated_at」。
  const gh = new FakeGh((request) => {
    if (request.endpoint === 'search/issues') {
      return String(request.params?.q) === REVIEW_QUERY ? searchPage([prSearchItem()]) : searchPage([]);
    }
    if (request.endpoint.includes('/pulls/42')) return jsonResponse(prDetail({ draft }));
    throw new Error(`unexpected ${request.endpoint}`);
  });
  const drafts: SignalDraft[] = [];
  const deps = {
    ...depsOf(gh, drafts, seen),
    config: { ...CONFIG, repos: [], mentionMode: 'off' as const },
    now: () => now,
  };
  const sha = 'a'.repeat(40);

  await pollOnce(deps);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0]?.sourceEventId, `review:xbzbing/dsh-my-superagent#42:${sha}:draft`);

  // 8 天后转正式：窗口是 7 天，updated_at 还停在 8 天前，但这一格是刚发生的事实。
  draft = false;
  now = NOW + 8 * DAY;
  const second = await pollOnce(deps);
  assert.equal(second.emitted, 1);
  assert.equal(drafts[1]?.sourceEventId, `review:xbzbing/dsh-my-superagent#42:${sha}`);
});

test('includeDrafts=false 时草稿不入队，转正式照常上报', async () => {
  const seen = new MemorySeen();
  let draft = true;
  const gh = new FakeGh((request) => {
    if (request.endpoint === 'search/issues') {
      return String(request.params?.q) === REVIEW_QUERY ? searchPage([prSearchItem()]) : searchPage([]);
    }
    if (request.endpoint.includes('/pulls/42')) return jsonResponse(prDetail({ draft }));
    throw new Error(`unexpected ${request.endpoint}`);
  });
  const drafts: SignalDraft[] = [];
  const deps = {
    ...depsOf(gh, drafts, seen),
    config: { ...CONFIG, repos: [], mentionMode: 'off' as const, includeDrafts: false },
  };
  const sha = 'a'.repeat(40);

  // 草稿在取数阶段就被过滤，不写 seen；转正式时正式键是新的，不需要靠时间窗例外。
  await pollOnce(deps);
  assert.equal(drafts.length, 0);
  assert.equal(seen.size, 0);

  draft = false;
  const second = await pollOnce(deps);
  assert.equal(second.emitted, 1);
  assert.equal(drafts[0]?.sourceEventId, `review:xbzbing/dsh-my-superagent#42:${sha}`);
});
