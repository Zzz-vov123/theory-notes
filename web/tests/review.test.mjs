import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WEAK_LIMITS, newState, questionPool, weakQuestionPool, sessionKey, grade, submitSession, chapterResults, questionAccuracy, rollbackSubmission, validateState } from '../core.mjs';
import { encodeRecords, decodeRecords } from '../migration.mjs';

const bank = JSON.parse(await readFile(new URL('../../题库/全部题目.json', import.meta.url), 'utf8'));
const now = '2026-12-11T12:00:00.000Z';
const later = '2026-12-11T12:10:00.000Z';
function session(state, mode, chapter, answers = {}, ids) {
  const d = { mode, chapter, includeResolved: false, answers, questionIds: ids ?? questionPool(bank, state, mode, chapter).map(q => q.id), updatedAt: now, submittedAttemptId: null };
  state.drafts[`${mode}:${chapter}:pending`] = d;
  return d;
}

test('207道题按原章节顺序加载，多选必须完整选对，漏答记为错误', () => {
  const state = newState();
  assert.equal(bank.chapters.length, 18);
  assert.equal(bank.chapters.reduce((n, c) => n + questionPool(bank, state, 'all', c.chapter_number).length, 0), 207);
  const q = bank.questions.find(q => q.type === '多选题');
  assert.equal(grade([q], { [q.id]: q.correct_answer.slice(0, 1) })[0].correct, false);
  assert.equal(grade([q], { [q.id]: [...q.correct_answer].reverse() })[0].correct, true);
  assert.equal(grade([q], {})[0].correct, false);
});

test('错题仅自动收集到错题本，特别注意完全由用户控制', () => {
  const state = newState();
  const [q1, q2, q3] = bank.questions;
  state.bookmarks[q1.id] = now;
  state.bookmarks[q3.id] = now;
  submitSession(state, bank, session(state, 'important', 0, { [q3.id]: q3.correct_answer }, [q1.id, q2.id, q3.id]), later);
  assert.equal(state.bookmarks[q1.id], now);
  assert.equal(state.bookmarks[q2.id], undefined);
  assert.equal(state.bookmarks[q3.id], now);
  assert.equal(state.mistakes[q1.id].wrongCount, 1);
  assert.equal(state.mistakes[q2.id].wrongCount, 1);
});

test('手动取消星标立即保存，当前题单不缩减，重新开始后不再出现', () => {
  const state = newState();
  const q = bank.questions[0]; state.bookmarks[q.id] = now;
  const current = session(state, 'important', 0);
  delete state.bookmarks[q.id];
  assert.deepEqual(current.questionIds, [q.id]);
  assert.equal(questionPool(bank, state, 'important', 0).length, 0);
  const restored = validateState(JSON.parse(JSON.stringify(state)), bank);
  assert.equal(restored.bookmarks[q.id], undefined);
  assert.deepEqual(restored.drafts['important:0:pending'].questionIds, [q.id]);
});

test('错题答对后标记已订正，星标与历史记录仍保留，手动取消不影响错题本', () => {
  const state = newState(); const q = bank.questions[0];
  state.bookmarks[q.id] = now;
  submitSession(state, bank, session(state, 'all', 0), now);
  const wrongCount = questionPool(bank, state, 'wrong', 0).length;
  submitSession(state, bank, session(state, 'wrong', 0, { [q.id]: q.correct_answer }, [q.id]), later);
  assert.equal(questionPool(bank, state, 'wrong', 0).length, wrongCount - 1);
  assert.equal(questionPool(bank, state, 'wrong', 0, true).length, wrongCount);
  assert.equal(state.mistakes[q.id].resolvedAt, later);
  assert.equal(state.bookmarks[q.id], now);
  delete state.bookmarks[q.id];
  const restored = validateState(JSON.parse(JSON.stringify(state)), bank);
  assert.equal(restored.bookmarks[q.id], undefined);
  assert.equal(restored.mistakes[q.id].resolvedAt, later);
  assert.equal(restored.attempts.length, 2);
});

test('整章提交才计入章节进度，不能重复提交，草稿刷新可恢复', () => {
  const state = newState(); const qs = questionPool(bank, state, 'all', 0);
  const answers = Object.fromEntries(qs.map(q => [q.id, q.correct_answer]));
  const d = session(state, 'all', 0, answers);
  assert.equal(chapterResults(state).size, 0);
  assert.deepEqual(validateState(JSON.parse(JSON.stringify(state)), bank).drafts['all:0:pending'].answers, answers);
  submitSession(state, bank, d, now);
  assert.equal(chapterResults(state).size, 1);
  assert.throws(() => submitSession(state, bank, d, now), /已经提交/);
  assert.equal(state.attempts.length, 1);
  assert.equal(validateState(JSON.parse(JSON.stringify(state)), bank).attempts[0].results.filter(r => r.correct).length, 15);
});

test('无法把未知题号或无效选项当成有效本地记录恢复', () => {
  const state = newState(); const q = bank.questions[0];
  session(state, 'all', 0, { [q.id]: ['Z'] });
  assert.throws(() => validateState(state, bank));
  state.drafts = {}; state.bookmarks.unknown = now;
  assert.throws(() => validateState(state, bank));
});

test('单题正确率汇总各模式的已提交作答，导入与回退后按当前历史统计', async () => {
  const state = newState();
  const [question, skipped] = bank.questions;
  const id = question.id;
  const wrong = [question.options.find(o => !question.correct_answer.includes(o.label)).label];
  const initial = session(state, 'all', 0, { [id]: wrong });
  assert.equal(questionAccuracy(state).size, 0);
  submitSession(state, bank, initial, now);
  submitSession(state, bank, session(state, 'important', 0, { [id]: wrong }, [id]), later);
  submitSession(state, bank, session(state, 'wrong', 0, { [id]: question.correct_answer }, [id]), later);
  assert.deepEqual(questionAccuracy(state).get(id), { correct: 1, total: 3 });
  assert.equal(questionAccuracy(state).has(skipped.id), false);

  const imported = await decodeRecords(await encodeRecords(state, bank), bank);
  assert.deepEqual(questionAccuracy(imported), questionAccuracy(state));
  const { state: restored } = rollbackSubmission(imported, bank, imported.attempts.at(-1).id);
  assert.deepEqual(questionAccuracy(restored).get(id), { correct: 0, total: 2 });
});

test('薄弱题排序跨章节，同正确率时错得更多的题优先，未作答排在末尾', () => {
  const state = newState();
  const first = bank.questions[0], second = bank.questions.at(-1), third = bank.questions.at(-2);
  function record(q, correct) {
    const answer = correct ? q.correct_answer : [q.options.find(o => !q.correct_answer.includes(o.label))?.label ?? q.correct_answer[0]];
    submitSession(state, bank, session(state, 'important', q.chapter_number, { [q.id]: answer }, [q.id]), now);
  }
  [true, false].forEach(correct => record(first, correct));
  [true, true, false, false].forEach(correct => record(second, correct));
  record(third, false);
  const full = weakQuestionPool(bank, state, bank.questions.length);
  assert.deepEqual(full.slice(0, 3).map(q => q.id), [third.id, second.id, first.id]);
  assert.equal(full[3].id, bank.questions[1].id);
  for (const n of WEAK_LIMITS) assert.deepEqual(weakQuestionPool(bank, state, n), full.slice(0, n));
});

test('薄弱题提交、迁移和回退保留跨章题序、各档草稿和统计', async () => {
  const state = newState();
  const last = bank.questions.at(-1);
  const oldAttempt = submitSession(state, bank, session(state, 'all', 0), now);
  submitSession(state, bank, session(state, 'important', last.chapter_number, { [last.id]: last.correct_answer }, [last.id]), now);

  function start(limit) {
    const questions = weakQuestionPool(bank, state, limit);
    const draft = { mode: 'weak', chapter: null, limit, includeResolved: false, questionIds: questions.map(q => q.id), answers: Object.fromEntries(questions.map(q => [q.id, q.correct_answer])), updatedAt: now, submittedAttemptId: null };
    state.drafts[sessionKey(draft)] = draft;
    return draft;
  }
  const top50 = start(50), top75 = start(75), originalOrder = [...top50.questionIds];
  const first = submitSession(state, bank, top50, later);
  const second = submitSession(state, bank, top75, later);
  assert.deepEqual(first.results.map(r => r.questionId), originalOrder);
  assert.notDeepEqual(weakQuestionPool(bank, state, 50).map(q => q.id), originalOrder);
  assert.equal(first.before.pending['weak:75'].questionIds.length, 75);
  assert.equal(second.before.submitted['weak:50'], first.id);
  assert.equal(chapterResults(state).get(0), oldAttempt);

  const restored = await decodeRecords(await encodeRecords(state, bank), bank);
  assert.deepEqual(restored.drafts['weak:50'].questionIds, originalOrder);
  assert.deepEqual(questionAccuracy(restored), questionAccuracy(state));
  assert.equal(restored.attempts.at(-1).limit, 75);
  const { state: rolledBack } = rollbackSubmission(restored, bank, restored.attempts.at(-1).id);
  assert.equal(rolledBack.drafts['weak:75'].submittedAttemptId, null);
  assert.deepEqual(rolledBack.drafts['weak:50'].questionIds, originalOrder);
  assert.equal(rolledBack.drafts['weak:50'].submittedAttemptId, restored.attempts.at(-2).id);
  assert.deepEqual(questionAccuracy(rolledBack).get(last.id), { correct: 2, total: 2 });
  const wrongLimit = structuredClone(restored);
  wrongLimit.attempts.at(-1).limit = 100;
  assert.throws(() => validateState(wrongLimit, bank));
});
