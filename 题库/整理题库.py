"""将通过 Computer Use 读取的题库整理为按章、按题型的 JSON 和 Markdown。"""
import collections
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent
CN = {s: i for i, s in enumerate(['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七'])}


def clean(s):
    return s.replace('\xa0', ' ').strip()


def node_lines(block):
    result = []
    for line in block.splitlines():
        m = re.match(r'^(\t*)\d+ (.*)$', line)
        if m:
            result.append((len(m[1]), m[2]))
    return result


def descendants(lines, start):
    depth = lines[start][0]
    result = []
    for d, text in lines[start + 1:]:
        if d <= depth:
            break
        result.append((d, text))
    return result


def leaves(lines):
    return [clean(t.split(' ', 1)[1]) for _, t in lines if t.startswith(('文本 ', 'text '))]


def parse_question(block, unit):
    lines = node_lines(block)
    hi = next(i for i, (_, text) in enumerate(lines) if text.startswith('标题 '))
    heading = re.sub(r'^标题 (?:Value: \d+, )?', '', lines[hi][1])
    heading = re.sub(r', Value: \d+$', '', heading)
    m = re.match(r'(\d+)\.\s*[（(]([^）)]+)[）)]\s*(.*)', heading)
    assert m, heading
    number, kind, fallback_stem = int(m[1]), m[2], m[3]
    stem_parts = leaves(descendants(lines, hi))
    assert stem_parts[0] == f'{number}.', (unit, number, stem_parts)
    assert stem_parts[1] == f'({kind})', (unit, number, stem_parts)
    stem_parts = stem_parts[2:]
    option_start = next((i for i, (_, t) in enumerate(lines) if t == '内容列表'), None)
    option_texts = leaves(descendants(lines, option_start)) if option_start is not None else []
    notes = []
    if not option_texts:
        # 第十一章第12题被网页标为简答题，选项实际嵌在题干中。
        option_texts = [t for t in stem_parts if re.match(r'^[A-Z][.．、]', t)]
        stem_parts = [t for t in stem_parts if not re.match(r'^[A-Z][.．、]', t)]
        if option_texts:
            notes.append('题干内含选择题选项，按多选题整理，答案以网页公布内容为准。')
    options = []
    for text in option_texts:
        om = re.match(r'^([A-Z])[.．、]\s*(.*)$', text, re.S)
        if om:
            options.append({'label': om[1], 'text': om[2]})
        else:
            assert options, (unit, number, text)
            options[-1]['text'] += ('\n' if options[-1]['text'] else '') + text
    direct = next((t for _, t in lines if re.match(r'(?:text|文本) 正确答案[:：]\s*\S', t)), None)
    if direct:
        answer = re.sub(r'^(?:text|文本) 正确答案[:：]\s*', '', direct)
        am = re.match(r'^([A-Z]+)\s*[:：]\s*(.*)$', answer)
        assert am, (unit, number, answer)
        labels, source_answer = list(am[1]), am[2].rstrip(';；').strip()
    else:
        ai = next(i for i, (_, t) in enumerate(lines) if t == '定义列表' and any('正确答案' in v for _, v in descendants(lines, i)))
        answer = '\n'.join(t for t in leaves(descendants(lines, ai)) if not t.startswith('正确答案'))
        labels = list(answer) if re.fullmatch(r'[A-Z]+', answer) else []
        source_answer = answer
    assert labels, (unit, number, source_answer)
    lookup = {o['label']: o['text'] for o in options}
    assert len(lookup) == len(options), (unit, number, options)
    assert all(k in lookup for k in labels), (unit, number, labels, options)
    if kind == '单选题':
        assert len(labels) == 1, (unit, number, labels)
    if kind == '多选题':
        assert len(labels) >= 2, (unit, number, labels)
    explanation = next((re.sub(r'^(?:text|文本) 答案解析[:：]\s*', '', t) for _, t in lines if re.match(r'(?:text|文本) 答案解析[:：]', t)), '')
    stem = '\n'.join(stem_parts) or clean(fallback_stem)
    assert stem and len(options) >= 2 and all(o['text'] for o in options), (unit, number)
    return {'id': f'xs-{unit:02d}-{number:03d}', 'number': number, 'type': kind,
            'stem': stem, 'options': options, 'correct_answer': labels,
            'correct_answer_text': [lookup[k] for k in labels],
            'source_answer_text': source_answer, 'explanation': explanation, 'notes': notes}


def markdown(title, kind, questions):
    out = [f'# {title} · {kind}', '', f'共 {len(questions)} 题。答案以超星学习通作业详情公布内容为准。', '']
    for q in questions:
        out.extend([f'## 第{q["number"]}题', '', q['stem'], ''])
        out.extend(f'- **{o["label"]}.** {o["text"]}' for o in q['options'])
        out.extend(['', f'**正确答案：{"、".join(q["correct_answer"])}**', ''])
        out.extend(f'- {k}：{text}' for k, text in zip(q['correct_answer'], q['correct_answer_text']))
        out.append('')
        if q['explanation']:
            out.extend([f'解析：{q["explanation"]}', ''])
        for note in q['notes']:
            out.extend([f'原网页备注：{note}', ''])
    return '\n'.join(out)


def main():
    records = []
    for path in (ROOT / '_采集记录').glob('*.json'):
        record = json.loads(path.read_text())
        if not isinstance(record, dict):
            continue
        unit = CN[re.match(r'第(.+?)章', record['title'])[1]] if record['title'] != '导论' else 0
        if 'body' in record:
            assert '我的答案' not in record['body']
            blocks = re.split(r'\d+ container 题目详情', record['body'])[1:]
            questions = [parse_question(b, unit) for b in blocks]
            record = {k: v for k, v in record.items() if k != 'body'}
            record['questions'] = questions
        record['chapter_number'] = unit
        assert len(record['questions']) == record['count'], record['title']
        assert [q['number'] for q in record['questions']] == list(range(1, record['count'] + 1))
        normalize = lambda s: re.sub(r'[\s;；。.!！,，:："“”]', '', s)
        for q in record['questions']:
            if q['id'] == 'xs-11-012':
                q['type'] = '多选题'
                q['notes'] = ['题干内含A—D选项，按多选题整理，正确答案为ABCD。']
            source_answer = q['source_answer_text']
            assert normalize(';'.join(q['correct_answer_text'])) == normalize(source_answer) or source_answer == ''.join(q['correct_answer']), q['id']
        assert '我的答案' not in json.dumps(record, ensure_ascii=False)
        records.append((path, record))
    records.sort(key=lambda x: x[1]['chapter_number'])
    assert [r['chapter_number'] for _, r in records] == list(range(18))
    expected = json.loads((ROOT / '_采集记录/目录_第一页.json').read_text()) + json.loads((ROOT / '_采集记录/目录_第二页.json').read_text())
    assert set(expected) == {r['title'] for _, r in records}
    totals = collections.Counter()
    summary = []
    all_questions = []
    for source, r in records:
        folder = ROOT / f'{r["chapter_number"]:02d}_{r["title"]}'
        folder.mkdir(exist_ok=True)
        grouped = collections.defaultdict(list)
        for q in r['questions']:
            grouped[q['type']].append(q)
            all_questions.append({**q, 'chapter_number': r['chapter_number'], 'chapter_title': r['title']})
        counts = {kind: len(qs) for kind, qs in grouped.items()}
        totals.update(counts)
        # 清理此前生成的旧题型文件，避免重复收录同一道题。
        for suffix in ('json', 'md'):
            old_file = folder / f'简答题.{suffix}'
            if old_file.exists() and '简答题' not in grouped:
                old_file.unlink()
        for kind, qs in grouped.items():
            data = {'schema_version': 1, 'chapter_number': r['chapter_number'], 'chapter_title': r['title'], 'type': kind, 'count': len(qs), 'questions': qs}
            (folder / f'{kind}.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
            (folder / f'{kind}.md').write_text(markdown(r['title'], kind, qs))
        metadata = {'chapter_number': r['chapter_number'], 'title': r['title'], 'source': '超星学习通 / 习近平新时代中国特色社会主义思想概论 / 作业详情', 'source_work_id': r['work_id'], 'captured_date': '2026-12-11', 'total_questions': r['count'], 'counts_by_type': counts}
        (folder / '章节信息.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + '\n')
        # 原始 AX 数据包含页面布局和得分；校验后仅保留题目及公布答案。
        source.write_text(json.dumps(r, ensure_ascii=False, indent=2) + '\n')
        summary.append({**metadata, 'directory': folder.name})
    bank = {'schema_version': 1, 'course': '习近平新时代中国特色社会主义思想概论', 'captured_date': '2026-12-11', 'chapter_count': len(records), 'question_count': len(all_questions), 'counts_by_type': dict(totals), 'chapters': summary, 'questions': all_questions}
    (ROOT / '全部题目.json').write_text(json.dumps(bank, ensure_ascii=False, indent=2) + '\n')
    rows = ['# 习思题库', '', f'采集日期：2026-12-11。包含导论和第一至十七章，共18个单元、{len(all_questions)}题。', '', f'单选题{totals["单选题"]}题，多选题{totals["多选题"]}题。', '', '题干、选项、正确答案及已有解析来自已登录的超星学习通作业详情页面，使用 Computer Use 读取。未保留个人作答、作答时间和分数；已跳过“社会实践报告”和“社会实践展示汇总”。', '', '每个章节目录按题型分别提供 Markdown（阅读）和 JSON（后续本地练习平台导入）；全部题目.json 为统一数据入口，题号保持原网页顺序。', '', '| 单元 | 单选 | 多选 | 合计 |', '| --- | ---: | ---: | ---: |']
    for row in summary:
        c = row['counts_by_type']
        rows.append(f'| [{row["title"]}]({row["directory"].replace(" ", "%20")}/) | {c.get("单选题", 0)} | {c.get("多选题", 0)} | {row["total_questions"]} |')
    rows.extend(['', '第十一章第12题含A—D选项，正确答案为ABCD，已归入多选题。原题文字中的疑似错字按网页保留。', '', '完整性核对：两页目录中的18个目标单元均已采集；每单元实际题数与页面题量一致；题号连续；各题均有正确答案且答案字母对应已保存选项。', ''])
    (ROOT / 'README.md').write_text('\n'.join(rows))
    report = {'status': 'passed', 'chapter_count': len(records), 'question_count': len(all_questions), 'counts_by_type': dict(totals), 'checks': ['两页作业目录18个目标单元全部覆盖', '每章题数与页面题量相符', '每章原始题号连续且无缺题', '每题正确答案对应已提取选项', '网页公布答案文字与选项内容一致', '单选和多选答案数量符合题型', '无个人作答记录'], 'source_anomalies': ['第十一章第12题含A—D选项，公布答案ABCD；已按用户确认归入多选题']}
    (ROOT / '校验报告.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
