(() => {
  'use strict';

  const get = id => document.getElementById(id);
  const content = get('content');
  const bank = globalThis.microprocessorBank;
  if (!Array.isArray(bank) || !bank.length) {
    content.textContent = '题库文件未加载。请将网页及同目录的 JS 和 CSS 文件放在一起。';
    return;
  }

  const types = ['单选题', '填空题', '简答题'];
  const chapters = bank.map((entry, index) => ({
    ...entry,
    index,
    label: entry.chapter.replace(/作业$/, ''),
    number: '一二三四五六七八九十'.indexOf(entry.chapter[1]) + 1,
    questions: entry.questions.map(question => ({ ...question, id: `q-${index}-${question.number}` }))
  }));
  const total = chapters.reduce((sum, chapter) => sum + chapter.questions.length, 0);
  const questionById = new Map(chapters.flatMap(chapter => chapter.questions.map(question => [question.id, question])));
  const storageKey = 'microprocessor-review-v1';
  const marked = new Set();
  const revealed = new Set();
  const responses = new Map();
  const mobile = matchMedia('(max-width: 680px)');
  let chapterIndex = 0;
  let mode = 'all';
  let compact = false;
  let drawerOpen = false;
  let navigationOpen = !mobile.matches;

  function restoreRecords() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (!saved || saved.version !== 1) return;
      for (const id of Array.isArray(saved.marked) ? saved.marked : []) {
        if (questionById.has(id)) marked.add(id);
      }
      for (const id of Array.isArray(saved.revealed) ? saved.revealed : []) {
        if (questionById.has(id)) revealed.add(id);
      }
      for (const [id, value] of Object.entries(saved.responses ?? {})) {
        const question = questionById.get(id);
        if (!question || typeof value !== 'string') continue;
        if (question.options.length && !question.options.some((option, index) =>
          value === (/^([A-Z])[.．、]/.exec(option)?.[1] ?? String.fromCharCode(65 + index))
        )) continue;
        responses.set(id, value);
      }
      if (Number.isInteger(saved.chapter) && saved.chapter >= 0 && saved.chapter < chapters.length) {
        chapterIndex = saved.chapter;
      }
      if (saved.mode === 'marked') mode = saved.mode;
      compact = saved.compact === true;
    } catch {
      get('sidebar-note').textContent = '本机记录暂时无法读取';
    }
  }

  function saveRecords() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        version: 1,
        responses: Object.fromEntries(responses),
        marked: [...marked],
        revealed: [...revealed],
        chapter: chapterIndex,
        mode,
        compact
      }));
      get('sidebar-note').textContent = '记录已自动保存在本机';
    } catch {
      get('sidebar-note').textContent = '保存失败，请检查浏览器存储权限';
    }
  }

  const escape = value => String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const show = question => mode === 'all' || marked.has(question.id);

  function renderSidebar() {
    get('marked-total').textContent = marked.size;
    get('breadcrumb-mode').textContent = mode === 'all' ? '章节练习' : '特别注意';
    document.querySelectorAll('[data-mode]').forEach(button => {
      button.setAttribute('aria-pressed', String(mode === button.dataset.mode));
    });
    chapters.forEach(chapter => {
      const button = get(`chapter-${chapter.index}`);
      const count = chapter.questions.filter(show).length;
      button.querySelector('small').textContent = count;
      button.setAttribute('aria-current', chapter.index === chapterIndex ? 'page' : 'false');
      button.setAttribute('aria-label', `${chapter.label}，${count} 题`);
      button.title = `${chapter.label} · ${count} 题`;
    });
  }

  function syncDrawer() {
    document.body.classList.toggle('compact', compact);
    document.body.classList.toggle('drawer-open', mobile.matches && drawerOpen);
    get('mobile-menu').setAttribute('aria-expanded', String(drawerOpen));
    get('scrim').hidden = !mobile.matches || !drawerOpen;
    get('chapter-sidebar').inert = mobile.matches && !drawerOpen;
    get('main').inert = mobile.matches && drawerOpen;
    const railToggle = get('rail-toggle');
    const label = compact ? '展开目录' : '收起目录';
    railToggle.textContent = compact ? '›' : '‹';
    railToggle.setAttribute('aria-label', label);
    railToggle.setAttribute('aria-expanded', String(!compact));
    railToggle.title = label;
  }

  function questionCard(question) {
    const isMarked = marked.has(question.id);
    const isRevealed = revealed.has(question.id);
    const response = responses.get(question.id) ?? '';
    const choices = question.options.map((option, index) => {
      const match = /^([A-Z])[.．、]\s*([\s\S]*)$/.exec(option);
      const letter = match?.[1] ?? String.fromCharCode(65 + index);
      return `<label class="choice${isRevealed && question.answers.includes(letter) ? ' correct-option' : ''}" data-letter="${escape(letter)}">
        <input type="radio" name="${question.id}" value="${escape(letter)}" data-response${response === letter ? ' checked' : ''}>
        <span class="choice-letter">${escape(letter)}</span>
        <span class="literal">${escape(match?.[2] ?? option)}</span>
        <span class="choice-status"><span class="selected-label">已选</span><span class="correct-label">正确选项</span></span>
      </label>`;
    }).join('');
    return `<article class="question" id="${question.id}" tabindex="-1" aria-labelledby="${question.id}-title">
      <header class="question-header">
        <div><span class="question-number">${String(question.number).padStart(2, '0')}</span><span class="question-type">${escape(question.type)}</span></div>
        <button type="button" class="mark" data-action="mark" aria-pressed="${isMarked}" aria-label="第 ${question.number} 题，特别注意"><span class="star" aria-hidden="true">${isMarked ? '★' : '☆'}</span>特别注意</button>
      </header>
      <h2 class="question-stem literal" id="${question.id}-title">${escape(question.stem)}</h2>
      ${choices ? `<fieldset class="choices">
        <legend class="visually-hidden">第 ${question.number} 题选项</legend>
        ${choices}
      </fieldset>` : `<label class="written-response">
        <span>你的答案</span>
        <textarea data-response rows="${question.type === '填空题' ? 2 : 4}">${'\n'}${escape(response)}</textarea>
      </label>`}
      <button type="button" class="answer-button" data-action="answer" aria-controls="${question.id}-answer" aria-expanded="${isRevealed}">${isRevealed ? '隐藏答案' : '显示答案'}</button>
      <div class="answer" id="${question.id}-answer"${isRevealed ? '' : ' hidden'}>
        <strong>正确答案</strong>
        ${question.answers.map(answer => `<p class="literal">${escape(answer)}</p>`).join('')}
      </div>
    </article>`;
  }

  function questionMap(questions) {
    return `<details class="question-map"${navigationOpen ? ' open' : ''}>
      <summary>题目导航 <span>${questions.length} 题</span></summary>
      <div class="map-body">
        ${types.map(type => {
          const group = questions.filter(question => question.type === type);
          if (!group.length) return '';
          return `<div class="map-group"><h2>${type}</h2><div class="map-grid">${group.map(question =>
            `<button type="button" data-jump="${question.id}"${mapAttributes(question)}>${question.number}</button>`
          ).join('')}</div></div>`;
        }).join('')}
        <div class="legend"><span><i class="response-key"></i>已作答</span><span><i class="answer-key"></i>已显示答案</span><span><i class="mark-key"></i>特别注意</span></div>
      </div>
    </details>`;
  }

  function mapAttributes(question) {
    const states = [
      [hasResponse(question.id), 'answered', '已作答'],
      [revealed.has(question.id), 'revealed', '已显示答案'],
      [marked.has(question.id), 'marked', '特别注意']
    ].filter(([active]) => active);
    const classes = ['map-number', ...states.map(([, classname]) => classname)].join(' ');
    const description = [`跳到第 ${question.number} 题`, ...states.map(([, , label]) => label)].join('，');
    return ` class="${classes}" aria-label="${description}"`;
  }

  function hasResponse(id) {
    return Boolean(responses.get(id)?.trim());
  }

  function renderChapter() {
    const chapter = chapters[chapterIndex];
    const questions = chapter.questions.filter(show);
    const counts = types.map(type => {
      const count = questions.filter(question => question.type === type).length;
      return count ? `<span>${type} ${count} 题</span>` : '';
    }).join('');
    content.innerHTML = `
      <section class="stats" aria-label="本章概况">
        <div class="stat"><span>本章已作答</span><strong><b id="answered-count">0</b><small> / ${chapter.questions.length}</small></strong></div>
        <div class="stat"><span>已展开答案</span><strong id="revealed-count">0</strong></div>
        <div class="stat"><span>特别注意</span><strong id="marked-count">0</strong></div>
      </section>
      <header class="chapter-heading">
        <div class="section-label">${mode === 'all' ? '章节练习' : '特别注意'}</div>
        <h1 tabindex="-1" id="chapter-title">${escape(chapter.chapter)}</h1>
        <div class="type-counts">${counts}</div>
      </header>
      ${questions.length ? `<div class="practice-layout">
        <div class="question-list">${questions.map(questionCard).join('')}</div>
        ${questionMap(questions)}
      </div>` : `<section class="empty" aria-label="还没有特别注意的题目">
        <h2>本章还没有标注</h2>
        <p>点亮题卡上的「特别注意」星标，即可在这里复习。</p>
        <button type="button" class="answer-button" data-mode="all">查看本章题目</button>
      </section>`}
      <nav class="chapter-pager" aria-label="切换相邻章节">
        ${chapterIndex ? `<button type="button" data-chapter="${chapterIndex - 1}">← ${chapters[chapterIndex - 1].label}</button>` : '<span></span>'}
        ${chapterIndex < chapters.length - 1 ? `<button type="button" data-chapter="${chapterIndex + 1}">${chapters[chapterIndex + 1].label} →</button>` : ''}
      </nav>`;
    content.querySelector('.question-map')?.addEventListener('toggle', event => {
      if (event.currentTarget.isConnected) navigationOpen = event.currentTarget.open;
    });
    updateChapterCounts();
  }

  function updateChapterCounts() {
    const questions = chapters[chapterIndex].questions;
    get('answered-count').textContent = questions.filter(question => hasResponse(question.id)).length;
    get('revealed-count').textContent = questions.filter(question => revealed.has(question.id)).length;
    get('marked-count').textContent = questions.filter(question => marked.has(question.id)).length;
  }

  function refreshQuestionStatus(question) {
    const mapButton = content.querySelector(`[data-jump="${question.id}"]`);
    if (mapButton) mapButton.outerHTML = `<button type="button" data-jump="${question.id}"${mapAttributes(question)}>${question.number}</button>`;
    updateChapterCounts();
  }

  function activateChapter(index) {
    chapterIndex = index;
    drawerOpen = false;
    syncDrawer();
    renderSidebar();
    renderChapter();
    saveRecords();
    window.scrollTo(0, 0);
    get('chapter-title').focus({ preventScroll: true });
  }

  function toggleAnswer(card, question, button) {
    const open = !revealed.has(question.id);
    if (open) revealed.add(question.id);
    else revealed.delete(question.id);
    get(`${question.id}-answer`).hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? '隐藏答案' : '显示答案';
    card.querySelectorAll('[data-letter]').forEach(option => {
      option.classList.toggle('correct-option', open && question.answers.includes(option.dataset.letter));
    });
  }

  function toggleMark(question, button) {
    const active = !marked.has(question.id);
    if (active) marked.add(question.id);
    else marked.delete(question.id);
    renderSidebar();
    if (mode === 'marked' && !active) {
      const nextId = (button.closest('.question').nextElementSibling ?? button.closest('.question').previousElementSibling)?.id;
      renderChapter();
      (get(nextId)?.querySelector('.mark') ?? get('chapter-title')).focus({ preventScroll: true });
      return;
    }
    button.setAttribute('aria-pressed', String(active));
    button.querySelector('.star').textContent = active ? '★' : '☆';
  }

  get('bank-summary').textContent = `${chapters.length} 章 · ${total} 题`;
  get('bank-count').textContent = total;
  get('sidebar-note').textContent = '记录已自动保存在本机';
  get('sidebar-note').setAttribute('role', 'status');
  get('chapters').innerHTML = chapters.map(chapter =>
    `<button type="button" class="chapter-button" data-chapter="${chapter.index}" id="chapter-${chapter.index}">
      <span class="chapter-number">${String(chapter.number).padStart(2, '0')}</span>
      <span class="rail-text chapter-name">${escape(chapter.label)}</span><small class="rail-text"></small>
    </button>`
  ).join('');

  get('rail-toggle').addEventListener('click', () => {
    compact = !compact;
    syncDrawer();
    saveRecords();
  });
  get('mobile-menu').addEventListener('click', () => {
    drawerOpen = true;
    syncDrawer();
    get('drawer-close').focus();
  });
  function closeDrawer() {
    drawerOpen = false;
    syncDrawer();
    get('mobile-menu').focus();
  }
  get('drawer-close').addEventListener('click', closeDrawer);
  get('scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drawerOpen) closeDrawer();
  });
  mobile.addEventListener('change', () => {
    drawerOpen = false;
    syncDrawer();
  });

  content.addEventListener('input', event => {
    const input = event.target;
    if (!input.matches('[data-response]')) return;
    const id = input.closest('.question').id;
    const wasAnswered = hasResponse(id);
    if (input.value) responses.set(id, input.value);
    else responses.delete(id);
    if (wasAnswered !== hasResponse(id)) {
      refreshQuestionStatus(chapters[chapterIndex].questions.find(question => question.id === id));
    }
    saveRecords();
  });

  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { chapter, mode: nextMode, jump, action } = button.dataset;
    if (chapter !== undefined) {
      activateChapter(Number(chapter));
    } else if (nextMode) {
      mode = nextMode;
      const firstMarked = chapters.findIndex(item => item.questions.some(question => marked.has(question.id)));
      const hasMarks = chapters[chapterIndex].questions.some(question => marked.has(question.id));
      activateChapter(mode === 'marked' && !hasMarks && firstMarked >= 0 ? firstMarked : chapterIndex);
    } else if (jump) {
      const card = get(jump);
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: 'start' });
    } else if (action) {
      const card = button.closest('.question');
      const question = chapters[chapterIndex].questions.find(item => item.id === card.id);
      if (action === 'answer') toggleAnswer(card, question, button);
      if (action === 'mark') toggleMark(question, button);
      refreshQuestionStatus(question);
      saveRecords();
    }
  });

  restoreRecords();
  syncDrawer();
  renderSidebar();
  renderChapter();
})();
