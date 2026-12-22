export const STORAGE_KEY = 'xisi-review-v1';
export const MODES = { all: '全部题目', important: '特别注意', wrong: '错题巩固', weak: '薄弱题强化' };
export const WEAK_LIMITS = [50, 75, 100];
export const uid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const newState = () => ({ version: 1, bookmarks: {}, mistakes: {}, drafts: {}, attempts: [] });
export const sameAnswer = (a, b) => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);
const clone = value => JSON.parse(JSON.stringify(value));
export function sessionKey(session) {
  if (session.mode === 'weak') return `weak:${session.limit}`;
  return `${session.mode}:${session.chapter}:${session.includeResolved ? 'all' : 'pending'}`;
}

function checkpoint(state, session) {
  const pending = {}, submitted = {};
  for (const [key, draft] of Object.entries(state.drafts)) {
    if (draft.submittedAttemptId) submitted[key] = draft.submittedAttemptId;
    else pending[key] = clone(draft);
  }
  const key = sessionKey(session);
  pending[key] = clone(session); delete submitted[key];
  return { bookmarks: { ...state.bookmarks }, pending, submitted };
}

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
  const attempt = { id: uid(), mode: session.mode, chapter: session.chapter, at: now, results, sessionKey: sessionKey(session), before: checkpoint(state, session) };
  if (session.mode === 'weak') attempt.limit = session.limit;
  state.attempts.push(attempt);
  session.submittedAttemptId = attempt.id;
  session.updatedAt = now;
  for (const result of results) {
    const prev = state.mistakes[result.questionId];
    if (!result.correct) {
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

export function questionAccuracy(state) {
  const byQuestion = new Map();
  for (const attempt of state.attempts) {
    for (const result of attempt.results) {
      if (!result.selected.length) continue;
      let counts = byQuestion.get(result.questionId);
      if (!counts) {
        counts = { correct: 0, total: 0 };
        byQuestion.set(result.questionId, counts);
      }
      counts.total++;
      if (result.correct) counts.correct++;
    }
  }
  return byQuestion;
}

export function weakQuestionPool(bank, state, limit) {
  const accuracy = questionAccuracy(state);
  return [...bank.questions].sort((a, b) => {
    const first = accuracy.get(a.id), second = accuracy.get(b.id);
    if (first && second) {
      const rateOrder = first.correct * second.total - second.correct * first.total;
      const wrongOrder = (second.total - second.correct) - (first.total - first.correct);
      if (rateOrder || wrongOrder) return rateOrder || wrongOrder;
    } else if (first || second) {
      return first ? -1 : 1;
    }
    return a.chapter_number - b.chapter_number || a.number - b.number;
  }).slice(0, limit);
}

function draftFromAttempt(attempt, key, submitted = true) {
  const scope = attempt.mode === 'weak' ? { chapter: null, limit: attempt.limit } : { chapter: attempt.chapter };
  return { mode: attempt.mode, ...scope, includeResolved: key.endsWith(':all'), updatedAt: attempt.at,
    questionIds: attempt.results.map(r => r.questionId), answers: Object.fromEntries(attempt.results.filter(r => r.selected.length).map(r => [r.questionId, [...r.selected]])), submittedAttemptId: submitted ? attempt.id : null };
}

export function rollbackSubmission(input, bank, id) {
  const index = input.attempts.findIndex(a => a.id === id);
  if (index < 0) throw new Error('未找到这条提交记录');
  const target = input.attempts[index], state = newState();
  state.attempts = input.attempts.slice(0, index);
  if (target.before) {
    state.bookmarks = { ...target.before.bookmarks };
    state.drafts = clone(target.before.pending);
    for (const [key, previousId] of Object.entries(target.before.submitted)) {
      const previous = state.attempts.find(a => a.id === previousId);
      if (!previous) throw new Error('提交前回退点不完整');
      state.drafts[key] = draftFromAttempt(previous, key);
    }
  } else {
    // 旧版记录没有星标快照；保留当前手动标记，只重建提交进度。
    state.bookmarks = { ...input.bookmarks };
    for (const a of state.attempts) {
      const key = a.sessionKey ?? sessionKey(a);
      state.drafts[key] = draftFromAttempt(a, key);
    }
    const key = target.sessionKey ?? sessionKey(target);
    state.drafts[key] = draftFromAttempt(target, key, false);
  }
  return { state: validateState(state, bank), exact: Boolean(target.before), removed: input.attempts.length - index };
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
  const readBookmarks = map => {
    if (!object(map)) fail();
    const result = {};
    for (const [id, value] of Object.entries(map)) {
      if (!qById.has(id) || !date(value)) fail();
      result[id] = value;
    }
    return result;
  };
  const validKey = (key, a) => a.mode === 'weak' ? key === sessionKey(a)
    : key === `${a.mode}:${a.chapter}:pending` || key === `${a.mode}:${a.chapter}:all`;
  const validScope = (record, size) => record.mode === 'weak'
    ? record.chapter === null && WEAK_LIMITS.includes(record.limit) && size === Math.min(record.limit, bank.questions.length)
    : chapter(record.chapter);
  const inScope = (q, record) => q && (record.mode === 'weak' || q.chapter_number === record.chapter);
  const attemptLookup = new Map();
  const readDrafts = map => {
    if (!object(map)) fail();
    const result = {};
    for (const [key, d] of Object.entries(map)) {
      if (!object(d) || !validModes.includes(d.mode) || key !== sessionKey(d) || !date(d.updatedAt) || !Array.isArray(d.questionIds) || !object(d.answers) || new Set(d.questionIds).size !== d.questionIds.length) fail();
      if (!validScope(d, d.questionIds.length) || d.questionIds.some(id => !inScope(qById.get(id), d))) fail();
      const resultAnswers = {};
      for (const [id, a] of Object.entries(d.answers)) {
        if (!d.questionIds.includes(id) || !answers(a, qById.get(id)) || (qById.get(id).type === '单选题' && a.length > 1)) fail();
        resultAnswers[id] = [...a];
      }
      const attempt = attemptLookup.get(d.submittedAttemptId);
      if (d.submittedAttemptId && (!attempt || !validKey(key, attempt) || !sameAnswer(attempt.results.map(r => r.questionId), d.questionIds))) fail();
      if (d.mode === 'weak' && attempt && attempt.results.some((r, i) => r.questionId !== d.questionIds[i])) fail();
      result[key] = { mode: d.mode, chapter: d.chapter, includeResolved: Boolean(d.includeResolved), questionIds: [...d.questionIds], answers: resultAnswers, updatedAt: d.updatedAt, submittedAttemptId: d.submittedAttemptId ?? null };
      if (d.mode === 'weak') result[key].limit = d.limit;
    }
    return result;
  };
  state.bookmarks = readBookmarks(input.bookmarks);
  for (const a of input.attempts) {
    if (!object(a) || typeof a.id !== 'string' || !a.id || attemptLookup.has(a.id) || !validModes.includes(a.mode) || !date(a.at) || !Array.isArray(a.results) || !a.results.length || !validScope(a, a.results.length)) fail();
    const ids = new Set();
    const results = a.results.map(r => {
      const q = qById.get(r?.questionId);
      if (!inScope(q, a) || ids.has(q.id) || !answers(r.selected, q) || !answers(r.expected, q) || !sameAnswer(r.expected, q.correct_answer) || r.correct !== sameAnswer(r.selected, r.expected)) fail();
      if (q.type === '单选题' && r.selected.length > 1) fail();
      ids.add(q.id);
      return { questionId: q.id, selected: [...r.selected], expected: [...r.expected], correct: r.correct };
    });
    if (a.mode === 'all' && results.length !== bank.questions.filter(q => q.chapter_number === a.chapter).length) fail();
    const result = { id: a.id, mode: a.mode, chapter: a.chapter, at: a.at, results };
    if (a.mode === 'weak') result.limit = a.limit;
    if (a.sessionKey !== undefined) { if (!validKey(a.sessionKey, a)) fail(); result.sessionKey = a.sessionKey; }
    if (a.before !== undefined) {
      if (!object(a.before) || !object(a.before.submitted)) fail();
      const pending = readDrafts(a.before.pending), submitted = {};
      if (Object.values(pending).some(d => d.submittedAttemptId)) fail();
      for (const [key, id] of Object.entries(a.before.submitted)) {
        const previous = attemptLookup.get(id);
        if (!previous || !validKey(key, previous) || Object.hasOwn(pending, key)) fail();
        submitted[key] = id;
      }
      result.before = { bookmarks: readBookmarks(a.before.bookmarks), pending, submitted };
    }
    state.attempts.push(result); attemptLookup.set(result.id, result);
  }
  // 错题状态从已校验的提交记录重建，保证历史和待巩固列表一致。
  for (const a of state.attempts) for (const r of a.results) {
    const prev = state.mistakes[r.questionId];
    if (!r.correct) state.mistakes[r.questionId] = { wrongCount: (prev?.wrongCount ?? 0) + 1, firstWrongAt: prev?.firstWrongAt ?? a.at, lastWrongAt: a.at, lastPracticedAt: a.at, resolvedAt: null };
    else if (prev) { prev.resolvedAt = a.at; prev.lastPracticedAt = a.at; }
  }
  state.drafts = readDrafts(input.drafts);
  return state;
}
