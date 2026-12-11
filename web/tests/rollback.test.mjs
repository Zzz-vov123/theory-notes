import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { newState, submitSession, rollbackSubmission, validateState, questionPool } from '../core.mjs';
import { encodeRecords, decodeRecords } from '../migration.mjs';

const bank = JSON.parse(await readFile(new URL('../../题库/全部题目.json', import.meta.url), 'utf8'));
const now = '2026-12-11T12:00:00.000Z', later = '2026-12-11T12:30:00.000Z';
function draft(state, chapter, answers = {}) {
  const key = `all:${chapter}:pending`;
  state.drafts[key] = { mode: 'all', chapter, includeResolved: false, updatedAt: now, questionIds: questionPool(bank, state, 'all', chapter).map(q => q.id), answers, submittedAttemptId: null };
  return state.drafts[key];
}

test('删除最新提交回到评分前：恢复选择、草稿、手动星标并撤销新增错题', () => {
  const state = newState(), q = bank.questions[0]; state.bookmarks[q.id] = now;
  const d = draft(state, 0, { [q.id]: q.correct_answer });
  const before = structuredClone(state);
  const a = submitSession(state, bank, d, later);
  delete state.bookmarks[q.id];
  const result = rollbackSubmission(state, bank, a.id);
  assert.equal(result.exact, true);
  assert.equal(result.removed, 1);
  assert.deepEqual(result.state, before);
});

test('回退较早提交时撤销后续提交，并恢复其他章节的未提交草稿', () => {
  const state = newState(), q = bank.questions.find(q => q.chapter_number === 1);
  draft(state, 1, { [q.id]: ['A'] });
  const firstDraft = draft(state, 0);
  const before = structuredClone(state);
  const first = submitSession(state, bank, firstDraft, now);
  submitSession(state, bank, state.drafts['all:1:pending'], later);
  const result = rollbackSubmission(state, bank, first.id);
  assert.equal(result.removed, 2);
  assert.deepEqual(result.state, before);
});

test('已有提交通过引用恢复，不在回退点重复保存整个历史', () => {
  const state = newState();
  const a = submitSession(state, bank, draft(state, 0), now);
  const b = submitSession(state, bank, draft(state, 1), later);
  assert.equal(b.before.submitted['all:0:pending'], a.id);
  assert.equal(b.before.pending['all:0:pending'], undefined);
  const restored = rollbackSubmission(validateState(JSON.parse(JSON.stringify(state)), bank), bank, b.id).state;
  assert.equal(restored.attempts.length, 1);
  assert.equal(restored.drafts['all:0:pending'].submittedAttemptId, a.id);
  assert.equal(restored.drafts['all:1:pending'].submittedAttemptId, null);
});

test('编码迁移后仍可完整回退新记录，旧记录保留手动星标', async () => {
  const state = newState(); state.bookmarks[bank.questions[0].id] = now;
  submitSession(state, bank, draft(state, 0), now);
  submitSession(state, bank, draft(state, 1), later);
  const restored = await decodeRecords(await encodeRecords(state, bank), bank);
  const result = rollbackSubmission(restored, bank, restored.attempts[1].id);
  assert.equal(result.exact, true);
  assert.equal(result.state.attempts.length, 1);
  assert.equal(result.state.drafts['all:0:pending'].submittedAttemptId, result.state.attempts[0].id);
  const old = structuredClone(restored);
  for (const a of old.attempts) delete a.before;
  const legacy = rollbackSubmission(old, bank, old.attempts[0].id);
  assert.equal(legacy.exact, false);
  assert.deepEqual(legacy.state.bookmarks, old.bookmarks);
  assert.deepEqual(legacy.state.mistakes, {});
});
