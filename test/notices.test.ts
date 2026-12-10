import assert from 'node:assert/strict';
import { test } from 'node:test';

import { noticeOf } from '../src/notices.ts';
import type { SignalDraft } from '../src/signals.ts';

function draftOf(payload: Record<string, unknown>): SignalDraft {
  return {
    sourceEventId: 'review:o/r#1:abc',
    kind: 'code-review.requested',
    occurredAt: 1_000,
    subject: 'github:o/r/pull/1',
    summary: 'o/r #1 标题',
    payload,
  };
}

test('草稿那一条的本地提示标出来，转正式的标题保持原样', () => {
  const base = { repo: 'o/r', number: 1, title: '标题', url: 'https://github.com/o/r/pull/1' };
  const draft = noticeOf(draftOf({ ...base, draft: true }), 1);
  const ready = noticeOf(draftOf({ ...base, draft: false }), 2);
  assert.equal(draft.title, '[草稿] 标题');
  assert.equal(ready.title, '标题');
  assert.equal(draft.seq, 1);
  assert.equal(draft.repo, 'o/r');
  assert.equal(draft.number, 1);
});

test('没有 payload 标题时退回摘要，草稿标记仍在', () => {
  const item = noticeOf(draftOf({ draft: true }), 3);
  assert.equal(item.title, '[草稿] o/r #1 标题');
});
