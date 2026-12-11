import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { newState, submitSession, questionPool } from '../core.mjs';
import { encodeRecords, decodeRecords, summarizeRecords } from '../migration.mjs';

const bank = JSON.parse(await readFile(new URL('../../题库/全部题目.json', import.meta.url), 'utf8'));
const now = '2026-12-11T12:00:00.000Z';
function sample() {
  const state = newState();
  const qs = questionPool(bank, state, 'all', 0);
  const session = { mode: 'all', chapter: 0, includeResolved: false, updatedAt: now, questionIds: qs.map(q => q.id), answers: { [qs[0].id]: qs[0].correct_answer }, submittedAttemptId: null };
  state.drafts['all:0:pending'] = session;
  submitSession(state, bank, session, now);
  delete state.bookmarks[qs[1].id]; // 用户已主动取消的星标不能被迁移时的历史错题重新加回。
  state.bookmarks[qs[0].id] = now;
  state.drafts['important:0:pending'] = { mode: 'important', chapter: 0, includeResolved: false, questionIds: [qs[0].id, qs[1].id], answers: { [qs[0].id]: qs[0].correct_answer, [qs[1].id]: [] }, updatedAt: now, submittedAttemptId: null };
  return state;
}

for (const compress of [true, false]) {
  test(`迁移完整记录并保持手动去星、错题状态及冻结草稿（压缩=${compress}）`, async () => {
    const original = sample(), text = await encodeRecords(original, bank, { compress });
    assert.match(text, /^TN1[GJ]\.[A-Za-z0-9_-]+$/);
    const restored = await decodeRecords(text, bank);
    assert.deepEqual(restored.bookmarks, original.bookmarks);
    assert.deepEqual(restored.mistakes, original.mistakes);
    assert.deepEqual(restored.attempts[0].results, original.attempts[0].results);
    assert.equal(restored.attempts[0].at, now);
    assert.equal(restored.drafts['all:0:pending'].submittedAttemptId, restored.attempts[0].id);
    assert.deepEqual(restored.drafts['important:0:pending'], original.drafts['important:0:pending']);
    assert.deepEqual(summarizeRecords(restored), { chapters: 1, important: 14, pending: 14, attempts: 1 });
  });
}

test('空记录以及带换行的粘贴编码可还原', async () => {
  const code = await encodeRecords(newState(), bank);
  const restored = await decodeRecords('  '+code.replace(/(.{30})/g, '$1\n')+'\n', bank);
  assert.deepEqual(restored, newState());
});

test('无效、截断、其他题库及非法选项编码会被拒绝，不修改当前状态', async () => {
  const original = sample(), copy = structuredClone(original);
  const code = await encodeRecords(original, bank, { compress: false });
  await assert.rejects(decodeRecords('not-a-code', bank));
  await assert.rejects(decodeRecords(code.slice(0, -12), bank));
  const data = JSON.parse(Buffer.from(code.split('.')[1], 'base64url').toString());
  const wrap = value => 'TN1J.' + Buffer.from(JSON.stringify(value)).toString('base64url');
  await assert.rejects(decodeRecords(wrap({ ...data, k: 'other-bank' }), bank), /题库/);
  data.a[0][3][0][1] = 32;
  await assert.rejects(decodeRecords(wrap(data), bank));
  assert.deepEqual(original, copy);
});

test('大量提交经过精简和压缩后仍可恢复', async () => {
  const state = newState(), qs = questionPool(bank, state, 'all', 0);
  for (let i = 0; i < 100; i++) {
    const session = { mode: 'all', chapter: 0, includeResolved: false, updatedAt: now, questionIds: qs.map(q => q.id), answers: Object.fromEntries(qs.map(q => [q.id, q.correct_answer])), submittedAttemptId: null };
    submitSession(state, bank, session, new Date(Date.parse(now) + i * 60000).toISOString());
  }
  const code = await encodeRecords(state, bank);
  const restored = await decodeRecords(code, bank);
  assert.equal(restored.attempts.length, 100);
  assert.ok(code.length < JSON.stringify(state).length / 10);
});

test('整套207题迁移包含第五个选项及原题选项顺序不同的情况', async () => {
  const state = newState();
  for (const c of bank.chapters) {
    const qs = questionPool(bank, state, 'all', c.chapter_number);
    submitSession(state, bank, { mode: 'all', chapter: c.chapter_number, includeResolved: false, updatedAt: now, questionIds: qs.map(q => q.id), answers: Object.fromEntries(qs.map(q => [q.id, q.correct_answer])), submittedAttemptId: null }, now);
  }
  const restored = await decodeRecords(await encodeRecords(state, bank), bank);
  const results = restored.attempts.flatMap(a => a.results);
  assert.equal(results.length, 207);
  assert.ok(results.every(r => r.correct));
  assert.equal(summarizeRecords(restored).chapters, 18);
});
