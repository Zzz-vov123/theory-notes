const releaseQuery = new URL(import.meta.url).search;
const [{ STORAGE_KEY, MODES, WEAK_LIMITS, newState, questionPool, weakQuestionPool, sessionKey, submitSession, chapterResults, questionAccuracy, validateState, rollbackSubmission }, { encodeRecords, decodeRecords, summarizeRecords }] = await Promise.all([import('./core.mjs' + releaseQuery), import('./migration.mjs' + releaseQuery)]);

const app = document.querySelector('#app');
const icons = {
  book: '<path d="M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1z"/><path d="M12 6v14"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
  wrong: '<rect x="4" y="3" width="16" height="18" rx="3"/><path d="m9 9 6 6m0-6-6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7m2-5v6l4 2"/>',
  restart: '<path d="M4 10a8 8 0 1 1 1 8M4 4v6h6"/>',
  leaf: '<path d="M20 4C8 2 2 8 6 15c7 5 15-1 14-11Z"/><path d="M4 21 15 10"/>',
  collapse: '<path d="m14 6-6 6 6 6"/>',
  expand: '<path d="m10 6 6 6-6 6"/>',
  transfer: '<path d="M7 4v16m-4-4 4 4 4-4M17 20V4m-4 4 4-4 4 4"/>',
  accuracy: '<path d="M5 19v-4m5 4v-7m5 7V8m5 11V4"/>',
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name] ?? ''}</svg>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const titleOf = c => c.chapter_number === 0 ? '导论' : c.title.replace(/^第.+?章\s*/, '');
const chapterLabel = n => n === 0 ? '导论' : `第${n}章`;
const modeIcon = { all: 'book', important: 'star', wrong: 'wrong', weak: 'accuracy' };
const scopeLabel = practice => practice.mode === 'weak' ? `Top ${practice.limit}` : chapterLabel(practice.chapter);
const dateLabel = value => new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const accuracyFormat = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const WEAK_VIEW_KEY = 'xisi-weak-practice';
const ui = { mode: 'all', chapter: 0, limit: WEAK_LIMITS[0], view: 'practice', includeResolved: false, historyId: null, resultFilter: 'all', sidebarCollapsed: false };
let bank, state, byId, storageError = '', blockedStorage = false, toastTimer;
let pendingImport = null, exportGeneration = 0;
const migrationDialog = document.querySelector('#migration-dialog');
const mobileQuery = matchMedia('(max-width:720px)');
const sidebarPreferenceKey = () => mobileQuery.matches ? 'xisi-mobile-sidebar-collapsed' : 'xisi-sidebar-collapsed';

function toast(message) {
  const el = document.querySelector('#toast');
  el.textContent = message; el.classList.add('visible');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 3200);
}
function save() {
  if (blockedStorage) return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); storageError = ''; }
  catch { storageError = '本地记录暂未保存。请检查浏览器存储空间，保持本页打开。'; toast(storageError); }
}
async function ask(title, description) {
  const dialog = document.querySelector('#confirm-dialog');
  document.querySelector('#dialog-title').textContent = title;
  document.querySelector('#dialog-description').textContent = description;
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}
function ensureSession(force = false) {
  const k = sessionKey(ui);
  const prev = state.drafts[k];
  const weak = ui.mode === 'weak';
  if (weak && prev && !force) return prev;
  const pool = weak ? weakQuestionPool(bank, state, ui.limit) : questionPool(bank, state, ui.mode, ui.chapter, ui.includeResolved);
  if (force || !prev || (!prev.questionIds.length && pool.length)) {
    const scope = weak ? { chapter: null, limit: ui.limit } : { chapter: ui.chapter };
    state.drafts[k] = { mode: ui.mode, ...scope, includeResolved: ui.includeResolved, questionIds: pool.map(q => q.id), answers: {}, updatedAt: new Date().toISOString(), submittedAttemptId: null };
    save();
  }
  return state.drafts[k];
}
function context() {
  if (ui.view === 'history-detail') {
    const attempt = state.attempts.find(a => a.id === ui.historyId);
    return { session: null, attempt, questions: attempt.results.map(r => byId.get(r.questionId)) };
  }
  const session = ensureSession();
  return { session, attempt: state.attempts.find(a => a.id === session.submittedAttemptId), questions: session.questionIds.map(id => byId.get(id)) };
}
function pendingCount() { return Object.values(state.mistakes).filter(m => !m.resolvedAt).length; }

function sidebar() {
  const progress = chapterResults(state);
  const modeCounts = { all: bank.question_count, important: Object.keys(state.bookmarks).length, wrong: pendingCount(), weak: bank.question_count };
  const chapterMode = ui.mode === 'weak' ? 'all' : ui.mode;
  return `<aside class="sidebar" id="chapter-sidebar">
    <button class="sidebar-toggle" data-action="toggle-sidebar" aria-controls="chapter-sidebar" aria-expanded="${!ui.sidebarCollapsed}" aria-label="${ui.sidebarCollapsed ? '展开' : '收起'}左侧目录" title="${ui.sidebarCollapsed ? '展开目录' : '收起为快捷目录'}">${icon(ui.sidebarCollapsed ? 'expand' : 'collapse')}</button>
    <a class="brand" href="#" data-action="home"><span class="brand-icon">习</span><span><strong>习思复习</strong><small>课程题库 · 207 题</small></span></a>
    <div class="nav-label">我的复习</div>
    <nav class="mode-nav" aria-label="复习入口">${Object.entries(MODES).map(([mode, title]) => `<button class="mode-button ${ui.mode === mode && ui.view === 'practice' ? 'active' : ''}" data-mode="${mode}" aria-label="${title} ${modeCounts[mode]}" title="${title} · ${modeCounts[mode]}题">${icon(modeIcon[mode])}<span>${title}</span><b>${modeCounts[mode]}</b></button>`).join('')}</nav>
    <div class="chapter-list-head"><span>${ui.view.startsWith('history') ? '全部章节' : chapterMode === 'all' ? '章节目录' : chapterMode === 'important' ? '标记所在章节' : '错题所在章节'}</span><span>18 单元</span></div>
    <nav class="chapters" aria-label="章节目录">${bank.chapters.map(c => {
      const count = questionPool(bank, state, chapterMode, c.chapter_number, ui.includeResolved).length;
      const done = progress.has(c.chapter_number);
      const active = ui.view === 'practice' && ui.mode !== 'weak' && ui.chapter === c.chapter_number;
      return `<button class="chapter-button ${active ? 'selected' : ''} ${!count && chapterMode !== 'all' ? 'muted' : ''}" data-chapter="${c.chapter_number}" aria-label="${esc(c.title)}，${count}题${done && chapterMode === 'all' ? '，已完成' : ''}" title="${esc(c.title)} · ${count}题${done && chapterMode === 'all' ? ' · 已完成' : ''}"><span class="chapter-number ${done && chapterMode === 'all' ? 'done' : ''}">${String(c.chapter_number).padStart(2, '0')}</span><span class="chapter-name">${esc(titleOf(c))}</span><small>${count}</small></button>`;
    }).join('')}</nav>
    <button class="history-nav ${ui.view.startsWith('history') ? 'active' : ''}" data-action="history" aria-label="复习记录 ${state.attempts.length}" title="复习记录 · ${state.attempts.length}次">${icon('history')}<span>复习记录</span><span class="history-count">${state.attempts.length}</span></button>
    <button class="transfer-nav" data-action="migration" aria-label="记录迁移" title="记录迁移">${icon('transfer')}<span>记录迁移</span></button>
    <div class="sidebar-foot"><span class="status-dot"></span>仅在本机浏览器保存</div>
  </aside>`;
}
function stats() {
  const done = chapterResults(state).size;
  return `<section class="stats" aria-label="复习概况">
    <div class="stat"><span class="stat-icon green">${icon('book')}</span><div><span class="stat-label">章节已完成</span><strong>${done}<small> / 18</small></strong></div><div class="tiny-progress"><i style="width:${done / 18 * 100}%"></i></div></div>
    <div class="stat"><span class="stat-icon amber">${icon('star')}</span><div><span class="stat-label">特别注意</span><strong>${Object.keys(state.bookmarks).length}<small> 题</small></strong></div><span class="stat-caption">由你决定保留</span></div>
    <div class="stat"><span class="stat-icon coral">${icon('wrong')}</span><div><span class="stat-label">错题待巩固</span><strong>${pendingCount()}<small> 题</small></strong></div><span class="stat-caption">答对后标为已订正</span></div>
  </section>`;
}
function heading() {
  return `<header class="topbar"><div class="breadcrumb">习思复习 <span>/</span> ${ui.view.startsWith('history') ? '复习记录' : MODES[ui.mode]}</div><span class="save-status ${storageError ? 'error' : ''}"><span class="status-dot"></span>${storageError ? '保存遇到问题' : '本地自动保存'}</span></header>${storageError ? `<div class="storage-warning" role="alert">${esc(storageError)}</div>` : ''}`;
}
function accuracyBadge({ correct = 0, total = 0 } = {}) {
  const rate = total ? accuracyFormat.format(correct / total) : '—';
  const label = total ? `历史正确率 ${rate}，答对 ${correct} 次，共作答 ${total} 次` : '暂无已提交的作答，答对 0 次，共作答 0 次';
  return `<span class="question-accuracy" title="${label}">${icon('accuracy')}<span aria-hidden="true"><strong>${rate}</strong><span class="accuracy-count">${correct}/${total}</span></span><span class="sr-only">${label}</span></span>`;
}
function questionCard(q, index, session, attempt, accuracy, weak) {
  const result = attempt?.results.find(r => r.questionId === q.id);
  const selected = result?.selected ?? session?.answers[q.id] ?? [];
  const marked = Boolean(state.bookmarks[q.id]);
  const kind = q.type === '单选题' ? 'radio' : 'checkbox';
  const removed = ui.mode === 'important' && !marked;
  return `<article class="question-card ${result ? (result.correct ? 'is-correct' : 'is-wrong') : ''}" id="question-${q.id}">
    <div class="question-top"><div><span class="question-index">${String(index + 1).padStart(2, '0')}</span><span class="type-tag">${esc(q.type)}</span>${weak ? `<span class="question-source">${chapterLabel(q.chapter_number)} · 第${q.number}题</span>` : index + 1 !== q.number ? `<span class="original-number">原题 ${q.number}</span>` : ''}${result ? `<span class="result-tag ${result.correct ? 'correct' : 'wrong'}">${result.correct ? '回答正确' : selected.length ? '回答错误' : '未作答'}</span>` : ''}${accuracyBadge(accuracy)}</div><button class="bookmark ${marked ? 'marked' : ''}" aria-pressed="${marked}" aria-label="${marked ? '取消' : '添加'}特别注意，第${q.number}题" data-bookmark="${q.id}">${icon('star')}<span>${marked ? '特别注意' : removed ? '已取消标记' : '标记注意'}</span></button></div>
    <h3>${esc(q.stem).replace(/\n/g, '<br>')}</h3>
    <fieldset class="options"><legend class="sr-only">第${q.number}题选项，${esc(q.type)}</legend>${q.options.map(o => {
      const checked = selected.includes(o.label);
      const expected = result?.expected.includes(o.label);
      return `<label class="option ${checked ? 'chosen' : ''} ${result && expected ? 'answer-correct' : result && checked ? 'answer-wrong' : ''}"><input id="option-${q.id}-${o.label}" type="${kind}" name="${q.id}" value="${o.label}" data-question="${q.id}" ${checked ? 'checked' : ''} ${attempt ? 'disabled' : ''}><span class="option-letter ${kind === 'checkbox' ? 'square' : ''}">${esc(o.label)}</span><span class="option-text">${esc(o.text).replace(/\n/g, '<br>')}</span>${result && expected ? `<span class="option-status">${icon('check')}<span>正确项</span></span>` : ''}</label>`;
    }).join('')}</fieldset>
    ${result ? `<div class="answer-note"><div class="answer-line"><span>你的答案 <b class="${result.correct ? '' : 'text-wrong'}">${selected.join('、') || '未作答'}</b></span><span>正确答案 <b class="text-correct">${result.expected.join('、')}</b></span></div>${q.explanation ? `<p><span>解析</span>${esc(q.explanation)}</p>` : ''}</div>` : ''}
  </article>`;
}
function resultSummary(attempt) {
  const correct = attempt.results.filter(r => r.correct).length;
  const wrong = attempt.results.length - correct;
  return `<section class="result-summary" id="result-summary"><div class="result-score">${Math.round(correct / attempt.results.length * 100)}<small>%</small></div><div class="result-summary-text"><h2>本次练习已提交</h2><p>答对 ${correct} 题 · ${wrong ? `答错或漏答 ${wrong} 题` : `共 ${correct} 题，全部正确`} <span>· ${dateLabel(attempt.at)}</span></p></div>${wrong ? '<button class="button secondary compact" data-action="only-wrong">只看本次错题</button>' : icon('check', 'summary-check')}</section>`;
}
function emptyState() {
  const important = ui.mode === 'important';
  return `<div class="empty-state"><span class="empty-icon">${icon(important ? 'star' : 'check')}</span><h2>${important ? '这一章还没有特别注意的题' : '这一章暂时没有待巩固错题'}</h2><p>${important ? '做题中或提交后点击星标，手动加入特别注意。' : '做错的题会自动收集；再答对后，会标为已订正。'}</p><button class="button primary" data-action="go-all">去做本章题目 ${icon('arrow')}</button></div>`;
}
function questionNavigation(questions, session, attempt, weak) {
  const buttons = questions.map((q, index) => {
    const number = index + 1;
    const result = attempt?.results.find(r => r.questionId === q.id);
    const status = result ? result.correct ? 'correct' : 'wrong' : session.answers[q.id]?.length ? 'answered' : '';
    return `<button class="number-button ${status}" data-jump="${q.id}" aria-label="跳到第${number}题${result ? result.correct ? '，正确' : '，错误' : ''}">${number}${state.bookmarks[q.id] ? '<i></i>' : ''}</button>`;
  });
  if (weak) return `<div class="number-grid" role="group" aria-label="按本轮顺序跳题">${buttons.join('')}</div>`;
  return ['单选题', '多选题'].map(type => {
    const group = buttons.filter((_, index) => questions[index].type === type);
    if (!group.length) return '';
    return `<section class="nav-group" aria-label="${type}导航"><h4>${type}</h4><div class="number-grid">${group.join('')}</div></section>`;
  }).join('');
}
function weakLimitPicker() {
  return `<div class="weak-limit-picker" role="group" aria-label="薄弱题数量">${WEAK_LIMITS.map(limit =>
    `<button class="button compact" data-weak-limit="${limit}" aria-pressed="${ui.limit === limit}">Top ${limit}</button>`
  ).join('')}</div>`;
}
function practice() {
  const { session, attempt, questions } = context();
  const accuracy = questionAccuracy(state);
  const record = attempt ?? session;
  const { mode } = record;
  const weak = mode === 'weak';
  const c = bank.chapters.find(c => c.chapter_number === record.chapter);
  const answered = attempt ? questions.length : questions.filter(q => session.answers[q.id]?.length).length;
  const historical = ui.view === 'history-detail';
  const displayed = ui.resultFilter === 'wrong' && attempt ? questions.filter(q => !attempt.results.find(r => r.questionId === q.id).correct) : questions;
  return `<section class="chapter-heading"><div><div class="eyebrow">${historical ? '历史提交' : weak ? '跨章节练习' : MODES[mode]} <span>·</span> ${scopeLabel(record)}</div><h1>${esc(weak ? MODES.weak : titleOf(c))}</h1><p>${weak ? '按正确率从低到高选题，重新练习时更新题单。' : mode === 'all' ? '完成本章后提交，核对答案并保存结果。' : mode === 'important' ? '取消特别注意标记后，重新开始时将移出题单。' : '答对后标为已订正；特别注意标记由你手动取消。'}</p></div></section>
    <div class="practice-toolbar"><div class="toolbar-left"><span class="count-pill">${questions.length} 道题</span><span>${questions.filter(q => q.type === '单选题').length} 单选<span class="dot-sep">·</span>${questions.filter(q => q.type === '多选题').length} 多选</span></div><div class="toolbar-right">${ui.mode === 'wrong' && !historical ? `<label class="resolved-toggle"><input type="checkbox" id="include-resolved" ${ui.includeResolved ? 'checked' : ''}>包含已订正</label>` : ''}${historical ? '<button class="text-button" data-action="history">返回复习记录</button>' : questions.length || attempt ? `<button class="text-button" data-action="restart">${icon('restart')}${attempt || weak ? '重新练习' : '重新开始'}</button>` : ''}</div></div>
    ${weak ? (historical ? '' : weakLimitPicker()) : `<label class="mobile-chapter">选择章节<select id="mobile-chapter">${bank.chapters.map(c => `<option value="${c.chapter_number}" ${c.chapter_number === ui.chapter ? 'selected' : ''}>${c.chapter_number === 0 ? '导论' : `第${c.chapter_number}章 · ${esc(titleOf(c))}`}</option>`).join('')}</select></label>`}
    ${attempt ? resultSummary(attempt) : ''}
    ${ui.resultFilter === 'wrong' && attempt ? '<div class="filter-note">只显示本次错题 <button class="text-button" data-action="show-all">显示全部题目</button></div>' : ''}
    ${!questions.length ? emptyState() : `<div class="practice-layout"><div class="question-list">${displayed.map(q => questionCard(q, questions.indexOf(q), session, attempt, accuracy.get(q.id), weak)).join('')}${!displayed.length ? '<div class="empty-state"><h2>这次没有错题</h2></div>' : ''}</div><aside class="question-map${weak ? ' weak-map' : ''}"><div class="map-heading">题目导航 <span>${questions.length}</span></div>${questionNavigation(questions, session, attempt, weak)}<div class="map-legend"><span><i class="${attempt ? 'correct' : 'answered'}"></i>${attempt ? '正确' : '已作答'}</span><span><i class="${attempt ? 'wrong' : 'marked'}"></i>${attempt ? '错误 / 未答' : '特别注意'}</span></div><div class="map-tip"><p>${attempt ? '错题已自动收集。<br>星标只由你手动取消。' : '提交后显示答案。<br>星标可随时添加或取消。'}</p></div></aside></div>`}
    ${questions.length ? `<footer class="submit-bar"><div>${attempt ? `${icon('check')}<span>本次结果已保存${historical ? '' : '，可以回看每一道题'}</span>` : `<span class="submit-count"><b>${answered}</b> / ${questions.length}</span><span>已作答<span class="draft-caption"> · 选择已自动保存</span></span>`}</div>${attempt ? historical ? '<button class="button primary" data-action="history">返回记录</button>' : `<button class="button primary" data-action="restart">重新练习 ${icon('restart')}</button>` : `<button class="button primary" data-action="submit">${mode === 'all' ? '提交本章' : '提交本次练习'} ${icon('arrow')}</button>`}</footer>` : ''}`;
}
function history() {
  return `<section class="chapter-heading"><div><div class="eyebrow">练习结果</div><h1>复习记录</h1><p>每次提交单独保存。重新练习不会覆盖过去的结果。</p></div></section>
    <div class="history-section-title"><h2>最近提交</h2><span>${state.attempts.length} 次练习</span></div>
    ${state.attempts.length ? `<div class="attempt-list">${[...state.attempts].reverse().map(a => {
      const correct = a.results.filter(r => r.correct).length;
      const title = a.mode === 'weak' ? '跨章节练习' : titleOf(bank.chapters.find(c => c.chapter_number === a.chapter));
      return `<div class="attempt-row"><button class="attempt-card" data-history-id="${esc(a.id)}"><span class="attempt-icon ${a.mode}">${icon(modeIcon[a.mode])}</span><span class="attempt-info"><small>${MODES[a.mode]} · ${scopeLabel(a)}</small><strong>${esc(title)}</strong><span>${dateLabel(a.at)} · ${a.results.length} 题</span></span><span class="attempt-score"><strong>${correct}<small> / ${a.results.length}</small></strong><span>答对题数</span></span>${icon('arrow')}</button><button class="attempt-delete" data-delete-attempt="${esc(a.id)}" aria-label="删除并回退${esc(scopeLabel(a))}${dateLabel(a.at)}的提交">删除并回退</button></div>`;
    }).join('')}</div>` : '<div class="empty-state"><span class="empty-icon">'+icon('history')+'</span><h2>从第一章练习开始留下记录</h2><p>完成一章并提交后，这里会保存你的答题结果。</p><button class="button primary" data-action="go-all">开始复习 '+icon('arrow')+'</button></div>'}`;
}

function render(restoreFocus = false) {
  const active = restoreFocus ? document.activeElement?.id : null;
  const chapterScroll = document.querySelector('.chapters')?.scrollTop ?? 0;
  const questionScroll = restoreFocus ? document.querySelector('.weak-map .number-grid')?.scrollTop : null;
  try {
    if (ui.mode === 'weak' && ui.view === 'practice') sessionStorage.setItem(WEAK_VIEW_KEY, String(ui.limit));
    else sessionStorage.removeItem(WEAK_VIEW_KEY);
  } catch { /* 题单仍保存于答题记录 */ }
  document.body.classList.toggle('sidebar-collapsed', ui.sidebarCollapsed);
  app.innerHTML = `${sidebar()}<button class="sidebar-backdrop" data-action="close-sidebar" aria-label="收起目录" tabindex="${mobileQuery.matches && !ui.sidebarCollapsed ? '0' : '-1'}" aria-hidden="${!mobileQuery.matches || ui.sidebarCollapsed}"></button><main class="main">${heading()}<div class="content">${stats()}${ui.view === 'history' ? history() : practice()}<div class="page-foot">习近平新时代中国特色社会主义思想概论 <span>·</span> 18 个单元 / 207 题</div></div></main>`;
  document.querySelector('.main').inert = mobileQuery.matches && !ui.sidebarCollapsed;
  document.querySelector('.chapters').scrollTop = chapterScroll;
  const weakGrid = document.querySelector('.weak-map .number-grid');
  if (weakGrid && questionScroll != null) weakGrid.scrollTop = questionScroll;
  if (active) document.getElementById(active)?.focus({ preventScroll: true });
}
function setSidebarCollapsed(collapsed) {
  const chapterList = document.querySelector('.chapters'), previousScrollTop = chapterList.scrollTop;
  ui.sidebarCollapsed = collapsed;
  try { localStorage.setItem(sidebarPreferenceKey(), String(collapsed)); } catch { /* 不影响答题保存 */ }
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const button = document.querySelector('.sidebar-toggle');
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', `${collapsed ? '展开' : '收起'}左侧目录`);
  button.title = collapsed ? '展开目录' : '收起为快捷目录';
  button.innerHTML = icon(collapsed ? 'expand' : 'collapse');
  const backdrop = document.querySelector('.sidebar-backdrop');
  backdrop.setAttribute('aria-hidden', String(!mobileQuery.matches || collapsed));
  backdrop.tabIndex = mobileQuery.matches && !collapsed ? 0 : -1;
  document.querySelector('.main').inert = mobileQuery.matches && !collapsed;
  chapterList.scrollTop = previousScrollTop;
  button.focus({ preventScroll: true });
}
mobileQuery.addEventListener('change', () => {
  if (!bank) return;
  try { const saved = localStorage.getItem(sidebarPreferenceKey()); ui.sidebarCollapsed = saved === null ? mobileQuery.matches : saved === 'true'; } catch { ui.sidebarCollapsed = mobileQuery.matches; }
  render();
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && mobileQuery.matches && !ui.sidebarCollapsed && !document.querySelector('dialog[open]')) setSidebarCollapsed(true); });
function switchChapter(chapter) {
  if (ui.mode === 'weak') ui.mode = 'all';
  ui.chapter = Number(chapter); ui.view = 'practice'; ui.resultFilter = 'all'; render(); window.scrollTo(0, 0);
}
function switchMode(mode) {
  ui.mode = mode; ui.view = 'practice'; ui.resultFilter = 'all'; ui.includeResolved = false;
  // 专项练习已经提交后再次进入，按最新标签生成题单；未提交草稿可继续。
  if ((mode === 'important' || mode === 'wrong') && state.drafts[sessionKey(ui)]?.submittedAttemptId) ensureSession(true);
  render(); window.scrollTo(0, 0);
}

app.addEventListener('change', event => {
  if (event.target.id === 'mobile-chapter') return switchChapter(event.target.value);
  if (event.target.id === 'include-resolved') {
    ui.includeResolved = event.target.checked; ui.resultFilter = 'all'; render(); return;
  }
  const id = event.target.dataset.question;
  if (!id || ui.view !== 'practice') return;
  const session = ensureSession();
  if (session.submittedAttemptId) return;
  const q = byId.get(id);
  session.answers[id] = q.type === '单选题' ? [event.target.value] : [...app.querySelectorAll(`input[name="${id}"]:checked`)].map(el => el.value).sort();
  session.updatedAt = new Date().toISOString(); save(); render(true);
});

app.addEventListener('click', async event => {
  const target = event.target.closest('button, a');
  if (!target) return;
  if (target.matches('a')) event.preventDefault();
  if (target.dataset.mode) return switchMode(target.dataset.mode);
  if (target.dataset.chapter !== undefined) return switchChapter(target.dataset.chapter);
  if (target.dataset.weakLimit !== undefined) {
    const limit = Number(target.dataset.weakLimit);
    if (ui.mode === 'weak' && ui.view === 'practice' && WEAK_LIMITS.includes(limit) && limit !== ui.limit) {
      ui.limit = limit; ui.resultFilter = 'all';
      render();
      document.querySelector(`[data-weak-limit="${limit}"]`)?.focus({ preventScroll: true });
    }
    return;
  }
  if (target.dataset.bookmark) {
    const id = target.dataset.bookmark;
    if (state.bookmarks[id]) { delete state.bookmarks[id]; toast('已取消特别注意。当前练习中的题目仍会保留。'); }
    else { state.bookmarks[id] = new Date().toISOString(); toast('已加入特别注意'); }
    save(); render(); document.querySelector(`[data-bookmark="${id}"]`)?.focus({ preventScroll: true }); return;
  }
  if (target.dataset.jump) {
    const id = target.dataset.jump;
    if (!document.getElementById(`question-${id}`)) { ui.resultFilter = 'all'; render(); }
    document.getElementById(`question-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return;
  }
  if (target.dataset.deleteAttempt) {
    const index = state.attempts.findIndex(a => a.id === target.dataset.deleteAttempt);
    if (index < 0) return;
    const attempt = state.attempts[index], count = state.attempts.length - index;
    const detail = `将删除这次 ${scopeLabel(attempt)} 提交${count > 1 ? `及之后的${count - 1}次提交` : ''}，恢复提交前的答题进度和错题状态。${attempt.before ? '星标和未提交草稿也恢复到当时。' : '这条旧记录没有完整回退点，当前手动星标会保留。'}删除后无法自动恢复。`;
    if (!await ask('删除记录并回退？', detail)) return;
    const previous = state, result = rollbackSubmission(state, bank, attempt.id);
    state = result.state; save();
    if (storageError || blockedStorage) { state = previous; toast('回退未能保存，原记录仍保留'); return; }
    ui.mode = attempt.mode; ui.view = 'practice'; ui.resultFilter = 'all'; ui.historyId = null; ui.includeResolved = attempt.sessionKey?.endsWith(':all') ?? false;
    if (attempt.mode === 'weak') ui.limit = attempt.limit;
    else ui.chapter = attempt.chapter;
    render(); window.scrollTo(0, 0); toast(`已删除${result.removed}次提交，并回到提交前`); return;
  }
  if (target.dataset.historyId) {
    ui.historyId = target.dataset.historyId; ui.view = 'history-detail'; ui.resultFilter = 'all'; render(); window.scrollTo(0, 0); return;
  }
  switch (target.dataset.action) {
    case 'migration': openMigration(); break;
    case 'toggle-sidebar':
      setSidebarCollapsed(!ui.sidebarCollapsed); break;
    case 'close-sidebar': setSidebarCollapsed(true); break;
    case 'home': ui.chapter = 0; switchMode('all'); break;
    case 'go-all': switchMode('all'); break;
    case 'history': ui.view = 'history'; render(); window.scrollTo(0, 0); break;
    case 'only-wrong': ui.resultFilter = 'wrong'; render(); document.querySelector('.question-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
    case 'show-all': ui.resultFilter = 'all'; render(); break;
    case 'restart': {
      const session = ensureSession();
      const hasDraft = !session.submittedAttemptId && Object.values(session.answers).some(a => a.length);
      if (hasDraft && !await ask('重新开始这次练习？', '这次尚未提交的选择会清空。已提交结果、错题和特别注意标记都会保留。')) return;
      ensureSession(true); ui.resultFilter = 'all'; render(); window.scrollTo(0, 0); toast('已按最新题目列表开始练习'); break;
    }
    case 'submit': {
      const { session, questions } = context();
      if (session.submittedAttemptId || !questions.length) return;
      const unanswered = questions.filter(q => !session.answers[q.id]?.length).length;
      if (unanswered && !await ask(`还有 ${unanswered} 题没有作答`, '确认提交后，未作答题目会计为错题。你也可以返回继续做题。')) return;
      const attempt = submitSession(state, bank, session);
      save(); ui.resultFilter = 'all'; render(); document.querySelector('#result-summary')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast(`提交成功，答对 ${attempt.results.filter(r => r.correct).length} / ${questions.length} 题`); break;
    }
  }
});

function migrationError(message = '') {
  const el = document.querySelector('#migration-error');
  el.textContent = message; el.hidden = !message;
}
async function migrationTab(tab) {
  migrationError();
  for (const name of ['export', 'import']) {
    document.querySelector(`#${name}-panel`).hidden = tab !== name;
    const button = document.querySelector(`#${name}-tab`);
    button.setAttribute('aria-selected', String(tab === name));
    button.tabIndex = tab === name ? 0 : -1;
  }
  if (tab !== 'export') return;
  const generation = ++exportGeneration;
  const text = document.querySelector('#export-code'), copy = migrationDialog.querySelector('[data-migrate="copy"]');
  text.value = ''; copy.disabled = true; document.querySelector('#export-info').textContent = '';
  try {
    const code = await encodeRecords(state, bank);
    if (generation !== exportGeneration || !migrationDialog.open) return;
    text.value = code; copy.disabled = false;
    const counts = summarizeRecords(state);
    document.querySelector('#export-info').textContent = `${counts.important} 道特别注意 · ${counts.pending} 道待巩固错题 · ${counts.attempts} 次提交 · ${code.length.toLocaleString()} 字符`;
  } catch (error) { if (generation === exportGeneration) migrationError(error.message); }
}
function openMigration() {
  pendingImport = null;
  document.querySelector('#import-code').value = '';
  document.querySelector('#import-summary').hidden = true;
  migrationDialog.querySelector('[data-migrate="restore"]').hidden = true;
  migrationDialog.showModal(); migrationTab('export');
}
migrationDialog.addEventListener('close', () => { pendingImport = null; exportGeneration++; });
document.querySelector('#import-code').addEventListener('input', () => {
  pendingImport = null; document.querySelector('#import-summary').hidden = true;
  migrationDialog.querySelector('[data-migrate="restore"]').hidden = true; migrationError();
});
migrationDialog.querySelector('[role="tablist"]').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const tab = event.key === 'Home' ? 'export' : event.key === 'End' ? 'import' : event.target.id === 'export-tab' ? 'import' : 'export';
  migrationTab(tab); document.querySelector(`#${tab}-tab`).focus();
});
migrationDialog.addEventListener('click', async event => {
  const button = event.target.closest('button[data-migrate]');
  if (!button) return;
  const action = button.dataset.migrate;
  if (action === 'close') return migrationDialog.close();
  if (action === 'export' || action === 'import') return migrationTab(action);
  migrationError();
  if (action === 'copy') {
    const text = document.querySelector('#export-code');
    try { await navigator.clipboard.writeText(text.value); toast('编码已复制，可在另一台设备粘贴导入'); }
    catch { text.focus(); text.select(); migrationError('已选中编码，请使用复制快捷键或长按复制。'); }
  } else if (action === 'inspect') {
    button.disabled = true; pendingImport = null;
    document.querySelector('#import-summary').hidden = true;
    migrationDialog.querySelector('[data-migrate="restore"]').hidden = true;
    const original = document.querySelector('#import-code').value;
    try {
      const restored = await decodeRecords(original, bank);
      if (document.querySelector('#import-code').value !== original || !migrationDialog.open) return;
      pendingImport = restored;
      const counts = summarizeRecords(restored), summary = document.querySelector('#import-summary');
      summary.textContent = `编码有效：完成 ${counts.chapters} 章，特别注意 ${counts.important} 题，待巩固错题 ${counts.pending} 题，提交记录 ${counts.attempts} 次。确认后将替换本机当前记录。`;
      summary.hidden = false; migrationDialog.querySelector('[data-migrate="restore"]').hidden = false;
    } catch (error) { migrationError(error.message); }
    finally { button.disabled = false; }
  } else if (action === 'restore' && pendingImport) {
    const previous = state, wasBlocked = blockedStorage;
    state = pendingImport; blockedStorage = false; save();
    if (storageError) {
      state = previous; blockedStorage = wasBlocked;
      migrationError('本机存储暂时不可用，未替换原有记录。请检查浏览器设置或存储空间后重试。'); return;
    }
    ui.mode = 'all'; ui.chapter = 0; ui.view = 'practice'; ui.resultFilter = 'all'; ui.includeResolved = false;
    migrationDialog.close(); render(); window.scrollTo(0, 0); toast('记录已导入并保存在当前浏览器');
  }
});

async function init() {
  try {
    // 相对地址同时适用于本地和 GitHub Pages 的仓库子路径。
    const response = await fetch(new URL('../题库/全部题目.json', import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error('题库文件未找到');
    bank = await response.json(); byId = new Map(bank.questions.map(q => [q.id, q]));
    if (byId.size !== 207 || bank.chapters.length !== 18) throw new Error('题库数量不正确');
    state = newState();
    try { const saved = localStorage.getItem(sidebarPreferenceKey()); ui.sidebarCollapsed = saved === null ? mobileQuery.matches : saved === 'true'; } catch { ui.sidebarCollapsed = mobileQuery.matches; }
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) state = validateState(JSON.parse(raw), bank);
    } catch {
      blockedStorage = true; storageError = '无法读取已有本地记录，当前仅临时使用。原有记录已保留，请勿清除浏览器数据。';
    }
    try {
      const limit = Number(sessionStorage.getItem(WEAK_VIEW_KEY));
      if (WEAK_LIMITS.includes(limit) && state.drafts[sessionKey({ mode: 'weak', limit })]) {
        ui.mode = 'weak'; ui.limit = limit;
      }
    } catch { /* 仍可通过侧栏继续薄弱题练习 */ }
    render();
    window.addEventListener('storage', event => {
      if (event.key !== STORAGE_KEY) return;
      try {
        state = event.newValue ? validateState(JSON.parse(event.newValue), bank) : newState();
        if (ui.view === 'history-detail' && !state.attempts.some(a => a.id === ui.historyId)) ui.view = 'history';
        render(); toast('已同步另一个标签页的复习记录');
      } catch { toast('另一个标签页的记录无法同步，请先保持本页打开'); }
    });
  } catch (error) {
    const isLocal = location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname);
    app.innerHTML = `<div class="load-error"><span class="brand-icon">习</span><h1>暂时没有打开题库</h1><p>${location.protocol === 'file:' ? '请运行“启动网页.py”，再通过本地地址打开页面。' : isLocal ? esc(error.message) : '请检查网络连接，然后重新加载。'}</p>${isLocal ? '<p>本地地址：<a href="http://127.0.0.1:8765/">http://127.0.0.1:8765/</a></p>' : ''}<button class="button primary" onclick="location.reload()">重新加载</button></div>`;
  }
}
init();
