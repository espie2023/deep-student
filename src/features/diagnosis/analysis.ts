export type Page = {
  name: string;
  role: string;
  image: string;
  ocr?: { text: string; engine: string; figures?: unknown[] };
};
export type Row = {
  id: string;
  card: string;
  pages: number[];
  type: string;
  answer: string;
  key: string;
  mark: string;
  source: string;
  max: number | null;
  score: number | null;
  topic: string;
  ability: string;
  cause: string;
  why: string;
  issue: string;
  method: string;
};
type Plan = { task: string; problem: string; goal: string; gain: string };
export type Analysis = {
  reported: number | null;
  confirmed: number | null;
  full: number | null;
  issues: string[];
  headline: string;
  summary: string;
  rows: Row[];
  plans: Plan[];
};
export type Version = {
  a: Analysis;
  model: string;
  visual: boolean;
  template: string;
  target: string;
  teacher: string;
  png: boolean;
  html: boolean;
  date: string;
  log: string;
  failed?: string[];
  title: string;
};
export type Draft = {
  title: string;
  subjectId: string;
  subject: string;
  student: string;
  exam: string;
  grade: string;
  target: string;
  template: string;
  pages: Page[];
  history: Version[];
  status?: string;
  png: boolean;
  html: boolean;
};
export const guides: Record<string, string> = {
  语文: '积累运用、古诗文、现代文、综合表达、作文。默写区分识别疑点，阅读按要点接受等价表达。作文按立意、选材、结构、语言及书写评析，只有总分时不虚构分项分。',
  数学: '代数、几何、函数、统计概率。核查等价解、定义域、步骤、证明和作图痕迹。',
  英语: '听力、词汇、语法、阅读、写作。按上下文接受合理表达，缺听力材料时不得猜测。',
  物理: '概念、实验、受力分析、建模与单位换算。核对电路图、读数和有效数字。',
  化学: '实验探究、反应原理、方程配平和计算，检查条件与物质状态。',
  历史: '时序、史实辨析、材料提取、史论结合与论证。',
  地理: '区域定位、图表判读、空间关系和综合解释。',
  自定义: '按本卷实际考查内容归类。',
};
const str = (x: unknown) => (typeof x === 'string' || typeof x === 'number' ? String(x) : '');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
const list = (x: unknown) => (Array.isArray(x) ? x : []);
// Group deductions can establish individual marks only when the original
// wrong-item marks independently account for the entire deduction.
function applyGroupMarks(rows: Row[], groups: unknown, visual: boolean) {
  const seen = new Set<string>();
  const warnings: string[] = [];
  for (const g of list(groups)) {
    const ids = list(g?.ids).map(str);
    if (!ids.length) continue;
    const wrong = list(g.wrong).map(str);
    const members = rows.filter(r => ids.includes(r.id));
    const valid = visual && g.clear === true && members.length === ids.length &&
      Array.isArray(g.wrong) && new Set(wrong).size === wrong.length &&
      wrong.every(id => ids.includes(id)) && members.every(r => !seen.has(r.id) && r.max &&
        r.pages.includes(g.page) && (!r.issue || r.issue === ' 分数缺失或超出范围') && (r.answer !== '未作答' || wrong.includes(r.id)) &&
        (r.source !== '教师修订' || r.score === (wrong.includes(r.id) ? 0 : r.max))) &&
      round(members.reduce((s,r) => s + (wrong.includes(r.id) ? r.max! : 0), 0)) === num(g.deduction);
    if (!valid) warnings.push('请核对第 ' + ids.join('、') + ' 题的原卷标记与整组扣分');
    for (const r of members) {
      seen.add(r.id);
      if (r.source === '教师修订') continue;
      if (!valid) {
        r.score = null;
        r.issue += ' 分组原判待核对';
        r.source = '原判待核对';
        continue;
      }
      const lost = wrong.includes(r.id);
      const score = lost ? 0 : r.max;
      if (score !== r.score) {
        r.cause = lost ? '待归类' : '';
        r.method = '';
        r.key = '';
        warnings.push('第 ' + r.id + ' 题已按分组原判更正，请复核诊断建议');
      }
      r.issue = '';
      r.score = score;
      r.source = '原判（分组核对）';
      r.mark = lost ? '识别到划错标记' : '未见单题划错标记';
      r.why = '第 ' + g.page + ' 页，整组扣 ' + g.deduction + ' 分，标错题号 ' + (wrong.join('、') || '无');
    }
  }
  return warnings;
}
export function cardNumber(value: string) {
  return /^\d{6,}$/.test(value.trim()) ? '' : value;
}
export function visibleMark(value: string) {
  return /^(对|错|正确|错误)$/.test(value.trim()) ? '未提供具体卷面标记' : value;
}
export function validate(x: any, n: number, visual = true): Analysis {
  if (x?.mixed === true) throw Error('材料中疑似有不同学生，请先核对并移除混入的页面');
  if (!Array.isArray(x?.rows) || !x.rows.length)
    throw Error('未得到可核查的题目，请补充原卷、作答或重新分析');
  const ids = new Set<string>();
  const rows: Row[] = x.rows.map((r: any) => {
    const id = str(r.id).trim();
    if (!id || ids.has(id)) throw Error('题号缺失或重复，请补充说明各题归属后重试：' + id);
    ids.add(id);
    const max = num(r.max),
      pages = list(r.pages).filter((i) => Number.isInteger(i) && i > 0 && i <= n);
    let score = num(r.score),
      issue = str(r.issue);
    let source = str(r.source).trim();
    const blank = r.answerState === '空白';
    if (source !== '教师修订') {
      if (r.answerState === '不清') issue += ' 作答无法辨认';
      if (blank && (score || !visual || (str(r.answer).trim() && !/^(未作答|空白|未答)$/.test(str(r.answer).trim()))))
        issue += ' 请核对空白作答及原判';
      if (source.includes('标准答案')) {
        if (!pages.includes(r.keyPage) || !str(r.key).trim()) {
          source = '判分依据待核对';
          issue += ' 未定位到材料中的标准答案';
        } else source = '标准答案（第 ' + r.keyPage + ' 页）';
      }
      if (issue.trim()) score = null;
    }
    if (!max || score === null || score > max) {
      score = null;
      issue += ' 分数缺失或超出范围';
    }
    if (!pages.length) issue += ' 缺少页码';
    return {
      id,
      card: cardNumber(str(r.card)),
      type: str(r.type),
      pages,
      score,
      max,
      issue,
      answer: blank ? '未作答' : r.answerState === '不清' ? '无法辨认' : str(r.answer),
      key: str(r.key),
      mark: visibleMark(str(r.mark)),
      source,
      topic: str(r.topic),
      ability: str(r.ability),
      cause: str(r.cause),
      why: str(r.why),
      method: str(r.method),
    };
  });
  const groupWarnings = applyGroupMarks(rows, x.markGroups, visual);
  const uncovered = Array.from({ length: n }, (_, i) => i + 1).filter(
    (i) => !rows.some((r) => r.pages.includes(i)),
  );
  return {
    full: num(x.full),
    reported: num(x.reported),
    confirmed: num(x.confirmed),
    issues: [
      ...groupWarnings,
      ...list(x.issues).map(str).filter(Boolean),
      ...(uncovered.length ? ['未关联到题目的页面：' + uncovered.join('、') + '，请核对是否漏题'] : []),
    ],
    rows,
    summary: str(x.summary),
    headline: str(x.headline),
    plans: list(x.plans)
      .slice(0, 4)
      .map((p) => ({ task: str(p.task), problem: str(p.problem), goal: str(p.goal), gain: str(p.gain) })),
  };
}
export const round = (v: number) => Math.round(v * 10000) / 10000;
export function pct(a: number, b: number) {
  return b > 0 ? ((a * 100) / b).toFixed(1) + '%' : '暂无依据';
}
export function totals(a: Analysis) {
  const marked = a.rows.filter((r) => r.score !== null && r.max && (!r.issue?.trim() || r.source?.includes('教师修订')));
  const sum = round(marked.reduce((s, r) => s + r.score!, 0)),
    base = round(marked.reduce((s, r) => s + r.max!, 0));
  const expected = round(a.rows.reduce((s, r) => s + (r.max ?? 0), 0));
  const full = a.full ?? (a.rows.every((r) => r.max) ? expected : null);
  const official = a.confirmed ?? a.reported;
  const complete = !!full && base === full && marked.length === a.rows.length;
  const diff = complete && official !== null ? round(official - sum) : null;
  const warnings = [...a.issues, ...a.rows.filter((r) => r.issue).map((r) => r.id + ' · ' + r.issue)];
  if (!complete)
    warnings.push('部分判卷，已判 ' + base + ' / ' + (full ?? '未知') + ' 分，请核对缺题或未判题');
  if (diff)
    warnings.push(
      '总分 ' + official + ' 与逐题合计 ' + sum + ' 相差 ' + Math.abs(diff) + ' 分，待定位。未自动调平。',
    );
  if (official !== null && full && official > full) warnings.push('卷面成绩超过满分');
  const score =
    !base && official !== null && full
      ? '卷面 ' + official + ' / ' + full
      : !base
        ? '暂无判分'
        : a.confirmed !== null && full && a.confirmed <= full
          ? a.confirmed + ' / ' + full
          : (diff ? '待核对 · ' : '') + (!complete ? '已判 ' : '') + sum + ' / ' + base;
  return {
    sum,
    base,
    full,
    diff,
    unresolved: warnings.length > 0,
    score,
    warnings,
    loss: round(base - sum),
    rate: pct(sum, base),
    coverage: pct(base, full ?? 0),
  };
}
export function groups(a: Analysis, k: 'topic' | 'ability' | 'cause' | 'type') {
  const map = new Map<string, { name: string; lost: number; max: number; got: number; ids: string[] }>();
  for (const r of a.rows) {
    if (r.score === null || !r.max || (r.issue?.trim() && !r.source?.includes('教师修订'))) continue;
    const name = r[k] || '待归类',
      g = map.get(name) ?? { name, lost: 0, max: 0, got: 0, ids: [] as string[] };
    g.max = round(g.max + r.max);
    g.got = round(g.got + r.score);
    g.lost = round(g.max - g.got);
    g.ids.push(r.id);
    map.set(name, g);
  }
  return [...map.values()].sort((x, y) => y.lost - x.lost);
}
export const esc = (v: unknown) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export function markdown(d: Draft, v: Version) {
  const { a } = v,
    t = totals(a),
    prev = d.history.at(-1)?.a;
  const clean = (x: unknown) =>
    esc(x ?? '—')
      .replaceAll('|', '&#124;')
      .replaceAll('\n', ' ')
      .replace(/([!\[\]_*])/g, '\\$1');
  const line = (fields: unknown[]) => '| ' + fields.map(clean).join(' | ') + ' |';
  return [
    '# ' + clean(v.title),
    '版本 ' +
      (d.history.length + 1) +
      ' · ' +
      v.date +
      ' · ' +
      clean(v.template) +
      ' · ' +
      clean(v.model) +
      (v.visual ? '（含原图）' : '（仅识别文本）'),
    '## 材料与识别',
    ...d.pages.map(
      (p, i) =>
        i + 1 + '. ' + clean([p.name, p.role, p.ocr?.engine].join(' · ')) + '\n\n' + clean(p.ocr?.text),
    ),
    '## 分数核对',
    '原卷读数 ' +
      (a.reported ?? '—') +
      ' · 教师确认 ' +
      (a.confirmed ?? '—') +
      ' · 已判 ' +
      t.sum +
      '/' +
      t.base +
      ' · 已判得分率 ' +
      t.rate +
      ' · 覆盖率 ' +
      t.coverage +
      ' · 满分 ' +
      (t.full ?? '未知'),
    ...t.warnings.map((x) => '- ' + clean(x)),
    '## 逐题依据',
    [
      '|题号|卡号|来源页|题型|作答|答案或要点|卷面标记（识别）|判卷方式|实得|满分|考点|能力|错因|依据|疑点|建议|',
      '|' + '---|'.repeat(16),
      ...a.rows.map((r) =>
        line([
          r.id,
          r.card,
          r.pages,
          r.type,
          r.answer,
          r.key,
          r.mark,
          r.source,
          r.score,
          r.max,
          r.topic,
          r.ability,
          r.cause,
          r.why,
          r.issue,
          r.method,
        ]),
      ),
    ].join('\n'),
    '## 失分归属',
    t.unresolved ? '存在待核对事项，暂不计算占比' : '分母为已判失分 ' + t.loss + ' 分，各维度独立统计。',
    ...(['topic', 'ability', 'cause'] as const).map(
      (k, i) =>
        ['考点', '能力', '错因'][i] +
        '\n\n' +
        groups(a, k)
          .map(
            (g) =>
              clean(g.name) +
              '（' +
              clean(g.ids) +
              '）得 ' +
              g.got +
              '/' +
              g.max +
              '，失 ' +
              g.lost +
              ' 分 ' +
              (!t.unresolved && t.loss ? pct(g.lost, t.loss) : ''),
          )
          .join('；'),
    ),
    '## 诊断与训练',
    clean(a.headline),
    clean(a.summary),
    ...a.plans.map((p) => clean([p.task, p.problem, p.goal, t.unresolved ? '待评估' : p.gain].join(' · '))),
    '## 修订记录',
    clean(v.teacher || '未补充说明'),
    ...a.rows.flatMap((r) => {
      const old = prev?.rows.find((o) => o.id === r.id);
      return old && (old.score !== r.score || old.answer !== r.answer)
        ? [clean(r.id + '：' + old.answer + ' / ' + old.score + ' → ' + r.answer + ' / ' + r.score)]
        : [];
    }),
  ].join('\n\n');
}
