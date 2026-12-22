const { MODES, WEAK_LIMITS, newState, uid, validateState, chapterResults, sessionKey } = await import('./core.mjs' + new URL(import.meta.url).search);

const modes = Object.keys(MODES);
const LIMIT = 8 * 1024 * 1024;
// 保留原来的模式编号和记录结构。薄弱题模式在章节字段的位置保存 Top 档位。
const packScope = record => record.mode === 'weak' ? record.limit : record.chapter;
const unpackScope = (mode, value) => mode === 'weak' ? { chapter: null, limit: value } : { chapter: value };
const invalid = () => { throw new Error('编码不完整或格式不正确，请重新复制完整编码。'); };
function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function unbase64(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) invalid();
  const raw = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function fingerprint(bank) {
  let hash = 2166136261;
  const text = bank.questions.map(q => `${q.id}:${q.chapter_number}:${q.options.map(o => o.label).join('')}:${q.correct_answer.join('')}`).join('|');
  for (const c of text) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16);
}
function mask(labels) { return labels.reduce((bits, label) => bits | (1 << (label.charCodeAt(0) - 65)), 0); }
function selected(bits, q) {
  if (!Number.isInteger(bits) || bits < 0 || bits > 31 || (bits & ~mask(q.options.map(o => o.label)))) invalid();
  return q.options.map(o => o.label).filter(label => bits & (1 << (label.charCodeAt(0) - 65))).sort();
}
function iso(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8640000000000000) invalid();
  return new Date(value).toISOString();
}
async function streamBytes(stream) {
  const reader = stream.getReader(); const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMIT) { await reader.cancel(); throw new Error('编码包含的记录过多，暂时无法导入。'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export async function encodeRecords(input, bank, { compress = true } = {}) {
  const state = validateState(input, bank);
  const index = new Map(bank.questions.map((q, i) => [q.id, i]));
  const attemptIndex = new Map(state.attempts.map((a, i) => [a.id, i]));
  const packBookmarks = bookmarks => Object.entries(bookmarks).map(([id, at]) => [index.get(id), Date.parse(at)]);
  const packDrafts = drafts => Object.values(drafts).map(d => [modes.indexOf(d.mode), packScope(d), Number(d.includeResolved), Date.parse(d.updatedAt), d.questionIds.map(id => index.get(id)), d.questionIds.map(id => Object.hasOwn(d.answers, id) ? mask(d.answers[id]) : -1), d.submittedAttemptId ? attemptIndex.get(d.submittedAttemptId) : -1]);
  // 题号和选项压成数字；错题状态由提交结果重建，不重复存储题干与答案。
  const packed = {
    k: fingerprint(bank),
    b: packBookmarks(state.bookmarks),
    a: state.attempts.map(a => [modes.indexOf(a.mode), packScope(a), Date.parse(a.at), a.results.map(r => [index.get(r.questionId), mask(r.selected)])]),
    d: packDrafts(state.drafts),
  };
  if (state.attempts.some(a => a.before || a.sessionKey)) packed.u = state.attempts.map(a => a.before ? [a.sessionKey ?? null, packBookmarks(a.before.bookmarks), packDrafts(a.before.pending), Object.entries(a.before.submitted).map(([key, id]) => [key, attemptIndex.get(id)])] : a.sessionKey ? [a.sessionKey, null, null, null] : null);
  const plain = new TextEncoder().encode(JSON.stringify(packed));
  if (plain.length > LIMIT) throw new Error('记录过多，暂时无法生成迁移编码。');
  if (compress && typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined') {
    const zipped = await streamBytes(new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip')));
    if (zipped.length < plain.length) return `TN1G.${base64(zipped)}`;
  }
  return `TN1J.${base64(plain)}`;
}

export async function decodeRecords(value, bank) {
  if (typeof value !== 'string' || value.length > LIMIT * 2) invalid();
  const code = value.replace(/\s/g, '');
  const match = /^TN1([GJ])\.([A-Za-z0-9_-]+)$/.exec(code);
  if (!match) invalid();
  try {
    let bytes = unbase64(match[2]);
    if (match[1] === 'G') {
      if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器版本较旧，请使用较新版本的 Chrome、Safari 或 Edge 导入。');
      bytes = await streamBytes(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')));
    }
    if (bytes.length > LIMIT) invalid();
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (data?.k !== fingerprint(bank)) throw new Error('这段编码不属于当前题库版本，无法导入。');
    const maxDrafts = bank.chapters.length * 4 + WEAK_LIMITS.length;
    if (![data.b, data.a, data.d].every(Array.isArray) || data.a.length > 100000 || data.d.length > maxDrafts) invalid();
    const state = newState();
    const question = i => {
      if (!Number.isInteger(i) || !bank.questions[i]) invalid();
      return bank.questions[i];
    };
    const readBookmarks = rows => {
      if (!Array.isArray(rows)) invalid();
      const bookmarks = {};
      for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 2) invalid();
      const [i, at] = row, q = question(i);
      if (Object.hasOwn(bookmarks, q.id)) invalid();
      bookmarks[q.id] = iso(at);
      }
      return bookmarks;
    };
    state.bookmarks = readBookmarks(data.b);
    for (const row of data.a) {
      if (!Array.isArray(row) || row.length !== 4) invalid();
      const [m, scope, at, records] = row;
      if (!Number.isInteger(m) || !modes[m] || !Array.isArray(records)) invalid();
      const results = records.map(r => {
        if (!Array.isArray(r) || r.length !== 2) invalid();
        const [i, bits] = r, q = question(i), answer = selected(bits, q), expected = [...q.correct_answer].sort();
        return { questionId: q.id, selected: answer, expected, correct: mask(answer) === mask(expected) };
      });
      const mode = modes[m];
      state.attempts.push({ id: uid(), mode, ...unpackScope(mode, scope), at: iso(at), results });
    }
    const readDrafts = rows => {
      if (!Array.isArray(rows) || rows.length > maxDrafts) invalid();
      const drafts = {};
      for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 7) invalid();
      const [m, scope, include, at, indices, bits, submitted] = row;
      if (!Number.isInteger(m) || !modes[m] || ![0, 1].includes(include) || !Array.isArray(indices) || !Array.isArray(bits) || indices.length !== bits.length || !Number.isInteger(submitted) || submitted < -1 || submitted >= state.attempts.length) invalid();
      const questionIds = indices.map(i => question(i).id); const answers = {};
      bits.forEach((value, i) => { if (value !== -1) answers[questionIds[i]] = selected(value, question(indices[i])); });
      const mode = modes[m], draft = { mode, ...unpackScope(mode, scope), includeResolved: Boolean(include), updatedAt: iso(at), questionIds, answers, submittedAttemptId: submitted === -1 ? null : state.attempts[submitted].id };
      const key = sessionKey(draft);
      if (Object.hasOwn(drafts, key)) invalid();
      drafts[key] = draft;
      }
      return drafts;
    };
    state.drafts = readDrafts(data.d);
    if (data.u !== undefined) {
      if (!Array.isArray(data.u) || data.u.length !== state.attempts.length) invalid();
      data.u.forEach((row, i) => {
        if (row === null) return;
        if (!Array.isArray(row) || row.length !== 4 || (row[0] !== null && typeof row[0] !== 'string')) invalid();
        const [key, bookmarks, pending, submitted] = row;
        if (key !== null) state.attempts[i].sessionKey = key;
        if (bookmarks === null && pending === null && submitted === null) return;
        if (!Array.isArray(submitted)) invalid();
        const previous = {};
        for (const item of submitted) {
          if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || !Number.isInteger(item[1]) || item[1] < 0 || item[1] >= i || Object.hasOwn(previous, item[0])) invalid();
          previous[item[0]] = state.attempts[item[1]].id;
        }
        state.attempts[i].before = { bookmarks: readBookmarks(bookmarks), pending: readDrafts(pending), submitted: previous };
      });
    }
    return validateState(state, bank);
  } catch (error) {
    if (/当前浏览器|当前题库|记录过多/.test(error.message)) throw error;
    invalid();
  }
}

export function summarizeRecords(state) {
  return { chapters: chapterResults(state).size, important: Object.keys(state.bookmarks).length, pending: Object.values(state.mistakes).filter(m => !m.resolvedAt).length, attempts: state.attempts.length };
}
