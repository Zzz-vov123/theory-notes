export const STORAGE_KEY = 'xisi-review-v1';
export const MODES = { all: '全部题目', important: '特别注意', wrong: '错题巩固' };
export const uid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const newState = () => ({ version: 1, bookmarks: {}, mistakes: {}, drafts: {}, attempts: [] });
export const sameAnswer = (a, b) => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

export function questionPool(bank, state, mode, chapter, includeResolved = false) {
  return bank.questions.filter(q => q.chapter_number === Number(chapter) &&
    (mode === 'all' || (mode === 'important' && state.bookmarks[q.id]) ||
     (mode === 'wrong' && state.mistakes[q.id] && (includeResolved || !state.mistakes[q.id].resolvedAt))));
}

export function grade(questions, answers) {
  return questions.map(q => {
    const selected = [...new Set(answers[q.id] ?? [])].sort();
    const expected = [...q.correct_answer].sort();
    return { questionId: q.id, selected, expected, correct: sameAnswer(selected, expected) };
  });
}

export function submitSession(state, bank, session, now = new Date().toISOString()) {
  if (session.submittedAttemptId) throw new Error('这次练习已经提交过了');
  const byId = new Map(bank.questions.map(q => [q.id, q]));
  const questions = session.questionIds.map(id => byId.get(id));
  if (!questions.length || questions.some(q => !q)) throw new Error('练习题目不完整');
  const results = grade(questions, session.answers);
  const attempt = { id: uid(), mode: session.mode, chapter: session.chapter, at: now, results };
  state.attempts.push(attempt);
  session.submittedAttemptId = attempt.id;
  session.updatedAt = now;
  for (const result of results) {
    const prev = state.mistakes[result.questionId];
    if (!result.correct) {
      // 错题自动加标记；已有标记不变。答对从不自动取消特别注意。
      state.bookmarks[result.questionId] ??= now;
      state.mistakes[result.questionId] = {
        wrongCount: (prev?.wrongCount ?? 0) + 1,
        firstWrongAt: prev?.firstWrongAt ?? now, lastWrongAt: now,
        lastPracticedAt: now, resolvedAt: null,
      };
    } else if (prev) {
      prev.lastPracticedAt = now;
      prev.resolvedAt = now;
    }
  }
  return attempt;
}

export function chapterResults(state) {
  const result = new Map();
  for (const attempt of state.attempts) if (attempt.mode === 'all') result.set(attempt.chapter, attempt);
  return result;
}

// 校验浏览器已保存的记录，只读取本题库的已知题号和明确字段。
export function validateState(input, bank) {
  const fail = () => { throw new Error('本地记录格式不正确，或不属于这份题库'); };
  if (!input || input.version !== 1 || !Array.isArray(input.attempts) || input.attempts.length > 100000) fail();
  const validModes = Object.keys(MODES);
  const qById = new Map(bank.questions.map(q => [q.id, q]));
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
  const chapter = v => Number.isInteger(v) && bank.chapters.some(c => c.chapter_number === v);
  const answers = (a, q) => Array.isArray(a) && new Set(a).size === a.length && a.every(v => q.options.some(o => o.label === v));
  if (![input.bookmarks, input.mistakes, input.drafts].every(object)) fail();
  const state = newState();
  for (const [id, value] of Object.entries(input.bookmarks)) {
    if (!qById.has(id) || !date(value)) fail();
    state.bookmarks[id] = value;
  }
  const attemptIds = new Set();
  for (const a of input.attempts) {
    if (!object(a) || typeof a.id !== 'string' || !a.id || attemptIds.has(a.id) || !validModes.includes(a.mode) || !chapter(a.chapter) || !date(a.at) || !Array.isArray(a.results) || !a.results.length) fail();
    attemptIds.add(a.id);
    const ids = new Set();
    const results = a.results.map(r => {
      const q = qById.get(r?.questionId);
      if (!q || q.chapter_number !== a.chapter || ids.has(q.id) || !answers(r.selected, q) || !answers(r.expected, q) || !sameAnswer(r.expected, q.correct_answer) || r.correct !== sameAnswer(r.selected, r.expected)) fail();
      if (q.type === '单选题' && r.selected.length > 1) fail();
      ids.add(q.id);
      return { questionId: q.id, selected: [...r.selected], expected: [...r.expected], correct: r.correct };
    });
    if (a.mode === 'all' && results.length !== bank.questions.filter(q => q.chapter_number === a.chapter).length) fail();
    state.attempts.push({ id: a.id, mode: a.mode, chapter: a.chapter, at: a.at, results });
  }
  // 错题状态从已校验的提交记录重建，保证历史和待巩固列表一致。
  for (const a of state.attempts) for (const r of a.results) {
    const prev = state.mistakes[r.questionId];
    if (!r.correct) state.mistakes[r.questionId] = { wrongCount: (prev?.wrongCount ?? 0) + 1, firstWrongAt: prev?.firstWrongAt ?? a.at, lastWrongAt: a.at, lastPracticedAt: a.at, resolvedAt: null };
    else if (prev) { prev.resolvedAt = a.at; prev.lastPracticedAt = a.at; }
  }
  for (const [key, d] of Object.entries(input.drafts)) {
    if (!object(d) || !validModes.includes(d.mode) || !chapter(d.chapter) || key !== `${d.mode}:${d.chapter}:${d.includeResolved ? 'all' : 'pending'}` || !date(d.updatedAt) || !Array.isArray(d.questionIds) || !object(d.answers) || new Set(d.questionIds).size !== d.questionIds.length) fail();
    if (d.questionIds.some(id => !qById.has(id) || qById.get(id).chapter_number !== d.chapter)) fail();
    const resultAnswers = {};
    for (const [id, a] of Object.entries(d.answers)) {
      if (!d.questionIds.includes(id) || !answers(a, qById.get(id)) || (qById.get(id).type === '单选题' && a.length > 1)) fail();
      resultAnswers[id] = [...a];
    }
    const attempt = state.attempts.find(a => a.id === d.submittedAttemptId);
    if (d.submittedAttemptId && (!attempt || attempt.mode !== d.mode || attempt.chapter !== d.chapter || !sameAnswer(attempt.results.map(r => r.questionId), d.questionIds))) fail();
    state.drafts[key] = { mode: d.mode, chapter: d.chapter, includeResolved: Boolean(d.includeResolved), questionIds: [...d.questionIds], answers: resultAnswers, updatedAt: d.updatedAt, submittedAttemptId: d.submittedAttemptId ?? null };
  }
  return state;
}
